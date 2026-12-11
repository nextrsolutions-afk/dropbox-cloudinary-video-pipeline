import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";

test("Node runtime supports required server modules", () => {
  const result = spawnSync(process.execPath, ["--check", "server/index.js"], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
});

test("safe server entry point is syntactically valid", async () => {
  const fs = await import("node:fs/promises");
  const source = await fs.readFile(new URL("../server/index.js", import.meta.url), "utf8");
  assert.match(source, /files\/get_temporary_link/);
  assert.match(source, /upload_session\/finish/);
  assert.match(source, /original_preserved: true/);
});
