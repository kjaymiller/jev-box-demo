# Jev Box on a Sprite

A small, working demo of **Jev 1.14's `box` data type**: upload an image, describe a target, and get a typed bounding box back through **OpenRouter's Decisions API**.

**Live demo:** https://jev-box-demo-b7dqw.sprites.app (public, no login required)  
**Source:** https://github.com/kjaymiller/jev-box-demo  
**Sprite:** `jev-box-demo` in `jay-miller-980-sprites-2`.

The app also asks a `noul` presence question in the same request. That matters because a Box answer always contains four edges—even when the target is absent—so the presence probability gives the UI a useful guardrail.

## What it shows

- `box` question → `{ top, right, bottom, left }` as normalized image fractions, plus `confidence`
- `noul` question → probability that the target is actually present
- A browser overlay drawn directly from the typed coordinates
- A **Crop to box / Whole image** toggle that renders the selected region on a canvas
- Automatic image normalization to Jev's dimension limits
- Model, latency, token cost, and the raw response
- No API key in browser code and no image persistence

The crop is rendered locally in the browser from the original image and the returned edges; switching views does not upload the image again.

## Image limits

Jev rejects images outside **280–1568 pixels per side** with `Invalid image dimensions.` The web UI normalizes every upload before sending it:

- Large photos are downscaled to fit within 1568 px per side.
- Small images are upscaled to at least 280 px per side.
- Extreme aspect ratios are letterboxed with white padding rather than cropped.
- Images are re-encoded through a canvas, which applies browser orientation and strips EXIF metadata.

Direct API callers must send PNG or JPEG data URLs already within those bounds. The server checks dimensions and returns a clear `400` before calling OpenRouter.

## Architecture

```text
Browser ──POST /api/locate──> Python stdlib server on a Sprite
                                  │
                                  └─> Sprite OpenRouter connector
                                      POST /alpha/decisions
                                      model: typesafe/jev-1.14
```

The server has no third-party Python dependencies. It uses the Sprite's connected OpenRouter gateway by default; an `OPENROUTER_API_KEY` can be supplied for direct OpenRouter access instead.

## Run locally

```bash
cd /home/sprite/jev-box-demo
python3 app.py --port 8080
# open http://127.0.0.1:8080
```

Run the tests:

```bash
python3 -m unittest discover -s tests -v
node --test tests/*.test.js
```

## Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `OPENROUTER_GATEWAY_URL` | This org's connected OpenRouter gateway | Sprite connector base URL |
| `OPENROUTER_DECISIONS_URL` | derived | Full Decisions endpoint override |
| `OPENROUTER_API_KEY` | unset | Optional direct OpenRouter auth; never sent to the browser |
| `OPENROUTER_BASE_URL` | `https://openrouter.ai/api` | Base URL when using an API key |
| `JEV_MODEL` | `typesafe/jev-1.14` | Jev model ID |
| `PORT` | `8080` | HTTP listen port |

The connector path is `/alpha/decisions`; the direct OpenRouter path is `/api/alpha/decisions`.

## API

`POST /api/locate`

```json
{
  "image": "data:image/jpeg;base64,...",
  "target": "the cat's face in the photo"
}
```

Response (abridged):

```json
{
  "ok": true,
  "target": "the cat's face in the photo",
  "present": 0.98,
  "box": { "top": 0.09, "bottom": 0.58, "left": 0.3, "right": 0.66 },
  "confidence": 0.68,
  "model": "typesafe/jev-1.14-20261014",
  "latency_ms": 812,
  "usage": { "input_tokens": 2935, "output_tokens": 36, "cost": 0.00012327 }
}
```

`GET /api/health` returns the configured model and auth mode.

## Deploy to a named Sprite

The deployed instance uses a short-named Sprite so its main URL stays within DNS label limits. The service must be named `http` because that is the service the main Sprite URL routes to.

```bash
# From this project directory, with flyctl authenticated to the org:
fly sprites create jev-box-demo -o jay-miller-980-sprites-2 \
  --label env:hermes --skip-console --json

tar -czf /tmp/jev-box-demo.tar.gz \
  --exclude=.git --exclude='__pycache__' --exclude='*.pyc' .

fly sprites api -o jay-miller-980-sprites-2 -s jev-box-demo \
  '/v1/sprites/jev-box-demo/fs/write?path=/tmp/jev-box-demo.tar.gz' \
  -X PUT -H 'Content-Type: application/octet-stream' \
  --data-binary @/tmp/jev-box-demo.tar.gz

# Extract with /v1/sprites/jev-box-demo/exec, then register the service:
fly sprites services register -o jay-miller-980-sprites-2 -s jev-box-demo http \
  --port 8080 --protocol http --restart always \
  --cwd /home/sprite/jev-box-demo \
  --description 'Jev 1.14 Box visual localization demo via OpenRouter.' \
  -- /home/sprite/jev-box-demo/bin/jev-box-demo --port 8080

# Make the main Sprite URL public (no Sprites login):
fly sprites config update jev-box-demo -o jay-miller-980-sprites-2 \
  --url-auth public
```

`services register` can report that the API stream ended without a result even when the service was created. Verify the stored service definition and `http://127.0.0.1:8080/api/health` from inside the Sprite before retrying.

## Notes

- Box is a Jev 1.14 feature and is experimental upstream.
- Coordinates are fractions of width/height from the top-left corner. Multiply by rendered pixel dimensions to draw or crop.
- Images must be PNG or JPEG and at most 8 MB; the browser normalizes dimensions to 280–1568 px per side.
- Box always returns a rectangle. Use the presence probability and your own threshold before acting on it.