const fs = require("node:fs");
const path = require("node:path");
const { spawn, spawnSync } = require("node:child_process");

const candidates = {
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

function registeredApps() {
  const platformCandidates = candidates[process.platform] || {};
  return Object.entries(platformCandidates).map(([id, paths]) => ({
    id: `registered:${id}`,
    displayName: id[0].toUpperCase() + id.slice(1),
    kind: "registered",
    path: paths.find((candidate) => candidate && fs.existsSync(candidate)) || null,
    compatibilityLabel: "Verified route"
  }));
}

function launch(appDescriptor) {
  if (!appDescriptor?.path || !fs.existsSync(appDescriptor.path)) {
    throw new Error(`${appDescriptor?.displayName || "The selected app"} was not found. Choose a custom application instead.`);
  }
  const proxyArguments = [
    "--proxy-server=socks5://127.0.0.1:25344",
    "--proxy-bypass-list=localhost;127.0.0.1;::1;<local>"
  ];
  const environment = {
    ...process.env,
    HTTP_PROXY: "http://127.0.0.1:25345",
    HTTPS_PROXY: "http://127.0.0.1:25345",
    ALL_PROXY: "socks5://127.0.0.1:25344",
    NO_PROXY: "localhost,127.0.0.1,::1,.local"
  };

  let command = appDescriptor.path;
  let args = proxyArguments;
  if (process.platform === "darwin" && appDescriptor.path.endsWith(".app")) {
    command = "/usr/bin/open";
    args = ["-na", appDescriptor.path, "--args", ...proxyArguments];
  }
  const child = spawn(command, args, { detached: true, stdio: "ignore", env: environment, windowsHide: false });
  child.unref();
}

function isRunning(appDescriptor) {
  if (!appDescriptor?.path) return false;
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

module.exports = { registeredApps, launch, isRunning, quit };
