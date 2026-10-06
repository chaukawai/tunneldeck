const fs = require("node:fs");
const net = require("node:net");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { ConfigStore } = require("./config-store");
const { WindowsVpnAdapter } = require("./windows-vpn-adapter");

function wholeDeviceConfig(contents) {
  ConfigStore.prototype.validate(contents);
  const allowed = {
    Interface: new Set(["privatekey", "address", "dns", "mtu", "listenport"]),
    Peer: new Set(["publickey", "presharedkey", "allowedips", "endpoint", "persistentkeepalive"])
  };
  let section = null;
  let interfaces = 0;
  let peers = 0;
  const seen = new Set();
  const output = [];
  let hasDns = false;
  for (const raw of contents.split(/\r?\n/)) {
    const line = raw.replace(/#.*/, "").trim();
    if (!line) continue;
    if (line === "[Interface]" || line === "[Peer]") {
      section = line.slice(1, -1);
      if (section === "Interface") interfaces++;
      else peers++;
      output.push(line);
      continue;
    }
    const match = line.match(/^([A-Za-z]+)\s*=\s*(.+)$/);
    const key = match?.[1]?.toLowerCase();
    if (!section || !allowed[section].has(key) || seen.has(`${section}:${key}`)) {
      throw new Error("Whole-device VPN needs a standard WireGuard config with one peer and no command hooks or duplicate settings.");
    }
    seen.add(`${section}:${key}`);
    if (key === "dns") {
      const servers = match[2].split(",").map((server) => server.trim());
      if (!servers.length || servers.some((server) => !net.isIP(server))) {
        throw new Error("Whole-device VPN needs DNS server IP addresses in the WireGuard config.");
      }
      hasDns = true;
    }
    output.push(key === "allowedips" ? "AllowedIPs = 0.0.0.0/0, ::/0" : line);
  }
  if (interfaces !== 1 || peers !== 1 || !hasDns) {
    throw new Error("Whole-device VPN needs one WireGuard peer and a DNS setting. Export a complete config from your VPN provider.");
  }
  return `${output.join("\n")}\n`;
}

class WholeDeviceVpnService {
  constructor({ userDataPath, adapter = new WindowsVpnAdapter(), wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)), attempts = 20 }) {
    this.adapter = adapter;
    this.wait = wait;
    this.attempts = attempts;
    this.root = path.join(userDataPath, "runtime", "whole-device");
    this.statePath = path.join(this.root, "state.json");
    this.name = `TunnelDeck-${createHash("sha256").update(userDataPath.toLowerCase()).digest("hex").slice(0, 12)}`;
    this.configPath = path.join(this.root, `${this.name}.conf`);
    fs.mkdirSync(this.root, { recursive: true, mode: 0o700 });
  }

  readState() {
    try { return JSON.parse(fs.readFileSync(this.statePath, "utf8")); } catch { return null; }
  }

  async status() {
    const availability = this.adapter.availability();
    const saved = this.readState();
    // Query the known service even without state: do not adopt another service silently.
    let service;
    try { service = await this.adapter.status(this.name); } catch {
      return { ...availability, queryFailed: true, running: Boolean(saved), healthy: false, degraded: Boolean(saved), recoveryRequired: Boolean(saved), profileId: saved?.profileId || null };
    }
    return {
      ...availability,
      running: Boolean(service.exists || saved),
      healthy: Boolean(saved && service.running && service.healthy),
      degraded: Boolean((service.exists || saved) && !(saved && service.running && service.healthy)),
      recoveryRequired: Boolean(service.exists || saved),
      profileId: saved?.profileId || null
    };
  }

  prepare(profile) {
    if (!this.adapter.availability().available) throw new Error(this.adapter.availability().message);
    return wholeDeviceConfig(fs.readFileSync(profile.configPath, "utf8"));
  }

  async start(profile) {
    const config = this.prepare(profile);
    const current = await this.status();
    if (current.queryFailed) throw new Error("Windows VPN status is unavailable. Check WireGuard and try again before changing routes.");
    if (current.running) {
      if (current.profileId === profile.id && current.healthy) return current;
      throw new Error("A whole-device VPN needs to be stopped before starting another route.");
    }
    fs.writeFileSync(this.configPath, config, { mode: 0o600 });
    // Save before elevation, so cancellation, crashes, and partial installs remain recoverable.
    fs.writeFileSync(this.statePath, JSON.stringify({ profileId: profile.id }), { mode: 0o600 });
    try {
      await this.adapter.install(this.name, this.configPath);
      for (let attempt = 0; attempt < this.attempts; attempt++) {
        const next = await this.status();
        if (next.healthy) return next;
        await this.wait(500);
      }
      throw new Error("The whole-device VPN could not reach the internet. Check the VPN config and server.");
    } catch (error) {
      try { await this.stop(); } catch {
        throw new Error(`${error.message} Cleanup also failed. Keep TunnelDeck open and use Stop whole-device VPN to restore the network.`);
      }
      throw error;
    }
  }

  async stop() {
    const current = await this.adapter.status(this.name);
    if (current.exists && !this.readState()) {
      throw new Error("A WireGuard service with this name exists without TunnelDeck ownership data. Stop it in WireGuard before continuing.");
    }
    if (current.exists) await this.adapter.remove(this.name);
    for (let attempt = 0; attempt < this.attempts; attempt++) {
      if (!(await this.adapter.status(this.name)).exists) {
        fs.rmSync(this.statePath, { force: true });
        fs.rmSync(this.configPath, { force: true });
        return this.status();
      }
      await this.wait(500);
    }
    throw new Error("Windows has not removed the whole-device VPN. Approve the administrator prompt and try Stop whole-device VPN again.");
  }
}

module.exports = { WholeDeviceVpnService, wholeDeviceConfig };
