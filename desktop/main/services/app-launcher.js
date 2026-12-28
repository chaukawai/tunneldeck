const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFile, spawn, spawnSync } = require("node:child_process");
const { promisify } = require("node:util");

const runFile = promisify(execFile);
const CODEX_PACKAGE_FAMILY = "OpenAI.Codex_2p2nqsd0c76g0";
const CODEX_STORE_APP_ID = `${CODEX_PACKAGE_FAMILY}!App`;

const desktopCandidates = {
  darwin: {
    codex: ["/Applications/Codex.app", "/Applications/ChatGPT.app"],
    claude: ["/Applications/Claude.app"]
  },
  win32: {
    codex: [
      path.join(process.env.LOCALAPPDATA || "", "Programs", "Codex", "Codex.exe"),
      path.join(process.env.LOCALAPPDATA || "", "Programs", "OpenAI", "Codex", "Codex.exe"),
      path.join(process.env.ProgramFiles || "", "Codex", "Codex.exe"),
      path.join(process.env["ProgramFiles(x86)"] || "", "Codex", "Codex.exe")
    ],
    claude: [
      path.join(process.env.LOCALAPPDATA || "", "Programs", "Claude", "Claude.exe"),
      path.join(process.env.LOCALAPPDATA || "", "Microsoft", "WindowsApps", "Claude.exe"),
      path.join(process.env.ProgramFiles || "", "Claude", "Claude.exe"),
      path.join(process.env["ProgramFiles(x86)"] || "", "Claude", "Claude.exe")
    ]
  }
};

const routedInstallers = {
  darwin: {
    "registered:codex": {
      platform: "darwin",
      url: "https://persistent.oaistatic.com/codex-app-prod/ChatGPT.dmg",
      fileName: "ChatGPT.dmg",
      allowedHosts: ["persistent.oaistatic.com"],
      contentTypes: ["application/x-apple-diskimage", "application/octet-stream"],
      presentation: {
        title: "Codex updater uses the usual network",
        message: "Download the official macOS installer through the live tunnel instead.",
        unavailableMessage: "Start a healthy tunnel to download the official macOS installer.",
        actionLabel: "Download via tunnel"
      }
    }
  }
};

const APPX_PACKAGES_KEY =
  "HKCU\\Software\\Classes\\Local Settings\\Software\\Microsoft\\Windows\\CurrentVersion\\AppModel\\Repository\\Packages";

let cachedWindowsStoreCodexRoot;

function existingFile(candidate) {
  if (!candidate) return false;
  try {
    return fs.statSync(candidate).isFile();
  } catch {
    return false;
  }
}

function nestedCodexCandidates(homeDirectory, platform) {
  if (platform === "win32") return [];
  const versionsDirectory = path.join(homeDirectory, ".nvm", "versions", "node");
  try {
    return fs.readdirSync(versionsDirectory, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => path.join(versionsDirectory, entry.name, "bin", "codex"));
  } catch {
    return [];
  }
}

function resolveWindowsStoreCodexRoot({ platform = process.platform, storeCodexRoot } = {}) {
  if (storeCodexRoot) return storeCodexRoot;
  if (platform !== "win32") return null;
  if (cachedWindowsStoreCodexRoot && fs.existsSync(cachedWindowsStoreCodexRoot)) return cachedWindowsStoreCodexRoot;
  if (cachedWindowsStoreCodexRoot === null) return null;

  const listed = spawnSync("reg", ["query", APPX_PACKAGES_KEY], {
    encoding: "utf8",
    windowsHide: true,
    timeout: 5000
  });
  if (listed.status !== 0) {
    cachedWindowsStoreCodexRoot = null;
    return null;
  }

  const packageKeys = String(listed.stdout || "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => /\\OpenAI\.Codex_/i.test(line))
    .sort((left, right) => left.localeCompare(right, "en", { numeric: true }))
    .reverse();

  for (const packageKey of packageKeys) {
    const queried = spawnSync("reg", ["query", packageKey, "/v", "PackageRootFolder"], {
      encoding: "utf8",
      windowsHide: true,
      timeout: 5000
    });
    const match = String(queried.stdout || "").match(/PackageRootFolder\s+REG_\w+\s+(.+)$/im);
    const root = match?.[1]?.trim();
    if (root && fs.existsSync(root)) {
      cachedWindowsStoreCodexRoot = root;
      return root;
    }
  }

  cachedWindowsStoreCodexRoot = null;
  return null;
}

function windowsStoreCodexAlias(environment = process.env) {
  const localData = environment.LOCALAPPDATA;
  if (!localData || !path.isAbsolute(localData)) return null;
  const directory = path.join(localData, "Microsoft", "WindowsApps");
  const packageDirectory = path.join(directory, CODEX_PACKAGE_FAMILY);
  const candidates = [path.join(directory, "chatgpt-desktop.exe")];
  try {
    // Package-specific aliases can also exist without a default user alias.
    for (const name of fs.readdirSync(packageDirectory)) {
      if (name.toLowerCase().endsWith(".exe")) candidates.push(path.join(packageDirectory, name));
    }
  } catch {
    // The package directory is optional.
  }
  for (const alias of candidates) {
    // AppExecLink may fail stat/exists checks. Match its actual GUI image,
    // excluding the CLI under resources and other packages' aliases.
    try {
      const target = fs.readlinkSync(alias);
      if (/[\\/]WindowsApps[\\/]OpenAI\.Codex_[^\\/]+__2p2nqsd0c76g0[\\/]app[\\/](ChatGPT|Codex)\.exe$/i.test(target)) {
        return { alias, target };
      }
    } catch {
      // Ignore unavailable links and regular files.
    }
  }
  return null;
}

function windowsStoreCodexDesktop(options) {
  const link = windowsStoreCodexAlias(options.environment);
  if (link) {
    return { path: link.target, launchHint: `Alias detected · ${path.basename(link.alias)}` };
  }
  const root = resolveWindowsStoreCodexRoot(options);
  if (!root) return null;
  // The older GUI was Codex.exe. Newer builds can still ship a stub by that name.
  const imagePath = ["ChatGPT.exe", "Codex.exe"].map((name) => path.join(root, "app", name)).find(existingFile);
  return imagePath ? { path: imagePath, launchHint: "No alias detected · Direct launch" } : null;
}

function windowsStoreCodexCliPath(options = {}) {
  const root = resolveWindowsStoreCodexRoot(options);
  return root ? path.join(root, "app", "resources", "codex.exe") : null;
}

function isWindowsStorePath(candidate) {
  if (!candidate) return false;
  const normalized = path.normalize(String(candidate)).toLowerCase();
  return normalized.includes(`${path.sep}windowsapps${path.sep}`);
}

function stageWindowsStoreExecutable(sourcePath, stagingDirectory) {
  if (!stagingDirectory) {
    throw new Error("Codex launcher storage is unavailable.");
  }
  fs.mkdirSync(stagingDirectory, { recursive: true });
  const stagedPath = path.join(stagingDirectory, `staged-${path.basename(sourcePath).toLowerCase()}`);
  const metaPath = `${stagedPath}.meta.json`;
  const stat = fs.statSync(sourcePath);
  const signature = { sourcePath, size: stat.size, mtimeMs: stat.mtimeMs };
  try {
    const previous = JSON.parse(fs.readFileSync(metaPath, "utf8"));
    if (
      previous.sourcePath === signature.sourcePath
      && previous.size === signature.size
      && previous.mtimeMs === signature.mtimeMs
      && fs.existsSync(stagedPath)
    ) {
      return stagedPath;
    }
  } catch {}
  fs.copyFileSync(sourcePath, stagedPath);
  fs.writeFileSync(metaPath, JSON.stringify(signature));
  return stagedPath;
}

function spawnDetached(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      ...options,
      detached: true,
      stdio: "ignore"
    });
    child.once("error", reject);
    child.once("spawn", () => {
      child.unref();
      resolve(child);
    });
  });
}

function runWindowsScript(script, execute = runFile, options = {}) {
  const systemRoot = process.env.SystemRoot || "C:\\Windows";
  const powershell = path.win32.join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const encoded = Buffer.from(script, "utf16le").toString("base64");
  return execute(powershell, ["-NoProfile", "-NonInteractive", "-EncodedCommand", encoded], {
    windowsHide: true,
    timeout: 10_000,
    ...options
  });
}

async function activateWindowsStoreCodex(execute) {
  const script = String.raw`
    $ErrorActionPreference = 'Stop'
    $app = Get-StartApps | Where-Object AppID -eq '${CODEX_STORE_APP_ID}' | Select-Object -First 1
    if (-not $app) { exit 1 }
    Start-Process -FilePath ('shell:AppsFolder\' + $app.AppID)
  `;
  try {
    await runWindowsScript(script, execute);
    return { notice: "Windows was asked to open the desktop app. The Whole device VPN is connected." };
  } catch {
    throw new Error("Windows could not open the Microsoft Store app. Open ChatGPT from the Start menu while the Whole device VPN is connected.");
  }
}

async function launchWindowsStoreCodex(appDescriptor, args, env, options) {
  const start = options.processSpawner || spawnDetached;
  const link = windowsStoreCodexAlias(options.environment);
  const launchOptions = { env, windowsHide: false };
  const unavailable = ["ENOENT", "EPERM", "EACCES"];
  if (link) {
    try {
      // Use CreateProcess on the registered alias so the app receives both
      // Chromium switches and the proxy environment for its child processes.
      await start(link.alias, args, launchOptions);
      return { notice: `Started ${path.basename(link.alias)} with App only proxy settings.` };
    } catch (error) {
      if (!unavailable.includes(error.code)) throw error;
    }
  }

  const executable = link?.target || appDescriptor.path;
  try {
    await start(executable, args, { ...launchOptions, cwd: path.dirname(executable) });
    return { notice: `Started ${path.basename(executable)} directly with App only proxy settings.` };
  } catch (error) {
    if (!unavailable.includes(error.code)) throw error;
    throw new Error("Windows blocked launch. Update the desktop app and enable chatgpt-desktop.exe in Windows Settings → App execution aliases.");
  }
}

function codexCliCandidates({
  platform = process.platform,
  environment = process.env,
  homeDirectory = os.homedir(),
  storeCodexRoot
} = {}) {
  const executableNames = platform === "win32"
    ? ["codex.exe", "codex.cmd", "codex.bat", "codex-x86_64-pc-windows-msvc.exe"]
    : ["codex"];
  const pathCandidates = String(environment.PATH || "")
    .split(path.delimiter)
    .filter(Boolean)
    .flatMap((directory) => executableNames.map((name) => path.join(directory, name)));
  const configured = environment.TUNNELDECK_CODEX_CLI_PATH
    ? [path.resolve(environment.TUNNELDECK_CODEX_CLI_PATH)]
    : [];
  const storeCli = platform === "win32" ? windowsStoreCodexCliPath({ platform, storeCodexRoot }) : null;
  const known = platform === "darwin"
    ? [
        path.join(homeDirectory, ".local", "bin", "codex"),
        path.join(homeDirectory, ".volta", "bin", "codex"),
        path.join(homeDirectory, ".asdf", "shims", "codex"),
        path.join(homeDirectory, ".bun", "bin", "codex"),
        path.join(homeDirectory, "Library", "pnpm", "codex"),
        "/opt/homebrew/bin/codex",
        "/usr/local/bin/codex",
        // Finder and the update helper do not inherit the user's shell PATH.
        ...["ChatGPT", "Codex"].flatMap((name) => [
          `/Applications/${name}.app/Contents/Resources/codex`,
          `/Applications/${name}.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex`
        ])
      ]
    : platform === "win32"
      ? [
          ...(environment.LOCALAPPDATA ? [path.join(environment.LOCALAPPDATA, "Programs", "OpenAI", "Codex", "bin", "codex.exe")] : []),
          path.join(environment.APPDATA || "", "npm", "codex.cmd"),
          path.join(environment.LOCALAPPDATA || "", "Programs", "Codex", "codex.exe"),
          path.join(environment.USERPROFILE || homeDirectory, ".local", "bin", "codex.exe"),
          ...(storeCli ? [storeCli] : [])
        ]
      : [
          path.join(homeDirectory, ".local", "bin", "codex"),
          path.join(homeDirectory, ".volta", "bin", "codex"),
          path.join(homeDirectory, ".asdf", "shims", "codex"),
          "/usr/local/bin/codex",
          "/usr/bin/codex"
        ];
  return [...new Set([...configured, ...pathCandidates, ...known, ...nestedCodexCandidates(homeDirectory, platform)])];
}

function detectCodexCli(options = {}) {
  return codexCliCandidates(options).find(existingFile) || null;
}

function routedInstallerFor(appDescriptor, { platform = process.platform } = {}) {
  if (!appDescriptor || appDescriptor.kind !== "registered" || appDescriptor.launchMode !== "desktop") {
    return null;
  }
  return routedInstallers[platform]?.[appDescriptor.id] || null;
}

function registeredApps(options = {}) {
  const platform = options.platform || process.platform;
  const platformCandidates = desktopCandidates[platform] || {};
  const apps = [];
  for (const [id, paths] of Object.entries(platformCandidates)) {
    const installedPath = paths.find((candidate) => fs.existsSync(candidate)) || null;
    const storeApp = !installedPath && platform === "win32" && id === "codex"
      ? windowsStoreCodexDesktop({ ...options, platform })
      : null;
    const appDescriptor = {
      id: `registered:${id}`,
      displayName: id[0].toUpperCase() + id.slice(1),
      kind: "registered",
      launchMode: "desktop",
      path: installedPath || storeApp?.path || null,
      ...(platform === "darwin" && id === "codex" && installedPath ? { companionProxy: true } : {}),
      ...(storeApp ? { windowsStoreApp: true, launchHint: storeApp.launchHint } : {}),
      compatibilityLabel: storeApp ? "Microsoft Store app" : "Verified route"
    };
    const routedInstaller = routedInstallerFor(appDescriptor, { platform });
    if (routedInstaller) appDescriptor.routedInstaller = { ...routedInstaller.presentation };
    apps.push(appDescriptor);
    if (id === "codex") {
      apps.push({
        id: "registered:codex-cli",
        displayName: "Codex CLI",
        kind: "registered",
        launchMode: "cli",
        path: detectCodexCli({ ...options, platform }),
        compatibilityLabel: "Verified CLI route"
      });
    }
  }
  return apps;
}

function proxyVariables() {
  return {
    NODE_USE_ENV_PROXY: "1",
    HTTP_PROXY: "http://127.0.0.1:25345",
    HTTPS_PROXY: "http://127.0.0.1:25345",
    ALL_PROXY: "socks5://127.0.0.1:25344",
    NO_PROXY: "localhost,127.0.0.1,::1,.local",
    http_proxy: "http://127.0.0.1:25345",
    https_proxy: "http://127.0.0.1:25345",
    all_proxy: "socks5://127.0.0.1:25344",
    no_proxy: "localhost,127.0.0.1,::1,.local"
  };
}

function proxyEnvironment() {
  return { ...process.env, ...proxyVariables() };
}

function shellQuote(value) {
  return `'${String(value).replaceAll("'", `'\\''`)}'`;
}

function findWindowsTerminal() {
  if (process.platform !== "win32") return null;
  const result = spawnSync("where", ["wt.exe"], { encoding: "utf8", windowsHide: true });
  if (result.status !== 0) return null;
  const candidate = String(result.stdout || "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find(Boolean);
  return candidate && existingFile(candidate) ? candidate : null;
}

function windowsConsoleLaunchSpec(executablePath, { workingDirectory, windowsTerminal } = {}) {
  if (windowsTerminal) {
    return {
      command: windowsTerminal,
      args: ["-d", workingDirectory, executablePath],
      options: { windowsHide: false }
    };
  }

  return {
    command: process.env.ComSpec || "cmd.exe",
    args: ["/d", "/k", executablePath],
    options: { cwd: workingDirectory, windowsHide: false }
  };
}

async function launchWindowsConsole(executablePath, { workingDirectory, environment }) {
  const windowsTerminal = findWindowsTerminal();
  const spec = windowsConsoleLaunchSpec(executablePath, { workingDirectory, windowsTerminal });
  await spawnDetached(spec.command, spec.args, { ...spec.options, env: environment });
}

async function launchCodexCli(appDescriptor, { workingDirectory, launcherDirectory, stagingDirectory, routingMode } = {}) {
  if (!workingDirectory || !fs.statSync(workingDirectory).isDirectory()) {
    throw new Error("Choose a valid project folder for Codex CLI.");
  }
  const environment = routingMode === "whole-device" ? { ...process.env } : proxyEnvironment();
  let executablePath = appDescriptor.path;
  if (process.platform === "win32" && isWindowsStorePath(executablePath)) {
    executablePath = stageWindowsStoreExecutable(
      executablePath,
      stagingDirectory || launcherDirectory
    );
  }
  if (process.platform === "darwin") {
    if (!launcherDirectory) throw new Error("Codex CLI launcher storage is unavailable.");
    fs.mkdirSync(launcherDirectory, { recursive: true, mode: 0o700 });
    const launcherPath = path.join(launcherDirectory, `codex-cli-${Date.now()}-${process.pid}.command`);
    const script = [
      "#!/bin/zsh",
      `rm -f -- ${shellQuote(launcherPath)}`,
      ...(routingMode === "whole-device" ? [] : Object.entries(proxyVariables())
        .map(([key, value]) => `export ${key}=${shellQuote(value)}`)),
      `cd -- ${shellQuote(workingDirectory)} || exit 1`,
      `exec ${shellQuote(executablePath)}`,
      ""
    ].join("\n");
    fs.writeFileSync(launcherPath, script, { mode: 0o700 });
    const result = spawnSync("/usr/bin/open", ["-a", "Terminal", launcherPath], { stdio: "ignore" });
    if (result.status !== 0) {
      fs.rmSync(launcherPath, { force: true });
      throw new Error("Terminal could not open Codex CLI.");
    }
    return;
  }
  if (process.platform === "win32") {
    await launchWindowsConsole(executablePath, { workingDirectory, environment });
    return;
  }
  throw new Error("Codex CLI launch is currently available on macOS and Windows.");
}

async function launch(appDescriptor, options = {}) {
  const platform = options.platform || process.platform;
  const windowsStoreApp = platform === "win32" && appDescriptor?.id === "registered:codex" && appDescriptor.windowsStoreApp;
  if (windowsStoreApp && options.routingMode === "whole-device") {
    return activateWindowsStoreCodex(options.processRunner);
  }
  if (!appDescriptor?.path || (!windowsStoreApp && !fs.existsSync(appDescriptor.path))) {
    throw new Error(`${appDescriptor?.displayName || "The selected app"} was not found.`);
  }
  if (appDescriptor.launchMode === "cli") {
    await launchCodexCli(appDescriptor, options);
    return;
  }
  if (!await prepareDesktopLaunch(appDescriptor, platform, options)) return { canceled: true };
  const proxyArguments = options.routingMode === "whole-device" ? [] : [
    "--proxy-server=socks5://127.0.0.1:25344",
    "--proxy-bypass-list=localhost;127.0.0.1;::1;<local>"
  ];
  const environment = options.routingMode === "whole-device" ? { ...process.env } : proxyEnvironment();
  if (windowsStoreApp) {
    return launchWindowsStoreCodex(appDescriptor, proxyArguments, environment, options);
  }

  let command = appDescriptor.path;
  let args = proxyArguments;
  if (platform === "darwin" && appDescriptor.path.endsWith(".app")) {
    command = "/usr/bin/open";
    args = ["-na", appDescriptor.path, "--args", ...proxyArguments];
  }
  const processSpawner = options.processSpawner || spawnDetached;
  try {
    await processSpawner(command, args, { env: environment, windowsHide: false });
  } catch (error) {
    if (platform !== "win32" || !["EPERM", "EACCES"].includes(error?.code)) throw error;
    throw new Error(`Windows blocked launching ${path.basename(command)}. Check that you can open the selected application from Windows.`);
  }
}

async function windowsImageRunning(appDescriptor) {
  const name = path.basename(appDescriptor.path);
  try {
    const { stdout } = await runFile("tasklist", ["/FI", `IMAGENAME eq ${name}`, "/FO", "CSV", "/NH"], {
      windowsHide: true, timeout: 5000
    });
    return stdout.toLowerCase().includes(`"${name.toLowerCase()}"`);
  } catch {
    // Fall through to the exact process check if tasklist isn't available.
    return true;
  }
}

// Desktop and CLI builds can share an image name. Recheck the path and
// session after confirmation, and never terminate a whole process tree.
async function windowsDesktopState(appDescriptor, execute, { stop = false } = {}) {
  const script = `
    $ErrorActionPreference = 'Stop'
    $session = (Get-Process -Id $PID).SessionId
    $name = [IO.Path]::GetFileNameWithoutExtension($env:TUNNELDECK_DESKTOP_IMAGE)
    function Get-DesktopProcess {
      Get-Process | Where-Object { $_.ProcessName -eq $name -and $_.SessionId -eq $session } |
        Where-Object {
          if (-not $_.Path -and -not $_.HasExited) { throw 'Cannot verify executable path' }
          $_.Path -eq $env:TUNNELDECK_DESKTOP_IMAGE
        }
    }
    ${stop ? `
      $desktop = @(Get-DesktopProcess)
      $desktop | Stop-Process -Force -ErrorAction SilentlyContinue
      $timer = [Diagnostics.Stopwatch]::StartNew()
      while ($timer.ElapsedMilliseconds -lt 5000 -and (Get-DesktopProcess)) {
        Start-Sleep -Milliseconds 150
      }
    ` : ""}
    if (Get-DesktopProcess) { Write-Output 'running' } else { Write-Output 'stopped' }
  `;
  try {
    const { stdout } = await runWindowsScript(script, execute, {
      env: { ...process.env, TUNNELDECK_DESKTOP_IMAGE: appDescriptor.path }
    });
    const state = stdout.trim();
    if (state === "running" || state === "stopped") return state;
  } catch {
    // Do not expose encoded PowerShell commands or local paths.
  }
  throw new Error("Windows could not check the desktop process. Quit the app from the system tray and retry.");
}

async function prepareDesktopLaunch(appDescriptor, platform, options) {
  if (platform !== "win32" && platform !== "darwin") return true;
  if (platform === "win32") {
    const imageRunning = options.runningCheck || windowsImageRunning;
    if (!await imageRunning(appDescriptor)) return true;
    if (await windowsDesktopState(appDescriptor, options.processRunner) === "stopped") return true;
  } else if (!macRunning(appDescriptor)) {
    return true;
  }

  if (!options.confirmRestart) {
    throw new Error("Fully quit the desktop app, then launch it here to apply the current routing settings.");
  }
  if (!await options.confirmRestart()) return false;

  if (platform === "win32") {
    const state = await windowsDesktopState(appDescriptor, options.processRunner, { stop: true });
    if (state === "stopped") return true;
  } else {
    spawnSync("/usr/bin/pkill", ["-TERM", "-f", macProcessMarker(appDescriptor)], { stdio: "ignore" });
    const deadline = Date.now() + 5_000;
    while (macRunning(appDescriptor) && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
    if (!macRunning(appDescriptor)) return true;
  }
  throw new Error(`${appDescriptor.displayName} did not close. Quit it manually, then try again.`);
}

function macProcessMarker(appDescriptor) {
  return appDescriptor.path.endsWith(".app")
    ? `${appDescriptor.path}/Contents/MacOS/`
    : appDescriptor.path;
}

function macRunning(appDescriptor) {
  return spawnSync("/usr/bin/pgrep", ["-f", macProcessMarker(appDescriptor)], { stdio: "ignore" }).status === 0;
}

module.exports = {
  codexCliCandidates,
  detectCodexCli,
  resolveWindowsStoreCodexRoot,
  isWindowsStorePath,
  stageWindowsStoreExecutable,
  windowsConsoleLaunchSpec,
  registeredApps,
  routedInstallerFor,
  launch
};
