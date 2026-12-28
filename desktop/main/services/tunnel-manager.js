const fs = require("node:fs");
const net = require("node:net");
const path = require("node:path");
const { spawn, spawnSync } = require("node:child_process");

function readInteger(filePath) {
  try {
    const value = fs.readFileSync(filePath, "utf8").trim();
    if (!/^\d+$/.test(value)) return null;
    const parsed = Number.parseInt(value, 10);
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
  } catch {
    return null;
  }
}

function readKeyValueFile(filePath) {
  try {
    const entries = [];
    for (const line of fs.readFileSync(filePath, "utf8").split(/\r?\n/)) {
      const separator = line.indexOf("=");
      if (separator > 0) entries.push([
        line.slice(0, separator).trim(),
        line.slice(separator + 1).trim()
      ]);
    }
    return Object.fromEntries(entries);
  } catch {
    return {};
  }
}

function sameFile(firstPath, secondPath) {
  try {
    const first = fs.statSync(firstPath);
    const second = fs.statSync(secondPath);
    return first.dev === second.dev && first.ino === second.ino;
  } catch {
    return false;
  }
}

function isExecutable(filePath) {
  try {
    fs.accessSync(filePath, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function inspectLegacyTunnel({ pid, command, userDataPath }) {
  if (!Number.isInteger(pid) || pid <= 0 || typeof command !== "string") return null;
  const match = command.trim().match(/^(.+\/wireproxy(?:-(?:arm64|x86_64))?)\s+-c\s+(.+\/runtime\/run\/proxy\.runtime\.conf)$/);
  if (!match) return null;

  const binaryPath = match[1];
  const configPath = match[2];
  const runRoot = path.dirname(configPath);
  const pidPath = path.join(runRoot, "wireproxy.pid");
  const statePath = path.join(runRoot, "wireproxy.state");
  if (readInteger(pidPath) !== pid || !isExecutable(binaryPath)) return null;

  let config;
  try { config = fs.readFileSync(configPath, "utf8"); } catch { return null; }
  const wgConfigMatch = config.match(/^\s*WGConfig\s*=\s*(.+?)\s*$/m);
  const socksMatch = /^\s*BindAddress\s*=\s*127\.0\.0\.1:25344\s*$/m.test(config);
  const httpMatch = /^\s*BindAddress\s*=\s*127\.0\.0\.1:25345\s*$/m.test(config);
  if (!wgConfigMatch || !socksMatch || !httpMatch) return null;

  const wgConfigPath = wgConfigMatch[1];
  const profileRoot = path.join(userDataPath, "vpn-configs");
  let realProfileRoot;
  let realProfilePath;
  try {
    realProfileRoot = fs.realpathSync(profileRoot);
    realProfilePath = fs.realpathSync(wgConfigPath);
  } catch {
    return null;
  }
  if (!sameFile(path.dirname(realProfilePath), realProfileRoot) || path.extname(realProfilePath).toLowerCase() !== ".conf") {
    return null;
  }

  const legacyState = readKeyValueFile(statePath);
  const profileId = path.basename(realProfilePath, path.extname(realProfilePath));
  if (legacyState.region !== profileId || !sameFile(legacyState.wg_conf, realProfilePath)) return null;

  return { pid, profileId, binaryPath, configPath, pidPath, statePath, legacy: true };
}

class TunnelManager {
  constructor({
    userDataPath,
    resourcesPath,
    isPackaged,
    projectRoot,
    platform = process.platform,
    processRunning,
    portReady,
    listenerPid,
    processCommand,
    beforeStop
  }) {
    this.userDataPath = userDataPath;
    this.beforeStop = beforeStop;
    this.platform = platform;
    this.processRunningOverride = processRunning;
    this.portReadyOverride = portReady;
    this.listenerPidOverride = listenerPid;
    this.processCommandOverride = processCommand;
    this.runtimeRoot = path.join(userDataPath, "runtime");
    this.logRoot = path.join(this.runtimeRoot, "log");
    this.runRoot = path.join(this.runtimeRoot, "run");
    this.statePath = path.join(this.runRoot, "wireproxy.json");
    this.configPath = path.join(this.runRoot, "proxy.runtime.conf");
    fs.mkdirSync(this.logRoot, { recursive: true });
    fs.mkdirSync(this.runRoot, { recursive: true });
    const platformDirectory = `${this.platform}-${process.arch}`;
    this.binaryPath = isPackaged
      ? path.join(resourcesPath, "wireproxy", platformDirectory, this.platform === "win32" ? "wireproxy.exe" : "wireproxy")
      : path.join(projectRoot, ".vendor", "wireproxy", platformDirectory, this.platform === "win32" ? "wireproxy.exe" : "wireproxy");
  }

  readState() {
    try { return JSON.parse(fs.readFileSync(this.statePath, "utf8")); } catch { return {}; }
  }

  processRunning(pid) {
    if (this.processRunningOverride) return this.processRunningOverride(pid);
    if (!Number.isInteger(pid)) return false;
    try { process.kill(pid, 0); return true; } catch { return false; }
  }

  portReady(port) {
    if (this.portReadyOverride) return Promise.resolve(this.portReadyOverride(port));
    return new Promise((resolve) => {
      const socket = net.createConnection({ host: "127.0.0.1", port });
      const done = (ready) => { socket.destroy(); resolve(ready); };
      socket.setTimeout(350);
      socket.once("connect", () => done(true));
      socket.once("timeout", () => done(false));
      socket.once("error", () => done(false));
    });
  }

  listenerPid(port) {
    if (this.listenerPidOverride) return this.listenerPidOverride(port);
    if (this.platform !== "darwin") return null;
    const result = spawnSync("/usr/sbin/lsof", ["-t", "-nP", `-iTCP:${port}`, "-sTCP:LISTEN"], {
      encoding: "utf8",
      windowsHide: true
    });
    if (result.status !== 0) return null;
    const listeners = [...new Set(result.stdout.trim().split(/\s+/).filter(Boolean))];
    if (listeners.length !== 1 || !/^\d+$/.test(listeners[0])) return null;
    return Number.parseInt(listeners[0], 10);
  }

  processCommand(pid) {
    if (this.processCommandOverride) return this.processCommandOverride(pid);
    if (this.platform !== "darwin") return "";
    const result = spawnSync("/bin/ps", ["-p", String(pid), "-o", "command="], {
      encoding: "utf8",
      windowsHide: true
    });
    return result.status === 0 ? result.stdout.trim() : "";
  }

  legacyTunnel() {
    if (this.platform !== "darwin") return null;
    const socksPid = this.listenerPid(25344);
    const httpPid = this.listenerPid(25345);
    if (!socksPid || socksPid !== httpPid || !this.processRunning(socksPid)) return null;
    return inspectLegacyTunnel({
      pid: socksPid,
      command: this.processCommand(socksPid),
      userDataPath: this.userDataPath
    });
  }

  async status() {
    const saved = this.readState();
    const managed = this.processRunning(saved.pid) ? saved : null;
    const legacy = managed ? null : this.legacyTunnel();
    const active = managed || legacy;
    const running = Boolean(active);
    const [socksReady, httpReady] = await Promise.all([this.portReady(25344), this.portReady(25345)]);
    return {
      running,
      healthy: running && socksReady && httpReady,
      degraded: running && (!socksReady || !httpReady),
      profileId: running ? active.profileId || null : null,
      pid: running ? active.pid : null,
      legacy: Boolean(legacy)
    };
  }

  async start(profile) {
    const current = await this.status();
    if (current.running) {
      if (current.profileId === profile.id && current.healthy) return current;
      throw new Error("A tunnel is already running. Stop it before changing VPN profile.");
    }
    if (!fs.existsSync(this.binaryPath)) {
      throw new Error("Wireproxy runtime is missing. Run npm run desktop:fetch-runtime, then rebuild TunnelDeck.");
    }

    const [socksOccupied, httpOccupied] = await Promise.all([this.portReady(25344), this.portReady(25345)]);
    if (socksOccupied || httpOccupied) {
      throw new Error("A local proxy port is already in use. Close the other proxy or TunnelDeck copy, then try again.");
    }

    const runtimeConfig = `WGConfig = ${profile.configPath}\n\n[Socks5]\nBindAddress = 127.0.0.1:25344\n\n[http]\nBindAddress = 127.0.0.1:25345\n`;
    fs.writeFileSync(this.configPath, runtimeConfig, { mode: 0o600 });
    const logFd = fs.openSync(path.join(this.logRoot, "wireproxy.log"), "a");
    let child;
    try {
      child = spawn(this.binaryPath, ["-c", this.configPath], {
        detached: true,
        windowsHide: true,
        stdio: ["ignore", logFd, logFd]
      });
    } finally {
      fs.closeSync(logFd);
    }
    await new Promise((resolve, reject) => {
      child.once("spawn", resolve);
      child.once("error", reject);
    });
    child.unref();
    fs.writeFileSync(this.statePath, JSON.stringify({ pid: child.pid, profileId: profile.id }), { mode: 0o600 });

    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline) {
      const next = await this.status();
      if (next.healthy) return next;
      if (!next.running) break;
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
    await this.stop();
    throw new Error("Wireproxy could not establish the local proxy. Check the WireGuard config and runtime log.");
  }

  async switch(profile) {
    await this.stop();
    return this.start(profile);
  }

  async stop() {
    await this.beforeStop?.();
    const saved = this.readState();
    const managed = this.processRunning(saved.pid) ? saved : null;
    if (!managed && this.legacyTunnel()) {
      throw new Error("This tunnel was started by TunnelDeck 0.1. Stop it from the legacy copy before switching routes.");
    }
    if (managed && this.processRunning(managed.pid)) {
      if (this.platform === "win32") {
        spawnSync("taskkill", ["/PID", String(managed.pid), "/T", "/F"], { windowsHide: true });
      } else {
        try { process.kill(managed.pid, "SIGTERM"); } catch {}
      }
    }
    try { fs.unlinkSync(this.statePath); } catch {}
    try { fs.unlinkSync(this.configPath); } catch {}
    return this.status();
  }
}

module.exports = { TunnelManager, inspectLegacyTunnel };
