const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { Readable } = require("node:stream");
const test = require("node:test");
const { WireGuardInstallService, installerFor } = require("../main/services/wireguard-install-service");
const { WindowsVpnAdapter } = require("../main/services/windows-vpn-adapter");

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tunneldeck-installer-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const events = [];
  const payload = Buffer.from("official signed MSI fixture");
  const adapter = {
    installed: false,
    restartRequired: false,
    availability: function () { return { supported: true, installed: this.installed, available: this.installed && !this.restartRequired, restartRequired: this.restartRequired }; },
    nativeArchitecture: () => "amd64",
    verifyInstaller: async (file) => {
      events.push("verify-installer");
      assert.equal(path.extname(file), ".msi");
      assert.equal(fs.readFileSync(file).toString(), payload.toString());
    },
    installClient: async function (file) {
      events.push("install-client");
      assert.equal(fs.existsSync(file), true);
      this.installed = true;
      return { restartRequired: this.restartRequired };
    },
    verifyClient: async () => events.push("verify-client")
  };
  const response = (url) => ({
    ok: true, status: 200, url,
    headers: { get: (name) => name === "content-type" ? "application/octet-stream" : String(payload.length) },
    body: Readable.from([payload])
  });
  const fetchImpl = async (url) => { events.push("download"); return response(url); };
  const service = new WireGuardInstallService({ userDataPath: root, adapter, fetchImpl, attempts: 2, wait: async () => {} });
  return { root, adapter, events, response, service };
}

test("Automatic install downloads an official MSI, verifies before execution and detects the signed client", async (t) => {
  const { service, events } = fixture(t);
  const result = await service.install();
  assert.deepEqual(events, ["download", "verify-installer", "install-client", "verify-client"]);
  assert.equal(result.installed, true);
  assert.equal(result.restartRequired, false);
  assert.deepEqual(fs.readdirSync(service.downloader.downloadDirectory), []);
  assert.equal(service.status().busy, false);
});

test("Existing WireGuard is verified without downloading or replacing it", async (t) => {
  const { service, adapter, events } = fixture(t);
  adapter.installed = true;
  const result = await service.install();
  assert.equal(result.alreadyInstalled, true);
  assert.deepEqual(events, ["verify-client"]);
});

test("Invalid installer signature never launches MSI and removes temporary files", async (t) => {
  const { service, adapter, events } = fixture(t);
  adapter.verifyInstaller = async () => { throw new Error("signature invalid"); };
  await assert.rejects(service.install(), /signature invalid/);
  assert.deepEqual(events, ["download"]);
  assert.deepEqual(fs.readdirSync(service.downloader.downloadDirectory), []);
  assert.equal(service.busy, false);
});

test("Redirects away from WireGuard, unexpected content and oversized downloads are rejected", async (t) => {
  const { service, events, response } = fixture(t);
  for (const variant of ["foreign-host", "html", "oversized"]) {
    service.downloader.fetchImpl = async (url) => {
      const result = response(url);
      if (variant === "foreign-host") result.url = "https://untrusted.example/wireguard.msi";
      if (variant === "html") result.headers.get = () => "text/html";
      if (variant === "oversized") result.headers.get = (name) => name === "content-type" ? "application/octet-stream" : String(65 * 1024 * 1024);
      return result;
    };
    await assert.rejects(service.install(), /verified HTTPS source|unexpected file type|unexpectedly large/);
    assert.equal(service.busy, false);
    assert.deepEqual(fs.readdirSync(service.downloader.downloadDirectory), []);
  }
  assert.deepEqual(events, []);
});

test("Cancelled installation keeps the client unavailable and permits retry", async (t) => {
  const { service, adapter } = fixture(t);
  const install = adapter.installClient.bind(adapter);
  adapter.installClient = async () => { throw new Error("administrator approval cancelled"); };
  await assert.rejects(service.install(), /approval cancelled/);
  assert.equal(adapter.availability().available, false);
  assert.equal(service.busy, false);
  adapter.installClient = install;
  assert.equal((await service.install()).installed, true);
});

test("Installer exit alone is not treated as proof of installation", async (t) => {
  const { service, adapter } = fixture(t);
  adapter.installClient = async () => ({ restartRequired: false });
  await assert.rejects(service.install(), /not detected/);
  assert.equal(adapter.availability().available, false);
});

test("Detected client with an invalid signer fails verification", async (t) => {
  const { service, adapter } = fixture(t);
  adapter.verifyClient = async () => { throw new Error("client signature invalid"); };
  await assert.rejects(service.install(), /client signature invalid/);
  assert.equal(service.busy, false);
});

test("Required reboot is returned without rebooting or starting a VPN", async (t) => {
  const { service, adapter, events } = fixture(t);
  adapter.restartRequired = true;
  const result = await service.install();
  assert.equal(result.restartRequired, true);
  assert.equal(adapter.availability().available, false);
  assert.deepEqual(events, ["download", "verify-installer", "install-client", "verify-client"]);
});

test("Concurrent install requests cannot run duplicate installers", async (t) => {
  const { service, response } = fixture(t);
  let release;
  service.downloader.fetchImpl = (url) => new Promise((resolve) => { release = () => resolve(response(url)); });
  const pending = service.install();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(service.status().phase, "downloading");
  await assert.rejects(service.install(), /already in progress/);
  release();
  await pending;
  assert.equal(service.status().phase, "idle");
});

test("Only supported native architectures select official packages", () => {
  for (const architecture of ["amd64", "arm64", "x86"]) {
    const installer = installerFor(architecture);
    assert.equal(new URL(installer.url).hostname, "download.wireguard.com");
    assert.equal(installer.platform, "win32");
    assert.match(installer.fileName, new RegExp(`wireguard-${architecture}-.*\\.msi$`));
  }
  assert.throws(() => installerFor("../../arbitrary"), /invalid/);
  const armWindows = new WindowsVpnAdapter({ platform: "win32", environment: { PROCESSOR_ARCHITEW6432: "ARM64", PROCESSOR_ARCHITECTURE: "AMD64" } });
  assert.equal(armWindows.nativeArchitecture(), "arm64");
  const x64Windows = new WindowsVpnAdapter({ platform: "win32", environment: { PROCESSOR_ARCHITECTURE: "AMD64" } });
  assert.equal(x64Windows.nativeArchitecture(), "amd64");
});

test("Unsupported platforms reject installation without fetching", async (t) => {
  const { service, adapter, events } = fixture(t);
  adapter.availability = () => ({ supported: false, available: false });
  await assert.rejects(service.install(), /available on Windows/);
  assert.deepEqual(events, []);
});

test("Native install requires valid signatures before and after elevation and forbids automatic reboot", async () => {
  const scripts = [];
  const adapter = new WindowsVpnAdapter({ platform: "win32", execute: async (_file, args) => {
    scripts.push(Buffer.from(args.at(-1), "base64").toString("utf16le"));
    return scripts.length === 1 ? "" : JSON.stringify({ restartRequired: true });
  } });
  const result = await adapter.installClient("C:\\User's data\\official.msi");
  assert.equal(result.restartRequired, true);
  assert.match(scripts[0], /Get-AuthenticodeSignature/);
  assert.match(scripts[1], /-Verb RunAs -Wait -PassThru/);
  const encoded = scripts[1].match(/'-EncodedCommand', '([^']+)'/)[1];
  const elevated = Buffer.from(encoded, "base64").toString("utf16le");
  assert.match(elevated, /Get-AuthenticodeSignature/);
  assert.match(elevated, /WireGuard LLC/);
  assert.match(elevated, /'\/qn', '\/norestart', 'DO_NOT_LAUNCH=1'/);
  assert.match(elevated, /C:\\User''s data\\official\.msi/);
  assert.match(elevated, /msiexec\.exe/);
  assert.match(scripts[1], /0, 3010/);
});
