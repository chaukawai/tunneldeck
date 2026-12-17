const path = require("node:path");
const { createPublicKey } = require("node:crypto");
const fs = require("node:fs");
const { app, BrowserWindow, dialog, ipcMain, session, shell } = require("electron");
const { ConfigStore } = require("./services/config-store");
const { AppStore } = require("./services/app-store");
const { TunnelManager } = require("./services/tunnel-manager");
const { WholeDeviceVpnService } = require("./services/whole-device-vpn-service");
const { RoutingService } = require("./services/routing-service");
const { WireGuardInstallService } = require("./services/wireguard-install-service");
const { registeredApps, routedInstallerFor, builtInUpdaterFor, launch, isRunning, quit } = require("./services/app-launcher");
const { RoutedInstallerService } = require("./services/routed-installer-service");
const { UpdaterProxyService } = require("./services/updater-proxy-service");
const { UpdateService } = require("./services/update-service");
const { checkUpdateSafety, completeUpdate } = require("./services/self-update");

const projectRoot = path.resolve(__dirname, "..", "..");
if (process.env.TUNNELDECK_USER_DATA_DIR) {
  app.setPath("userData", path.resolve(process.env.TUNNELDECK_USER_DATA_DIR));
}
const hasSingleInstanceLock = app.requestSingleInstanceLock();
let window;
let configStore;
let appStore;
let tunnelManager;
let routingService;
let wholeDeviceVpn;
let wireGuardInstallService;
let updateService;
let routedInstallerService;
let updaterProxyService;
let selectedApp = null;
let selectedProfileId = null;
let quittingAfterProxyRestore = false;
let activeActions = 0;
let startupChecked = false;

function preventExitDuringUpdate(event) {
  if (updateService?.opening && !updateService.quittingForUpdate) event.preventDefault();
}

async function acknowledgeUpdate() {
  if (!app.isPackaged || startupChecked) return;
  startupChecked = true;
  const installed = await completeUpdate(app.getPath("userData"), app.getVersion(),
    (version) => updateService.noteIncompleteUpdate(version)).catch(() => false);
  if (installed === false && window && !window.isDestroyed()) {
    const { manualSteps } = updateService.status();
    await dialog.showMessageBox(window, {
      type: "warning",
      title: "Update incomplete",
      message: `TunnelDeck is still running version ${app.getVersion()}.`,
      detail: manualSteps
        ? `The automatic update did not finish. Choose Check for updates and download again if needed.\n\n${manualSteps}`
        : "The previous installation did not finish. Check for updates to try again, or ask your administrator for the installer.",
      buttons: ["Keep using this version"]
    });
  }
}

function updateConfig() {
  const configPath = app.isPackaged
    ? path.join(process.resourcesPath, "update-config.json")
    : path.join(projectRoot, ".build", "desktop", "update-config.json");
  try {
    const { manifestUrl, publicKey } = JSON.parse(fs.readFileSync(configPath, "utf8"));
    if (!publicKey || createPublicKey(publicKey).asymmetricKeyType !== "ed25519") return {};
    return { manifestUrl: process.env.TUNNELDECK_UPDATE_MANIFEST_URL || manifestUrl, publicKey };
  } catch {
    return {};
  }
}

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
  window.on("close", preventExitDuringUpdate);
  window.webContents.once("did-finish-load", () => acknowledgeUpdate().catch(() => {}));
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  window.webContents.on("will-navigate", (event) => event.preventDefault());
  if (!app.isPackaged && process.env.TUNNELDECK_CAPTURE_PATH) {
    const captureWidth = Number.parseInt(process.env.TUNNELDECK_CAPTURE_WIDTH || "", 10);
    const captureHeight = Number.parseInt(process.env.TUNNELDECK_CAPTURE_HEIGHT || "", 10);
    if (Number.isFinite(captureWidth) && Number.isFinite(captureHeight)) {
      window.setSize(Math.max(900, captureWidth), Math.max(620, captureHeight));
    }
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
  const tunnel = await routingService.status();
  if (tunnel.running && profiles.some((profile) => profile.id === tunnel.profileId)) {
    selectedProfileId = tunnel.profileId;
  }
  const apps = registeredApps();
  const customApps = appStore.load();
  const allApps = [...apps, ...customApps];
  const refreshedSelection = allApps.find((candidate) => candidate.id === selectedApp?.id);
  if (refreshedSelection) {
    selectedApp = refreshedSelection;
  } else {
    selectedApp = apps.find((candidate) => candidate.path) || customApps[0] || apps[0] || null;
  }
  return {
    platform: process.platform,
    runtimeMode: app.isPackaged ? "installed" : "project",
    testBuild: require("../../package.json").testBuild,
    profiles,
    selectedProfileId,
    registeredApps: apps,
    customApps,
    selectedApp,
    tunnel,
    wireGuardInstall: wireGuardInstallService.status(),
    updaterProxy: updaterProxyService.status(),
    update: updateService.status()
  };
}

app.whenReady().then(async () => {
  if (!hasSingleInstanceLock) return;
  configStore = new ConfigStore(app.getPath("userData"));
  appStore = new AppStore(app.getPath("userData"));
  tunnelManager = new TunnelManager({
    userDataPath: app.getPath("userData"),
    resourcesPath: process.resourcesPath,
    isPackaged: app.isPackaged,
    projectRoot
  });
  wholeDeviceVpn = new WholeDeviceVpnService({ userDataPath: app.getPath("userData") });
  routingService = new RoutingService({
    userDataPath: app.getPath("userData"), appTunnel: tunnelManager, wholeDevice: wholeDeviceVpn
  });
  const wireguardSession = session.fromPartition("tunneldeck-wireguard-installer", { cache: false });
  wireGuardInstallService = new WireGuardInstallService({
    userDataPath: app.getPath("userData"),
    adapter: wholeDeviceVpn.adapter,
    fetchImpl: async (url, options) => {
      const proxy = await tunnelManager.status();
      await wireguardSession.setProxy(proxy.healthy
        ? { mode: "fixed_servers", proxyRules: "http://127.0.0.1:25345", proxyBypassRules: "<-loopback>" }
        : { mode: "direct" });
      await wireguardSession.closeAllConnections();
      return wireguardSession.fetch(url, options);
    }
  });
  updateService = new UpdateService({
    currentVersion: app.getVersion(),
    ...updateConfig(),
    userDataPath: app.getPath("userData"),
    platform: process.platform
  });
  const installerSession = session.fromPartition("tunneldeck-routed-installer", { cache: false });
  routedInstallerService = new RoutedInstallerService({
    downloadDirectory: path.join(app.getPath("userData"), "runtime", "downloads"),
    platform: process.platform,
    fetchImpl: async (url, options) => {
      await installerSession.setProxy({
        mode: "fixed_servers",
        proxyRules: "http://127.0.0.1:25345",
        proxyBypassRules: "<-loopback>"
      });
      await installerSession.closeAllConnections();
      return installerSession.fetch(url, options);
    }
  });
  updaterProxyService = new UpdaterProxyService({ userDataPath: app.getPath("userData") });
  let updaterProxyRecoveryError = null;
  try {
    await updaterProxyService.initialize();
  } catch (error) {
    updaterProxyRecoveryError = error;
  }
  createWindow();
  if (updaterProxyRecoveryError) {
    dialog.showMessageBox(window, {
      type: "warning",
      buttons: ["Review in TunnelDeck"],
      title: "Updater proxy needs recovery",
      message: "TunnelDeck found temporary updater settings from an earlier session.",
      detail: `${updaterProxyRecoveryError.message}\nUse Restore network in TunnelDeck before quitting.`
    }).catch(() => {});
  }
  setTimeout(() => updateService.check().catch(() => {}), 1_500);
  const updateTimer = setInterval(() => updateService.check().catch(() => {}), 24 * 60 * 60 * 1_000);
  updateTimer.unref();
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

app.on("before-quit", (event) => {
  if (updateService?.opening && !updateService.quittingForUpdate) return preventExitDuringUpdate(event);
  if (quittingAfterProxyRestore || !wholeDeviceVpn) return;
  // The native VPN must be removed before quitting; a failed removal keeps recovery available.
  if (!wholeDeviceVpn.readState() && !updaterProxyService?.status().active && !wireGuardInstallService?.busy) return;
  event.preventDefault();
  (async () => {
    if (routingService.busy) throw new Error("Wait for the route change to finish before quitting TunnelDeck.");
    if (wireGuardInstallService?.busy) throw new Error("Wait for WireGuard installation to finish before quitting TunnelDeck.");
    if (updaterProxyService?.status().active) await updaterProxyService.stop();
    if (wholeDeviceVpn.readState()) await wholeDeviceVpn.stop();
  })().then(() => {
    quittingAfterProxyRestore = true;
    app.quit();
  }).catch((error) => {
    if (!window || window.isDestroyed()) createWindow();
    dialog.showMessageBox(window, {
      type: "warning",
      buttons: ["Keep TunnelDeck open"],
      title: "Restore network settings before quitting",
      message: error.message,
      detail: wireGuardInstallService?.busy
        ? "WireGuard installation is still in progress. Keep TunnelDeck open until it finishes."
        : "TunnelDeck is staying open so you can restore the network. Stop whole-device VPN or restore updater settings before quitting."
    }).catch(() => {});
  });
});

ipcMain.handle("state:get", getState);

function requireInstallationFinished() {
  if (wireGuardInstallService.busy) throw new Error("Wait for WireGuard installation to finish before changing routes.");
}

// Keep route mutations and native dialogs out of the confirmed install window.
// Status polling and background downloads can continue during ordinary actions.
function registerAction(channel, handler) {
  ipcMain.handle(channel, async (...args) => {
    if (updateService.opening) throw new Error("Wait for the TunnelDeck update to finish.");
    activeActions++;
    try { return await handler(...args); } finally { activeActions--; }
  });
}

registerAction("profile:select", async (_event, id) => {
  if (typeof id !== "string" || !configStore.load().some((profile) => profile.id === id)) {
    throw new Error("The selected VPN profile is unavailable.");
  }
  selectedProfileId = id;
  return getState();
});

registerAction("profile:switch", async (_event, id) => {
  requireInstallationFinished();
  const profile = configStore.load().find((item) => item.id === id);
  if (!profile) throw new Error("The selected VPN profile is unavailable.");
  const current = await routingService.status();
  const previousProfile = configStore.load().find((item) => item.id === current.profileId);
  if (updaterProxyService.status().active) await updaterProxyService.stop();
  await routingService.switch(profile, previousProfile);
  selectedProfileId = id;
  return { ...(await getState()), notice: `Tunnel switched to ${profile.label}.` };
});

registerAction("profile:import", async () => {
  const result = await dialog.showOpenDialog(window, {
    title: "Import WireGuard config",
    properties: ["openFile"],
    filters: [{ name: "WireGuard config", extensions: ["conf"] }]
  });
  if (result.canceled || !result.filePaths[0]) return getState();
  const tunnel = await routingService.status();
  const profile = configStore.import(result.filePaths[0]);
  if (!tunnel.running) selectedProfileId = profile.id;
  return { ...(await getState()), notice: tunnel.running ? "Profile imported. The live route was not changed." : "VPN profile imported." };
});

registerAction("profile:delete", async (_event, id) => {
  if (typeof id !== "string") throw new Error("The selected VPN profile is unavailable.");
  const tunnel = await routingService.status();
  if (tunnel.running && tunnel.profileId === id) {
    throw new Error("This VPN profile is in use. Stop the tunnel before deleting it.");
  }
  configStore.remove(id);
  if (selectedProfileId === id) selectedProfileId = null;
  return getState();
});

registerAction("tunnel:start", async () => {
  requireInstallationFinished();
  const profile = configStore.load().find((item) => item.id === selectedProfileId);
  if (!profile) throw new Error("Import and select a WireGuard config first.");
  await routingService.start(profile);
  return getState();
});

registerAction("tunnel:stop", async () => {
  requireInstallationFinished();
  if (updaterProxyService.status().active) await updaterProxyService.stop();
  await routingService.stop();
  return getState();
});

registerAction("routing:set-mode", async (_event, mode) => {
  requireInstallationFinished();
  if (!["app-only", "whole-device"].includes(mode)) throw new Error("Choose App only or Whole device.");
  const current = await routingService.status();
  if (current.mode === mode) return getState();
  const profile = configStore.load().find((item) => item.id === current.profileId);
  if (current.running) {
    const result = await dialog.showMessageBox(window, {
      type: "warning",
      buttons: ["Cancel", mode === "whole-device" ? "Use whole-device VPN" : "Use App only"],
      defaultId: 1, cancelId: 0,
      title: "Change routing mode",
      message: mode === "whole-device"
        ? "Route this PC's internet traffic through the selected VPN?"
        : "Return other applications to the usual network?",
      detail: "The connection will pause briefly. Windows will request administrator approval for whole-device VPN. Reopen any apps previously launched by TunnelDeck so they receive the new routing settings."
    });
    if (result.response === 0) return getState();
  }
  if (updaterProxyService.status().active) await updaterProxyService.stop();
  await routingService.change(mode, profile);
  return {
    ...(await getState()),
    notice: current.running
      ? "Routing mode changed. Reopen apps previously launched by TunnelDeck to apply the new route."
      : "Routing mode selected. Start the tunnel when ready."
  };
});

registerAction("routing:install-wireguard", async () => {
  if (routingService.busy) throw new Error("Wait for the route change to finish before installing WireGuard.");
  const result = await wireGuardInstallService.install();
  return {
    ...(await getState()),
    notice: result.restartRequired
      ? "WireGuard installed. Restart Windows before using whole-device VPN."
      : result.alreadyInstalled
        ? "WireGuard is already installed and verified. Your current route was not changed."
        : "WireGuard installed and verified. Select Whole device and start the VPN when ready. Your current route was not changed."
  };
});

registerAction("app:select-registered", async (_event, id) => {
  if (typeof id !== "string") throw new Error("The selected application is unavailable.");
  selectedApp = registeredApps().find((candidate) => candidate.id === id) || selectedApp;
  return getState();
});

registerAction("app:select-custom", async () => {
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

registerAction("app:select-custom-saved", async (_event, id) => {
  if (typeof id !== "string") throw new Error("The selected application is unavailable.");
  selectedApp = appStore.load().find((candidate) => candidate.id === id) || selectedApp;
  return getState();
});

registerAction("app:remove-custom", async (_event, id) => {
  if (typeof id !== "string") throw new Error("The selected application is unavailable.");
  appStore.remove(id);
  if (selectedApp?.id === id) selectedApp = null;
  return getState();
});

registerAction("app:launch", async () => {
  const tunnel = await routingService.status();
  if (!tunnel.healthy) throw new Error("Start a healthy tunnel before launching the selected app.");
  if (!selectedApp) throw new Error("Select an application first.");
  if (!selectedApp.path) throw new Error(`${selectedApp.displayName} was not detected on this device.`);
  if (selectedApp.launchMode === "cli") {
    const result = await dialog.showOpenDialog(window, {
      title: "Choose a project folder for Codex CLI",
      defaultPath: app.getPath("documents"),
      buttonLabel: "Open Codex CLI",
      properties: ["openDirectory"]
    });
    if (result.canceled || !result.filePaths[0]) return getState();
    await launch(selectedApp, {
      workingDirectory: result.filePaths[0],
      launcherDirectory: path.join(app.getPath("userData"), "runtime", "launchers"),
      stagingDirectory: path.join(app.getPath("userData"), "runtime", "staged-apps"),
      routingMode: tunnel.mode
    });
    return { ...(await getState()), notice: `Codex CLI opened in ${path.basename(result.filePaths[0])}.` };
  }
  if (!selectedApp.windowsStoreApp && isRunning(selectedApp)) {
    const result = await dialog.showMessageBox(window, {
      type: "warning",
      buttons: ["Cancel", `Restart ${selectedApp.displayName}`],
      defaultId: 1,
      cancelId: 0,
      title: `${selectedApp.displayName} is already open`,
      message: `${selectedApp.displayName} must restart to receive the current routing settings.`,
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
  const result = await launch(selectedApp, { routingMode: tunnel.mode });
  return {
    ...(await getState()),
    notice: result?.notice || `${selectedApp.displayName} launched through the shared route.`
  };
});

registerAction("app:download-routed-installer", async () => {
  if (!selectedApp) throw new Error("Select an application first.");
  const installer = routedInstallerFor(selectedApp);
  if (!installer) {
    throw new Error(`No routed installer is available for ${selectedApp.displayName} on this platform.`);
  }
  const tunnel = await tunnelManager.status();
  if (!tunnel.healthy) throw new Error("Start a healthy tunnel before downloading the installer.");
  const profile = configStore.load().find((item) => item.id === tunnel.profileId);
  const confirmation = await dialog.showMessageBox(window, {
    type: "info",
    buttons: ["Cancel", "Download installer"],
    defaultId: 1,
    cancelId: 0,
    title: `Download ${selectedApp.displayName} through the tunnel`,
    message: `Download the official ${selectedApp.displayName} installer through ${profile?.label || "the live tunnel"}?`,
    detail: "TunnelDeck will verify the downloaded disk image with macOS Gatekeeper before opening it. The application will not be closed automatically."
  });
  if (confirmation.response === 0) return getState();
  const result = await routedInstallerService.download(installer);
  const openError = await shell.openPath(result.filePath);
  if (openError) throw new Error(`The verified installer was downloaded, but macOS could not open it: ${openError}`);
  return {
    ...(await getState()),
    notice: `${selectedApp.displayName} installer verified and opened. Quit the app before replacing it.`
  };
});

registerAction("app:enable-updater-proxy", async () => {
  if (!selectedApp) throw new Error("Select an application first.");
  const updater = builtInUpdaterFor(selectedApp);
  if (!updater) throw new Error(`Built-in updater mode is unavailable for ${selectedApp.displayName}.`);
  const tunnel = await tunnelManager.status();
  if (!tunnel.healthy) throw new Error("Start a healthy tunnel before enabling built-in updater mode.");
  const profile = configStore.load().find((item) => item.id === tunnel.profileId);
  const confirmation = await dialog.showMessageBox(window, {
    type: "warning",
    buttons: ["Cancel", "Enable for 30 minutes"],
    defaultId: 1,
    cancelId: 0,
    title: `Enable ${selectedApp.displayName} updater mode`,
    message: `Temporarily route OpenAI update traffic through ${profile?.label || "the live tunnel"}?`,
    detail: "macOS will request administrator approval. This changes the active network service's automatic proxy settings; other OpenAI apps may also use the tunnel. TunnelDeck saves the original settings and restores them after 30 minutes, when you stop the mode, or before TunnelDeck quits."
  });
  if (confirmation.response === 0) return getState();
  await updaterProxyService.start(updater.domains);
  if (selectedApp.path) await shell.openPath(selectedApp.path);
  return {
    ...(await getState()),
    notice: `Updater mode active. In ${selectedApp.displayName}, choose Check for Updates; restore the network when the update finishes.`
  };
});

registerAction("app:disable-updater-proxy", async () => {
  await updaterProxyService.stop();
  return { ...(await getState()), notice: "Original macOS network settings restored." };
});

ipcMain.handle("runtime:open-logs", async () => {
  const logPath = path.join(app.getPath("userData"), "runtime", "log");
  fs.mkdirSync(logPath, { recursive: true });
  await shell.openPath(logPath);
});

function updateNotice(update) {
  return {
    update,
    notice: update.available
      ? `TunnelDeck ${update.latestVersion} is available.`
      : `TunnelDeck ${update.currentVersion} is up to date.`
  };
}

ipcMain.handle("update:check", async () => {
  if (!updateService.status().configured) throw new Error("Set the Google Drive link for latest.json first.");
  return updateNotice(await updateService.check());
});

ipcMain.handle("update:set-link", async (_event, url) => updateNotice(await updateService.setLink(url)));

ipcMain.handle("update:restore-default", async () => updateNotice(await updateService.restoreDefault()));

async function openDriveDownload() {
  await shell.openExternal(updateService.browserLink());
  return { update: updateService.status(), notice: "Google Drive opened in your browser. Check the file before installing." };
}

ipcMain.handle("update:open-browser", openDriveDownload);

ipcMain.handle("update:open-download", async () => {
  if (!updateService.status().verifiedSource) return openDriveDownload();
  const update = await updateService.download();
  return { update, notice: `TunnelDeck ${update.latestVersion} downloaded and verified.` };
});

async function ensureReadyToUpdate() {
  if (activeActions) throw new Error("Finish the current action before updating TunnelDeck.");
  await checkUpdateSafety({ platform: process.platform, routingService, wireGuardInstallService, updaterProxyService });
}

ipcMain.handle("update:install", async () => {
  if (!app.isPackaged) throw new Error("Install TunnelDeck before using Update & restart.");
  const launched = await updateService.install({
    checkReady: ensureReadyToUpdate,
    confirm: async (version) => {
      const { response } = await dialog.showMessageBox(window, {
        type: "question",
        title: "Update TunnelDeck",
        message: `Update to TunnelDeck ${version} and restart?`,
        detail: "TunnelDeck will close and reopen. Save your work first. Routed applications may lose their connection briefly. Your VPN profiles and settings will be kept.",
        buttons: ["Cancel", "Update & restart"],
        defaultId: 0,
        cancelId: 0
      });
      return response === 1;
    }
  });
  if (launched) app.quit();
  return { update: updateService.status() };
});

ipcMain.handle("update:open-installer", async () => {
  const { manualFallback, manualSteps } = updateService.status();
  if (app.isPackaged && !manualFallback) {
    throw new Error("Choose Update & restart to install this update.");
  }
  const opened = await updateService.openInstaller(async (version) => {
    await ensureReadyToUpdate();
    const { response } = await dialog.showMessageBox(window, {
      type: "question",
      title: "Install TunnelDeck manually",
      message: `Open the verified TunnelDeck ${version} installer?`,
      detail: manualSteps || "Installation may close TunnelDeck and interrupt routed apps. Finish any active work before continuing.",
      buttons: ["Cancel", "Open installer"],
      defaultId: 0,
      cancelId: 0
    });
    return response === 1;
  }, async (file) => {
    await ensureReadyToUpdate();
    return shell.openPath(file);
  });
  return { update: updateService.status(), notice: opened ? manualSteps || "Follow the installer to finish updating." : "" };
});
