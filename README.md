# Dropbox → Cloudinary → Dropbox Video Pipeline

Cloudflare Worker backend to import an approved MP4 from Dropbox, upload it to Cloudinary, fetch the delivered MP4 bytes, and save a separate copy in Dropbox. Source files are never moved or deleted.

## Status
Initial backend scaffold committed. It is **not deployed** and cannot process videos until a Cloudflare Worker is deployed and secrets are configured. The first version validates transfer architecture; it does not claim to perform creative edits until a validated Cloudinary transformation preset is configured.

## Flow
1. Select one MP4 inside `/Video Distribution/01 - NEW`.
2. Refresh Dropbox OAuth access using a refresh token.
3. Get a Dropbox temporary download link and immediately GET it once (no HEAD/range/preflight).
4. Upload original bytes to Cloudinary.
5. Download Cloudinary's delivered MP4 bytes.
6. Upload a separate output to `/Video Distribution/Edited`, with conflict-safe add mode.
7. Leave the original untouched.

## Required Cloudflare Worker secrets
Set via `wrangler secret put NAME`; never commit secrets:
- `PIPELINE_SECRET` — long random bearer secret.
- `DROPBOX_APP_KEY`, `DROPBOX_APP_SECRET`, `DROPBOX_REFRESH_TOKEN`
- `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET`

Dropbox app scopes need metadata read, file content read, and file content write for the chosen folders. Use minimum required scopes.

## Configuration
Review `wrangler.toml`. Defaults:
- Input: `/Video Distribution/01 - NEW`
- Output: `/Video Distribution/Edited`
- Cloudinary folder: `dropbox-video-pipeline`
- Maximum input size: 500 MiB

The output folder must exist before first use. Output names add `_edited` before `.mp4`; collisions fail safely instead of overwriting.

## Test and deploy
```bash
npm install
npm test
npx wrangler login
# Set each secret, e.g.:
npx wrangler secret put PIPELINE_SECRET
npm run deploy
```

Health check: `GET /health`

Process one video:
```bash
curl -X POST "https://YOUR-WORKER.workers.dev/process" \
  -H "Authorization: Bearer YOUR_PIPELINE_SECRET" \
  -H "Content-Type: application/json" \
  -d '{"file_path":"/Video Distribution/01 - NEW/example.mp4"}'
```

## Editing and copyright
A validated Cloudinary eager transformation can be configured with `CLOUDINARY_EAGER_TRANSFORMATION`. Background plates, overlays, picture-in-picture framing, and FFmpeg rendering are not implemented in this first scaffold and must be added as tested presets. Re-editing owned content does not guarantee no copyright claims; remove or replace third-party music/footage when you lack rights.

## Safety
- Dropbox temporary links are single-use credentials; never expose or preflight them.
- Never log or return OAuth tokens, API secrets, or the bearer secret.
- Never overwrite, move, or delete source videos.
- Keep this repository private until you intentionally choose otherwise.
- Test one video end-to-end before batch processing.
