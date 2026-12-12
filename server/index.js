import http from "node:http";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { createWriteStream } from "node:fs";
import { tmpdir } from "node:os";
import { join, basename } from "node:path";
import { pathToFileURL } from "node:url";
import { pipeline } from "node:stream/promises";
import { renderVideo } from "./ffmpeg.js";
import { randomUUID } from "node:crypto";
import { v2 as cloudinary } from "cloudinary";

const INPUT = process.env.DROPBOX_INPUT_FOLDER || "/Video Distribution/01 - NEW";
const OUTPUT = process.env.DROPBOX_OUTPUT_FOLDER || "/Video Distribution/Edited";
const MAX_BYTES = Number(process.env.MAX_VIDEO_BYTES || 524288000);
const CHUNK = 8 * 1024 * 1024;

function required(name) {
  const v = process.env[name];
  if (!v) throw new Error("Missing server setting: " + name);
  return v;
}
function send(res, status, data) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(data));
}
function safeName(name) {
  return basename(name).replace(/[^\p{L}\p{N}._-]+/gu, "_").replace(/\.mp4$/i, "") + "_edited.mp4";
}
async function dbxToken() {
  const body = new URLSearchParams({
    grant_type: "refresh_token",
    refresh_token: required("DROPBOX_REFRESH_TOKEN")
  });
  const auth = Buffer.from(
    required("DROPBOX_APP_KEY") + ":" + required("DROPBOX_APP_SECRET")
  ).toString("base64");
  const r = await fetch("https://api.dropbox.com/oauth2/token", {
    method: "POST",
    headers: {
      authorization: "Basic " + auth,
      "content-type": "application/x-www-form-urlencoded"
    },
    body
  });
  if (!r.ok) throw new Error("Dropbox sign-in refresh failed (" + r.status + ").");
  return (await r.json()).access_token;
}
async function dbxApi(token, endpoint, body) {
  const r = await fetch("https://api.dropboxapi.com/2/" + endpoint, {
    method: "POST",
    headers: { authorization: "Bearer " + token, "content-type": "application/json" },
    body: JSON.stringify(body)
  });
  if (!r.ok) throw new Error("Dropbox " + endpoint + " failed (" + r.status + "): " + (await r.text()).slice(0, 500));
  return r.json();
}
async function downloadSource(token, path, dest) {
  const meta = await dbxApi(token, "files/get_metadata", { path });
  if (meta[".tag"] !== "file" || !/\.mp4$/i.test(meta.name || path)) throw new Error("Source must be an MP4 file.");
  if (meta.size > MAX_BYTES) throw new Error("Video is larger than the configured size limit.");
  const link = await dbxApi(token, "files/get_temporary_link", { path });
  // Dropbox temporary links are one-use in this workflow: immediately GET once.
  const r = await fetch(link.link);
  if (!r.ok || !r.body) throw new Error("Could not download the Dropbox source video (" + r.status + ").");
  await pipeline(r.body, createWriteStream(dest));
  return meta;
}
async function downloadCloudinarySource(url, dest) {
  const r = await fetch(url, { redirect: "follow" });
  if (!r.ok || !r.body) throw new Error("Could not retrieve the Cloudinary source video (" + r.status + ").");
  await pipeline(r.body, createWriteStream(dest));
  const size = (await stat(dest)).size;
  if (!size) throw new Error("Cloudinary source download was empty.");
  if (size > MAX_BYTES) throw new Error("Cloudinary source exceeds the configured video size limit.");
}
async function uploadCloudinary(file, publicId) {
  cloudinary.config({
    cloud_name: required("CLOUDINARY_CLOUD_NAME"),
    api_key: required("CLOUDINARY_API_KEY"),
    api_secret: required("CLOUDINARY_API_SECRET"),
    secure: true
  });
  return cloudinary.uploader.upload_large(file, {
    resource_type: "video",
    folder: process.env.CLOUDINARY_FOLDER || "dropbox-video-pipeline",
    public_id: publicId,
    chunk_size: 8 * 1024 * 1024,
    overwrite: false
  });
}
async function dropboxUpload(token, path, file) {
  const size = (await stat(file)).size;
  const fd = await import("node:fs/promises");
  const handle = await fd.open(file, "r");
  let offset = 0;
  try {
    const first = Buffer.alloc(Math.min(CHUNK, size));
    const firstRead = await handle.read(first, 0, first.length, 0);
    const start = await fetch("https://content.dropboxapi.com/2/files/upload_session/start", {
      method: "POST",
      headers: { authorization: "Bearer " + token, "content-type": "application/octet-stream", "dropbox-api-arg": JSON.stringify({ close: false }) },
      body: first.subarray(0, firstRead.bytesRead)
    });
    if (!start.ok) throw new Error("Dropbox upload session start failed (" + start.status + ").");
    const session = (await start.json()).session_id;
    offset += firstRead.bytesRead;
    while (offset < size) {
      const len = Math.min(CHUNK, size - offset);
      const buf = Buffer.alloc(len);
      const got = await handle.read(buf, 0, len, offset);
      const last = offset + got.bytesRead === size;
      const url = last
        ? "https://content.dropboxapi.com/2/files/upload_session/finish"
        : "https://content.dropboxapi.com/2/files/upload_session/append_v2";
      const arg = last
        ? { cursor: { session_id: session, offset }, commit: { path, mode: "add", autorename: false, mute: true, strict_conflict: true } }
        : { cursor: { session_id: session, offset }, close: false };
      const r = await fetch(url, {
        method: "POST",
        headers: { authorization: "Bearer " + token, "content-type": "application/octet-stream", "dropbox-api-arg": JSON.stringify(arg) },
        body: buf.subarray(0, got.bytesRead)
      });
      if (!r.ok) throw new Error("Dropbox upload session failed (" + r.status + "): " + (await r.text()).slice(0, 400));
      offset += got.bytesRead;
      if (last) return r.json();
    }
    // Empty output should never occur, but finish the session defensively.
    const r = await fetch("https://content.dropboxapi.com/2/files/upload_session/finish", {
      method: "POST",
      headers: { authorization: "Bearer " + token, "content-type": "application/octet-stream", "dropbox-api-arg": JSON.stringify({ cursor: { session_id: session, offset }, commit: { path, mode: "add", autorename: false, mute: true, strict_conflict: true } }) },
      body: Buffer.alloc(0)
    });
    if (!r.ok) throw new Error("Dropbox upload finish failed (" + r.status + ").");
    return r.json();
  } finally {
    await handle.close();
  }
}
export async function processVideo(filePath, options = {}) {
  const inputRoot = INPUT.endsWith("/") ? INPUT.slice(0, -1) : INPUT;
  if (!filePath.startsWith(inputRoot + "/")) throw new Error("Only videos inside the approved New folder can be processed.");
  if (!filePath.toLowerCase().endsWith(".mp4")) throw new Error("Only MP4 videos are currently supported.");
  const work = await mkdtemp(join(tmpdir(), "video-pipeline-"));
  const dropboxSource = join(work, "dropbox-source.mp4");
  const cloudinarySource = join(work, "cloudinary-source.mp4");
  const edited = join(work, "edited.mp4");
  try {
    const token = await dbxToken();
    const start = options.start_seconds === undefined ? undefined : Number(options.start_seconds);
    const end = options.end_seconds === undefined ? undefined : Number(options.end_seconds);
    if ((start !== undefined && (!Number.isFinite(start) || start < 0)) ||
        (end !== undefined && (!Number.isFinite(end) || end <= 0)) ||
        (end !== undefined && end <= (start || 0))) {
      throw new Error("Trim values must be valid, and end_seconds must be greater than start_seconds.");
    }

    const meta = await downloadSource(token, filePath, dropboxSource);

    // Stage 1: Dropbox original -> Cloudinary original.
    const originalCloud = await uploadCloudinary(dropboxSource, "original-" + randomUUID());

    // Stage 2: Retrieve the Cloudinary-hosted original as FFmpeg's input.
    await downloadCloudinarySource(originalCloud.secure_url, cloudinarySource);

    // Stage 3: FFmpeg renders the edit locally on the backend.
    await renderVideo(cloudinarySource, edited, start, end);

    // Stage 4: Upload the rendered output to Cloudinary.
    const finalCloud = await uploadCloudinary(edited, "edited-" + randomUUID());

    // Stage 5: Save the final rendered bytes as a new Dropbox file.
    const out = OUTPUT.replace(/\/$/, "") + "/" + safeName(meta.name || filePath);
    const saved = await dropboxUpload(token, out, edited);
    return {
      status: "completed",
      source: meta.path_display || filePath,
      output: saved.path_display || out,
      cloudinary_original_url: originalCloud.secure_url,
      cloudinary_edited_url: finalCloud.secure_url,
      edit: "1080x1920 portrait composition with centered video and " +
        (process.env.BACKGROUND_PATH ? "configured background image" : "blurred source background") +
        (process.env.OVERLAY_PATH ? " plus configured PNG frame/overlay" : ""),
      original_preserved: true
    };
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}
const jobs = new Map();
let activeJobId = null;

function trimJobHistory() {
  if (jobs.size <= 50) return;
  for (const [id, job] of jobs) {
    if (jobs.size <= 50) break;
    if (job.status === "completed" || job.status === "failed") jobs.delete(id);
  }
}

function startJob(filePath, options) {
  const id = randomUUID();
  const job = { job_id: id, status: "queued", created_at: new Date().toISOString() };
  jobs.set(id, job);
  activeJobId = id;
  setImmediate(async () => {
    job.status = "processing";
    job.started_at = new Date().toISOString();
    try {
      job.result = await processVideo(filePath, options);
      job.status = "completed";
    } catch (error) {
      job.status = "failed";
      job.error = error instanceof Error ? error.message : String(error);
    } finally {
      job.finished_at = new Date().toISOString();
      if (activeJobId === id) activeJobId = null;
      trimJobHistory();
    }
  });
  return job;
}

const server = http.createServer(async (req, res) => {
  if (req.method === "GET" && req.url === "/health") {
    return send(res, 200, { ok: true, service: "dropbox-cloudinary-video-pipeline", busy: activeJobId !== null });
  }
  try {
    const secret = required("PIPELINE_SECRET");
    if (req.headers.authorization !== "Bearer " + secret) return send(res, 401, { error: "Unauthorized" });

    if (req.method === "GET" && req.url.startsWith("/jobs/")) {
      const id = req.url.slice("/jobs/".length);
      if (!/^[a-f0-9-]{36}$/i.test(id)) return send(res, 400, { error: "Invalid job ID." });
      const job = jobs.get(id);
      return job ? send(res, 200, job) : send(res, 404, { error: "Job not found or expired." });
    }

    if (req.method !== "POST" || req.url !== "/process") return send(res, 404, { error: "Not found" });
    if (activeJobId !== null) return send(res, 409, { error: "Another video is already being processed. Try again after it finishes." });

    let raw = "";
    for await (const chunk of req) {
      raw += chunk;
      if (raw.length > 16_384) throw new Error("Request body too large.");
    }
    const body = JSON.parse(raw || "{}");
    if (typeof body.file_path !== "string" || !body.file_path.startsWith("/")) {
      return send(res, 400, { error: "file_path must be an absolute Dropbox path." });
    }
    const inputRoot = INPUT.endsWith("/") ? INPUT.slice(0, -1) : INPUT;
    if (!body.file_path.startsWith(inputRoot + "/") || !body.file_path.toLowerCase().endsWith(".mp4")) {
      return send(res, 400, { error: "Only MP4 files inside the approved New folder can be processed." });
    }
    // Re-check after reading the request body; concurrent requests can both pass the initial check while their bodies are still arriving.
    if (activeJobId !== null) return send(res, 409, { error: "Another video is already being processed. Try again after it finishes." });
    const job = startJob(body.file_path, body);
    return send(res, 202, { job_id: job.job_id, status: job.status, poll_url: "/jobs/" + job.job_id });
  } catch (error) {
    return send(res, 500, { status: "failed", error: error instanceof Error ? error.message : String(error) });
  }
});
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PORT || 3000);
  server.listen(port, "0.0.0.0", () => process.stdout.write("Video pipeline listening on " + port + "\n"));
}
