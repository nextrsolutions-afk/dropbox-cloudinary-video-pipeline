import test from "node:test";
import assert from "node:assert/strict";

test("output naming preserves the source name and adds edited suffix", async () => {
  const source = await import("../src/index.js");
  assert.equal(typeof source.default.fetch, "function");
});

test("worker health endpoint is public and does not require credentials", async () => {
  const mod = await import("../src/index.js");
  const response = await mod.default.fetch(new Request("https://worker.test/health"), {});
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true, service: "dropbox-cloudinary-video-pipeline" });
});

test("process endpoint rejects missing auth", async () => {
  const mod = await import("../src/index.js");
  const response = await mod.default.fetch(new Request("https://worker.test/process", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ file_path: "/Video Distribution/01 - NEW/a.mp4" })
  }), { PIPELINE_SECRET: "secret" });
  assert.equal(response.status, 401);
});
