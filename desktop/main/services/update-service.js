const { createPublicKey, randomUUID, verify } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { googleDriveDownloadUrl, fetchDriveFile } = require("./google-drive");
const { releaseForPlatform, UpdateInstaller } = require("./update-installer");
const { startUpdate } = require("./self-update");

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

function platformDownload(manifest, platform) {
  const platformKey = platform === "darwin" ? "mac" : platform === "win32" ? "windows" : platform;
  const entry = manifest.platforms?.[platformKey] || manifest[platformKey];
  const url = typeof entry === "string"
    ? entry
    : entry?.url || manifest[`${platformKey}Url`];
  if (!url) throw new Error(`The update manifest has no ${platformKey} download URL.`);
  googleDriveDownloadUrl(url);
  return url;
}

async function readManifest(response) {
  const tooLarge = "The update manifest is unexpectedly large.";
  if (Number(response.headers.get("content-length")) > MAX_MANIFEST_BYTES) {
    await response.body?.cancel();
    throw new Error(tooLarge);
  }
  const chunks = [];
  let size = 0;
  const body = response.body || [Buffer.from(await response.text())];
  for await (const chunk of body) {
    size += chunk.length;
    if (size > MAX_MANIFEST_BYTES) throw new Error(tooLarge);
    chunks.push(chunk);
  }
  try {
    const data = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (data && typeof data === "object" && !Array.isArray(data)) return data;
  } catch {}
  throw new Error("Use the public Google Drive file link for latest.json. Check its sharing permissions.");
}

function verifyManifest(manifest, publicKey) {
  const { signature, ...unsigned } = manifest;
  if (typeof signature !== "string" || !/^[A-Za-z0-9+/]{86}==$/.test(signature) ||
      !verify(null, Buffer.from(JSON.stringify(unsigned)), publicKey, Buffer.from(signature, "base64"))) {
    throw new Error("Could not verify the release signature. Ask the publisher for the correct latest.json link.");
  }
}

class UpdateService {
  constructor({ currentVersion, manifestUrl, publicKey, userDataPath, platform, fetchImpl, markDownloadImpl }) {
    this.currentVersion = normalizeVersion(currentVersion).value;
    this.manifestUrl = typeof manifestUrl === "string" ? manifestUrl.trim() : "";
    this.defaultUrl = this.manifestUrl;
    this.platform = platform;
    this.fetchImpl = fetchImpl;
    this.userDataPath = userDataPath;
    this.opening = false;
    this.quittingForUpdate = false;
    if (publicKey) {
      this.key = createPublicKey(publicKey);
      if (this.key.asymmetricKeyType !== "ed25519") throw new Error("Invalid release verification key.");
      this.installer = new UpdateInstaller({ userDataPath, platform, fetchImpl, markDownloadImpl });
      this.settings = path.join(userDataPath, "update-source.json");
      try {
        const saved = JSON.parse(fs.readFileSync(this.settings, "utf8"));
        googleDriveDownloadUrl(saved.manifestUrl);
        this.manifestUrl = saved.manifestUrl;
      } catch { /* Use the build's default link until a verified override is saved. */ }
    }
    this.result = {
      configured: Boolean(this.manifestUrl),
      canConfigure: Boolean(this.key),
      hasDefault: Boolean(this.defaultUrl),
      customLink: this.manifestUrl !== this.defaultUrl,
      verifiedSource: Boolean(this.key),
      checking: false,
      downloading: false,
      installing: false,
      manualFallback: false,
      manualSteps: platform === "darwin" ? require("./mac-update").MANUAL_STEPS : "",
      progress: 0,
      ready: false,
      browserFallback: false,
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

  noteIncompleteUpdate(version) {
    if (this.platform === "darwin" && this.key) this.incompleteVersion = version;
  }

  async setLink(value) {
    if (!this.key) throw new Error("Use a build with a release verification key to set an update link.");
    const url = typeof value === "string" ? value.trim() : "";
    googleDriveDownloadUrl(url);
    if (this.pendingCheck) throw new Error("An update check is running. Wait for it to finish.");
    return this.startCheck(url, true);
  }

  async restoreDefault() {
    if (!this.defaultUrl) throw new Error("No default update link is set in this build.");
    return this.setLink(this.defaultUrl);
  }

  async check() {
    if (this.pendingCheck) {
      await this.pendingCheck;
      return this.status();
    }
    if (!this.manifestUrl) return this.status();
    return this.startCheck(this.manifestUrl, false);
  }

  async startCheck(url, save) {
    if (this.result.downloading || this.opening) throw new Error("Wait for the current update to finish.");
    this.result.checking = true;
    this.pendingCheck = this.readRelease(url, save);
    try {
      await this.pendingCheck;
    } finally {
      this.pendingCheck = null;
      this.result.checking = false;
    }
    return this.status();
  }

  async readRelease(url, save) {
    const signal = AbortSignal.timeout(CHECK_TIMEOUT_MS);
    let manifest;
    try {
      manifest = await readManifest(await fetchDriveFile(url, { signal, fetchImpl: this.fetchImpl }));
    } catch (error) {
      if (signal.aborted || error.name === "AbortError") throw new Error("Update check timed out. Try again later.");
      throw error;
    }
    if (this.key) verifyManifest(manifest, this.key);
    const latestVersion = normalizeVersion(manifest.version).value;
    const available = isNewerVersion(latestVersion, this.currentVersion);
    const release = available && this.key ? releaseForPlatform(manifest, this.platform) : null;
    if (release) googleDriveDownloadUrl(release.url);
    const downloadUrl = available ? release?.url || platformDownload(manifest, this.platform) : null;
    const notes = typeof manifest.releaseNotes === "string" ? manifest.releaseNotes : manifest.notes;
    if (save) {
      const temporary = `${this.settings}.${randomUUID()}.tmp`;
      try {
        if (url === this.defaultUrl) {
          await fs.promises.rm(this.settings, { force: true });
        } else {
          await fs.promises.writeFile(temporary, JSON.stringify({ manifestUrl: url }), { mode: 0o600, flag: "wx" });
          await fs.promises.rename(temporary, this.settings);
        }
      } catch {
        await fs.promises.rm(temporary, { force: true }).catch(() => {});
        throw new Error("Could not save the update link. Check your app data folder permissions.");
      }
      this.manifestUrl = url;
    }
    if (!available || this.release?.sha256 !== release?.sha256 || this.release?.name !== release?.name) {
      this.file = null;
      this.result.manualFallback = false;
    }
    this.release = available ? release : null;
    // A rollback marker is only a hint. Re-establish trust using a fresh signed
    // manifest and the actual bytes at the fixed installer location.
    if (release && this.incompleteVersion === latestVersion && !this.file) {
      const file = path.join(this.installer.directory, release.name);
      try {
        await this.installer.verify(file, release);
        this.file = file;
        this.result.manualFallback = true;
      } catch { /* Missing or changed installers require another download. */ }
    }
    Object.assign(this.result, {
      configured: true, customLink: this.manifestUrl !== this.defaultUrl, available, latestVersion, downloadUrl,
      notes: typeof notes === "string" ? notes.trim().slice(0, 300) : "",
      checkedAt: new Date().toISOString(),
      browserFallback: false,
      ready: Boolean(this.file),
      progress: this.file ? 100 : 0
    });
  }

  browserLink() {
    const { downloadUrl, available, browserFallback } = this.result;
    if (!available || !downloadUrl || (this.key && !browserFallback)) {
      throw new Error("No browser download is currently available.");
    }
    googleDriveDownloadUrl(downloadUrl);
    return downloadUrl;
  }

  async download() {
    if (!this.release || !this.result.available) throw new Error("Check for a signed update first.");
    if (this.result.checking || this.result.downloading || this.opening) throw new Error("An update is in progress.");
    if (this.file) return this.status();
    Object.assign(this.result, { downloading: true, progress: 0, browserFallback: false, manualFallback: false });
    try {
      this.file = await this.installer.download(this.release, (percent) => { this.result.progress = percent; });
      Object.assign(this.result, {
        ready: true, progress: 100, manualFallback: this.incompleteVersion === this.result.latestVersion
      });
    } catch (error) {
      this.result.progress = 0;
      this.result.browserFallback = Boolean(error.browserFallback);
      throw error;
    } finally {
      this.result.downloading = false;
    }
    return this.status();
  }

  async withVerifiedInstaller(confirm, action, installing = false) {
    if (!this.file || !this.release) throw new Error("Download the update first.");
    if (this.result.checking || this.opening) throw new Error("An update is in progress.");
    this.opening = true;
    try {
      if (!await confirm(this.result.latestVersion)) return false;
      this.result.installing = installing;
      try {
        await this.installer.verify(this.file, this.release);
      } catch {
        this.file = null;
        Object.assign(this.result, { ready: false, manualFallback: false, progress: 0 });
        throw new Error("The downloaded installer is missing or changed. Download the update again.");
      }
      await action(this.file);
      return true;
    } finally {
      if (!this.quittingForUpdate) {
        this.opening = false;
        this.result.installing = false;
      }
    }
  }

  async openInstaller(confirm, openPath) {
    return this.withVerifiedInstaller(confirm, async (file) => {
      if (await openPath(file)) throw new Error("Could not open the installer. Check your system's security settings.");
    });
  }

  async install({ confirm, checkReady, prepare }) {
    return this.withVerifiedInstaller(async (version) => {
      await checkReady();
      return confirm(version);
    }, async (file) => {
      this.result.manualFallback = false;
      try {
        await startUpdate({
          options: {
            file, version: this.result.latestVersion, platform: this.platform,
            sha256: this.release.sha256, userDataPath: this.userDataPath, pid: process.pid,
            publicKey: this.key.export({ type: "spki", format: "pem" })
          },
          checkReady, prepare
        });
        this.quittingForUpdate = true;
      } catch (error) {
        if (error.invalidInstaller) {
          this.incompleteVersion = null;
          this.file = null;
          Object.assign(this.result, { ready: false, progress: 0 });
        }
        this.result.manualFallback = this.result.ready && error.manualFallback === true;
        throw error;
      }
    }, true);
  }
}

module.exports = { UpdateService, googleDriveDownloadUrl, isNewerVersion, platformDownload };
