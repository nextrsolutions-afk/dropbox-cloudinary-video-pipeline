# Dropbox → Cloudinary → FFmpeg → Cloudinary → Dropbox

Node.js service for processing one approved MP4 video at a time. It downloads the original from Dropbox, uploads it to Cloudinary, retrieves the Cloudinary-hosted original for FFmpeg, creates a portrait 1080x1920 edit, uploads the rendered output to Cloudinary, and saves a separate copy in Dropbox `/Video Distribution/Edited`. The original Dropbox file is never moved, overwritten, or deleted.

## Current implementation

- Node 22 service with FFmpeg installed in the Docker image.
- Dropbox OAuth refresh and one-use temporary-link download.
- Original Dropbox MP4 is uploaded to Cloudinary before FFmpeg reads it.
- Default portrait composition uses a blurred source background and centered original video.
- Optional custom background via `BACKGROUND_PATH` and optional PNG frame via `OVERLAY_PATH`.
- Optional trimming via `start_seconds` and `end_seconds`.
- Cloudinary large-video uploads and chunked Dropbox upload sessions.
- Authenticated asynchronous `POST /process`; returns a job ID immediately so long video renders do not hold the HTTP request open.
- Authenticated `GET /jobs/{job_id}` for progress and final result.
- Public `GET /health` for service health.
- Only one active render is accepted at a time. Original files remain in the New folder.

## Required environment variables

Set these as private service secrets (never commit them to GitHub):

- `PIPELINE_SECRET`
- `DROPBOX_APP_KEY`
- `DROPBOX_APP_SECRET`
- `DROPBOX_REFRESH_TOKEN`
- `CLOUDINARY_CLOUD_NAME`
- `CLOUDINARY_API_KEY`
- `CLOUDINARY_API_SECRET`

Optional settings:

- `BACKGROUND_PATH=/app/assets/background.jpg`
- `OVERLAY_PATH=/app/assets/frame.png`
- `DROPBOX_INPUT_FOLDER=/Video Distribution/01 - NEW`
- `DROPBOX_OUTPUT_FOLDER=/Video Distribution/Edited`
- `CLOUDINARY_FOLDER=dropbox-video-pipeline`
- `MAX_VIDEO_BYTES=524288000`

Dropbox app permissions must allow metadata read, content read, and content write. The Cloudinary account needs video upload permission.

## Start a one-video test

Submit one exact MP4 path:

```http
POST /process
Authorization: Bearer <PIPELINE_SECRET>
Content-Type: application/json

{"file_path":"/Video Distribution/01 - NEW/example.mp4"}
```

The service returns HTTP 202 with `job_id` and `poll_url`. Poll the job:

```http
GET /jobs/<job_id>
Authorization: Bearer <PIPELINE_SECRET>
```

A completed job includes the source path, Dropbox Edited path, original and edited Cloudinary URLs, edit description, and `original_preserved: true`. A failed job includes the error message. Do not submit a second file while the first job is running.

## Verification

`npm test` runs real FFmpeg media tests for:
- blurred portrait output with source audio preserved;
- custom background plus PNG overlay with a silent source, ensuring the rendered duration stops at the source video end;
- authenticated asynchronous API and job-status behavior.

The automated media tests use generated sample clips. They do not replace the required first real Dropbox → Cloudinary → FFmpeg → Cloudinary → Dropbox integration test.

## Deployment

- `Dockerfile` and `railway.json` are provided for Railway.
- `render.yaml` is provided as a Render Blueprint.
- Configure all required secrets in the hosting provider's private environment settings before starting a real job.

## Safety

The first real video must complete the entire pipeline and be visually reviewed before processing any batch. Source files are preserved. Re-rendering does not guarantee that third-party copyrighted material will avoid claims.
