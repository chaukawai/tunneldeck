const fs = require("node:fs");
const path = require("node:path");

const ROUTING_MODES = new Set(["app-only", "whole-device"]);

class RoutingService {
  constructor({ userDataPath, appTunnel, wholeDevice }) {
    this.appTunnel = appTunnel;
    this.wholeDevice = wholeDevice;
    this.settingsPath = path.join(userDataPath, "routing-settings.json");
    try { this.mode = JSON.parse(fs.readFileSync(this.settingsPath, "utf8")).mode; } catch {}
    if (!ROUTING_MODES.has(this.mode)) this.mode = "app-only";
    this.busy = false;
  }

  setMode(mode) {
    this.mode = mode;
    fs.writeFileSync(this.settingsPath, JSON.stringify({ mode }), { mode: 0o600 });
  }

  async status() {
    const [proxy, wholeDevice] = await Promise.all([this.appTunnel.status(), this.wholeDevice.status()]);
    // A service surviving a crash takes precedence over an idle saved preference.
    const mode = wholeDevice.running ? "whole-device" : proxy.running ? "app-only" : this.mode;
    return { ...(mode === "whole-device" ? wholeDevice : proxy), mode, wholeDevice, busy: this.busy };
  }

  async exclusive(operation) {
    if (this.busy) throw new Error("A route change is already in progress. Wait for it to finish.");
    this.busy = true;
    try { return await operation(); } finally { this.busy = false; }
  }

  async start(profile) {
    return this.exclusive(async () => {
      const current = await this.status();
      if (current.wholeDevice.queryFailed) throw new Error("System VPN status is unavailable. Check WireGuard before changing routes.");
      if (current.mode === "whole-device") {
        this.wholeDevice.prepare(profile);
        // Do not run two WireGuard clients with the same provider identity.
        if ((await this.appTunnel.status()).running) await this.appTunnel.stop();
        await this.wholeDevice.start(profile);
      } else {
        await this.appTunnel.start(profile);
      }
      this.setMode(current.mode);
      return this.status();
    });
  }

  async stop() {
    return this.exclusive(async () => {
      const current = await this.status();
      if (current.wholeDevice.running) await this.wholeDevice.stop();
      await this.appTunnel.stop();
      return this.status();
    });
  }

  async change(mode, profile) {
    if (!ROUTING_MODES.has(mode)) throw new Error("Choose App only or Whole device.");
    return this.exclusive(async () => {
      const current = await this.status();
      if (mode === current.mode) return current;
      if (current.legacy) throw new Error("Stop the route from the legacy TunnelDeck copy before changing routing mode.");
      if (mode === "whole-device" && !current.wholeDevice.supported) throw new Error(current.wholeDevice.message);
      if (!current.running) {
        this.setMode(mode);
        return this.status();
      }
      if (!profile || profile.id !== current.profileId) throw new Error("The active VPN profile is unavailable. Stop the route before changing modes.");
      if (mode === "whole-device") {
        if (current.wholeDevice.queryFailed) throw new Error("System VPN status is unavailable. Check WireGuard before changing routes.");
        this.wholeDevice.prepare(profile);
      }
      return this.replace(current.mode, mode, profile, profile);
    });
  }

  async switch(profile, previousProfile) {
    return this.exclusive(async () => {
      const current = await this.status();
      if (current.legacy) throw new Error("Stop the route from the legacy TunnelDeck copy before changing VPN profiles.");
      if (current.wholeDevice.queryFailed) throw new Error("System VPN status is unavailable. Check WireGuard before changing routes.");
      if (current.mode === "whole-device") this.wholeDevice.prepare(profile);
      return this.replace(current.mode, current.mode, profile, previousProfile);
    });
  }

  async replace(previousMode, nextMode, profile, previousProfile) {
    const previous = previousMode === "whole-device" ? this.wholeDevice : this.appTunnel;
    const next = nextMode === "whole-device" ? this.wholeDevice : this.appTunnel;
    await previous.stop();
    this.setMode(nextMode);
    try {
      await next.start(profile);
    } catch (error) {
      // Never restart the proxy until all system routes have actually been removed.
      const vpn = await this.wholeDevice.status();
      if (vpn.running || vpn.queryFailed) throw error;
      if (previousProfile) {
        try {
          await previous.start(previousProfile);
          this.setMode(previousMode);
        } catch {
          throw new Error(`${error.message} The previous route could not be restored. Check the route state and start it again.`);
        }
      }
      throw error;
    }
    return this.status();
  }
}

module.exports = { RoutingService };
