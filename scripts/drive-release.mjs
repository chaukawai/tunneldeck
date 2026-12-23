import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign } from "node:crypto";
import { constants, createReadStream } from "node:fs";
import { copyFile, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { parseArgs, parseEnv } from "node:util";
import drive from "../desktop/main/services/google-drive.js";
import { releaseForPlatform } from "../desktop/main/services/update-installer.js";
import { findDriveInstallers, folderUrl } from "./drive-folder.mjs";
import { verifyDriveInstaller } from "./verify-drive-installer.mjs";

const project = path.resolve(import.meta.dirname, "..");
const commands = {
  init: ["key-dir"],
  starter: ["output", "version", "key-dir"],
  stage: ["installers", "output", "version"],
  "set-folder": ["folder-url"],
  manifest: ["output", "version", "folder-url", "mac-url", "windows-url", "notes", "key-dir"]
};
const envPath = path.join(project, ".env.local");
const folderKey = "TUNNELDECK_RELEASE_FOLDER_URL";

async function localSettings() {
  try {
    await regularFile(envPath);
    return await readFile(envPath, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return "";
    throw error;
  }
}

async function setFolder(input) {
  const url = folderUrl(input);
  const existing = (await localSettings()).split(/\r?\n/)
    .filter(line => !line.startsWith(folderKey + "=")).join("\n").trimEnd();
  await writeFile(envPath, `${existing ? existing + "\n" : ""}${folderKey}=${url}\n`, { mode: 0o600 });
  console.log("Saved the publisher's Google Drive folder in .env.local.");
}

async function directory(dir, create = false) {
  if (create) await mkdir(dir, { recursive: true, mode: 0o700 });
  if (!(await lstat(dir)).isDirectory()) throw new Error(`Expected a directory without symlinks at ${dir}.`);
  return realpath(dir);
}

async function regularFile(file) {
  const info = await lstat(file);
  if (!info.isFile() || info.nlink !== 1 || !info.size) {
    throw new Error(`Expected a non-empty file without links at ${file}.`);
  }
  return info;
}

async function signingDirectory(dir, create) {
  const keys = await directory(dir, create);
  if (keys === project || keys.startsWith(project + path.sep)) {
    throw new Error("Keep the signing keys outside the repository.");
  }
  if (process.platform !== "win32" && ((await lstat(keys)).mode & 0o077)) {
    throw new Error("Only the owner should have access to the signing directory. Set mode 700.");
  }
  return keys;
}

async function init(dir) {
  const keys = await signingDirectory(dir, true);
  if ((await readdir(keys)).length) throw new Error("Use an empty directory. Existing signing keys will not be replaced.");
  const pair = generateKeyPairSync("ed25519", {
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
    publicKeyEncoding: { type: "spki", format: "pem" }
  });
  const options = { flag: "wx", mode: 0o600 };
  await writeFile(path.join(keys, "private.pem"), pair.privateKey, options);
  await writeFile(path.join(keys, "public.pem"), pair.publicKey, options);
  console.log(`Created release signing keys in ${keys}. Keep private.pem offline and outside Google Drive.`);
}

async function stage(source, releases, version, names) {
  const installers = await directory(source);
  const destination = path.join(releases, version);
  if ((await readdir(releases)).includes(version)) throw new Error(`Release ${version} already exists. Use a new version.`);
  const staging = await mkdtemp(path.join(releases, ".stage-"));
  try {
    for (const name of Object.values(names)) {
      const file = path.join(installers, name);
      await regularFile(file);
      await copyFile(file, path.join(staging, name), constants.COPYFILE_EXCL);
    }
    await rename(staging, destination);
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
  console.log(`Upload the two installers in ${destination} first. Then run manifest.`);
}

async function entry(folder, version, name, url) {
  const file = path.join(folder, name);
  const { size } = await regularFile(file);
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return { file: `releases/${version}/${name}`, size, sha256: hash.digest("hex"), url };
}

async function signingKey(keys) {
  const privateFile = path.join(keys, "private.pem");
  const publicFile = path.join(keys, "public.pem");
  const info = await regularFile(privateFile);
  if (process.platform !== "win32" && (info.mode & 0o077)) throw new Error("Protect private.pem with mode 600.");
  await regularFile(publicFile);
  const key = createPrivateKey(await readFile(privateFile));
  if (key.asymmetricKeyType !== "ed25519") throw new Error("An Ed25519 signing key is required.");
  const expected = createPublicKey(key).export({ format: "pem", type: "spki" });
  if (expected.trim() !== (await readFile(publicFile, "utf8")).replaceAll("\r", "").trim()) {
    throw new Error("The signing key does not match public.pem.");
  }
  return key;
}

function signedJson(data, key) {
  const signature = sign(null, Buffer.from(JSON.stringify(data)), key).toString("base64");
  return JSON.stringify({ ...data, signature }, null, 2) + "\n";
}

async function manifest(options, key, output, releases, version, names) {
  const folder = await directory(path.join(releases, version));
  const manual = Boolean(options["mac-url"] || options["windows-url"]);
  let macUrl = options["mac-url"];
  let windowsUrl = options["windows-url"];
  if (manual) {
    if (!macUrl || !windowsUrl || options["folder-url"]) {
      throw new Error("Provide both --mac-url and --windows-url, or just --folder-url.");
    }
  } else {
    const source = options["folder-url"] || process.env[folderKey] || parseEnv(await localSettings())[folderKey];
    if (!source) throw new Error("Set a release folder with set-folder --folder-url URL or provide --mac-url and --windows-url.");
    console.log(`Looking for TunnelDeck ${version} in the public Drive folder…`);
    ({ mac: macUrl, windows: windowsUrl } = await findDriveInstallers(source, version, names));
  }
  const driveId = (url) => new URL(drive.googleDriveDownloadUrl(url)).searchParams.get("id");
  if (driveId(macUrl) === driveId(windowsUrl)) throw new Error("Use different Google Drive files for macOS and Windows.");
  const releaseNotes = options.notes?.trim() || "";
  if (releaseNotes.length > 300) throw new Error("Keep release notes to 300 characters.");
  const data = {
    version,
    releaseNotes,
    mac: await entry(folder, version, names.mac, macUrl),
    windows: await entry(folder, version, names.windows, windowsUrl)
  };
  for (const platform of ["darwin", "win32"]) releaseForPlatform(data, platform);
  if (!manual) {
    console.log("Checking both public downloads against the staged installers…");
    await Promise.all([verifyDriveInstaller(data.mac), verifyDriveInstaller(data.windows)]);
  }
  const destination = path.join(output, "latest.json");
  if ((await readdir(output)).includes("latest.json")) await regularFile(destination);
  const staging = await mkdtemp(path.join(output, ".manifest-"));
  try {
    const file = path.join(staging, "latest.json");
    await writeFile(file, signedJson(data, key));
    await rename(file, destination);
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
  console.log(`Upload ${destination} last as a new version of the same Drive file.`);
}

export async function publisherKey(output, customDir) {
  const keyDir = path.resolve(customDir || path.join(homedir(), ".tunneldeck", "release-signing"));
  const keys = await signingDirectory(keyDir, false);
  if (keys.startsWith(output + path.sep)) throw new Error("Keep signing keys outside the release output.");
  const key = await signingKey(keys);
  if (!customDir) {
    const pinned = createPublicKey(await readFile(path.join(project, "updates", "release-public.pem")));
    if (!pinned.equals(createPublicKey(key))) throw new Error("This signing key does not match the app's release public key.");
  }
  return key;
}

async function main() {
  const command = process.argv[2];
  if (!Object.hasOwn(commands, command)) throw new Error("Use node scripts/drive-release.mjs init, starter, stage, set-folder or manifest.");
  const { values } = parseArgs({
    args: process.argv.slice(3),
    options: Object.fromEntries(commands[command].map(name => [name, { type: "string" }]))
  });
  if (command === "set-folder") return setFolder(values["folder-url"]);
  const keyDir = path.resolve(values["key-dir"] || path.join(homedir(), ".tunneldeck", "release-signing"));
  if (command === "init") return init(keyDir);
  const { version = JSON.parse(await readFile(path.join(project, "package.json"), "utf8")).version } = values;
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error("Use a numeric X.Y.Z version.");
  const names = { mac: `TunnelDeck-${version}-universal.dmg`, windows: `TunnelDeck Setup ${version}.exe` };
  if (command === "manifest") values.output ??= path.join(project, "dist", "drive", "TunnelDeck");
  if (!values.output) throw new Error("Provide --output DIR.");
  if (command === "stage" && !values.installers) throw new Error("Provide --installers DIR.");
  const output = await directory(path.resolve(values.output), command !== "manifest");
  if ((await readdir(output)).some(name => !["releases", "latest.json", ".DS_Store"].includes(name))) {
    throw new Error("Choose a dedicated release output directory without unrelated files.");
  }
  const releases = await directory(path.join(output, "releases"), command !== "manifest");
  if (command === "stage") return stage(path.resolve(values.installers), releases, version, names);
  const key = await publisherKey(output, values["key-dir"]);
  if (command === "starter") {
    const destination = path.join(output, "latest.json");
    await writeFile(destination, signedJson({ version, releaseNotes: "Initial release" }, key), { flag: "wx" });
    console.log(`Upload ${destination} once to get your permanent Google Drive file link.`);
    return;
  }
  await manifest(values, key, output, releases, version, names);
}

if (import.meta.main) main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
