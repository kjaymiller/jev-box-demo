import base64
import io
import json
import struct
import sys
import unittest
from pathlib import Path
from unittest import mock
from urllib.error import HTTPError

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import app  # noqa: E402


def png_bytes(width: int, height: int) -> bytes:
    return (
        b"\x89PNG\r\n\x1a\n"
        + b"\x00\x00\x00\x0dIHDR"
        + struct.pack(">II", width, height)
        + b"\x08\x02\x00\x00\x00"
        + b"\x00\x00\x00\x00"
    )


SAMPLE_JPEG_BYTES = (Path(__file__).resolve().parents[1] / "static/sample.jpg").read_bytes()
PNG = base64.b64encode(png_bytes(280, 280)).decode()
JPEG = base64.b64encode(SAMPLE_JPEG_BYTES).decode()
TEST_OPENROUTER_KEY = "sk-or-" + "test" * 8


class ValidationTests(unittest.TestCase):
    def test_target_is_trimmed_and_whitespace_normalized(self):
        self.assertEqual(app.validate_target("  the   red\nmug "), "the red mug")

    def test_target_rejects_empty_and_long_values(self):
        with self.assertRaises(app.InputError):
            app.validate_target("x")
        with self.assertRaises(app.InputError):
            app.validate_target("x" * 241)

    def test_image_accepts_png_and_jpeg_data_urls(self):
        self.assertEqual(
            app.validate_image(f"data:image/png;base64,{PNG}"),
            ("image/png", len(png_bytes(280, 280))),
        )
        self.assertEqual(
            app.validate_image(f"data:image/jpeg;base64,{JPEG}"),
            ("image/jpeg", len(SAMPLE_JPEG_BYTES)),
        )

    def test_image_rejects_svg_and_mismatched_magic_bytes(self):
        with self.assertRaises(app.InputError):
            app.validate_image("data:image/svg+xml;base64,PHN2Zz4=")
        with self.assertRaises(app.InputError):
            app.validate_image(f"data:image/png;base64,{JPEG}")

    def test_image_dimensions_reads_png_and_jpeg(self):
        self.assertEqual(app.image_dimensions(png_bytes(640, 480), "png"), (640, 480))
        self.assertEqual(app.image_dimensions(SAMPLE_JPEG_BYTES, "jpeg"), (1200, 826))

    def test_image_rejects_dimensions_outside_jev_bounds(self):
        for width, height in ((279, 280), (1569, 280), (100, 100)):
            encoded = base64.b64encode(png_bytes(width, height)).decode()
            with self.assertRaisesRegex(app.InputError, "280–1568"):
                app.validate_image(f"data:image/png;base64,{encoded}")


class DecisionTests(unittest.TestCase):
    def test_request_uses_box_and_presence_noul(self):
        payload = app.build_decision_request("data:image/jpeg;base64,abc", "the red mug")
        self.assertEqual(payload["model"], "typesafe/jev-1.14")
        self.assertEqual(payload["questions"]["target"], {
            "type": "box",
            "instructions": "the red mug",
        })
        self.assertEqual(payload["questions"]["present"]["type"], "noul")
        self.assertEqual(payload["state"][1]["type"], "image_url")
        self.assertEqual(payload["state"][1]["image_url"]["url"], "data:image/jpeg;base64,abc")

    def test_parse_decision_returns_typed_box(self):
        result = app.parse_decision({
            "model": "typesafe/jev-1.14-20261014",
            "provider": "TypeSafe",
            "answers": {
                "present": {"type": "noul", "noul": 0.98},
                "target": {
                    "type": "box",
                    "box": {"top": 0.1, "bottom": 0.6, "left": 0.2, "right": 0.7},
                    "confidence": 0.91,
                },
            },
            "usage": {"cost": 0.0001},
        })
        self.assertEqual(result["box"], {
            "top": 0.1, "bottom": 0.6, "left": 0.2, "right": 0.7
        })
        self.assertEqual(result["present"], 0.98)
        self.assertEqual(result["confidence"], 0.91)
        self.assertEqual(result["found"], True)
        self.assertEqual(result["threshold"], 0.5)

    def test_parse_decision_below_threshold_returns_no_result(self):
        result = app.parse_decision({
            "answers": {
                "present": {"type": "noul", "noul": 0.2},
                "target": {
                    "type": "box",
                    "box": {"top": 0.1, "bottom": 0.6, "left": 0.2, "right": 0.7},
                    "confidence": 0.8,
                },
            },
        }, threshold=0.5)
        self.assertEqual(result["found"], False)
        self.assertIsNone(result["box"])
        self.assertIsNone(result["confidence"])
        self.assertEqual(result["present"], 0.2)
        self.assertIn("box", result["raw"]["answers"]["target"])

    def test_parse_decision_threshold_is_inclusive(self):
        result = app.parse_decision({
            "answers": {
                "present": {"type": "noul", "noul": 0.5},
                "target": {
                    "type": "box",
                    "box": {"top": 0.1, "bottom": 0.6, "left": 0.2, "right": 0.7},
                    "confidence": 0.8,
                },
            },
        }, threshold=0.5)
        self.assertEqual(result["found"], True)

    def test_validate_threshold_rejects_invalid_values(self):
        for value in (-0.1, 1.1, "0.5", True, None):
            with self.assertRaises(app.InputError):
                app.validate_threshold(value)

    def test_parse_decision_rejects_non_box_answer(self):
        with self.assertRaises(app.UpstreamError):
            app.parse_decision({"answers": {"target": {"type": "noul", "noul": 0.5}}})

    def test_parse_decision_rejects_out_of_range_edges(self):
        with self.assertRaises(app.UpstreamError):
            app.parse_decision({"answers": {"target": {
                "type": "box",
                "box": {"top": -0.1, "bottom": 0.6, "left": 0.2, "right": 0.7},
            }}})

    def test_locate_calls_upstream_and_adds_latency(self):
        response = {
            "model": "typesafe/jev-1.14-20261014",
            "answers": {
                "present": {"type": "noul", "noul": 0.98},
                "target": {
                    "type": "box",
                    "box": {"top": 0.1, "bottom": 0.6, "left": 0.2, "right": 0.7},
                    "confidence": 0.9,
                },
            },
        }
        with mock.patch.object(app, "call_decisions", return_value=response) as call:
            result = app.locate(
                f"data:image/jpeg;base64,{JPEG}",
                "the red mug",
                TEST_OPENROUTER_KEY,
            )
        self.assertEqual(result["target"], "the red mug")
        self.assertEqual(result["found"], True)
        self.assertIn("latency_ms", result)
        self.assertEqual(call.call_args.args[0]["questions"]["target"]["type"], "box")
        self.assertEqual(call.call_args.args[1], TEST_OPENROUTER_KEY)

    def test_decisions_url_defaults_to_openrouter(self):
        with mock.patch.dict(app.os.environ, {}, clear=True):
            self.assertEqual(
                app.decisions_url(), "https://openrouter.ai/api/alpha/decisions"
            )

    def test_decisions_url_can_be_overridden(self):
        with mock.patch.dict(
            app.os.environ,
            {"OPENROUTER_DECISIONS_URL": "https://litellm.example/v1/decisions"},
            clear=True,
        ):
            self.assertEqual(
                app.decisions_url(), "https://litellm.example/v1/decisions"
            )

    def test_call_decisions_requires_a_key(self):
        with self.assertRaises(app.AuthError):
            app.call_decisions({}, "")

    def test_call_decisions_sends_the_users_key_as_bearer(self):
        class FakeResponse:
            def __enter__(self):
                return self

            def __exit__(self, *args):
                return False

            def read(self):
                return b'{"answers": {}}'

        with mock.patch.object(app, "urlopen", return_value=FakeResponse()) as mocked:
            app.call_decisions({"model": "typesafe/jev-1.14"}, TEST_OPENROUTER_KEY)
        request = mocked.call_args.args[0]
        self.assertEqual(request.full_url, "https://openrouter.ai/api/alpha/decisions")
        self.assertEqual(
            request.get_header("Authorization"), f"Bearer {TEST_OPENROUTER_KEY}"
        )
        self.assertNotIn(TEST_OPENROUTER_KEY.encode(), request.data)

    def test_call_decisions_maps_401_to_auth_error(self):
        error = HTTPError(
            "https://openrouter.ai/api/alpha/decisions",
            401,
            "Unauthorized",
            {},
            io.BytesIO(b'{"error":{"message":"bad key"}}'),
        )
        with mock.patch.object(app, "urlopen", side_effect=error):
            with self.assertRaises(app.AuthError):
                app.call_decisions({}, TEST_OPENROUTER_KEY)


if __name__ == "__main__":
    unittest.main()