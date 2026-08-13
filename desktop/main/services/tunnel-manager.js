const fs = require("node:fs");
const net = require("node:net");
const path = require("node:path");
const { spawn, spawnSync } = require("node:child_process");

class TunnelManager {
  constructor({ userDataPath, resourcesPath, isPackaged, projectRoot }) {
    this.runtimeRoot = path.join(userDataPath, "runtime");
    this.logRoot = path.join(this.runtimeRoot, "log");
    this.runRoot = path.join(this.runtimeRoot, "run");
    this.statePath = path.join(this.runRoot, "wireproxy.json");
    this.configPath = path.join(this.runRoot, "proxy.runtime.conf");
    fs.mkdirSync(this.logRoot, { recursive: true });
    fs.mkdirSync(this.runRoot, { recursive: true });
    const platformDirectory = `${process.platform}-${process.arch}`;
    this.binaryPath = isPackaged
      ? path.join(resourcesPath, "wireproxy", platformDirectory, process.platform === "win32" ? "wireproxy.exe" : "wireproxy")
      : path.join(projectRoot, ".vendor", "wireproxy", platformDirectory, process.platform === "win32" ? "wireproxy.exe" : "wireproxy");
  }

  readState() {
    try { return JSON.parse(fs.readFileSync(this.statePath, "utf8")); } catch { return {}; }
  }

  processRunning(pid) {
    if (!Number.isInteger(pid)) return false;
    try { process.kill(pid, 0); return true; } catch { return false; }
  }

  portReady(port) {
    return new Promise((resolve) => {
      const socket = net.createConnection({ host: "127.0.0.1", port });
      const done = (ready) => { socket.destroy(); resolve(ready); };
      socket.setTimeout(350);
      socket.once("connect", () => done(true));
      socket.once("timeout", () => done(false));
      socket.once("error", () => done(false));
    });
  }

  async status() {
    const saved = this.readState();
    const running = this.processRunning(saved.pid);
    const [socksReady, httpReady] = await Promise.all([this.portReady(25344), this.portReady(25345)]);
    return {
      running,
      healthy: running && socksReady && httpReady,
      degraded: running && (!socksReady || !httpReady),
      profileId: running ? saved.profileId || null : null,
      pid: running ? saved.pid : null
    };
  }

  async start(profile) {
    if (!fs.existsSync(this.binaryPath)) {
      throw new Error("Wireproxy runtime is missing. Run npm run desktop:fetch-runtime, then rebuild TunnelDeck.");
    }
    const current = await this.status();
    if (current.running) {
      if (current.profileId === profile.id && current.healthy) return current;
      throw new Error("A tunnel is already running. Stop it before changing VPN profile.");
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
    const saved = this.readState();
    if (this.processRunning(saved.pid)) {
      if (process.platform === "win32") {
        spawnSync("taskkill", ["/PID", String(saved.pid), "/T", "/F"], { windowsHide: true });
      } else {
        try { process.kill(saved.pid, "SIGTERM"); } catch {}
      }
    }
    try { fs.unlinkSync(this.statePath); } catch {}
    try { fs.unlinkSync(this.configPath); } catch {}
    return this.status();
  }
}

module.exports = { TunnelManager };
