const { execFile, spawn } = require("node:child_process");
const { promisify } = require("node:util");
const { setTimeout: delay } = require("node:timers/promises");

const run = promisify(execFile);
const domains = ["chatgpt.com", "api.openai.com"];
const controlHost = "unrelated.invalid";
const description = {
  name: "Skydive",
  domains: domains.join(" and ")
};

// No preference writes or PAC server. scutil owns a temporary dynamic store
// entry. EOF removes it, including after an unexpected TunnelDeck exit.
// The privileged shell receives only three validated process IDs.
const script = `
set -eu
cd /
{
  /bin/kill -0 "$1" "$2" "$3" || exit 1
  /bin/cat <<'RULE'
d.init
d.add SupplementalMatchDomains * ${domains.join(" ")}
d.add HTTPEnable # 1
d.add HTTPProxy 127.0.0.1
d.add HTTPPort # 25345
d.add HTTPSEnable # 1
d.add HTTPSProxy 127.0.0.1
d.add HTTPSPort # 25345
add State:/Network/Service/TunnelDeck-Companion/Proxies temporary
RULE
  # The shell builtin succeeds if ANY pid is alive. Check each one separately.
  while kill -0 "$1" 2>/dev/null && kill -0 "$2" 2>/dev/null && kill -0 "$3" 2>/dev/null; do
    /bin/sleep 1
  done
} | /usr/sbin/scutil
`;

const authorize = `
on run argv
  set cmd to "/usr/bin/env -i PATH=/usr/bin:/bin:/usr/sbin:/sbin HOME=/var/root /bin/sh -c"
  repeat with argument in argv
    set cmd to cmd & " " & quoted form of (contents of argument)
  end repeat
  do shell script (cmd & " </dev/null >/dev/null 2>&1 &") with administrator privileges
end run`;

function startGuard() {
  // This child exits on EOF when the main process closes its pipe.
  const guard = spawn("/bin/cat", [], { stdio: ["pipe", "ignore", "ignore"] });
  guard.on("error", () => guard.stdin?.destroy());
  return guard;
}

function proxyForHost(output) {
  const first = output.split(/proxy #\d+\s*\n/)[1];
  if (!first || !first.includes("<dictionary>")) throw new Error("Cannot read macOS proxy settings.");
  const settings = Object.fromEntries([...first.matchAll(/^\s*(\w+)\s*:\s*([^\n]+)$/gm)]
    .map(([, key, value]) => [key, value.trim()]));
  if (["HTTP", "HTTPS"].every(type => settings[type + "Enable"] === "1" &&
      settings[type + "Proxy"] === "127.0.0.1" && settings[type + "Port"] === "25345")) return "local";
  return Object.keys(settings).some(key => key.endsWith("Enable") && settings[key] === "1") ? "other" : "direct";
}

class MacCompanionProxy {
  constructor({ platform = process.platform, execute = run, guard = startGuard, wait = delay } = {}) {
    this.platform = platform;
    this.execute = execute;
    this.guard = guard;
    this.wait = wait;
    this.session = null;
  }

  async routes() {
    return Promise.all([...domains, controlHost].map(async host => {
      const { stdout } = await this.execute("/usr/sbin/scutil", ["--proxy", host], { timeout: 2500 });
      return proxyForHost(stdout);
    }));
  }

  async verified() {
    const routes = await this.routes();
    return routes.pop() === "direct" && routes.every(route => route === "local");
  }

  get enabled() { return Boolean(this.session); }

  async status(app, tunnel) {
    if (this.platform !== "darwin") return null;
    if (this.session) {
      const active = tunnel.mode === "app-only" && tunnel.healthy && tunnel.pid === this.session.pid &&
        await this.verified().catch(() => false);
      return { ...description, enabled: true, active };
    }
    if (!app?.companionProxy || tunnel.mode !== "app-only" || tunnel.legacy) return null;
    return { ...description, enabled: false, active: false };
  }

  async enable(app, tunnel, confirm, listenerPid) {
    const info = await this.status(app, tunnel);
    if (!info || info.enabled || !tunnel.healthy || !Number.isSafeInteger(tunnel.pid) || tunnel.pid <= 1) {
      throw new Error("Select the desktop app and start a healthy App only tunnel first.");
    }
    if (!await confirm(info)) return false;
    if (listenerPid(25345) !== tunnel.pid) throw new Error("The HTTP proxy changed. Refresh the route and try again.");
    const current = await this.routes().catch(() => null);
    if (!current || current.some(route => route !== "direct")) {
      throw new Error("Cannot confirm a direct route for these domains. Check your macOS proxy settings or use Whole device.");
    }
    const guard = this.guard();
    if (!Number.isSafeInteger(guard.pid) || guard.pid <= 1) throw new Error("Could not start the temporary proxy session.");
    this.session = { guard, pid: tunnel.pid };
    try {
      await this.execute("/usr/bin/osascript", [
        "-e", authorize, script, "tunneldeck", String(process.pid), String(tunnel.pid), String(guard.pid)
      ], { timeout: 120000 });
      for (let attempt = 0; attempt < 16; attempt++) {
        if (await this.verified() && listenerPid(25345) === tunnel.pid) return true;
        await this.wait(200);
      }
    } catch (error) {
      if (String(error.stderr).includes("(-128)")) {
        await this.stop();
        return false;
      }
    }
    await this.stop();
    throw new Error("macOS did not confirm the temporary proxy. Check administrator approval or use Whole device.");
  }

  async stop() {
    if (!this.session) return;
    this.session.guard.stdin.end();
    for (let attempt = 0; attempt < 16; attempt++) {
      const routes = await this.routes().catch(() => null);
      if (routes && !routes.includes("local")) {
        this.session = null;
        return;
      }
      await this.wait(200);
    }
    throw new Error("Cannot confirm removal of the temporary proxy. Check macOS proxy settings and retry.");
  }
}

module.exports = { MacCompanionProxy, proxyForHost };
