const { createHash } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

class AppStore {
  constructor(userDataPath) {
    this.metadataPath = path.join(userDataPath, "custom-apps.json");
  }

  load() {
    let apps = [];
    try {
      apps = JSON.parse(fs.readFileSync(this.metadataPath, "utf8"));
    } catch {}
    if (!Array.isArray(apps)) return [];
    const available = apps.filter((app) => typeof app?.path === "string" && fs.existsSync(app.path));
    if (available.length !== apps.length) this.save(available);
    return available;
  }

  save(apps) {
    fs.writeFileSync(this.metadataPath, JSON.stringify(apps, null, 2), { mode: 0o600 });
  }

  add(appPath) {
    const normalizedPath = path.resolve(appPath);
    const details = fs.statSync(normalizedPath);
    if (process.platform === "darwin" && (path.extname(normalizedPath).toLowerCase() !== ".app" || !details.isDirectory())) {
      throw new Error("Choose a macOS .app application.");
    }
    if (process.platform === "win32" && (path.extname(normalizedPath).toLowerCase() !== ".exe" || !details.isFile())) {
      throw new Error("Choose a Windows .exe application.");
    }
    const apps = this.load();
    const existing = apps.find((app) => app.path === normalizedPath);
    if (existing) return existing;
    const app = {
      id: `custom:${createHash("sha256").update(normalizedPath).digest("hex").slice(0, 16)}`,
      displayName: path.basename(normalizedPath, path.extname(normalizedPath)),
      kind: "custom",
      path: normalizedPath,
      compatibilityLabel: "Compatibility not verified"
    };
    apps.push(app);
    this.save(apps);
    return app;
  }

  remove(id) {
    const apps = this.load();
    this.save(apps.filter((app) => app.id !== id));
  }
}

module.exports = { AppStore };
