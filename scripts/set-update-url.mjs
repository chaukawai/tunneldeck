import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const destination = path.join(projectRoot, ".env.local");
const value = (process.argv[2] || "").trim();

if (!value) {
  throw new Error("Usage: ./tunnelctl set-update-url \"https://drive.google.com/file/d/FILE_ID/view\"");
}
const parsed = new URL(value);
if (parsed.protocol !== "https:") throw new Error("The update manifest URL must use HTTPS.");
if (parsed.hostname !== "drive.google.com") throw new Error("The update manifest URL must be a Google Drive share link.");

let lines = [];
try {
  lines = (await readFile(destination, "utf8")).split(/\r?\n/).filter(Boolean);
} catch {}
const key = "TUNNELDECK_UPDATE_MANIFEST_URL";
lines = lines.filter((line) => !line.startsWith(`${key}=`));
lines.push(`${key}=${value}`);
await writeFile(destination, `${lines.join("\n")}\n`, { mode: 0o600 });
process.stdout.write("✅ Google Drive update manifest URL saved in .env.local.\n");
