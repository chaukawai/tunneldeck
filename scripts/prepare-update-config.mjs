import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const localEnvPath = path.join(projectRoot, ".env.local");
const destination = path.join(projectRoot, ".build", "desktop", "update-config.json");

async function localManifestUrl() {
  try {
    const contents = await readFile(localEnvPath, "utf8");
    const line = contents.split(/\r?\n/).find((candidate) => candidate.startsWith("TUNNELDECK_UPDATE_MANIFEST_URL="));
    if (!line) return "";
    return line.slice(line.indexOf("=") + 1).trim().replace(/^(['"])(.*)\1$/, "$2");
  } catch {
    return "";
  }
}

const manifestUrl = (process.env.TUNNELDECK_UPDATE_MANIFEST_URL || await localManifestUrl()).trim();
if (manifestUrl) {
  const parsed = new URL(manifestUrl);
  if (parsed.protocol !== "https:") throw new Error("TUNNELDECK_UPDATE_MANIFEST_URL must use HTTPS.");
  if (parsed.hostname !== "drive.google.com") throw new Error("TUNNELDECK_UPDATE_MANIFEST_URL must be a Google Drive share link.");
}

await mkdir(path.dirname(destination), { recursive: true });
await writeFile(destination, `${JSON.stringify({ manifestUrl }, null, 2)}\n`, { mode: 0o600 });
process.stdout.write(manifestUrl
  ? `Update manifest configured: ${manifestUrl}\n`
  : "Update manifest is not configured. Run ./tunnelctl set-update-url <Google Drive URL>.\n");
