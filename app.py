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
import struct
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
MIN_IMAGE_SIDE = 280
MAX_IMAGE_SIDE = 1568
DEFAULT_THRESHOLD = 0.5
DATA_URL_RE = re.compile(r"^data:image/(png|jpeg);base64,([A-Za-z0-9+/=\s]+)$")


class InputError(ValueError):
    """The browser sent an invalid locate request."""


class AuthError(RuntimeError):
    """The caller's OpenRouter key is missing or was rejected."""


class UpstreamError(RuntimeError):
    """OpenRouter could not complete the decision."""


def decisions_url() -> str:
    """Resolve the Decisions endpoint without exposing any credential."""
    if os.environ.get("OPENROUTER_DECISIONS_URL"):
        return os.environ["OPENROUTER_DECISIONS_URL"]
    base = os.environ.get("OPENROUTER_BASE_URL", "https://openrouter.ai/api")
    return base.rstrip("/") + "/alpha/decisions"


def validate_target(target: object) -> str:
    if not isinstance(target, str):
        raise InputError("target must be a string")
    target = " ".join(target.split())
    if not 2 <= len(target) <= 240:
        raise InputError("target must be between 2 and 240 characters")
    return target


def validate_threshold(value: object) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise InputError("threshold must be a number between 0 and 1")
    threshold = float(value)
    if not 0 <= threshold <= 1:
        raise InputError("threshold must be a number between 0 and 1")
    return threshold


def image_dimensions(raw: bytes, kind: str) -> tuple[int, int]:
    """Read PNG/JPEG dimensions without decoding the whole image."""
    if kind == "png":
        if len(raw) < 24 or raw[12:16] != b"IHDR":
            raise InputError("could not read PNG dimensions")
        return struct.unpack(">II", raw[16:24])

    # JPEG is a sequence of marker segments; the first start-of-frame carries
    # the dimensions. Stop before the compressed scan data.
    sof_markers = {0xC0, 0xC1, 0xC2, 0xC3, 0xC5, 0xC6, 0xC7, 0xC9, 0xCA, 0xCB, 0xCD, 0xCE, 0xCF}
    i = 2
    while i < len(raw) - 1:
        while i < len(raw) and raw[i] != 0xFF:
            i += 1
        while i < len(raw) and raw[i] == 0xFF:
            i += 1
        if i >= len(raw):
            break
        marker = raw[i]
        i += 1
        if marker in {0xD8, 0xD9, 0x01} or 0xD0 <= marker <= 0xD7:
            continue
        if marker == 0xDA or i + 2 > len(raw):
            break
        length = int.from_bytes(raw[i:i + 2], "big")
        if length < 2:
            break
        if marker in sof_markers:
            if i + 7 > len(raw):
                break
            height = int.from_bytes(raw[i + 3:i + 5], "big")
            width = int.from_bytes(raw[i + 5:i + 7], "big")
            if width <= 0 or height <= 0:
                break
            return width, height
        i += length
    raise InputError("could not read JPEG dimensions")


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
    width, height = image_dimensions(raw, kind)
    if not (
        MIN_IMAGE_SIDE <= width <= MAX_IMAGE_SIDE
        and MIN_IMAGE_SIDE <= height <= MAX_IMAGE_SIDE
    ):
        raise InputError(
            f"Jev accepts {MIN_IMAGE_SIDE}–{MAX_IMAGE_SIDE} pixels per side; "
            f"this image is {width}×{height}. The web UI normalizes uploads automatically."
        )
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


def call_decisions(payload: dict, api_key: str) -> dict:
    if not api_key:
        raise AuthError("OpenRouter API key required")
    request = Request(
        decisions_url(),
        data=json.dumps(payload, separators=(",", ":")).encode("utf-8"),
        headers={
            "Content-Type": "application/json",
            "Accept": "application/json",
            "Authorization": f"Bearer {api_key}",
        },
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
        if exc.code in (401, 403):
            raise AuthError("OpenRouter rejected that API key.") from exc
        raise UpstreamError(f"OpenRouter returned HTTP {exc.code}: {message[:400]}") from exc
    except URLError as exc:
        raise UpstreamError(f"Could not reach OpenRouter: {exc.reason}") from exc
    except (TimeoutError, json.JSONDecodeError) as exc:
        raise UpstreamError(f"Invalid response from OpenRouter: {exc}") from exc


def parse_decision(response: dict, threshold: float = DEFAULT_THRESHOLD) -> dict:
    threshold = validate_threshold(threshold)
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
    found = (
        isinstance(present_probability, (int, float))
        and not isinstance(present_probability, bool)
        and float(present_probability) >= threshold
    )
    return {
        "found": found,
        "threshold": threshold,
        "box": edges if found else None,
        "confidence": answer.get("confidence") if found else None,
        "present": present_probability,
        "model": response.get("model"),
        "provider": response.get("provider"),
        "usage": response.get("usage"),
        "id": response.get("id"),
        "raw": response,
    }


def locate(
    image: object,
    target: object,
    api_key: str,
    threshold: float = DEFAULT_THRESHOLD,
) -> dict:
    clean_target = validate_target(target)
    clean_threshold = validate_threshold(threshold)
    validate_image(image)
    payload = build_decision_request(image, clean_target)
    started = time.monotonic()
    response = call_decisions(payload, api_key)
    result = parse_decision(response, clean_threshold)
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
                    "auth": "user-openrouter-key",
                    "default_threshold": DEFAULT_THRESHOLD,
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
        api_key = self.headers.get("X-OpenRouter-Key", "").strip()
        if not api_key:
            self.send_json(
                401,
                {"error": "OpenRouter API key required.", "code": "key_required"},
            )
            return
        if not api_key.startswith("sk-or-") or len(api_key) < 20:
            self.send_json(
                401,
                {
                    "error": "Enter a valid OpenRouter API key (it starts with sk-or-).",
                    "code": "key_invalid",
                },
            )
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
            result = locate(
                body.get("image"),
                body.get("target"),
                api_key,
                body.get("threshold", DEFAULT_THRESHOLD),
            )
            self.send_json(200, {"ok": True, **result})
        except InputError as exc:
            self.send_json(400, {"error": str(exc)})
        except AuthError as exc:
            self.send_json(401, {"error": str(exc), "code": "key_invalid"})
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