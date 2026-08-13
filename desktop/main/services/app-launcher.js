const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn, spawnSync } = require("node:child_process");

const desktopCandidates = {
  darwin: {
    codex: ["/Applications/Codex.app"],
    claude: ["/Applications/Claude.app"]
  },
  win32: {
    codex: [
      path.join(process.env.LOCALAPPDATA || "", "Programs", "Codex", "Codex.exe"),
      path.join(process.env.LOCALAPPDATA || "", "Programs", "OpenAI", "Codex", "Codex.exe"),
      path.join(process.env.LOCALAPPDATA || "", "Microsoft", "WindowsApps", "Codex.exe"),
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

function codexCliCandidates({ platform = process.platform, environment = process.env, homeDirectory = os.homedir() } = {}) {
  const executableNames = platform === "win32" ? ["codex.exe", "codex.cmd", "codex.bat"] : ["codex"];
  const pathCandidates = String(environment.PATH || "")
    .split(path.delimiter)
    .filter(Boolean)
    .flatMap((directory) => executableNames.map((name) => path.join(directory, name)));
  const configured = environment.TUNNELDECK_CODEX_CLI_PATH
    ? [path.resolve(environment.TUNNELDECK_CODEX_CLI_PATH)]
    : [];
  const known = platform === "darwin"
    ? [
        path.join(homeDirectory, ".local", "bin", "codex"),
        path.join(homeDirectory, ".volta", "bin", "codex"),
        path.join(homeDirectory, ".asdf", "shims", "codex"),
        path.join(homeDirectory, ".bun", "bin", "codex"),
        path.join(homeDirectory, "Library", "pnpm", "codex"),
        "/opt/homebrew/bin/codex",
        "/usr/local/bin/codex",
        "/Applications/ChatGPT.app/Contents/Resources/codex",
        "/Applications/Codex.app/Contents/Resources/codex"
      ]
    : platform === "win32"
      ? [
          path.join(environment.APPDATA || "", "npm", "codex.cmd"),
          path.join(environment.LOCALAPPDATA || "", "Programs", "Codex", "codex.exe"),
          path.join(environment.USERPROFILE || homeDirectory, ".local", "bin", "codex.exe")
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

function registeredApps(options = {}) {
  const platform = options.platform || process.platform;
  const platformCandidates = desktopCandidates[platform] || {};
  const apps = [];
  for (const [id, paths] of Object.entries(platformCandidates)) {
    apps.push({
      id: `registered:${id}`,
      displayName: id[0].toUpperCase() + id.slice(1),
      kind: "registered",
      launchMode: "desktop",
      path: paths.find((candidate) => candidate && fs.existsSync(candidate)) || null,
      compatibilityLabel: "Verified route"
    });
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

function proxyEnvironment() {
  return {
    ...process.env,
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

function shellQuote(value) {
  return `'${String(value).replaceAll("'", `'\\''`)}'`;
}

function launchCodexCli(appDescriptor, { workingDirectory, launcherDirectory } = {}) {
  if (!workingDirectory || !fs.statSync(workingDirectory).isDirectory()) {
    throw new Error("Choose a valid project folder for Codex CLI.");
  }
  const environment = proxyEnvironment();
  if (process.platform === "darwin") {
    if (!launcherDirectory) throw new Error("Codex CLI launcher storage is unavailable.");
    fs.mkdirSync(launcherDirectory, { recursive: true, mode: 0o700 });
    const launcherPath = path.join(launcherDirectory, `codex-cli-${Date.now()}-${process.pid}.command`);
    const script = [
      "#!/bin/zsh",
      `rm -f -- ${shellQuote(launcherPath)}`,
      `export HTTP_PROXY=${shellQuote(environment.HTTP_PROXY)}`,
      `export HTTPS_PROXY=${shellQuote(environment.HTTPS_PROXY)}`,
      `export ALL_PROXY=${shellQuote(environment.ALL_PROXY)}`,
      `export NO_PROXY=${shellQuote(environment.NO_PROXY)}`,
      `export http_proxy=${shellQuote(environment.http_proxy)}`,
      `export https_proxy=${shellQuote(environment.https_proxy)}`,
      `export all_proxy=${shellQuote(environment.all_proxy)}`,
      `export no_proxy=${shellQuote(environment.no_proxy)}`,
      `cd -- ${shellQuote(workingDirectory)} || exit 1`,
      `exec ${shellQuote(appDescriptor.path)}`,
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
    const commandInterpreter = process.env.ComSpec || "cmd.exe";
    const command = /\.(cmd|bat)$/i.test(appDescriptor.path)
      ? `call "${appDescriptor.path}"`
      : `"${appDescriptor.path}"`;
    const child = spawn(commandInterpreter, ["/d", "/k", command], {
      cwd: workingDirectory,
      detached: true,
      stdio: "ignore",
      env: environment,
      windowsHide: false
    });
    child.on("error", () => {});
    child.unref();
    return;
  }
  throw new Error("Codex CLI launch is currently available on macOS and Windows.");
}

function launch(appDescriptor, options = {}) {
  if (!appDescriptor?.path || !fs.existsSync(appDescriptor.path)) {
    throw new Error(`${appDescriptor?.displayName || "The selected app"} was not found.`);
  }
  if (appDescriptor.launchMode === "cli") {
    launchCodexCli(appDescriptor, options);
    return;
  }
  const proxyArguments = [
    "--proxy-server=socks5://127.0.0.1:25344",
    "--proxy-bypass-list=localhost;127.0.0.1;::1;<local>"
  ];
  const environment = proxyEnvironment();

  let command = appDescriptor.path;
  let args = proxyArguments;
  if (process.platform === "darwin" && appDescriptor.path.endsWith(".app")) {
    command = "/usr/bin/open";
    args = ["-na", appDescriptor.path, "--args", ...proxyArguments];
  }
  const child = spawn(command, args, { detached: true, stdio: "ignore", env: environment, windowsHide: false });
  child.on("error", () => {});
  child.unref();
}

function isRunning(appDescriptor) {
  if (!appDescriptor?.path || appDescriptor.launchMode === "cli") return false;
  if (process.platform === "darwin") {
    const marker = appDescriptor.path.endsWith(".app")
      ? `${appDescriptor.path}/Contents/MacOS/`
      : appDescriptor.path;
    return spawnSync("/usr/bin/pgrep", ["-f", marker], { stdio: "ignore" }).status === 0;
  }
  if (process.platform === "win32") {
    const imageName = path.basename(appDescriptor.path);
    const result = spawnSync("tasklist", ["/FI", `IMAGENAME eq ${imageName}`, "/FO", "CSV", "/NH"], {
      encoding: "utf8",
      windowsHide: true
    });
    return result.status === 0 && result.stdout.toLowerCase().includes(`"${imageName.toLowerCase()}"`);
  }
  return false;
}

function quit(appDescriptor) {
  if (!isRunning(appDescriptor)) return;
  if (process.platform === "darwin") {
    const marker = appDescriptor.path.endsWith(".app")
      ? `${appDescriptor.path}/Contents/MacOS/`
      : appDescriptor.path;
    spawnSync("/usr/bin/pkill", ["-TERM", "-f", marker], { stdio: "ignore" });
    return;
  }
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/IM", path.basename(appDescriptor.path), "/T", "/F"], {
      stdio: "ignore",
      windowsHide: true
    });
  }
}

module.exports = {
  codexCliCandidates,
  detectCodexCli,
  registeredApps,
  launch,
  isRunning,
  quit
};
