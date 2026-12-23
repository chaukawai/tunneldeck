const fs = require("node:fs");
const net = require("node:net");
const { createHash } = require("node:crypto");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");

const executeFile = promisify(execFile);
const toolDirectories = ["/opt/homebrew/bin", "/usr/local/bin"];
const tools = ["bash", "wg", "wg-quick", "wireguard-go"];
const idle = { exists: false, running: false, healthy: false };
const authorization = `on run argv
  set commandLine to "/usr/bin/env -i PATH=/usr/bin:/bin:/usr/sbin:/sbin HOME=/var/root /bin/sh -c"
  repeat with argument in argv
    set commandLine to commandLine & " " & quoted form of (contents of argument)
  end repeat
  do shell script commandLine with administrator privileges
end run`;

// wg-quick accepts shell hooks. Only run the exact validated bytes, even if the
// user-owned file changes while the authorization dialog is on screen. Down
// needs just the interface name, so it never loads a saved profile or hooks.
const changeScript = `
set -eu
cd /
bin=$1
action=$2
name=$3
marker="/var/run/wireguard/$name.name"
work=$(/usr/bin/mktemp -d /private/tmp/tunneldeck.XXXXXXXX)
config="$work/$name.conf"
trap '/bin/rm -f "$config"; /bin/rmdir "$work"' EXIT
umask 077
if [ "$action" = up ]; then
  [ ! -e "$marker" ]
  /bin/cat < "$4" > "$config"
  digest=$(/usr/bin/shasum -a 256 < "$config")
  [ "\${digest%% *}" = "$5" ]
else
  : > "$config"
  device=$(/bin/cat "$marker")
  printf '%s\\n' "$device" | /usr/bin/grep -Eq '^utun[0-9]+$'
  if [ ! -S "/var/run/wireguard/$device.sock" ] && ! /sbin/ifconfig "$device" >/dev/null 2>&1; then
    /bin/rm -f "$marker"
    exit 0
  fi
fi
umask 022
"$bin/bash" "$bin/wg-quick" "$action" "$config" </dev/null >/dev/null 2>&1
if [ "$action" = up ]; then
  # wireguard-go creates this file as 0400. Only the utun name is public.
  /bin/chmod 0444 "$marker"
else
  # wg-quick unlinks the socket before wireguard-go releases the interface.
  for attempt in 1 2 3 4 5 6 7 8 9 10; do
    /sbin/ifconfig "$device" >/dev/null 2>&1 || exit 0
    /bin/sleep 0.2
  done
  exit 1
fi
`;

function executable(file) {
  try {
    fs.accessSync(file, fs.constants.X_OK);
    const stat = fs.statSync(file);
    return stat.isFile() && [0, process.getuid()].includes(stat.uid) && !(stat.mode & 0o022);
  } catch { return false; }
}

function validateName(name) {
  if (!/^td-[a-f0-9]{12}$/.test(name)) throw new Error("Invalid TunnelDeck VPN interface name.");
}

async function interfaceName(name) {
  const marker = `/var/run/wireguard/${name}.name`;
  let stat;
  try {
    stat = await fs.promises.lstat(marker);
    if (!stat.isFile() || stat.uid !== 0 || stat.size > 32) return "";
    const device = (await fs.promises.readFile(marker, "utf8")).trim();
    if (!/^utun\d+$/.test(device)) return "";
    const socket = await fs.promises.lstat(`/var/run/wireguard/${device}.sock`);
    return socket.isSocket() && socket.uid === 0 && Math.abs(socket.mtimeMs - stat.mtimeMs) < 2000 ? device : "";
  } catch (error) {
    // Allow owned cleanup of a partial install or a stale marker.
    if (stat && ["EACCES", "ENOENT"].includes(error.code)) return "";
    if (error.code === "ENOENT") return null;
    throw new Error("Check the WireGuard interface before changing routes.");
  }
}

class MacVpnAdapter {
  constructor({ execute = executeFile, isExecutable = executable, readInterface = interfaceName } = {}) {
    this.execute = execute;
    this.isExecutable = isExecutable;
    this.readInterface = readInterface;
    this.probe = null;
  }

  // Darwin wg-quick limits the configuration basename to 15 characters.
  tunnelName(id) { return `td-${id}`; }

  findTools() {
    return toolDirectories.find((dir) => tools.every((tool) => this.isExecutable(`${dir}/${tool}`)));
  }

  availability() {
    const installed = Boolean(this.findTools());
    return {
      supported: true, installed, available: installed, automaticInstall: false,
      message: "For Whole device, run brew install wireguard-tools in Terminal, then refresh the route."
    };
  }

  async status(name) {
    validateName(name);
    const device = await this.readInterface(name);
    if (device === null) {
      this.probe = null;
      return idle;
    }
    if (!/^utun\d+$/.test(device)) return { exists: true, running: false, healthy: false };

    // Darwin wg-quick splits each default into two /1s. Check the effective
    // route in both halves, since another VPN can take precedence.
    const destinations = ["1.1.1.1", "208.67.222.222", "2606:4700:4700::1111", "8000::1"];
    const routes = await Promise.all(destinations.map(async (ip) => {
      try {
        const { stdout } = await this.execute("/sbin/route", ["-n", "get", ip.includes(":") ? "-inet6" : "-inet", ip], { timeout: 2500 });
        return stdout.match(/^\s*interface:\s*(\S+)/m)?.[1] === device;
      } catch { return false; }
    }));
    if (!routes.every(Boolean)) {
      this.probe = null;
      return { exists: true, running: true, healthy: false };
    }
    if (this.probe?.device !== device || Date.now() - this.probe.at > 10_000) {
      const result = this.execute("/usr/bin/curl", [
        "-q", "--fail", "--silent", "--noproxy", "*", "--interface", `if!${device}`,
        "--max-time", "4", "https://api.ipify.org"
      ], { timeout: 5000 }).then(({ stdout }) => Boolean(net.isIP(stdout.trim()))).catch(() => false);
      this.probe = { device, at: Date.now(), result };
    }
    const probe = this.probe;
    const healthy = await probe.result;
    return { exists: true, running: true, healthy: healthy && this.probe === probe };
  }

  async change(action, name, configPath, config) {
    validateName(name);
    const bin = this.findTools();
    if (!bin) throw new Error(this.availability().message);
    const args = ["-e", authorization, changeScript, "tunneldeck", bin, action, name];
    if (action === "up") {
      args.push(configPath, createHash("sha256").update(config).digest("hex"));
    } else if (action !== "down") {
      throw new Error("Invalid whole-device VPN action.");
    }
    this.probe = null;
    try {
      await this.execute("/usr/bin/osascript", args);
    } catch {
      throw new Error(action === "up"
        ? "macOS could not start the VPN. Approve the administrator prompt and check your profile and WireGuard tools."
        : "macOS could not stop the VPN. Check WireGuard tools and approve the administrator prompt to restore the network.");
    }
  }

  install(name, configPath, config) { return this.change("up", name, configPath, config); }
  remove(name) { return this.change("down", name); }
}

module.exports = { MacVpnAdapter };
