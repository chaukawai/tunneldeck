const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { Readable } = require("node:stream");
const test = require("node:test");
const { ConfigStore } = require("../main/services/config-store");
const { AppStore } = require("../main/services/app-store");
const { TunnelManager } = require("../main/services/tunnel-manager");
const {
  codexCliCandidates,
  detectCodexCli,
  launch,
  registeredApps,
  routedInstallerFor,
  builtInUpdaterFor,
  windowsConsoleLaunchSpec
} = require("../main/services/app-launcher");
const {
  RoutedInstallerService,
  parseAllowedUrl,
  safeFileName,
  verifyMacDiskImage
} = require("../main/services/routed-installer-service");
const {
  UpdateService,
  googleDriveDownloadUrl,
  isNewerVersion,
  platformDownload
} = require("../main/services/update-service");
const {
  UpdaterProxyService,
  createPac,
  parseAutoProxy,
  parseNetworkServiceOrder
} = require("../main/services/updater-proxy-service");

const validConfig = `[Interface]
PrivateKey = ${"A".repeat(43)}=
Address = 10.14.0.2/16

[Peer]
PublicKey = ${"B".repeat(43)}=
AllowedIPs = 0.0.0.0/0, ::/0
Endpoint = vpn.example.test:51820
`;

function temporaryDirectory(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "tunneldeck-test-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return directory;
}

test("ConfigStore imports, persists and removes a validated WireGuard config", (t) => {
  const root = temporaryDirectory(t);
  const source = path.join(root, "Hong Kong.conf");
  fs.writeFileSync(source, validConfig);
  const store = new ConfigStore(path.join(root, "user-data"));
  const profile = store.import(source);

  assert.equal(profile.label, "Hong Kong");
  assert.equal(store.load().length, 1);
  assert.equal(fs.readFileSync(profile.configPath, "utf8"), validConfig);

  store.remove(profile.id);
  assert.deepEqual(store.load(), []);
  assert.equal(fs.existsSync(profile.configPath), false);
});

test("ConfigStore rejects wrong extensions and incomplete configs", (t) => {
  const root = temporaryDirectory(t);
  const store = new ConfigStore(path.join(root, "user-data"));
  const wrongExtension = path.join(root, "profile.txt");
  const incomplete = path.join(root, "incomplete.conf");
  fs.writeFileSync(wrongExtension, validConfig);
  fs.writeFileSync(incomplete, "[Interface]\nAddress = 10.0.0.2/24\n");

  assert.throws(() => store.import(wrongExtension), /WireGuard \.conf/);
  assert.throws(() => store.import(incomplete), /not a complete WireGuard config/);
});

test("TunnelManager safely adopts a verified healthy legacy TunnelDeck route", async (t) => {
  const root = temporaryDirectory(t);
  const userDataPath = path.join(root, "User Data");
  const profileRoot = path.join(userDataPath, "vpn-configs");
  const legacyRunRoot = path.join(root, "legacy project", "runtime", "run");
  const legacyBinary = path.join(root, "legacy project", "bin", "wireproxy");
  const legacyConfig = path.join(legacyRunRoot, "proxy.runtime.conf");
  const profileId = "verified-profile";
  const profilePath = path.join(profileRoot, `${profileId}.conf`);
  const pid = 4123;
  fs.mkdirSync(profileRoot, { recursive: true });
  fs.mkdirSync(legacyRunRoot, { recursive: true });
  fs.mkdirSync(path.dirname(legacyBinary), { recursive: true });
  fs.writeFileSync(profilePath, validConfig);
  fs.writeFileSync(legacyBinary, "wireproxy");
  fs.chmodSync(legacyBinary, 0o700);
  fs.writeFileSync(path.join(legacyRunRoot, "wireproxy.pid"), String(pid));
  fs.writeFileSync(path.join(legacyRunRoot, "wireproxy.state"), `wg_conf=${profilePath}\nregion=${profileId}\n`);
  fs.writeFileSync(legacyConfig, `WGConfig = ${profilePath}\n\n[Socks5]\nBindAddress = 127.0.0.1:25344\n\n[http]\nBindAddress = 127.0.0.1:25345\n`);

  const manager = new TunnelManager({
    userDataPath,
    resourcesPath: path.join(root, "resources"),
    isPackaged: false,
    projectRoot: root,
    platform: "darwin",
    processRunning: (candidate) => candidate === pid,
    portReady: () => true,
    listenerPid: () => pid,
    processCommand: () => `${legacyBinary} -c ${legacyConfig}`
  });

  const status = await manager.status();
  assert.equal(status.running, true);
  assert.equal(status.healthy, true);
  assert.equal(status.legacy, true);
  assert.equal(status.pid, pid);
  assert.equal(status.profileId, profileId);
  assert.deepEqual(await manager.start({ id: profileId, configPath: profilePath }), status);
  await assert.rejects(
    manager.start({ id: "another-profile", configPath: profilePath }),
    /already running/
  );
  await assert.rejects(manager.stop(), /started by TunnelDeck 0\.1/);
});

test("TunnelManager does not adopt an unverified process holding the proxy ports", async (t) => {
  const root = temporaryDirectory(t);
  const pid = 5123;
  const manager = new TunnelManager({
    userDataPath: path.join(root, "User Data"),
    resourcesPath: path.join(root, "resources"),
    isPackaged: false,
    projectRoot: root,
    platform: "darwin",
    processRunning: (candidate) => candidate === pid,
    portReady: () => true,
    listenerPid: () => pid,
    processCommand: () => "/usr/bin/python3 -m http.server 25345"
  });

  const status = await manager.status();
  assert.equal(status.running, false);
  assert.equal(status.healthy, false);
  assert.equal(status.legacy, false);
});

test("AppStore persists one entry per custom application", (t) => {
  const root = temporaryDirectory(t);
  const userData = path.join(root, "user-data");
  fs.mkdirSync(userData);
  const selectedPath = process.platform === "darwin"
    ? path.join(root, "Example.app")
    : path.join(root, "Example.exe");
  if (process.platform === "darwin") fs.mkdirSync(selectedPath);
  else fs.writeFileSync(selectedPath, "test");

  const store = new AppStore(userData);
  const first = store.add(selectedPath);
  const duplicate = store.add(selectedPath);

  assert.equal(first.id, duplicate.id);
  assert.equal(store.load().length, 1);
  store.remove(first.id);
  assert.deepEqual(store.load(), []);
});

test("Codex CLI is auto-detected from the process path", (t) => {
  const root = temporaryDirectory(t);
  const executableName = process.platform === "win32" ? "codex.cmd" : "codex";
  const executablePath = path.join(root, executableName);
  fs.writeFileSync(executablePath, process.platform === "win32" ? "@echo off\r\n" : "#!/bin/sh\n");
  fs.chmodSync(executablePath, 0o700);

  assert.equal(detectCodexCli({
    platform: process.platform,
    environment: { PATH: root },
    homeDirectory: path.join(root, "empty-home")
  }), executablePath);
});

test("Mac relaunch can locate the bundled Codex CLI with only a system PATH", () => {
  const candidates = codexCliCandidates({ platform: "darwin", environment: { PATH: "/usr/bin" } });
  for (const name of ["ChatGPT", "Codex"]) {
    const resources = `/Applications/${name}.app/Contents/Resources`;
    assert.ok(candidates.includes(`${resources}/codex`));
    assert.ok(candidates.includes(`${resources}/codex-cli/CodexCLI.app/Contents/MacOS/codex`));
  }
});

test("Windows discovers the standalone Codex CLI before its PATH entry is available", (t) => {
  const root = temporaryDirectory(t);
  const executablePath = path.join(root, "Programs", "OpenAI", "Codex", "bin", "codex.exe");
  fs.mkdirSync(path.dirname(executablePath), { recursive: true });
  fs.writeFileSync(executablePath, "cli");

  assert.equal(detectCodexCli({
    platform: "win32",
    environment: { LOCALAPPDATA: root, PATH: "" },
    homeDirectory: path.join(root, "empty-home"),
    storeCodexRoot: root
  }), executablePath);
});

test("Codex CLI appears as a verified registered integration", (t) => {
  const root = temporaryDirectory(t);
  const executablePath = path.join(root, process.platform === "win32" ? "codex.cmd" : "codex");
  fs.writeFileSync(executablePath, "test");
  const apps = registeredApps({
    platform: process.platform === "win32" ? "win32" : "darwin",
    environment: { PATH: root },
    homeDirectory: path.join(root, "empty-home")
  });
  const integration = apps.find((app) => app.id === "registered:codex-cli");

  assert.equal(integration.displayName, "Codex CLI");
  assert.equal(integration.launchMode, "cli");
  assert.equal(integration.path, executablePath);
  assert.equal(integration.compatibilityLabel, "Verified CLI route");
});

test("Codex desktop exposes safe routed-installer UI metadata on macOS", () => {
  const integration = registeredApps({ platform: "darwin" })
    .find((app) => app.id === "registered:codex");

  assert.equal(integration.routedInstaller.actionLabel, "Download via tunnel");
  assert.equal(integration.routedInstaller.url, undefined);
  const installer = routedInstallerFor(integration, { platform: "darwin" });
  assert.equal(installer.url, "https://persistent.oaistatic.com/codex-app-prod/ChatGPT.dmg");
  assert.equal(routedInstallerFor(integration, { platform: "win32" }), null);
  assert.equal(routedInstallerFor({ ...integration, kind: "custom" }, { platform: "darwin" }), null);
});

test("Codex desktop exposes built-in updater mode only on macOS", () => {
  const integration = registeredApps({ platform: "darwin" })
    .find((app) => app.id === "registered:codex");

  assert.equal(integration.builtInUpdater.actionLabel, "Enable updater mode");
  const updater = builtInUpdaterFor(integration, { platform: "darwin" });
  assert.deepEqual(updater.domains, ["chatgpt.com", "openai.com", "oaistatic.com"]);
  assert.equal(builtInUpdaterFor(integration, { platform: "win32" }), null);
  assert.equal(builtInUpdaterFor({ ...integration, kind: "custom" }, { platform: "darwin" }), null);
});

test("Updater proxy parsers and PAC keep unrelated domains direct", () => {
  const services = parseNetworkServiceOrder(`An asterisk (*) denotes that a network service is disabled.\n(1) Ethernet\n(Hardware Port: Ethernet, Device: en0)\n(2) *Wi-Fi\n(Hardware Port: Wi-Fi, Device: en1)\n`);
  assert.deepEqual(services, [{ name: "Ethernet", device: "en0" }]);
  assert.deepEqual(parseAutoProxy("URL: (null)\nEnabled: No\n"), { url: null, enabled: false });
  assert.deepEqual(parseAutoProxy("URL: http://old.test/proxy.pac\nEnabled: Yes\n"), {
    url: "http://old.test/proxy.pac",
    enabled: true
  });
  const pac = createPac(["chatgpt.com", "oaistatic.com"], 25345);
  assert.match(pac, /PROXY 127\.0\.0\.1:25345/);
  assert.match(pac, /dnsDomainIs\(host, "\.chatgpt\.com"\)/);
  assert.match(pac, /return "DIRECT"/);
  assert.doesNotMatch(pac, /example\.com/);
});

test("UpdaterProxyService snapshots, enables and restores active services", async (t) => {
  const root = temporaryDirectory(t);
  const enabled = [];
  const restored = [];
  const service = new UpdaterProxyService({
    userDataPath: root,
    platform: "darwin",
    pacPort: 35346,
    durationMs: 60_000,
    activeServices: async () => ["Ethernet"],
    readProxy: async () => ({ url: "http://old.test/proxy.pac", enabled: true }),
    enableProxy: async (url, names) => enabled.push({ url, names }),
    restoreProxy: async (snapshots) => restored.push(snapshots)
  });
  t.after(() => service.stop().catch(() => {}));

  const active = await service.start(["chatgpt.com", "oaistatic.com"]);
  assert.equal(active.active, true);
  assert.deepEqual(active.serviceNames, ["Ethernet"]);
  assert.deepEqual(enabled, [{ url: "http://127.0.0.1:35346/proxy.pac", names: ["Ethernet"] }]);
  assert.equal(fs.statSync(path.join(root, "runtime", "updater-proxy.json")).mode & 0o777, 0o600);
  const response = await fetch("http://127.0.0.1:35346/proxy.pac");
  assert.equal(response.status, 200);
  assert.match(await response.text(), /chatgpt\.com/);

  const idle = await service.stop();
  assert.equal(idle.active, false);
  assert.deepEqual(restored, [[{ name: "Ethernet", url: "http://old.test/proxy.pac", enabled: true }]]);
  assert.equal(fs.existsSync(path.join(root, "runtime", "updater-proxy.json")), false);
});

test("UpdaterProxyService rolls back when macOS rejects activation", async (t) => {
  const root = temporaryDirectory(t);
  let restored;
  const service = new UpdaterProxyService({
    userDataPath: root,
    platform: "darwin",
    pacPort: 35347,
    activeServices: async () => ["Wi-Fi"],
    readProxy: async () => ({ url: null, enabled: false }),
    enableProxy: async () => { throw new Error("authorization cancelled"); },
    restoreProxy: async (snapshots) => { restored = snapshots; }
  });

  await assert.rejects(() => service.start(["openai.com"]), /authorization cancelled/);
  assert.deepEqual(restored, [{ name: "Wi-Fi", url: null, enabled: false }]);
  assert.equal(service.status().active, false);
});

test("Microsoft Store Codex desktop and CLI are detected from the package root", (t) => {
  const root = temporaryDirectory(t);
  const desktopPath = path.join(root, "app", "ChatGPT.exe");
  const cliPath = path.join(root, "app", "resources", "codex.exe");
  fs.mkdirSync(path.dirname(desktopPath), { recursive: true });
  fs.mkdirSync(path.dirname(cliPath), { recursive: true });
  fs.writeFileSync(desktopPath, "desktop");
  fs.writeFileSync(path.join(root, "app", "Codex.exe"), "old stub");
  fs.writeFileSync(cliPath, "cli");

  // Ignore local desktop installations when exercising package fallback.
  t.mock.method(fs, "existsSync", () => false);
  const apps = registeredApps({
    platform: "win32",
    environment: { PATH: "" },
    homeDirectory: path.join(root, "empty-home"),
    storeCodexRoot: root
  });

  const desktop = apps.find((app) => app.id === "registered:codex");
  const cli = apps.find((app) => app.id === "registered:codex-cli");
  assert.equal(desktop.path, desktopPath);
  assert.equal(desktop.windowsStoreApp, true);
  assert.equal(desktop.compatibilityLabel, "Microsoft Store app");
  assert.match(desktop.launchHint, /No alias detected/);
  assert.equal(cli.path, cliPath);
  assert.equal(cli.windowsStoreApp, undefined);
});

function windowsStoreCodexDescriptor(root) {
  const desktopPath = path.join(root, "WindowsApps", "OpenAI.Codex_1.0.0.0_x64__2p2nqsd0c76g0", "app", "ChatGPT.exe");
  return {
    id: "registered:codex",
    displayName: "Codex",
    kind: "registered",
    launchMode: "desktop",
    path: desktopPath,
    windowsStoreApp: true
  };
}

function createWindowsStoreCodexExecutable(desktop) {
  fs.mkdirSync(path.dirname(desktop.path), { recursive: true });
  fs.writeFileSync(desktop.path, "desktop");
}

function windowsStoreCodexAlias(root) {
  return path.join(root, "Microsoft", "WindowsApps", "chatgpt-desktop.exe");
}

function mockDesktopAlias(t, root, desktop) {
  t.mock.method(fs, "readlinkSync", (filePath) => {
    assert.equal(filePath, windowsStoreCodexAlias(root));
    return desktop.path;
  });
}

function assertWindowsCodexProxy({ args, options }) {
  assert.deepEqual(args, [
    "--proxy-server=socks5://127.0.0.1:25344",
    "--proxy-bypass-list=localhost;127.0.0.1;::1;<local>"
  ]);
  assert.equal(options.windowsHide, false);
  assert.ok(!options.shell);
  assert.equal(options.env.NODE_USE_ENV_PROXY, "1");
  assert.equal(options.env.HTTP_PROXY, "http://127.0.0.1:25345");
  assert.equal(options.env.HTTPS_PROXY, "http://127.0.0.1:25345");
  assert.equal(options.env.ALL_PROXY, "socks5://127.0.0.1:25344");
  assert.equal(options.env.NO_PROXY, "localhost,127.0.0.1,::1,.local");
}

test("Microsoft Store Codex direct App only launch keeps proxy settings", async (t) => {
  const desktop = windowsStoreCodexDescriptor(temporaryDirectory(t));
  createWindowsStoreCodexExecutable(desktop);
  let launched;

  await launch(desktop, {
    platform: "win32",
    routingMode: "app-only",
    runningCheck: () => false,
    environment: {},
    processSpawner: async (command, args, options) => {
      launched = { command, args, options };
    }
  });

  assert.equal(launched.command, desktop.path);
  assert.equal(launched.options.cwd, path.dirname(desktop.path));
  assertWindowsCodexProxy(launched);
});

test("App only starts the Store execution alias even when the protected executable is inaccessible", async (t) => {
  const root = temporaryDirectory(t);
  const desktop = windowsStoreCodexDescriptor(root);
  mockDesktopAlias(t, root, desktop);
  t.mock.method(fs, "existsSync", () => false);
  const environment = { LOCALAPPDATA: root, PATH: "" };
  const apps = registeredApps({ platform: "win32", environment, storeCodexRoot: root });
  const detected = apps.find((app) => app.id === desktop.id);
  assert.equal(detected.path, desktop.path);
  assert.equal(detected.windowsStoreApp, true);
  assert.match(detected.launchHint, /Alias detected.*chatgpt-desktop\.exe/);
  const launches = [];
  const originalProxy = process.env.HTTPS_PROXY;

  const result = await launch(detected, {
    platform: "win32",
    routingMode: "app-only",
    runningCheck: () => false,
    environment,
    processSpawner: async (command, args, options) => {
      launches.push({ command, args, options });
    },
    processRunner: async () => assert.fail("App only used Windows Store activation")
  });

  assert.deepEqual(launches.map(({ command }) => command), [windowsStoreCodexAlias(root)]);
  assert.match(result.notice, /chatgpt-desktop\.exe.*App only/);
  assert.equal(launches[0].options.cwd, undefined);
  assertWindowsCodexProxy(launches[0]);
  assert.equal(process.env.HTTPS_PROXY, originalProxy);
});

test("App only falls back to the protected executable when Windows cannot start the alias", async (t) => {
  const root = temporaryDirectory(t);
  const desktop = windowsStoreCodexDescriptor(root);
  mockDesktopAlias(t, root, desktop);
  createWindowsStoreCodexExecutable(desktop);
  const alias = windowsStoreCodexAlias(root);

  for (const code of ["ENOENT", "EPERM", "EACCES"]) {
    await t.test(code, async () => {
      const launches = [];
      const result = await launch(desktop, {
        platform: "win32",
        routingMode: "app-only",
        runningCheck: () => false,
        environment: { LOCALAPPDATA: root },
        processSpawner: async (command, args, options) => {
          launches.push({ command, args, options });
          if (command === alias) throw Object.assign(new Error("Alias unavailable"), { code });
        },
        processRunner: async () => assert.fail("App only used Windows Store activation")
      });

      assert.deepEqual(launches.map(({ command }) => command), [alias, desktop.path]);
      assert.match(result.notice, /ChatGPT\.exe directly/);
      assert.equal(launches[0].options.cwd, undefined);
      assert.equal(launches[1].options.cwd, path.dirname(desktop.path));
      launches.forEach(assertWindowsCodexProxy);
    });
  }
});

test("App only reports how to enable the alias when both Store launches are denied", async (t) => {
  const root = temporaryDirectory(t);
  const desktop = windowsStoreCodexDescriptor(root);
  mockDesktopAlias(t, root, desktop);
  createWindowsStoreCodexExecutable(desktop);
  const launches = [];

  await assert.rejects(launch(desktop, {
    platform: "win32",
    routingMode: "app-only",
    runningCheck: () => false,
    environment: { LOCALAPPDATA: root },
    processSpawner: async (command) => {
      launches.push(command);
      throw Object.assign(new Error("Access denied"), { code: "EPERM" });
    },
    processRunner: async () => assert.fail("App only used Windows Store activation")
  }), (error) => {
    assert.match(error.message, /chatgpt-desktop\.exe/);
    assert.doesNotMatch(error.message, /whole device/i);
    return true;
  });
  assert.deepEqual(launches, [windowsStoreCodexAlias(root), desktop.path]);
});

test("App only propagates other alias launch errors without trying the protected executable", async (t) => {
  const root = temporaryDirectory(t);
  const desktop = windowsStoreCodexDescriptor(root);
  mockDesktopAlias(t, root, desktop);
  createWindowsStoreCodexExecutable(desktop);
  const error = Object.assign(new Error("Unexpected I/O error"), { code: "EIO" });
  const launches = [];

  await assert.rejects(launch(desktop, {
    platform: "win32",
    routingMode: "app-only",
    runningCheck: () => false,
    environment: { LOCALAPPDATA: root },
    processSpawner: async (command) => {
      launches.push(command);
      throw error;
    },
    processRunner: async () => assert.fail("App only used Windows Store activation")
  }), (actual) => actual === error);
  assert.deepEqual(launches, [windowsStoreCodexAlias(root)]);
});

test("App only selects the package GUI alias while ignoring a conflicting user alias and the CLI", async (t) => {
  const root = temporaryDirectory(t);
  const desktop = windowsStoreCodexDescriptor(root);
  const aliasDir = path.join(root, "Microsoft", "WindowsApps", "OpenAI.Codex_2p2nqsd0c76g0");
  const packageAlias = path.join(aliasDir, "chatgpt-desktop.exe");
  const cliAlias = path.join(aliasDir, "agent.exe");
  fs.mkdirSync(aliasDir, { recursive: true });
  fs.writeFileSync(packageAlias, "");
  fs.writeFileSync(cliAlias, "");
  t.mock.method(fs, "readlinkSync", (file) => {
    if (file === cliAlias) return path.join(path.dirname(desktop.path), "resources", "codex.exe");
    if (file === packageAlias) return desktop.path;
    return path.join(root, "OtherPackage", "ChatGPT.exe");
  });
  const launched = [];
  await launch(desktop, {
    platform: "win32",
    routingMode: "app-only",
    environment: { LOCALAPPDATA: root },
    runningCheck: () => false,
    processSpawner: async (command) => { launched.push(command); }
  });
  assert.deepEqual(launched, [packageAlias]);
});

test("An older Store desktop without aliases starts directly alongside an unrelated CLI", async (t) => {
  const root = temporaryDirectory(t);
  const executable = path.join(root, "app", "Codex.exe");
  fs.mkdirSync(path.dirname(executable));
  fs.writeFileSync(executable, "desktop");
  t.mock.method(fs, "existsSync", () => false);
  const environment = { LOCALAPPDATA: root, PATH: "" };
  const apps = registeredApps({ platform: "win32", environment, storeCodexRoot: root });
  const desktop = apps.find((app) => app.id === "registered:codex");
  assert.equal(desktop.path, executable);
  assert.match(desktop.launchHint, /No alias detected/);
  let launched;
  const launchOptions = {
    platform: "win32",
    routingMode: "app-only",
    environment,
    runningCheck: () => true,
    processRunner: async (_command, args, options) => {
      assert.match(Buffer.from(args[3], "base64").toString("utf16le"), /Get-Process -Name Codex/);
      assert.equal(options.env.TUNNELDECK_DESKTOP_IMAGE, executable);
      return { stdout: "" };
    },
    processSpawner: async (command, args, options) => { launched = { command, args, options }; }
  };
  await launch(desktop, launchOptions);
  assert.equal(launched.command, executable);
  assertWindowsCodexProxy(launched);
  await assert.rejects(launch(desktop, {
    ...launchOptions,
    processRunner: async () => ({ stdout: "running" }),
    processSpawner: async () => assert.fail("An existing GUI was launched again")
  }), /Fully quit the desktop app/);
});

test("Whole device opens the registered Store app without the versioned executable", async (t) => {
  const desktop = windowsStoreCodexDescriptor(temporaryDirectory(t));
  let activation;

  await launch(desktop, {
    platform: "win32",
    routingMode: "whole-device",
    processSpawner: async () => assert.fail("Whole device tried to run the Store executable directly"),
    processRunner: async (command, args, options) => { activation = { command, args, options }; }
  });

  assert.equal(path.win32.basename(activation.command), "powershell.exe");
  assert.deepEqual(activation.args.slice(0, 3), ["-NoProfile", "-NonInteractive", "-EncodedCommand"]);
  const script = Buffer.from(activation.args[3], "base64").toString("utf16le");
  assert.match(script, /Get-StartApps.*OpenAI\.Codex_2p2nqsd0c76g0!App/);
  assert.match(script, /Start-Process -FilePath \('shell:AppsFolder\\' \+ \$app\.AppID\)/);
  assert.equal(activation.options.env, undefined);
});

test("Whole device reports a failed Store activation and offers the Start menu", async (t) => {
  const desktop = windowsStoreCodexDescriptor(temporaryDirectory(t));

  await assert.rejects(launch(desktop, {
    platform: "win32",
    routingMode: "whole-device",
    processRunner: async () => { throw new Error("Shell activation failed"); }
  }), /Windows could not open the Microsoft Store app.*Start menu.*Whole device VPN/);
});

test("macOS desktop launches enable Node proxy routing for app WebSockets", async (t) => {
  const root = temporaryDirectory(t);
  const desktopPath = path.join(root, "ChatGPT.app");
  fs.mkdirSync(desktopPath);
  let launched;

  await launch({
    id: "registered:codex",
    displayName: "Codex",
    launchMode: "desktop",
    path: desktopPath
  }, {
    platform: "darwin",
    processSpawner: async (command, args, options) => {
      launched = { command, args, options };
    }
  });

  assert.equal(launched.command, "/usr/bin/open");
  assert.deepEqual(launched.args, [
    "-na",
    desktopPath,
    "--args",
    "--proxy-server=socks5://127.0.0.1:25344",
    "--proxy-bypass-list=localhost;127.0.0.1;::1;<local>"
  ]);
  assert.equal(launched.options.env.NODE_USE_ENV_PROXY, "1");
  assert.equal(launched.options.env.HTTPS_PROXY, "http://127.0.0.1:25345");
  assert.equal(launched.options.env.NO_PROXY, "localhost,127.0.0.1,::1,.local");
});

test("Windows Store executables are staged once for launching", (t) => {
  const { stageWindowsStoreExecutable } = require("../main/services/app-launcher");
  const root = temporaryDirectory(t);
  const source = path.join(root, "WindowsApps", "OpenAI.Codex_1", "app", "resources", "codex.exe");
  const staging = path.join(root, "staged");
  fs.mkdirSync(path.dirname(source), { recursive: true });
  fs.writeFileSync(source, "store-cli-binary");

  const first = stageWindowsStoreExecutable(source, staging);
  const second = stageWindowsStoreExecutable(source, staging);
  assert.equal(first, second);
  assert.equal(fs.readFileSync(first, "utf8"), "store-cli-binary");
});

test("Windows console fallback passes the Codex path through one command interpreter", () => {
  const executablePath = "C:\\Program Files\\OpenAI Codex\\codex.exe";
  const workingDirectory = "C:\\Users\\Example User\\project";
  const spec = windowsConsoleLaunchSpec(executablePath, {
    workingDirectory,
    windowsTerminal: null
  });

  assert.equal(spec.command, process.env.ComSpec || "cmd.exe");
  assert.deepEqual(spec.args, ["/d", "/k", executablePath]);
  assert.equal(spec.options.cwd, workingDirectory);
  assert.equal(spec.options.windowsHide, false);
  assert.equal(spec.args.includes("start"), false);
  assert.equal(spec.args.some((argument) => argument.includes(`"${executablePath}"`)), false);
});

test("Windows Terminal receives the Codex path as a separate argument", () => {
  const executablePath = "C:\\Program Files\\OpenAI Codex\\codex.exe";
  const workingDirectory = "C:\\Users\\Example User\\project";
  const terminalPath = "C:\\WindowsApps\\wt.exe";
  const spec = windowsConsoleLaunchSpec(executablePath, {
    workingDirectory,
    windowsTerminal: terminalPath
  });

  assert.equal(spec.command, terminalPath);
  assert.deepEqual(spec.args, ["-d", workingDirectory, executablePath]);
  assert.equal(spec.options.cwd, undefined);
});

test("Google Drive share links become public file download URLs", () => {
  assert.equal(
    googleDriveDownloadUrl("https://drive.google.com/file/d/abc123/view?usp=sharing"),
    "https://drive.google.com/uc?export=download&id=abc123"
  );
  assert.equal(
    googleDriveDownloadUrl("https://drive.google.com/open?id=xyz789"),
    "https://drive.google.com/uc?export=download&id=xyz789"
  );
  assert.throws(() => googleDriveDownloadUrl("https://example.com/latest.json"), /Google Drive share link/);
});

test("Update versions use semantic ordering", () => {
  assert.equal(isNewerVersion("0.2.1", "0.2.0"), true);
  assert.equal(isNewerVersion("1.0.0", "0.9.9"), true);
  assert.equal(isNewerVersion("0.2.0", "0.2.0"), false);
  assert.equal(isNewerVersion("0.1.9", "0.2.0"), false);
  assert.equal(isNewerVersion("0.3.0-beta.2", "0.3.0-beta.1"), true);
  assert.equal(isNewerVersion("0.3.0-beta.1", "0.3.0"), false);
});

test("Update manifest selects the current platform Google Drive file", () => {
  const manifest = {
    mac: { url: "https://drive.google.com/file/d/mac123/view" },
    windows: { url: "https://drive.google.com/file/d/win123/view" }
  };
  assert.equal(platformDownload(manifest, "darwin"), manifest.mac.url);
  assert.equal(platformDownload(manifest, "win32"), manifest.windows.url);
  assert.throws(
    () => platformDownload({ mac: { url: "https://example.com/app.dmg" } }, "darwin"),
    /Google Drive share link/
  );
});

test("UpdateService reports a newer release from a public manifest", async () => {
  const manifest = {
    version: "0.2.1",
    releaseNotes: "Safer profile switching.",
    mac: { url: "https://drive.google.com/file/d/mac123/view?usp=sharing" }
  };
  const service = new UpdateService({
    currentVersion: "0.2.0",
    manifestUrl: "https://drive.google.com/file/d/manifest123/view?usp=sharing",
    platform: "darwin",
    fetchImpl: async (url) => {
      assert.equal(url, "https://drive.google.com/uc?export=download&id=manifest123");
      return {
        ok: true,
        headers: { get: () => String(JSON.stringify(manifest).length) },
        text: async () => JSON.stringify(manifest)
      };
    }
  });

  const result = await service.check();
  assert.equal(result.available, true);
  assert.equal(result.latestVersion, "0.2.1");
  assert.equal(result.notes, "Safer profile switching.");
  assert.equal(result.downloadUrl, manifest.mac.url);
});

test("UpdateService does not require an installer URL when current", async () => {
  const service = new UpdateService({
    currentVersion: "0.2.0",
    manifestUrl: "https://drive.google.com/file/d/manifest123/view",
    platform: "win32",
    fetchImpl: async () => ({
      ok: true,
      headers: { get: () => null },
      text: async () => JSON.stringify({ version: "0.2.0" })
    })
  });

  const result = await service.check();
  assert.equal(result.available, false);
  assert.equal(result.downloadUrl, null);
});

test("RoutedInstallerService downloads, verifies and publishes an installer atomically", async (t) => {
  const root = temporaryDirectory(t);
  const payload = Buffer.from("signed disk image fixture");
  let verifiedPath;
  const service = new RoutedInstallerService({
    downloadDirectory: path.join(root, "downloads"),
    platform: "darwin",
    fetchImpl: async (url, options) => {
      assert.equal(url, "https://persistent.oaistatic.com/codex-app-prod/ChatGPT.dmg");
      assert.equal(options.redirect, "follow");
      return {
        ok: true,
        status: 200,
        url,
        headers: {
          get: (name) => name === "content-type"
            ? "application/x-apple-diskimage"
            : name === "content-length" ? String(payload.length) : null
        },
        body: Readable.from([payload])
      };
    },
    verifyImpl: async (filePath, platform) => {
      verifiedPath = filePath;
      assert.equal(platform, "darwin");
      assert.equal(fs.readFileSync(filePath, "utf8"), payload.toString());
    }
  });
  const installer = routedInstallerFor({
    id: "registered:codex",
    kind: "registered",
    launchMode: "desktop"
  }, { platform: "darwin" });

  const result = await service.download(installer);
  assert.equal(result.filePath, path.join(root, "downloads", "ChatGPT.dmg"));
  assert.equal(result.bytes, payload.length);
  assert.equal(fs.readFileSync(result.filePath, "utf8"), payload.toString());
  assert.equal(fs.existsSync(verifiedPath), false);
  assert.deepEqual(fs.readdirSync(path.dirname(result.filePath)), ["ChatGPT.dmg"]);
});

test("RoutedInstallerService rejects redirects away from the verified host", async (t) => {
  const root = temporaryDirectory(t);
  let verified = false;
  const service = new RoutedInstallerService({
    downloadDirectory: path.join(root, "downloads"),
    platform: "darwin",
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      url: "https://example.com/ChatGPT.dmg",
      headers: { get: () => "application/x-apple-diskimage" },
      body: Readable.from(["untrusted"])
    }),
    verifyImpl: async () => { verified = true; }
  });
  const installer = routedInstallerFor({
    id: "registered:codex",
    kind: "registered",
    launchMode: "desktop"
  }, { platform: "darwin" });

  await assert.rejects(() => service.download(installer), /verified HTTPS source/);
  assert.equal(verified, false);
  assert.deepEqual(fs.readdirSync(path.join(root, "downloads")), []);
});

test("Routed installer URL, filename and Gatekeeper checks fail closed", () => {
  assert.equal(
    parseAllowedUrl("https://persistent.oaistatic.com/codex-app-prod/ChatGPT.dmg", ["persistent.oaistatic.com"]).hostname,
    "persistent.oaistatic.com"
  );
  assert.throws(() => parseAllowedUrl("http://persistent.oaistatic.com/ChatGPT.dmg", ["persistent.oaistatic.com"]), /verified HTTPS source/);
  assert.throws(() => safeFileName("../ChatGPT.dmg"), /filename is invalid/);
  assert.throws(
    () => verifyMacDiskImage("/tmp/ChatGPT.dmg", () => ({ status: 1 })),
    /could not verify/
  );
  let invocation;
  verifyMacDiskImage("/tmp/ChatGPT.dmg", (command, args) => {
    invocation = { command, args };
    return { status: 0 };
  });
  assert.equal(invocation.command, "/usr/sbin/spctl");
  assert.equal(invocation.args.at(-1), "/tmp/ChatGPT.dmg");
});
