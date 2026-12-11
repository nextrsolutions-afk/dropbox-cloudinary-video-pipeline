import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { renderVideo } from "../server/ffmpeg.js";

test("FFmpeg renders a real 3-second test clip to portrait MP4 and stops at source end", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pipeline-ffmpeg-test-"));
  const input = join(dir, "input.mp4");
  const output = join(dir, "output.mp4");
  try {
    const generated = spawnSync("ffmpeg", [
      "-hide_banner", "-loglevel", "error",
      "-f", "lavfi", "-i", "testsrc=size=320x240:rate=24:duration=3",
      "-f", "lavfi", "-i", "sine=frequency=1000:duration=3",
      "-shortest", "-c:v", "libx264", "-pix_fmt", "yuv420p",
      "-c:a", "aac", input
    ], { encoding: "utf8" });
    assert.equal(generated.status, 0, generated.stderr || "Could not generate test source video.");

    await renderVideo(input, output);

    const probe = spawnSync("ffprobe", [
      "-v", "error", "-show_entries", "stream=codec_type,width,height",
      "-show_entries", "format=duration", "-of", "json", output
    ], { encoding: "utf8" });
    assert.equal(probe.status, 0, probe.stderr);
    const result = JSON.parse(probe.stdout);
    const video = result.streams.find(stream => stream.codec_type === "video");
    const audio = result.streams.find(stream => stream.codec_type === "audio");
    assert.equal(video.width, 1080);
    assert.equal(video.height, 1920);
    assert.ok(audio, "source audio should be retained");
    const duration = Number(result.format.duration);
    assert.ok(duration >= 2.8 && duration <= 3.3, "output duration should stay close to 3 seconds, got " + duration);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("custom background and PNG overlay stop at source end even without audio", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pipeline-ffmpeg-overlay-test-"));
  const input = join(dir, "silent.mp4");
  const background = join(dir, "background.png");
  const overlay = join(dir, "overlay.png");
  const output = join(dir, "output.mp4");
  try {
    const make = spawnSync("ffmpeg", [
      "-hide_banner", "-loglevel", "error",
      "-f", "lavfi", "-i", "testsrc=size=320x240:rate=24:duration=2",
      "-c:v", "libx264", "-pix_fmt", "yuv420p", input
    ], { encoding: "utf8" });
    assert.equal(make.status, 0, make.stderr);

    const makeBackground = spawnSync("ffmpeg", [
      "-hide_banner", "-loglevel", "error", "-f", "lavfi",
      "-i", "color=c=navy:s=1080x1920", "-frames:v", "1", background
    ], { encoding: "utf8" });
    assert.equal(makeBackground.status, 0, makeBackground.stderr);

    const makeOverlay = spawnSync("ffmpeg", [
      "-hide_banner", "-loglevel", "error", "-f", "lavfi",
      "-i", "color=c=red@0.25:s=1080x1920,format=rgba", "-frames:v", "1", overlay
    ], { encoding: "utf8" });
    assert.equal(makeOverlay.status, 0, makeOverlay.stderr);

    await renderVideo(input, output, undefined, undefined, {
      BACKGROUND_PATH: background,
      OVERLAY_PATH: overlay
    });

    const probe = spawnSync("ffprobe", [
      "-v", "error", "-show_entries", "stream=codec_type,width,height",
      "-show_entries", "format=duration", "-of", "json", output
    ], { encoding: "utf8" });
    assert.equal(probe.status, 0, probe.stderr);
    const result = JSON.parse(probe.stdout);
    const video = result.streams.find(stream => stream.codec_type === "video");
    assert.equal(video.width, 1080);
    assert.equal(video.height, 1920);
    assert.ok(!result.streams.some(stream => stream.codec_type === "audio"));
    const duration = Number(result.format.duration);
    assert.ok(duration >= 1.8 && duration <= 2.3, "overlay output should stay close to 2 seconds, got " + duration);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
