# Dropbox → FFmpeg → Cloudinary → Dropbox

Railway-ready Node.js service for processing approved MP4 videos. It downloads one approved file from Dropbox, uploads the original to Cloudinary, retrieves that Cloudinary original for FFmpeg, makes a vertical 1080x1920 edit with a blurred background and centered original video, uploads the rendered result as a separate Cloudinary asset, and saves a separate copy in Dropbox /Video Distribution/Edited. The source is never moved or overwritten.

## Current implementation
- Node 22 service with FFmpeg installed in Docker.
- Dropbox OAuth refresh and single-use temporary-link download; original is then uploaded to Cloudinary and retrieved from its secure URL as FFmpeg input.
- Portrait composition with a blurred source background by default, or a custom image through BACKGROUND_PATH; optional PNG frame/overlay through OVERLAY_PATH.
- Optional trim via start_seconds and end_seconds in the request.
- Chunked Dropbox upload session for larger output files.
- Cloudinary large video upload.
- Authenticated POST /process and public GET /health.
- One-video-at-a-time operation; test before batch processing.

## Required Railway variables
PIPELINE_SECRET
DROPBOX_APP_KEY
DROPBOX_APP_SECRET
DROPBOX_REFRESH_TOKEN
CLOUDINARY_CLOUD_NAME
CLOUDINARY_API_KEY
CLOUDINARY_API_SECRET

Optional:
BACKGROUND_PATH=/app/assets/background.jpg
OVERLAY_PATH=/app/assets/frame.png
DROPBOX_INPUT_FOLDER=/Video Distribution/01 - NEW
DROPBOX_OUTPUT_FOLDER=/Video Distribution/Edited
CLOUDINARY_FOLDER=dropbox-video-pipeline
MAX_VIDEO_BYTES=524288000
OVERLAY_PATH=/app/assets/overlay.png

Dropbox app permissions must allow metadata read, content read and content write. Keep all credentials in Railway Variables, never in GitHub or chat.

## Request
POST /process with:
```json
{"file_path":"/Video Distribution/01 - NEW/example.mp4"}
```
Optional trim:
```json
{"file_path":"/Video Distribution/01 - NEW/example.mp4","start_seconds":2,"end_seconds":35}
```

Authorization: Bearer <PIPELINE_SECRET>

## Important
The default composition is an actual FFmpeg render, not a metadata-only transformation. A custom PNG overlay can be mounted at OVERLAY_PATH. Do not batch-process until one output has been visually reviewed. Re-editing does not guarantee that third-party copyrighted material will avoid claims.
