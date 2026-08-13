import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { chmod, mkdir, readFile, rm, stat } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import * as tar from "tar";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(scriptDir, "..");
const vendorRoot = path.join(projectRoot, ".vendor", "wireproxy");
const version = process.env.WIREPROXY_VERSION || "v1.1.2";
const releaseBase = `https://github.com/windtf/wireproxy/releases/download/${version}`;

const targets = [
  { asset: "wireproxy_darwin_arm64.tar.gz", directory: "darwin-arm64", binary: "wireproxy" },
  { asset: "wireproxy_darwin_amd64.tar.gz", directory: "darwin-x64", binary: "wireproxy" },
  { asset: "wireproxy_windows_amd64.tar.gz", directory: "win32-x64", binary: "wireproxy.exe" }
];

const platformArgument = process.argv.find((argument) => argument.startsWith("--platform="));
const requestedPlatform = platformArgument?.slice("--platform=".length);
if (requestedPlatform && !["darwin", "win32"].includes(requestedPlatform)) {
  throw new Error(`Unsupported runtime platform: ${requestedPlatform}`);
}
const selectedTargets = requestedPlatform
  ? targets.filter((target) => target.directory.startsWith(`${requestedPlatform}-`))
  : targets;

async function download(url, destination) {
  const response = await fetch(url, { redirect: "follow" });
  if (!response.ok || !response.body) {
    throw new Error(`Download failed (${response.status}): ${url}`);
  }
  await pipeline(response.body, createWriteStream(destination));
}

async function sha256(file) {
  const hash = createHash("sha256");
  hash.update(await readFile(file));
  return hash.digest("hex");
}

async function findBinary(root, expectedName) {
  const candidates = [
    path.join(root, expectedName),
    path.join(root, "wireproxy", expectedName)
  ];
  for (const candidate of candidates) {
    try {
      if ((await stat(candidate)).isFile()) return candidate;
    } catch {}
  }
  throw new Error(`${expectedName} was not found after extracting the release archive.`);
}

await mkdir(vendorRoot, { recursive: true });
const checksumsPath = path.join(vendorRoot, "checksums.txt");
await download(`${releaseBase}/checksums.txt`, checksumsPath);
const checksumLines = (await readFile(checksumsPath, "utf8")).split(/\r?\n/);
const checksums = new Map(
  checksumLines
    .map((line) => line.trim().split(/\s+/))
    .filter((parts) => parts.length >= 2)
    .map(([hash, asset]) => [asset.replace(/^\*/, ""), hash])
);

for (const target of selectedTargets) {
  const expected = checksums.get(target.asset);
  if (!expected) throw new Error(`Published checksum is missing for ${target.asset}.`);

  const targetRoot = path.join(vendorRoot, target.directory);
  const archive = path.join(vendorRoot, target.asset);
  await rm(targetRoot, { recursive: true, force: true });
  await mkdir(targetRoot, { recursive: true });
  process.stdout.write(`Fetching ${target.asset}…\n`);
  await download(`${releaseBase}/${target.asset}`, archive);

  const actual = await sha256(archive);
  if (actual !== expected) {
    throw new Error(`Checksum mismatch for ${target.asset}.`);
  }

  const entries = [];
  await tar.t({ file: archive, onentry: (entry) => entries.push(entry.path) });
  if (entries.some((entry) => path.isAbsolute(entry) || entry.split(/[\\/]/).includes(".."))) {
    throw new Error(`Unsafe path found in ${target.asset}.`);
  }
  await tar.x({ file: archive, cwd: targetRoot, strict: true });
  const extracted = await findBinary(targetRoot, target.binary);
  const finalPath = path.join(targetRoot, target.binary);
  if (extracted !== finalPath) {
    const { copyFile } = await import("node:fs/promises");
    await copyFile(extracted, finalPath);
  }
  if (process.platform !== "win32") await chmod(finalPath, 0o755);
  await rm(archive, { force: true });
}

process.stdout.write(`Wireproxy ${version} runtimes are ready in ${vendorRoot}.\n`);
