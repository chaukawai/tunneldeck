const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { spawnSync } = require("node:child_process");
const { Readable, Transform } = require("node:stream");
const { pipeline } = require("node:stream/promises");
const { URL } = require("node:url");

const MAX_INSTALLER_BYTES = 1024 * 1024 * 1024;
const DOWNLOAD_TIMEOUT_MS = 15 * 60 * 1000;

function parseAllowedUrl(value, allowedHosts) {
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error("The installer download URL is invalid.");
  }
  if (parsed.protocol !== "https:" || !allowedHosts.includes(parsed.hostname)) {
    throw new Error("The installer download left its verified HTTPS source.");
  }
  return parsed;
}

function safeFileName(value) {
  if (typeof value !== "string" || !/^[0-9A-Za-z][0-9A-Za-z._ -]{0,127}$/.test(value)) {
    throw new Error("The installer filename is invalid.");
  }
  if (value === "." || value === ".." || path.basename(value) !== value) {
    throw new Error("The installer filename is invalid.");
  }
  return value;
}

function verifyMacDiskImage(filePath, spawnSyncImpl = spawnSync) {
  const result = spawnSyncImpl("/usr/sbin/spctl", [
    "--assess",
    "--type",
    "open",
    "--context",
    "context:primary-signature",
    "--verbose=2",
    filePath
  ], {
    encoding: "utf8",
    timeout: 60_000,
    windowsHide: true
  });
  if (result.error || result.status !== 0) {
    throw new Error("macOS could not verify the downloaded installer. It was not opened.");
  }
}

function verifyInstaller(filePath, platform) {
  if (platform === "darwin") {
    verifyMacDiskImage(filePath);
    return;
  }
  throw new Error("Routed installer verification is not available on this platform.");
}

function responseStream(body) {
  if (!body) throw new Error("The installer download returned no data.");
  return typeof body.getReader === "function" ? Readable.fromWeb(body) : Readable.from(body);
}

class RoutedInstallerService {
  constructor({
    downloadDirectory,
    platform = process.platform,
    fetchImpl,
    verifyImpl = verifyInstaller,
    maxBytes = MAX_INSTALLER_BYTES,
    timeoutMs = DOWNLOAD_TIMEOUT_MS
  }) {
    if (typeof fetchImpl !== "function") throw new Error("A routed installer fetch implementation is required.");
    this.downloadDirectory = downloadDirectory;
    this.platform = platform;
    this.fetchImpl = fetchImpl;
    this.verifyImpl = verifyImpl;
    this.maxBytes = maxBytes;
    this.timeoutMs = timeoutMs;
  }

  async download(installer) {
    if (!installer || installer.platform !== this.platform) {
      throw new Error("No routed installer is available for this application on this platform.");
    }
    const allowedHosts = Array.isArray(installer.allowedHosts) ? installer.allowedHosts : [];
    if (!allowedHosts.length) throw new Error("The installer has no verified download source.");
    const requestedUrl = parseAllowedUrl(installer.url, allowedHosts);
    const fileName = safeFileName(installer.fileName);
    const acceptedContentTypes = Array.isArray(installer.contentTypes) ? installer.contentTypes : [];
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.timeoutMs);
    fs.mkdirSync(this.downloadDirectory, { recursive: true, mode: 0o700 });
    const destinationPath = path.join(this.downloadDirectory, fileName);
    // Windows' signature provider uses the MSI/EXE extension to select its verifier.
    const verificationExtension = this.platform === "win32" ? path.extname(fileName) : "";
    const temporaryPath = path.join(this.downloadDirectory, `.${fileName}.${randomUUID()}.part${verificationExtension}`);

    try {
      const response = await this.fetchImpl(requestedUrl.toString(), {
        redirect: "follow",
        cache: "no-store",
        signal: controller.signal,
        headers: { Accept: acceptedContentTypes.join(", ") || "application/octet-stream" }
      });
      if (!response.ok) throw new Error(`Installer download failed (${response.status}).`);
      parseAllowedUrl(response.url || requestedUrl.toString(), allowedHosts);

      const contentType = String(response.headers?.get?.("content-type") || "")
        .split(";", 1)[0]
        .trim()
        .toLowerCase();
      if (acceptedContentTypes.length && !acceptedContentTypes.includes(contentType)) {
        throw new Error("The installer source returned an unexpected file type.");
      }
      const declaredSize = Number(response.headers?.get?.("content-length") || 0);
      if (declaredSize > this.maxBytes) throw new Error("The installer is unexpectedly large.");

      let receivedBytes = 0;
      const sizeLimit = new Transform({
        transform: (chunk, _encoding, callback) => {
          receivedBytes += chunk.length;
          callback(receivedBytes > this.maxBytes ? new Error("The installer is unexpectedly large.") : null, chunk);
        }
      });
      await pipeline(
        responseStream(response.body),
        sizeLimit,
        fs.createWriteStream(temporaryPath, { flags: "wx", mode: 0o600 })
      );
      if (receivedBytes === 0) throw new Error("The installer download returned no data.");
      await this.verifyImpl(temporaryPath, this.platform);
      fs.rmSync(destinationPath, { force: true });
      fs.renameSync(temporaryPath, destinationPath);
      return { filePath: destinationPath, bytes: receivedBytes };
    } catch (error) {
      fs.rmSync(temporaryPath, { force: true });
      if (error?.name === "AbortError") {
        throw new Error("The installer download timed out. Check the tunnel and try again.");
      }
      throw error;
    } finally {
      clearTimeout(timeout);
    }
  }
}

module.exports = {
  RoutedInstallerService,
  parseAllowedUrl,
  safeFileName,
  verifyMacDiskImage
};
