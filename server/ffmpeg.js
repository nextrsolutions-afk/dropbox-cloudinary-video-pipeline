import { spawn } from "node:child_process";

export function renderVideo(input, output, start, end, env = process.env) {
  return new Promise((resolve, reject) => {
    const args = [];
    if (start !== undefined) args.push("-ss", String(start));
    args.push("-i", input);
    if (end !== undefined) {
      const duration = end - (start || 0);
      if (duration <= 0) return reject(new Error("end_seconds must be greater than start_seconds."));
      args.push("-t", String(duration));
    }
    const background = env.BACKGROUND_PATH;
    const overlay = env.OVERLAY_PATH;
    if (background) args.push("-loop", "1", "-i", background);
    if (overlay) args.push("-loop", "1", "-i", overlay);
    const backgroundGraph = background
      ? "[1:v]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920[bg]"
      : "[0:v]split=2[bg0][fg0];[bg0]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,boxblur=24:8[bg]";
    const foregroundGraph = background
      ? "[0:v]scale=1080:1920:force_original_aspect_ratio=decrease[fg]"
      : "[fg0]scale=1080:1920:force_original_aspect_ratio=decrease[fg]";
    let graph = backgroundGraph + ";" + foregroundGraph + ";[bg][fg]overlay=(W-w)/2:(H-h)/2:shortest=1[base]";
    if (overlay) {
      const overlayIndex = background ? 2 : 1;
      graph += ";[" + overlayIndex + ":v]scale=1080:1920[ov];[base][ov]overlay=0:0:shortest=1,format=yuv420p[v]";
    } else {
      graph += ";[base]format=yuv420p[v]";
    }
    args.push("-filter_complex", graph, "-map", "[v]", "-map", "0:a?",
      "-c:v", "libx264", "-preset", "veryfast", "-crf", "21",
      "-c:a", "aac", "-b:a", "160k", "-movflags", "+faststart",
      // Looping still-image backgrounds/overlays must never extend the output
      // beyond the finite source video.
      "-shortest", "-y", output);
    const child = spawn("ffmpeg", args, { stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    child.stderr.on("data", chunk => {
      stderr += chunk.toString();
      if (stderr.length > 4000) stderr = stderr.slice(-4000);
    });
    child.on("error", reject);
    child.on("close", code => code === 0
      ? resolve()
      : reject(new Error("FFmpeg edit failed: " + stderr.slice(-1200))));
  });
}
