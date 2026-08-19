const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { execFile } = require("node:child_process");

const PAC_PORT = 25346;
const DEFAULT_DURATION_MS = 30 * 60 * 1000;

function execFileResult(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    execFile(command, args, { encoding: "utf8", timeout: 15_000, ...options }, (error, stdout, stderr) => {
      if (error) {
        error.stderr = stderr;
        reject(error);
        return;
      }
      resolve({ stdout: String(stdout || ""), stderr: String(stderr || "") });
    });
  });
}

function parseNetworkServiceOrder(output) {
  const lines = String(output || "").split(/\r?\n/);
  const services = [];
  let name = null;
  for (const line of lines) {
    const serviceMatch = line.match(/^\(\d+\)\s+(.+)$/);
    if (serviceMatch) {
      name = serviceMatch[1].trim();
      continue;
    }
    const deviceMatch = line.match(/^\(Hardware Port: .+, Device: ([^)]+)\)$/);
    if (name && deviceMatch) {
      services.push({ name, device: deviceMatch[1].trim() });
      name = null;
    }
  }
  return services.filter((service) => service.name && !service.name.startsWith("*"));
}

function parseAutoProxy(output) {
  const urlMatch = String(output || "").match(/^URL:\s*(.+)$/im);
  const enabledMatch = String(output || "").match(/^Enabled:\s*(Yes|No)$/im);
  const url = urlMatch?.[1]?.trim();
  return {
    url: url && url !== "(null)" ? url : null,
    enabled: enabledMatch?.[1]?.toLowerCase() === "yes"
  };
}

function validateDomains(domains) {
  if (!Array.isArray(domains) || domains.length === 0) {
    throw new Error("The selected app has no updater routing policy.");
  }
  return [...new Set(domains.map((domain) => String(domain).trim().toLowerCase()))]
    .filter((domain) => /^[a-z0-9.-]+$/.test(domain) && !domain.startsWith(".") && !domain.endsWith("."));
}

function createPac(domains, proxyPort) {
  const checked = validateDomains(domains);
  if (!checked.length) throw new Error("The selected app has no valid updater routing policy.");
  const tests = checked
    .map((domain) => `host === ${JSON.stringify(domain)} || dnsDomainIs(host, ${JSON.stringify(`.${domain}`)})`)
    .join(" ||\n      ");
  return `function FindProxyForURL(url, host) {\n  host = host.toLowerCase();\n  if (isPlainHostName(host) || host === "localhost" || host === "127.0.0.1") return "DIRECT";\n  if (${tests}) return "PROXY 127.0.0.1:${proxyPort}";\n  return "DIRECT";\n}\n`;
}

const ENABLE_SCRIPT = `
on run argv
  set pacURL to item 1 of argv
  repeat with i from 2 to count of argv
    set serviceName to item i of argv
    do shell script "/usr/sbin/networksetup -setautoproxyurl " & quoted form of serviceName & " " & quoted form of pacURL & " && /usr/sbin/networksetup -setautoproxystate " & quoted form of serviceName & " on" with administrator privileges
  end repeat
end run`;

const RESTORE_SCRIPT = `
on run argv
  set serviceName to item 1 of argv
  set oldURL to item 2 of argv
  set oldState to item 3 of argv
  if oldURL is not "" then
    do shell script "/usr/sbin/networksetup -setautoproxyurl " & quoted form of serviceName & " " & quoted form of oldURL with administrator privileges
  end if
  do shell script "/usr/sbin/networksetup -setautoproxystate " & quoted form of serviceName & " " & oldState with administrator privileges
end run`;

async function defaultActiveServices() {
  const result = await execFileResult("/usr/sbin/networksetup", ["-listnetworkserviceorder"]);
  const ordered = parseNetworkServiceOrder(result.stdout);
  const active = [];
  for (const service of ordered) {
    try {
      await execFileResult("/usr/sbin/ipconfig", ["getifaddr", service.device]);
      active.push(service.name);
    } catch {}
  }
  return active;
}

async function defaultReadProxy(serviceName) {
  const result = await execFileResult("/usr/sbin/networksetup", ["-getautoproxyurl", serviceName]);
  return parseAutoProxy(result.stdout);
}

async function defaultEnableProxy(pacUrl, serviceNames) {
  try {
    await execFileResult("/usr/bin/osascript", ["-e", ENABLE_SCRIPT, pacUrl, ...serviceNames], { timeout: 120_000 });
  } catch (error) {
    if (error.code === 1) throw new Error("macOS did not authorize the temporary updater proxy.");
    throw new Error("macOS could not enable the temporary updater proxy.");
  }
}

async function defaultRestoreProxy(snapshots) {
  for (const snapshot of snapshots) {
    try {
      await execFileResult("/usr/bin/osascript", [
        "-e",
        RESTORE_SCRIPT,
        snapshot.name,
        snapshot.url || "",
        snapshot.enabled ? "on" : "off"
      ], { timeout: 120_000 });
    } catch (error) {
      if (error.code === 1) throw new Error("macOS did not authorize restoring the original network settings.");
      throw new Error("macOS could not restore the original network settings.");
    }
  }
}

class UpdaterProxyService {
  constructor({
    userDataPath,
    platform = process.platform,
    proxyPort = 25345,
    pacPort = PAC_PORT,
    durationMs = DEFAULT_DURATION_MS,
    activeServices = defaultActiveServices,
    readProxy = defaultReadProxy,
    enableProxy = defaultEnableProxy,
    restoreProxy = defaultRestoreProxy,
    createServer = (handler) => http.createServer(handler),
    now = () => Date.now()
  }) {
    this.platform = platform;
    this.proxyPort = proxyPort;
    this.pacPort = pacPort;
    this.durationMs = durationMs;
    this.activeServices = activeServices;
    this.readProxy = readProxy;
    this.enableProxy = enableProxy;
    this.restoreProxy = restoreProxy;
    this.createServer = createServer;
    this.now = now;
    this.statePath = path.join(userDataPath, "runtime", "updater-proxy.json");
    this.server = null;
    this.timer = null;
    this.pac = null;
  }

  status() {
    const saved = this.#readState();
    return {
      supported: this.platform === "darwin",
      active: Boolean(saved),
      expiresAt: saved?.expiresAt || null,
      serviceNames: saved?.snapshots?.map((snapshot) => snapshot.name) || []
    };
  }

  async initialize() {
    const saved = this.#readState();
    if (!saved) return this.status();
    this.pac = createPac(saved.domains, this.proxyPort);
    await this.#startServer();
    this.#schedule(saved.expiresAt);
    return this.status();
  }

  async start(domains) {
    if (this.platform !== "darwin") throw new Error("Built-in updater mode is currently available on macOS.");
    if (this.#readState()) return this.status();
    const checkedDomains = validateDomains(domains);
    const serviceNames = await this.activeServices();
    if (!serviceNames.length) throw new Error("No active macOS network service was found.");
    const snapshots = [];
    for (const name of serviceNames) snapshots.push({ name, ...(await this.readProxy(name)) });
    const expiresAt = this.now() + this.durationMs;
    const state = { version: 1, domains: checkedDomains, snapshots, expiresAt };
    this.pac = createPac(checkedDomains, this.proxyPort);
    await this.#startServer();
    this.#writeState(state);
    try {
      await this.enableProxy(this.#pacUrl(), serviceNames);
    } catch (error) {
      try {
        await this.restoreProxy(snapshots);
        this.#removeState();
        await this.#stopServer();
      } catch {}
      throw error;
    }
    this.#schedule(expiresAt);
    return this.status();
  }

  async stop() {
    const saved = this.#readState();
    if (!saved) {
      await this.#stopServer();
      return this.status();
    }
    await this.restoreProxy(saved.snapshots);
    this.#removeState();
    await this.#stopServer();
    return this.status();
  }

  #readState() {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.statePath, "utf8"));
      if (parsed?.version !== 1 || !Array.isArray(parsed.snapshots) || !Array.isArray(parsed.domains)) return null;
      return parsed;
    } catch {
      return null;
    }
  }

  #writeState(state) {
    fs.mkdirSync(path.dirname(this.statePath), { recursive: true, mode: 0o700 });
    const temporaryPath = `${this.statePath}.${process.pid}.tmp`;
    fs.writeFileSync(temporaryPath, JSON.stringify(state), { mode: 0o600 });
    fs.renameSync(temporaryPath, this.statePath);
  }

  #removeState() {
    fs.rmSync(this.statePath, { force: true });
  }

  #pacUrl() {
    return `http://127.0.0.1:${this.pacPort}/proxy.pac`;
  }

  #schedule(expiresAt) {
    if (this.timer) clearTimeout(this.timer);
    const delay = Math.min(2_147_483_647, Math.max(0, expiresAt - this.now()));
    this.timer = setTimeout(() => this.stop().catch(() => {}), delay);
    this.timer.unref?.();
  }

  async #startServer() {
    if (this.server) return;
    this.server = this.createServer((request, response) => {
      if (request.url !== "/proxy.pac") {
        response.writeHead(404).end();
        return;
      }
      response.writeHead(200, {
        "Content-Type": "application/x-ns-proxy-autoconfig",
        "Cache-Control": "no-store",
        "Content-Length": Buffer.byteLength(this.pac || "")
      });
      response.end(this.pac || "");
    });
    await new Promise((resolve, reject) => {
      this.server.once("error", reject);
      this.server.listen(this.pacPort, "127.0.0.1", resolve);
    }).catch((error) => {
      this.server = null;
      if (error?.code === "EADDRINUSE") throw new Error(`Updater proxy control port ${this.pacPort} is already in use.`);
      throw error;
    });
  }

  async #stopServer() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (!this.server) return;
    const server = this.server;
    this.server = null;
    await new Promise((resolve) => server.close(resolve));
  }
}

module.exports = {
  UpdaterProxyService,
  createPac,
  parseAutoProxy,
  parseNetworkServiceOrder
};
