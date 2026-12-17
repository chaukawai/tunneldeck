const { execFile } = require("node:child_process");
const { createHash, randomUUID } = require("node:crypto");
const { createWriteStream } = require("node:fs");
const fs = require("node:fs/promises");
const path = require("node:path");
const { Transform } = require("node:stream");
const { pipeline } = require("node:stream/promises");
const { promisify } = require("node:util");
const { fetchDriveFile } = require("./google-drive");

const MAX_BYTES = 512 * 1024 * 1024;
const DOWNLOAD_TIMEOUT = 15 * 60 * 1000;
const INTEGRITY_ERROR = "The installer does not match the signed release. Check for updates and retry.";

function releaseForPlatform(manifest, platform) {
  const { version } = manifest;
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error("Expected a signed X.Y.Z release.");
  const mac = platform === "darwin";
  if (!mac && platform !== "win32") throw new Error("This platform has no TunnelDeck installer.");
  const entry = mac ? manifest.mac : manifest.windows;
  const name = mac ? `TunnelDeck-${version}-universal.dmg` : `TunnelDeck Setup ${version}.exe`;
  if (entry?.file !== `releases/${version}/${name}` ||
      !Number.isSafeInteger(entry.size) || entry.size < 1 || entry.size > MAX_BYTES ||
      typeof entry.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(entry.sha256)) {
    throw new Error("The signed release has invalid installer details. Contact the publisher.");
  }
  return { name, size: entry.size, sha256: entry.sha256, url: entry.url };
}

// Preserve the operating system's normal checks when a user opens a web download.
async function markDownload(file, platform) {
  if (platform === "win32") {
    await fs.writeFile(`${file}:Zone.Identifier`, "[ZoneTransfer]\r\nZoneId=3\r\n");
  } else {
    const stamp = Math.floor(Date.now() / 1000).toString(16);
    await promisify(execFile)("/usr/bin/xattr", [
      "-w", "com.apple.quarantine", `0081;${stamp};TunnelDeck;${randomUUID()}`, file
    ]);
  }
}

class UpdateInstaller {
  constructor({ userDataPath, platform, fetchImpl, markDownloadImpl = markDownload }) {
    this.directory = path.join(userDataPath, "runtime", "updates");
    this.platform = platform;
    this.fetchImpl = fetchImpl;
    this.markDownload = markDownloadImpl;
  }

  async download(release, onProgress) {
    const signal = AbortSignal.timeout(DOWNLOAD_TIMEOUT);
    const destination = path.join(this.directory, release.name);
    const temporary = path.join(this.directory, `.${randomUUID()}.part`);
    const hash = createHash("sha256");
    let bytes = 0;
    const measure = new Transform({
      transform(chunk, encoding, callback) {
        bytes += chunk.length;
        if (bytes > release.size) return callback(new Error(INTEGRITY_ERROR));
        hash.update(chunk);
        onProgress(Math.min(99, Math.floor(bytes * 100 / release.size)));
        callback(null, chunk);
      }
    });
    try {
      await fs.mkdir(this.directory, { recursive: true, mode: 0o700 });
      const response = await fetchDriveFile(release.url, { fetchImpl: this.fetchImpl, installer: true, signal });
      const length = Number(response.headers.get("content-length") || 0);
      if (!response.body || (length && length !== release.size)) {
        await response.body?.cancel?.();
        throw new Error(INTEGRITY_ERROR);
      }
      await pipeline(response.body, measure, createWriteStream(temporary, { flags: "wx", mode: 0o600 }), { signal });
      if (bytes !== release.size || hash.digest("hex") !== release.sha256) throw new Error(INTEGRITY_ERROR);
      await this.markDownload(temporary, this.platform);
      await fs.rename(temporary, destination);
      await this.prune(release.name).catch(() => {});
      return destination;
    } catch (error) {
      await fs.rm(temporary, { force: true }).catch(() => {});
      if (error.message === INTEGRITY_ERROR) throw error;
      const message = signal.aborted
        ? "The download timed out. Retry or open Google Drive."
        : "Download failed. Check Drive access and free space, then retry or open Google Drive.";
      throw Object.assign(new Error(message), { browserFallback: true });
    }
  }

  async prune(keep) {
    const installer = /^(?:TunnelDeck-\d+\.\d+\.\d+-universal\.dmg|TunnelDeck Setup \d+\.\d+\.\d+\.exe)$/;
    const partial = /^\.[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}\.part$/;
    for (const item of await fs.readdir(this.directory, { withFileTypes: true })) {
      if (item.isFile() && item.name !== keep && (installer.test(item.name) || partial.test(item.name))) {
        await fs.unlink(path.join(this.directory, item.name)).catch(() => {});
      }
    }
  }

  async verify(file, release) {
    if (!(await fs.lstat(file)).isFile()) throw new Error(INTEGRITY_ERROR);
    const handle = await fs.open(file, "r");
    try {
      const info = await handle.stat();
      if (!info.isFile() || info.size !== release.size) throw new Error(INTEGRITY_ERROR);
      const hash = createHash("sha256");
      for await (const chunk of handle.createReadStream({ autoClose: false })) hash.update(chunk);
      const current = await fs.lstat(file);
      if (!current.isFile() || current.dev !== info.dev || current.ino !== info.ino ||
          current.ctimeMs !== info.ctimeMs || current.size !== info.size ||
          hash.digest("hex") !== release.sha256) throw new Error(INTEGRITY_ERROR);
    } finally {
      await handle.close();
    }
  }
}

module.exports = { releaseForPlatform, UpdateInstaller };
