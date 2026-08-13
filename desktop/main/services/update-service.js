const { URL } = require("node:url");

const MAX_MANIFEST_BYTES = 64 * 1024;
const CHECK_TIMEOUT_MS = 8_000;

function normalizeVersion(value) {
  if (typeof value !== "string") throw new Error("The update manifest has no valid version.");
  const match = value.trim().match(/^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/);
  if (!match) throw new Error("The update manifest version must use semantic versioning, for example 0.2.1.");
  return {
    value: `${match[1]}.${match[2]}.${match[3]}${match[4] ? `-${match[4]}` : ""}`,
    numbers: match.slice(1, 4).map(Number),
    prerelease: match[4] || null
  };
}

function isNewerVersion(candidate, current) {
  const next = normalizeVersion(candidate);
  const installed = normalizeVersion(current);
  for (let index = 0; index < 3; index += 1) {
    if (next.numbers[index] !== installed.numbers[index]) {
      return next.numbers[index] > installed.numbers[index];
    }
  }
  if (next.prerelease === installed.prerelease) return false;
  if (!next.prerelease) return true;
  if (!installed.prerelease) return false;
  return next.prerelease.localeCompare(installed.prerelease, undefined, { numeric: true }) > 0;
}

function parseSecureUrl(value, label) {
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error(`${label} is not a valid URL.`);
  }
  if (parsed.protocol !== "https:") throw new Error(`${label} must use HTTPS.`);
  return parsed;
}

function parseGoogleDriveUrl(value, label) {
  const parsed = parseSecureUrl(value, label);
  if (parsed.hostname !== "drive.google.com") {
    throw new Error(`${label} must be a Google Drive share link.`);
  }
  return parsed;
}

function googleDriveDownloadUrl(value) {
  const parsed = parseGoogleDriveUrl(value, "Update manifest URL");

  const fileMatch = parsed.pathname.match(/^\/file\/d\/([^/]+)/);
  const fileId = fileMatch?.[1] || parsed.searchParams.get("id");
  if (!fileId) {
    throw new Error("The Google Drive URL must be a file share link containing a file ID.");
  }
  return `https://drive.google.com/uc?export=download&id=${encodeURIComponent(fileId)}`;
}

function platformDownload(manifest, platform) {
  const platformKey = platform === "darwin" ? "mac" : platform === "win32" ? "windows" : platform;
  const entry = manifest.platforms?.[platformKey] || manifest[platformKey];
  const url = typeof entry === "string"
    ? entry
    : entry?.url || manifest[`${platformKey}Url`];
  if (!url) throw new Error(`The update manifest has no ${platformKey} download URL.`);
  return parseGoogleDriveUrl(url, `${platformKey} download URL`).toString();
}

class UpdateService {
  constructor({ currentVersion, manifestUrl, platform, fetchImpl = global.fetch }) {
    this.currentVersion = normalizeVersion(currentVersion).value;
    this.manifestUrl = typeof manifestUrl === "string" ? manifestUrl.trim() : "";
    this.platform = platform;
    this.fetchImpl = fetchImpl;
    this.result = {
      configured: Boolean(this.manifestUrl),
      checking: false,
      available: false,
      currentVersion: this.currentVersion,
      latestVersion: null,
      notes: "",
      downloadUrl: null,
      checkedAt: null
    };
  }

  status() {
    return { ...this.result };
  }

  async check() {
    if (!this.manifestUrl) return this.status();
    this.result = { ...this.result, checking: true };
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), CHECK_TIMEOUT_MS);
    try {
      const response = await this.fetchImpl(googleDriveDownloadUrl(this.manifestUrl), {
        redirect: "follow",
        cache: "no-store",
        signal: controller.signal,
        headers: { Accept: "application/json" }
      });
      if (!response.ok) throw new Error(`Update manifest request failed (${response.status}).`);
      const declaredSize = Number(response.headers?.get?.("content-length") || 0);
      if (declaredSize > MAX_MANIFEST_BYTES) throw new Error("The update manifest is unexpectedly large.");
      const contents = await response.text();
      if (Buffer.byteLength(contents, "utf8") > MAX_MANIFEST_BYTES) {
        throw new Error("The update manifest is unexpectedly large.");
      }

      let manifest;
      try {
        manifest = JSON.parse(contents);
      } catch {
        throw new Error("Google Drive did not return JSON. Make latest.json public to anyone with the link.");
      }
      const latestVersion = normalizeVersion(manifest.version).value;
      const available = isNewerVersion(latestVersion, this.currentVersion);
      const notes = typeof manifest.releaseNotes === "string"
        ? manifest.releaseNotes.trim().slice(0, 300)
        : typeof manifest.notes === "string" ? manifest.notes.trim().slice(0, 300) : "";
      const downloadUrl = available ? platformDownload(manifest, this.platform) : null;
      this.result = {
        configured: true,
        checking: false,
        available,
        currentVersion: this.currentVersion,
        latestVersion,
        notes,
        downloadUrl,
        checkedAt: new Date().toISOString()
      };
      return this.status();
    } catch (error) {
      this.result = { ...this.result, checking: false };
      if (error.name === "AbortError") throw new Error("Update check timed out. Try again later.");
      throw error;
    } finally {
      clearTimeout(timeout);
    }
  }
}

module.exports = {
  UpdateService,
  googleDriveDownloadUrl,
  isNewerVersion,
  platformDownload
};
