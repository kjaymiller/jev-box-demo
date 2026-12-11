import base64
import json
import sys
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import app  # noqa: E402


PNG = base64.b64encode(b"\x89PNG\r\n\x1a\n" + b"demo-image").decode()
JPEG = base64.b64encode(b"\xff\xd8\xff\xe0" + b"demo-image").decode()


class ValidationTests(unittest.TestCase):
    def test_target_is_trimmed_and_whitespace_normalized(self):
        self.assertEqual(app.validate_target("  the   red\nmug "), "the red mug")

    def test_target_rejects_empty_and_long_values(self):
        with self.assertRaises(app.InputError):
            app.validate_target("x")
        with self.assertRaises(app.InputError):
            app.validate_target("x" * 241)

    def test_image_accepts_png_and_jpeg_data_urls(self):
        self.assertEqual(app.validate_image(f"data:image/png;base64,{PNG}"), ("image/png", 18))
        self.assertEqual(
            app.validate_image(f"data:image/jpeg;base64,{JPEG}"), ("image/jpeg", 14)
        )

    def test_image_rejects_svg_and_mismatched_magic_bytes(self):
        with self.assertRaises(app.InputError):
            app.validate_image("data:image/svg+xml;base64,PHN2Zz4=")
        with self.assertRaises(app.InputError):
            app.validate_image(f"data:image/png;base64,{JPEG}")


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
            "answers": {"target": {
                "type": "box",
                "box": {"top": 0.1, "bottom": 0.6, "left": 0.2, "right": 0.7},
                "confidence": 0.9,
            }},
        }
        with mock.patch.object(app, "call_decisions", return_value=response) as call:
            result = app.locate(f"data:image/jpeg;base64,{JPEG}", "the red mug")
        self.assertEqual(result["target"], "the red mug")
        self.assertIn("latency_ms", result)
        self.assertEqual(call.call_args.args[0]["questions"]["target"]["type"], "box")

    def test_gateway_endpoint_uses_connector_path(self):
        with mock.patch.dict(app.os.environ, {}, clear=True):
            self.assertTrue(app.decisions_url().endswith("/alpha/decisions"))
            self.assertNotIn("/api/alpha/decisions", app.decisions_url())

    def test_direct_endpoint_uses_openrouter_api_path(self):
        with mock.patch.dict(app.os.environ, {"OPENROUTER_API_KEY": "test"}, clear=True):
            self.assertEqual(
                app.decisions_url(), "https://openrouter.ai/api/alpha/decisions"
            )


if __name__ == "__main__":
    unittest.main()