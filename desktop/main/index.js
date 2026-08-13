const path = require("node:path");
const fs = require("node:fs");
const { app, BrowserWindow, dialog, ipcMain } = require("electron");
const { ConfigStore } = require("./services/config-store");
const { AppStore } = require("./services/app-store");
const { TunnelManager } = require("./services/tunnel-manager");
const { registeredApps, launch, isRunning, quit } = require("./services/app-launcher");

const projectRoot = path.resolve(__dirname, "..", "..");
if (process.env.TUNNELDECK_USER_DATA_DIR) {
  app.setPath("userData", path.resolve(process.env.TUNNELDECK_USER_DATA_DIR));
}
const hasSingleInstanceLock = app.requestSingleInstanceLock();
let window;
let configStore;
let appStore;
let tunnelManager;
let selectedApp = null;
let selectedProfileId = null;

function createWindow() {
  window = new BrowserWindow({
    width: 1180,
    height: 760,
    minWidth: 900,
    minHeight: 620,
    backgroundColor: "#09131F",
    titleBarStyle: process.platform === "darwin" ? "hiddenInset" : "default",
    autoHideMenuBar: process.platform === "win32",
    webPreferences: {
      preload: path.join(__dirname, "..", "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  window.webContents.on("will-navigate", (event) => event.preventDefault());
  if (!app.isPackaged && process.env.TUNNELDECK_CAPTURE_PATH) {
    window.webContents.once("did-finish-load", async () => {
      await new Promise((resolve) => setTimeout(resolve, 500));
      const image = await window.capturePage();
      fs.writeFileSync(path.resolve(process.env.TUNNELDECK_CAPTURE_PATH), image.toPNG());
      if (process.env.TUNNELDECK_EXIT_AFTER_CAPTURE === "1") app.quit();
    });
  }
  window.loadFile(path.join(__dirname, "..", "renderer", "index.html"));
}

if (!hasSingleInstanceLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (!window) return;
    if (window.isMinimized()) window.restore();
    window.focus();
  });
}

async function getState() {
  const profiles = configStore.load();
  if (!profiles.some((profile) => profile.id === selectedProfileId)) {
    selectedProfileId = profiles[0]?.id || null;
  }
  const apps = registeredApps();
  const customApps = appStore.load();
  const allApps = [...apps, ...customApps];
  if (!allApps.some((candidate) => candidate.id === selectedApp?.id)) {
    selectedApp = apps.find((candidate) => candidate.path) || customApps[0] || apps[0] || null;
  }
  return {
    platform: process.platform,
    profiles,
    selectedProfileId,
    registeredApps: apps,
    customApps,
    selectedApp,
    tunnel: await tunnelManager.status()
  };
}

app.whenReady().then(() => {
  if (!hasSingleInstanceLock) return;
  configStore = new ConfigStore(app.getPath("userData"));
  appStore = new AppStore(app.getPath("userData"));
  tunnelManager = new TunnelManager({
    userDataPath: app.getPath("userData"),
    resourcesPath: process.resourcesPath,
    isPackaged: app.isPackaged,
    projectRoot
  });
  createWindow();
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

ipcMain.handle("state:get", getState);

ipcMain.handle("profile:select", async (_event, id) => {
  if (typeof id !== "string" || !configStore.load().some((profile) => profile.id === id)) {
    throw new Error("The selected VPN profile is unavailable.");
  }
  selectedProfileId = id;
  return getState();
});

ipcMain.handle("profile:switch", async (_event, id) => {
  const profile = configStore.load().find((item) => item.id === id);
  if (!profile) throw new Error("The selected VPN profile is unavailable.");
  selectedProfileId = id;
  await tunnelManager.switch(profile);
  return { ...(await getState()), notice: `Tunnel switched to ${profile.label}.` };
});

ipcMain.handle("profile:import", async () => {
  const result = await dialog.showOpenDialog(window, {
    title: "Import WireGuard config",
    properties: ["openFile"],
    filters: [{ name: "WireGuard config", extensions: ["conf"] }]
  });
  if (result.canceled || !result.filePaths[0]) return getState();
  const tunnel = await tunnelManager.status();
  const profile = configStore.import(result.filePaths[0]);
  if (!tunnel.running) selectedProfileId = profile.id;
  return { ...(await getState()), notice: tunnel.running ? "Profile imported. The live route was not changed." : "VPN profile imported." };
});

ipcMain.handle("profile:delete", async (_event, id) => {
  if (typeof id !== "string") throw new Error("The selected VPN profile is unavailable.");
  const tunnel = await tunnelManager.status();
  if (tunnel.running && tunnel.profileId === id) {
    throw new Error("This VPN profile is in use. Stop the tunnel before deleting it.");
  }
  configStore.remove(id);
  if (selectedProfileId === id) selectedProfileId = null;
  return getState();
});

ipcMain.handle("tunnel:start", async () => {
  const profile = configStore.load().find((item) => item.id === selectedProfileId);
  if (!profile) throw new Error("Import and select a WireGuard config first.");
  await tunnelManager.start(profile);
  return getState();
});

ipcMain.handle("tunnel:stop", async () => {
  await tunnelManager.stop();
  return getState();
});

ipcMain.handle("app:select-registered", async (_event, id) => {
  if (typeof id !== "string") throw new Error("The selected application is unavailable.");
  selectedApp = registeredApps().find((candidate) => candidate.id === id) || selectedApp;
  return getState();
});

ipcMain.handle("app:select-custom", async () => {
  const filters = process.platform === "darwin"
    ? [{ name: "macOS applications", extensions: ["app"] }]
    : [{ name: "Windows applications", extensions: ["exe"] }];
  const result = await dialog.showOpenDialog(window, {
    title: "Select application",
    properties: process.platform === "darwin" ? ["openDirectory"] : ["openFile"],
    filters
  });
  if (result.canceled || !result.filePaths[0]) return getState();
  const selectedPath = result.filePaths[0];
  selectedApp = appStore.add(selectedPath);
  return getState();
});

ipcMain.handle("app:select-custom-saved", async (_event, id) => {
  if (typeof id !== "string") throw new Error("The selected application is unavailable.");
  selectedApp = appStore.load().find((candidate) => candidate.id === id) || selectedApp;
  return getState();
});

ipcMain.handle("app:remove-custom", async (_event, id) => {
  if (typeof id !== "string") throw new Error("The selected application is unavailable.");
  appStore.remove(id);
  if (selectedApp?.id === id) selectedApp = null;
  return getState();
});

ipcMain.handle("app:launch", async () => {
  const tunnel = await tunnelManager.status();
  if (!tunnel.healthy) throw new Error("Start a healthy tunnel before launching the selected app.");
  if (!selectedApp) throw new Error("Select an application first.");
  if (isRunning(selectedApp)) {
    const result = await dialog.showMessageBox(window, {
      type: "warning",
      buttons: ["Cancel", `Restart ${selectedApp.displayName}`],
      defaultId: 1,
      cancelId: 0,
      title: `${selectedApp.displayName} is already open`,
      message: `${selectedApp.displayName} must restart to receive the private route settings.`,
      detail: "Unsaved work in the application may be lost."
    });
    if (result.response === 0) return getState();
    quit(selectedApp);
    const deadline = Date.now() + 5_000;
    while (isRunning(selectedApp) && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
    if (isRunning(selectedApp)) {
      throw new Error(`${selectedApp.displayName} did not close. Quit it manually, then try again.`);
    }
  }
  launch(selectedApp);
  return { ...(await getState()), notice: `${selectedApp.displayName} launched through the shared route.` };
});

ipcMain.handle("runtime:open-logs", async () => {
  const logPath = path.join(app.getPath("userData"), "runtime", "log");
  fs.mkdirSync(logPath, { recursive: true });
  const { shell } = require("electron");
  await shell.openPath(logPath);
});
