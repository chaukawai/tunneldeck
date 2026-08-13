const { randomUUID } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

class ConfigStore {
  constructor(userDataPath) {
    this.root = path.join(userDataPath, "vpn-configs");
    this.metadataPath = path.join(userDataPath, "vpn-profiles.json");
    fs.mkdirSync(this.root, { recursive: true, mode: 0o700 });
  }

  validate(contents) {
    const required = [
      /^\s*\[Interface\]\s*$/im,
      /^\s*PrivateKey\s*=\s*[A-Za-z0-9+/]{43}=\s*$/im,
      /^\s*Address\s*=\s*[^\r\n]+\/\d+\s*$/im,
      /^\s*\[Peer\]\s*$/im,
      /^\s*PublicKey\s*=\s*[A-Za-z0-9+/]{43}=\s*$/im,
      /^\s*AllowedIPs\s*=\s*[^\r\n]+\/\d+\s*$/im,
      /^\s*Endpoint\s*=\s*(?:\[[0-9A-Fa-f:]+\]|[^\s:]+):\d{1,5}\s*$/im
    ];
    if (!required.every((pattern) => pattern.test(contents))) {
      throw new Error("This file is not a complete WireGuard config. Check Interface, Peer, keys, Address, AllowedIPs and Endpoint.");
    }
  }

  load() {
    let profiles = [];
    try {
      profiles = JSON.parse(fs.readFileSync(this.metadataPath, "utf8"));
    } catch {}
    const available = profiles.filter((profile) => fs.existsSync(profile.configPath));
    if (available.length !== profiles.length) this.save(available);
    return available;
  }

  save(profiles) {
    fs.writeFileSync(this.metadataPath, JSON.stringify(profiles, null, 2), { mode: 0o600 });
  }

  import(sourcePath) {
    if (path.extname(sourcePath).toLowerCase() !== ".conf") {
      throw new Error("Choose a WireGuard .conf file.");
    }
    if (fs.statSync(sourcePath).size > 1024 * 1024) {
      throw new Error("This config is unexpectedly large. Choose a WireGuard .conf file smaller than 1 MB.");
    }
    const contents = fs.readFileSync(sourcePath, "utf8");
    this.validate(contents);
    const id = randomUUID();
    const label = path.basename(sourcePath, path.extname(sourcePath));
    const configPath = path.join(this.root, `${id}.conf`);
    fs.copyFileSync(sourcePath, configPath);
    if (process.platform !== "win32") fs.chmodSync(configPath, 0o600);
    const profiles = this.load();
    const profile = { id, label, configPath };
    profiles.push(profile);
    this.save(profiles);
    return profile;
  }

  remove(id) {
    const profiles = this.load();
    const profile = profiles.find((item) => item.id === id);
    if (!profile) return;
    try { fs.unlinkSync(profile.configPath); } catch {}
    this.save(profiles.filter((item) => item.id !== id));
  }
}

module.exports = { ConfigStore };
