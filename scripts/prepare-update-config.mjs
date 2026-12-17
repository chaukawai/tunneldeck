import { createPublicKey } from "node:crypto";
import drive from "../desktop/main/services/google-drive.js";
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
if (manifestUrl) drive.googleDriveDownloadUrl(manifestUrl);
const key = createPublicKey(await readFile(path.join(projectRoot, "updates", "release-public.pem")));
if (key.asymmetricKeyType !== "ed25519") throw new Error("The release public key must be Ed25519.");
const publicKey = key.export({ type: "spki", format: "pem" });

await mkdir(path.dirname(destination), { recursive: true });
await writeFile(destination, `${JSON.stringify({ manifestUrl, publicKey }, null, 2)}\n`, { mode: 0o600 });
process.stdout.write(manifestUrl
  ? "Google Drive update link configured.\n"
  : "Choose Check for updates to set a Google Drive link, or run ./tunnelctl set-update-url before building.\n");
