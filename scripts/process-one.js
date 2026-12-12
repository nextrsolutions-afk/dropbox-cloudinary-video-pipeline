import { processVideo } from "../server/index.js";

const filePath = process.argv[2];
if (!filePath || !filePath.startsWith("/")) {
  throw new Error("Pass the full absolute Dropbox MP4 path as the first argument.");
}
const inputRoot = (process.env.DROPBOX_INPUT_FOLDER || "/Video Distribution/01 - NEW").replace(/\/$/, "");
if (!filePath.startsWith(inputRoot + "/") || !filePath.toLowerCase().endsWith(".mp4")) {
  throw new Error("Only MP4 files inside " + inputRoot + " can be processed.");
}

const result = await processVideo(filePath);
process.stdout.write(JSON.stringify(result, null, 2) + "\n");
