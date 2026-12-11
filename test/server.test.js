import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:net";

async function freePort() {
  const server = createServer();
  await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  return port;
}

test("API authenticates requests and exposes background job status without blocking the request", async () => {
  const port = await freePort();
  const child = spawn(process.execPath, ["server/index.js"], {
    cwd: process.cwd(),
    env: { ...process.env, PORT: String(port), PIPELINE_SECRET: "test-pipeline-secret" },
    stdio: ["ignore", "pipe", "pipe"]
  });
  let stderr = "";
  child.stderr.on("data", chunk => { stderr += chunk.toString(); });

  try {
    let ready = false;
    for (let i = 0; i < 50 && !ready; i++) {
      if (child.exitCode !== null) throw new Error("Server exited early: " + stderr);
      try {
        const health = await fetch("http://127.0.0.1:" + port + "/health");
        ready = health.ok;
      } catch {
        await new Promise(resolve => setTimeout(resolve, 100));
      }
    }
    assert.ok(ready, "server should start; stderr: " + stderr);

    const unauthorized = await fetch("http://127.0.0.1:" + port + "/process", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ file_path: "/Video Distribution/01 - NEW/test.mp4" })
    });
    assert.equal(unauthorized.status, 401);

    const invalidPath = await fetch("http://127.0.0.1:" + port + "/process", {
      method: "POST", headers: { authorization: "Bearer test-pipeline-secret", "content-type": "application/json" },
      body: JSON.stringify({ file_path: "/Video Distribution/Edited/test.mp4" })
    });
    assert.equal(invalidPath.status, 400);

    const accepted = await fetch("http://127.0.0.1:" + port + "/process", {
      method: "POST", headers: { authorization: "Bearer test-pipeline-secret", "content-type": "application/json" },
      body: JSON.stringify({ file_path: "/Video Distribution/01 - NEW/test.mp4" })
    });
    assert.equal(accepted.status, 202);
    const acceptedBody = await accepted.json();
    assert.equal(acceptedBody.status, "queued");
    assert.match(acceptedBody.job_id, /^[a-f0-9-]{36}$/i);

    let job;
    for (let i = 0; i < 50; i++) {
      const status = await fetch("http://127.0.0.1:" + port + acceptedBody.poll_url, {
        headers: { authorization: "Bearer test-pipeline-secret" }
      });
      assert.equal(status.status, 200);
      job = await status.json();
      if (job.status === "failed" || job.status === "completed") break;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.equal(job.status, "failed");
    assert.match(job.error, /Missing server setting: DROPBOX_REFRESH_TOKEN/);
  } finally {
    child.kill("SIGTERM");
  }
});
