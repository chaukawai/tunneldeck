const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { createPublicKey } = require("node:crypto");
const fs = require("node:fs");
const { app, BrowserWindow, dialog, ipcMain, nativeImage, session, shell } = require("electron");
const { ReportService, saveReportZip } = require("./services/report-service");
const { ConfigStore } = require("./services/config-store");
const { AppStore } = require("./services/app-store");
const { TunnelManager } = require("./services/tunnel-manager");
const { WholeDeviceVpnService } = require("./services/whole-device-vpn-service");
const { MacCompanionProxy } = require("./services/mac-companion-proxy");
const { RoutingService } = require("./services/routing-service");
const { WireGuardInstallService } = require("./services/wireguard-install-service");
const { registeredApps, routedInstallerFor, launch } = require("./services/app-launcher");
const { RoutedInstallerService } = require("./services/routed-installer-service");
const { recoverLegacyProxy } = require("./services/legacy-proxy-recovery");
const { UpdateService } = require("./services/update-service");
const { checkUpdateSafety, completeUpdate } = require("./services/self-update");

const projectRoot = path.resolve(__dirname, "..", "..");
const rendererFile = path.join(__dirname, "..", "renderer", "index.html");
if (process.env.TUNNELDECK_USER_DATA_DIR) {
  app.setPath("userData", path.resolve(process.env.TUNNELDECK_USER_DATA_DIR));
}
const hasSingleInstanceLock = app.requestSingleInstanceLock();
let window;
let configStore;
let appStore;
let tunnelManager;
const companionProxy = new MacCompanionProxy();
let routingService;
let wholeDeviceVpn;
let wireGuardInstallService;
let updateService;
let reports;
let reportRoute;
let routedInstallerService;
let selectedApp = null;
let selectedProfileId = null;
let quittingAfterNetworkRestore = false;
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
    const { manifestUrl, publicKey, reportUrl } = JSON.parse(fs.readFileSync(configPath, "utf8"));
    if (!publicKey || createPublicKey(publicKey).asymmetricKeyType !== "ed25519") return {};
    return { manifestUrl: process.env.TUNNELDECK_UPDATE_MANIFEST_URL || manifestUrl, publicKey, reportUrl };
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
  window.loadFile(rendererFile);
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
  reportRoute = { mode: tunnel.mode, healthy: tunnel.healthy, running: tunnel.running };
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
    companionRoute: await companionProxy.status(selectedApp, tunnel),
    tunnel,
    wireGuardInstall: wireGuardInstallService.status(),
    update: updateService.status()
  };
}

app.whenReady().then(async () => {
  if (!hasSingleInstanceLock) return;
  configStore = new ConfigStore(app.getPath("userData"));
  appStore = new AppStore(app.getPath("userData"));
  tunnelManager = new TunnelManager({
    beforeStop: () => companionProxy.stop(),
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
  const { reportUrl, ...updates } = updateConfig();
  reports = new ReportService({
    userDataPath: app.getPath("userData"), version: app.getVersion(), nativeImage,
    endpoint: app.isPackaged ? reportUrl : process.env.TUNNELDECK_REPORT_URL || reportUrl
  });
  updateService = new UpdateService({
    currentVersion: app.getVersion(),
    ...updates,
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
  createWindow();
  await recoverLegacyProxy(app.getPath("userData"), async () => {
    const { response } = await dialog.showMessageBox(window, {
      type: "warning", title: "Restore previous proxy settings",
      message: "An earlier version of TunnelDeck left a temporary proxy enabled.",
      detail: "Restore the previous automatic proxy settings for the affected network services? macOS may ask for administrator approval.",
      buttons: ["Later", "Restore network"], defaultId: 1, cancelId: 0
    });
    return response === 1;
  }).catch(() => dialog.showMessageBox(window, {
    type: "warning", title: "Check proxy settings", buttons: ["Close"],
    message: "TunnelDeck could not restore your previous proxy settings.",
    detail: "Review Automatic Proxy Configuration in macOS Network settings or reopen TunnelDeck to retry."
  }));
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
  if (quittingAfterNetworkRestore || !wholeDeviceVpn) return;
  // The native VPN must be removed before quitting; a failed removal keeps recovery available.
  if (!companionProxy.enabled && !routingService?.busy && !wholeDeviceVpn.readState() && !wireGuardInstallService?.busy) return;
  event.preventDefault();
  (async () => {
    if (routingService.busy) throw new Error("Wait for the route change to finish before quitting TunnelDeck.");
    if (wireGuardInstallService?.busy) throw new Error("Wait for WireGuard installation to finish before quitting TunnelDeck.");
    await companionProxy.stop();
    if (wholeDeviceVpn.readState()) await wholeDeviceVpn.stop();
  })().then(() => {
    quittingAfterNetworkRestore = true;
    app.quit();
  }).catch((error) => {
    if (!window || window.isDestroyed()) createWindow();
    dialog.showMessageBox(window, {
      type: "warning",
      buttons: ["Keep TunnelDeck open"],
      title: "Restore network settings before quitting",
      message: error.message,
      detail: companionProxy.enabled ? "Turn off the temporary proxy before quitting TunnelDeck."
        : wireGuardInstallService?.busy
        ? "WireGuard installation is still in progress. Keep TunnelDeck open until it finishes."
        : "TunnelDeck is staying open so you can restore the network. Stop the whole-device VPN before quitting."
    }).catch(() => {});
  });
});

function handleRequest(channel, handler) {
  ipcMain.handle(channel, async (...args) => {
    const [event] = args;
    if (!window || window.isDestroyed() || event.sender !== window.webContents ||
        event.senderFrame !== window.webContents.mainFrame || event.senderFrame.url !== pathToFileURL(rendererFile).href) {
      throw new Error("Only the TunnelDeck window can perform this action.");
    }
    try { return await handler(...args); } catch (error) {
      reports?.record(channel, error);
      throw error;
    }
  });
}

handleRequest("state:get", getState);

function requireInstallationFinished() {
  if (wireGuardInstallService.busy) throw new Error("Wait for WireGuard installation to finish before changing routes.");
}

// Keep route mutations and native dialogs out of the confirmed install window.
// Status polling and background downloads can continue during ordinary actions.
function registerAction(channel, handler) {
  handleRequest(channel, async (...args) => {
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
        ? "Route all applications through the selected VPN?"
        : "Return other applications to the usual network?",
      detail: "The connection will pause briefly. Your system will request administrator approval to change VPN routes and DNS. Reopen any apps previously launched by TunnelDeck so they receive the new routing settings."
    });
    if (result.response === 0) return getState();
  }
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

registerAction("app:companion-route", async (_event, enabled) => {
  requireInstallationFinished();
  if (typeof enabled !== "boolean") throw new Error("Choose whether to use the companion route.");
  const notice = await routingService.exclusive(async () => {
    if (!enabled) {
      await companionProxy.stop();
      return "Temporary proxy removed. Reopen the companion app to use the usual network.";
    }
    const target = registeredApps().find(item => item.id === selectedApp?.id);
    const tunnel = await routingService.status();
    const started = await companionProxy.enable(target, tunnel, async ({ name, domains }) => {
      const choice = await dialog.showMessageBox(window, {
        type: "warning", title: `Route ${name}`,
        message: `Use a temporary macOS proxy for ${name}?`,
        detail: `All apps using the macOS proxy will route HTTP and HTTPS requests to ${domains} and their subdomains through this tunnel. Other sites keep their usual route.\n\nThis requires administrator approval. The rule ends when you turn it off, stop or switch the tunnel, or quit TunnelDeck.`,
        buttons: ["Cancel", `Route ${name}`], defaultId: 0, cancelId: 0
      });
      return choice.response === 1;
    }, port => tunnelManager.listenerPid(port));
    if (started) return "Temporary proxy enabled. Reopen Control computer in the desktop app and choose Retry.";
  });
  return { ...(await getState()), notice };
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
  const target = selectedApp;
  const result = await launch(target, {
    routingMode: tunnel.mode,
    confirmRestart: async () => {
      const choice = await dialog.showMessageBox(window, {
        type: "warning",
        buttons: ["Cancel", `Restart ${target.displayName}`],
        defaultId: 1,
        cancelId: 0,
        title: `${target.displayName} is already open`,
        message: `${target.displayName} must restart to receive the current routing settings.`,
        detail: "Unsaved work in the application may be lost."
      });
      return choice.response === 1;
    }
  });
  if (result?.canceled) return getState();
  return {
    ...(await getState()),
    notice: result?.notice || `${target.displayName} launched through the shared route.`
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

// Reuse the displayed route. Opening a report must not run a network probe.
registerAction("report:preview", (_event, context) => reports.preview(reportRoute, context));

registerAction("report:save", async (_event, input) => {
  const payload = reports.prepare(input);
  const result = await dialog.showSaveDialog(window, {
    title: "Save problem report",
    defaultPath: `TunnelDeck-report-${new Date().toISOString().slice(0, 10)}.zip`,
    filters: [{ name: "ZIP archive", extensions: ["zip"] }]
  });
  if (result.canceled || !result.filePath) return false;
  try {
    await saveReportZip(result.filePath, payload);
    reports.snapshot = null;
    return true;
  } catch {
    throw new Error("Could not save the report. Choose a writable folder and try again.");
  }
});

registerAction("report:send", (_event, input) => reports.send(input));

handleRequest("runtime:open-logs", async () => {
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

handleRequest("update:check", async () => {
  if (!updateService.status().configured) throw new Error("Set the Google Drive link for latest.json first.");
  return updateNotice(await updateService.check());
});

handleRequest("update:set-link", async (_event, url) => updateNotice(await updateService.setLink(url)));

handleRequest("update:restore-default", async () => updateNotice(await updateService.restoreDefault()));

async function openDriveDownload() {
  await shell.openExternal(updateService.browserLink());
  return { update: updateService.status(), notice: "Google Drive opened in your browser. Check the file before installing." };
}

handleRequest("update:open-browser", openDriveDownload);

handleRequest("update:open-download", async () => {
  if (!updateService.status().verifiedSource) return openDriveDownload();
  const update = await updateService.download();
  return { update, notice: `TunnelDeck ${update.latestVersion} downloaded and verified.` };
});

async function ensureReadyToUpdate() {
  if (activeActions) throw new Error("Finish the current action before updating TunnelDeck.");
  await checkUpdateSafety({ platform: process.platform, routingService, wireGuardInstallService });
}

handleRequest("update:install", async () => {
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

handleRequest("update:open-installer", async () => {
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
