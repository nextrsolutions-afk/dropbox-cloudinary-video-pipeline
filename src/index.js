/**
 * Dropbox -> Cloudinary -> Dropbox video pipeline.
 *
 * Required Worker secrets:
 * DROPBOX_APP_KEY, DROPBOX_APP_SECRET, DROPBOX_REFRESH_TOKEN,
 * CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, CLOUDINARY_API_SECRET,
 * PIPELINE_SECRET.
 *
 * Optional vars: DROPBOX_INPUT_FOLDER, DROPBOX_OUTPUT_FOLDER,
 * CLOUDINARY_FOLDER, CLOUDINARY_EAGER_TRANSFORMATION, MAX_VIDEO_BYTES.
 *
 * POST /process with Authorization: Bearer <PIPELINE_SECRET>
 * Body: {"file_path":"/Video Distribution/01 - NEW/example.mp4"}
 *
 * Originals are never moved, renamed, or deleted. Output is uploaded as a
 * separate MP4. Do not expose this endpoint publicly without authentication.
 */

const JSON_HEADERS = { "content-type": "application/json; charset=utf-8" };
const DEFAULT_INPUT = "/Video Distribution/01 - NEW";
const DEFAULT_OUTPUT = "/Video Distribution/Edited";
const MAX_DEFAULT = 500 * 1024 * 1024;

function json(data, status = 200) {
  return new Response(JSON.stringify(data, null, 2), { status, headers: JSON_HEADERS });
}
function required(env, key) {
  const value = env[key];
  if (!value) throw new Error("Missing Worker secret/config: " + key);
  return value;
}
function safeFilename(name) {
  return name.replace(/[^\p{L}\p{N}._-]+/gu, "_").replace(/\.mp4$/i, "") + "_edited.mp4";
}
async function dropboxToken(env) {
  const form = new URLSearchParams({
    grant_type: "refresh_token",
    refresh_token: required(env, "DROPBOX_REFRESH_TOKEN"),
    client_id: required(env, "DROPBOX_APP_KEY"),
    client_secret: required(env, "DROPBOX_APP_SECRET")
  });
  const res = await fetch("https://api.dropbox.com/oauth2/token", {
    method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: form
  });
  if (!res.ok) throw new Error("Dropbox OAuth refresh failed: " + res.status + " " + await res.text());
  return (await res.json()).access_token;
}
async function dbx(env, token, endpoint, body) {
  const res = await fetch("https://api.dropboxapi.com/2/" + endpoint, {
    method: "POST",
    headers: { authorization: "Bearer " + token, "content-type": "application/json" },
    body: JSON.stringify(body)
  });
  if (!res.ok) throw new Error("Dropbox " + endpoint + " failed: " + res.status + " " + await res.text());
  return res.json();
}
async function getDropboxFile(env, token, path) {
  const meta = await dbx(env, token, "files/get_metadata", { path, include_media_info: true });
  if (meta[".tag"] !== "file") throw new Error("The selected Dropbox path is not a file.");
  if (!/\.mp4$/i.test(meta.name || path)) throw new Error("Only MP4 inputs are enabled in this first version.");
  const max = Number(env.MAX_VIDEO_BYTES || MAX_DEFAULT);
  if (meta.size > max) throw new Error("Video exceeds MAX_VIDEO_BYTES limit.");
  // Dropbox temporary links are single-use. Do not HEAD, preview, or preflight.
  const link = await dbx(env, token, "files/get_temporary_link", { path });
  const download = await fetch(link.link);
  if (!download.ok) throw new Error("Dropbox video download failed: " + download.status);
  return { meta, bytes: await download.arrayBuffer() };
}
function cloudinarySignature(params, secret) {
  const canonical = Object.keys(params).filter(k => params[k] !== undefined && params[k] !== null && params[k] !== "")
    .sort().map(k => k + "=" + params[k]).join("&") + secret;
  return crypto.subtle.digest("SHA-1", new TextEncoder().encode(canonical)).then(buf =>
    [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, "0")).join("")
  );
}
async function uploadCloudinary(env, bytes, filename, transformation) {
  const cloud = required(env, "CLOUDINARY_CLOUD_NAME");
  const apiKey = required(env, "CLOUDINARY_API_KEY");
  const apiSecret = required(env, "CLOUDINARY_API_SECRET");
  const timestamp = Math.floor(Date.now() / 1000).toString();
  const folder = env.CLOUDINARY_FOLDER || "dropbox-video-pipeline";
  // Cloudinary signs every upload parameter that affects the request.
  // Include eager in the canonical signature; appending it after signing causes
  // an invalid-signature response whenever a transformation is configured.
  const params = { folder, public_id: filename.replace(/\.mp4$/i, ""), timestamp };
  if (transformation) params.eager = transformation;
  const signature = await cloudinarySignature(params, apiSecret);
  const form = new FormData();
  form.append("file", new Blob([bytes], { type: "video/mp4" }), filename);
  for (const [k, v] of Object.entries(params)) form.append(k, v);
  form.append("api_key", apiKey);
  form.append("signature", signature);
  // eager is already included in params and therefore in the signature.
  const res = await fetch("https://api.cloudinary.com/v1_1/" + cloud + "/video/upload", { method: "POST", body: form });
  const data = await res.json();
  if (!res.ok) throw new Error("Cloudinary upload failed: " + res.status + " " + JSON.stringify(data));
  return data;
}
async function uploadDropbox(env, token, path, bytes) {
  const res = await fetch("https://content.dropboxapi.com/2/files/upload", {
    method: "POST",
    headers: {
      authorization: "Bearer " + token,
      "content-type": "application/octet-stream",
      "dropbox-api-arg": JSON.stringify({ path, mode: "add", autorename: false, mute: true, strict_conflict: true })
    },
    body: bytes
  });
  if (!res.ok) throw new Error("Dropbox output upload failed: " + res.status + " " + await res.text());
  return res.json();
}
async function processOne(env, filePath) {
  const inputFolder = env.DROPBOX_INPUT_FOLDER || DEFAULT_INPUT;
  const outputFolder = env.DROPBOX_OUTPUT_FOLDER || DEFAULT_OUTPUT;
  if (!filePath.startsWith(inputFolder.replace(/\/$/, "") + "/")) {
    throw new Error("file_path must be inside configured input folder: " + inputFolder);
  }
  const token = await dropboxToken(env);
  const { meta, bytes } = await getDropboxFile(env, token, filePath);
  const outputName = safeFilename(meta.name);
  const outputPath = outputFolder.replace(/\/$/, "") + "/" + outputName;
  const transformation = env.CLOUDINARY_EAGER_TRANSFORMATION;
  if (!transformation) throw new Error("CLOUDINARY_EAGER_TRANSFORMATION is not configured; refusing to label an unchanged original as edited.");
  const cloud = await uploadCloudinary(env, bytes, outputName, transformation);
  if (!cloud.secure_url || !cloud.public_id) throw new Error("Cloudinary did not return a delivery URL/public_id.");
  const eager = Array.isArray(cloud.eager) ? cloud.eager.find(item => item.secure_url) : null;
  if (!eager) throw new Error("Cloudinary did not return a transformed eager asset. Check the transformation and eager processing settings.");
  // Download the actual derived MP4 bytes from the transformed eager URL, not the original secure_url.
  const deliveryUrl = eager.secure_url;
  const derived = await fetch(deliveryUrl);
  if (!derived.ok) throw new Error("Cloudinary delivery download failed: " + derived.status);
  const finalBytes = await derived.arrayBuffer();
  const saved = await uploadDropbox(env, token, outputPath, finalBytes);
  return {
    status: "completed",
    source: meta.path_display || meta.path_lower || filePath,
    output: saved.path_display || saved.path_lower || outputPath,
    cloudinary_public_id: cloud.public_id,
    cloudinary_url: deliveryUrl,
    original_preserved: true,
    note: "Downloaded the Cloudinary eager transformed MP4 and saved it as a separate Dropbox file. Review the edit before batch processing."
  };
}
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname === "/health") return json({ ok: true, service: "dropbox-cloudinary-video-pipeline" });
    if (request.method !== "POST" || url.pathname !== "/process") return json({ error: "Not found" }, 404);
    const expected = required(env, "PIPELINE_SECRET");
    if (request.headers.get("authorization") !== "Bearer " + expected) return json({ error: "Unauthorized" }, 401);
    try {
      const body = await request.json();
      if (!body || typeof body.file_path !== "string" || !body.file_path.startsWith("/")) {
        return json({ error: "Body must include an absolute Dropbox file_path." }, 400);
      }
      return json(await processOne(env, body.file_path));
    } catch (error) {
      return json({ status: "failed", error: error instanceof Error ? error.message : String(error) }, 500);
    }
  }
};
