const fs = require("node:fs");
const path = require("node:path");
const { RoutedInstallerService } = require("./routed-installer-service");

const WIREGUARD_VERSION = "1.1.1";

function installerFor(architecture) {
  if (!["amd64", "arm64", "x86"].includes(architecture)) throw new Error("The WireGuard installer architecture is invalid.");
  const fileName = `wireguard-${architecture}-${WIREGUARD_VERSION}.msi`;
  return {
    platform: "win32",
    url: `https://download.wireguard.com/windows-client/${fileName}`,
    fileName,
    allowedHosts: ["download.wireguard.com"],
    contentTypes: ["application/octet-stream", "application/x-msi", "application/x-windows-installer"]
  };
}

class WireGuardInstallService {
  constructor({ userDataPath, adapter, fetchImpl, wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)), attempts = 20 }) {
    this.adapter = adapter;
    this.wait = wait;
    this.attempts = attempts;
    this.busy = false;
    this.phase = "idle";
    this.downloader = new RoutedInstallerService({
      downloadDirectory: path.join(userDataPath, "runtime", "downloads", "wireguard"),
      platform: "win32",
      fetchImpl,
      verifyImpl: (filePath) => adapter.verifyInstaller(filePath),
      maxBytes: 64 * 1024 * 1024,
      timeoutMs: 5 * 60 * 1000
    });
  }

  status() {
    return { busy: this.busy, phase: this.phase, restartRequired: Boolean(this.adapter.availability().restartRequired) };
  }

  async install() {
    if (this.busy) throw new Error("WireGuard installation is already in progress. Wait for it to finish.");
    const availability = this.adapter.availability();
    if (!availability.supported || availability.automaticInstall === false) throw new Error("Automatic WireGuard installation is available on Windows.");
    this.busy = true;
    let filePath;
    try {
      if (availability.available || availability.installed) {
        this.phase = "verifying";
        await this.adapter.verifyClient();
        return { installed: true, alreadyInstalled: true, restartRequired: Boolean(availability.restartRequired) };
      }
      this.phase = "downloading";
      const installer = installerFor(this.adapter.nativeArchitecture());
      ({ filePath } = await this.downloader.download(installer));
      this.phase = "installing";
      const result = await this.adapter.installClient(filePath);
      this.phase = "verifying";
      for (let attempt = 0; attempt < this.attempts; attempt++) {
        const installed = this.adapter.availability();
        if (installed.available || installed.installed) {
          await this.adapter.verifyClient();
          return { installed: true, restartRequired: Boolean(result.restartRequired) };
        }
        await this.wait(500);
      }
      throw new Error("Windows completed the installer, but WireGuard was not detected. Restart Windows, then try Install WireGuard again.");
    } finally {
      try {
        if (filePath) fs.rmSync(filePath, { force: true });
      } finally {
        this.phase = "idle";
        this.busy = false;
      }
    }
  }
}

module.exports = { WireGuardInstallService, installerFor, WIREGUARD_VERSION };
