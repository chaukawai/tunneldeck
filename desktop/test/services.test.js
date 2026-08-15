const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { ConfigStore } = require("../main/services/config-store");
const { AppStore } = require("../main/services/app-store");
const {
  detectCodexCli,
  launch,
  registeredApps,
  windowsConsoleLaunchSpec
} = require("../main/services/app-launcher");
const {
  UpdateService,
  googleDriveDownloadUrl,
  isNewerVersion,
  platformDownload
} = require("../main/services/update-service");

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

test("Microsoft Store Codex desktop and CLI are detected from the package root", (t) => {
  const root = temporaryDirectory(t);
  const desktopPath = path.join(root, "app", "ChatGPT.exe");
  const cliPath = path.join(root, "app", "resources", "codex.exe");
  fs.mkdirSync(path.dirname(desktopPath), { recursive: true });
  fs.mkdirSync(path.dirname(cliPath), { recursive: true });
  fs.writeFileSync(desktopPath, "desktop");
  fs.writeFileSync(cliPath, "cli");

  const apps = registeredApps({
    platform: "win32",
    environment: { PATH: "" },
    homeDirectory: path.join(root, "empty-home"),
    storeCodexRoot: root
  });

  assert.equal(apps.find((app) => app.id === "registered:codex")?.path, desktopPath);
  assert.equal(apps.find((app) => app.id === "registered:codex-cli")?.path, cliPath);
});

test("Microsoft Store Codex launches directly with proxy settings", async (t) => {
  const root = temporaryDirectory(t);
  const desktopPath = path.join(root, "WindowsApps", "OpenAI.Codex_1", "app", "ChatGPT.exe");
  fs.mkdirSync(path.dirname(desktopPath), { recursive: true });
  fs.writeFileSync(desktopPath, "desktop");
  let launched;

  await launch({
    id: "registered:codex",
    displayName: "Codex",
    launchMode: "desktop",
    path: desktopPath
  }, {
    platform: "win32",
    processSpawner: async (command, args, options) => {
      launched = { command, args, options };
    }
  });

  assert.equal(launched.command, desktopPath);
  assert.deepEqual(launched.args, [
    "--proxy-server=socks5://127.0.0.1:25344",
    "--proxy-bypass-list=localhost;127.0.0.1;::1;<local>"
  ]);
  assert.equal(launched.options.cwd, path.dirname(desktopPath));
  assert.equal(launched.options.windowsHide, false);
  assert.equal(launched.options.env.HTTP_PROXY, "http://127.0.0.1:25345");
  assert.equal(launched.options.env.HTTPS_PROXY, "http://127.0.0.1:25345");
  assert.equal(launched.options.env.ALL_PROXY, "socks5://127.0.0.1:25344");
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
