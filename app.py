#!/usr/bin/env python3
"""Jev Box demo: typed visual localization through OpenRouter."""

from __future__ import annotations

import argparse
import base64
import binascii
import json
import mimetypes
import os
import re
import sys
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

ROOT = Path(__file__).resolve().parent
STATIC_DIR = ROOT / "static"
MODEL = os.environ.get("JEV_MODEL", "typesafe/jev-1.14")
MAX_IMAGE_BYTES = 8 * 1024 * 1024
MAX_BODY_BYTES = 12 * 1024 * 1024
DATA_URL_RE = re.compile(r"^data:image/(png|jpeg);base64,([A-Za-z0-9+/=\s]+)$")


class InputError(ValueError):
    """The browser sent an invalid locate request."""


class UpstreamError(RuntimeError):
    """OpenRouter or the Sprite connector could not complete the decision."""


def decisions_url() -> str:
    """Resolve the Decisions endpoint without exposing any credential."""
    if os.environ.get("OPENROUTER_DECISIONS_URL"):
        return os.environ["OPENROUTER_DECISIONS_URL"]
    if os.environ.get("OPENROUTER_API_KEY"):
        base = os.environ.get("OPENROUTER_BASE_URL", "https://openrouter.ai/api")
        return base.rstrip("/") + "/alpha/decisions"
    gateway = os.environ.get(
        "OPENROUTER_GATEWAY_URL",
        "http://sprite.internal/v1/gateway/openrouter/kYwLWU-aIuxhxJ1_wJbTOw",
    )
    return gateway.rstrip("/") + "/alpha/decisions"


def validate_target(target: object) -> str:
    if not isinstance(target, str):
        raise InputError("target must be a string")
    target = " ".join(target.split())
    if not 2 <= len(target) <= 240:
        raise InputError("target must be between 2 and 240 characters")
    return target


def validate_image(image: object) -> tuple[str, int]:
    if not isinstance(image, str):
        raise InputError("image must be a PNG or JPEG data URL")
    match = DATA_URL_RE.match(image)
    if not match:
        raise InputError("image must be a base64 PNG or JPEG data URL")
    kind, encoded = match.groups()
    try:
        raw = base64.b64decode("".join(encoded.split()), validate=True)
    except (binascii.Error, ValueError) as exc:
        raise InputError("image is not valid base64") from exc
    if not raw:
        raise InputError("image is empty")
    if len(raw) > MAX_IMAGE_BYTES:
        raise InputError("image must be 8 MB or smaller")
    if kind == "png" and not raw.startswith(b"\x89PNG\r\n\x1a\n"):
        raise InputError("image data is not a PNG")
    if kind == "jpeg" and not raw.startswith(b"\xff\xd8\xff"):
        raise InputError("image data is not a JPEG")
    return f"image/{kind}", len(raw)


def build_decision_request(image: str, target: str) -> dict:
    """Ask for a Box, plus a Noul presence check because Box has no 'not found'."""
    return {
        "model": MODEL,
        "state": [
            "Photo supplied for visual inspection.",
            {"type": "image_url", "image_url": {"url": image}},
        ],
        "questions": {
            "present": {
                "type": "noul",
                "instructions": f"Is this target visible in the photo: {target}?",
                "criteria": {
                    "true": "The described target is visible in the photo.",
                    "false": "The described target is not visible in the photo.",
                },
            },
            "target": {"type": "box", "instructions": target},
        },
    }


def call_decisions(payload: dict) -> dict:
    headers = {"Content-Type": "application/json", "Accept": "application/json"}
    api_key = os.environ.get("OPENROUTER_API_KEY")
    if api_key and not os.environ.get("OPENROUTER_DECISIONS_URL"):
        headers["Authorization"] = f"Bearer {api_key}"
    request = Request(
        decisions_url(),
        data=json.dumps(payload, separators=(",", ":")).encode("utf-8"),
        headers=headers,
        method="POST",
    )
    try:
        with urlopen(request, timeout=120) as response:
            return json.loads(response.read().decode("utf-8"))
    except HTTPError as exc:
        detail = exc.read().decode("utf-8", "replace")
        try:
            message = json.loads(detail).get("error", {}).get("message", detail)
        except json.JSONDecodeError:
            message = detail
        raise UpstreamError(f"OpenRouter returned HTTP {exc.code}: {message[:400]}") from exc
    except URLError as exc:
        raise UpstreamError(f"Could not reach OpenRouter: {exc.reason}") from exc
    except (TimeoutError, json.JSONDecodeError) as exc:
        raise UpstreamError(f"Invalid response from OpenRouter: {exc}") from exc


def parse_decision(response: dict) -> dict:
    answers = response.get("answers")
    if not isinstance(answers, dict):
        raise UpstreamError("OpenRouter response did not contain answers")
    answer = answers.get("target")
    if not isinstance(answer, dict) or answer.get("type") != "box":
        raise UpstreamError("Jev did not return a Box answer")
    box = answer.get("box")
    if not isinstance(box, dict):
        raise UpstreamError("Jev Box answer did not contain coordinates")

    edges = {}
    for edge in ("top", "bottom", "left", "right"):
        value = box.get(edge)
        if isinstance(value, bool) or not isinstance(value, (int, float)):
            raise UpstreamError(f"Jev Box coordinate {edge!r} was not numeric")
        if not 0 <= float(value) <= 1:
            raise UpstreamError(f"Jev Box coordinate {edge!r} was outside 0..1")
        edges[edge] = float(value)
    if edges["left"] >= edges["right"] or edges["top"] >= edges["bottom"]:
        raise UpstreamError("Jev returned an empty Box")

    present = answers.get("present")
    present_probability = present.get("noul") if isinstance(present, dict) else None
    return {
        "box": edges,
        "confidence": answer.get("confidence"),
        "present": present_probability,
        "model": response.get("model"),
        "provider": response.get("provider"),
        "usage": response.get("usage"),
        "id": response.get("id"),
        "raw": response,
    }


def locate(image: object, target: object) -> dict:
    clean_target = validate_target(target)
    validate_image(image)
    payload = build_decision_request(image, clean_target)
    started = time.monotonic()
    response = call_decisions(payload)
    result = parse_decision(response)
    result["latency_ms"] = round((time.monotonic() - started) * 1000)
    result["target"] = clean_target
    return result


class Handler(BaseHTTPRequestHandler):
    server_version = "JevBoxDemo/1.0"
    sys_version = ""

    def log_message(self, fmt: str, *args: object) -> None:
        sys.stderr.write("%s - %s\n" % (self.address_string(), fmt % args))

    def _headers(self, status: int, content_type: str, length: int) -> None:
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(length))
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("X-Frame-Options", "DENY")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header(
            "Content-Security-Policy",
            "default-src 'self'; img-src 'self' data: blob:; "
            "style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; "
            "frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
        )
        self.end_headers()

    def send_json(self, status: int, payload: dict) -> None:
        body = json.dumps(payload, separators=(",", ":")).encode("utf-8")
        self._headers(status, "application/json; charset=utf-8", len(body))
        self.wfile.write(body)

    def serve_file(self, path: Path) -> None:
        try:
            resolved = path.resolve()
            resolved.relative_to(STATIC_DIR.resolve())
        except (OSError, ValueError):
            self.send_json(404, {"error": "Not found"})
            return
        if not resolved.is_file():
            self.send_json(404, {"error": "Not found"})
            return
        body = resolved.read_bytes()
        content_type = mimetypes.guess_type(resolved.name)[0] or "application/octet-stream"
        if content_type.startswith("text/") or content_type in {
            "application/javascript",
            "application/json",
        }:
            content_type += "; charset=utf-8"
        self._headers(200, content_type, len(body))
        self.wfile.write(body)

    def do_GET(self) -> None:  # noqa: N802 (stdlib handler API)
        path = self.path.split("?", 1)[0]
        if path == "/api/health":
            self.send_json(
                200,
                {
                    "ok": True,
                    "model": MODEL,
                    "auth": "api-key"
                    if os.environ.get("OPENROUTER_API_KEY")
                    else "sprite-openrouter-connector",
                },
            )
            return
        if path in ("/", "/index.html"):
            self.serve_file(STATIC_DIR / "index.html")
            return
        if path.startswith("/static/"):
            self.serve_file(STATIC_DIR / path.removeprefix("/static/"))
            return
        if path == "/favicon.ico":
            self._headers(204, "image/x-icon", 0)
            return
        self.send_json(404, {"error": "Not found"})

    def do_POST(self) -> None:  # noqa: N802 (stdlib handler API)
        if self.path.split("?", 1)[0] != "/api/locate":
            self.send_json(404, {"error": "Not found"})
            return
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            self.send_json(400, {"error": "Invalid Content-Length"})
            return
        if length <= 0:
            self.send_json(400, {"error": "Request body is required"})
            return
        if length > MAX_BODY_BYTES:
            self.send_json(413, {"error": "Request body is too large"})
            return
        try:
            body = json.loads(self.rfile.read(length).decode("utf-8"))
            if not isinstance(body, dict):
                raise InputError("JSON body must be an object")
            result = locate(body.get("image"), body.get("target"))
            self.send_json(200, {"ok": True, **result})
        except InputError as exc:
            self.send_json(400, {"error": str(exc)})
        except UpstreamError as exc:
            self.send_json(502, {"error": str(exc)})
        except (UnicodeDecodeError, json.JSONDecodeError):
            self.send_json(400, {"error": "Request body must be valid JSON"})
        except Exception as exc:  # keep the demo API JSON-shaped
            self.log_error("Unexpected error: %r", exc)
            self.send_json(500, {"error": "Internal server error"})


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", default=os.environ.get("HOST", "0.0.0.0"))
    parser.add_argument("--port", type=int, default=int(os.environ.get("PORT", "8080")))
    args = parser.parse_args()
    server = ThreadingHTTPServer((args.host, args.port), Handler)
    print(
        f"Jev Box demo listening on http://{args.host}:{args.port} "
        f"(model={MODEL}, decisions={decisions_url()})",
        flush=True,
    )
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()