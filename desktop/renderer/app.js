const elements = {
  registeredApps: document.querySelector("#registered-apps"),
  customApps: document.querySelector("#custom-apps"),
  selectCustom: document.querySelector("#select-custom"),
  platform: document.querySelector("#platform-label"),
  profileSelect: document.querySelector("#profile-select"),
  importProfile: document.querySelector("#import-profile"),
  deleteProfile: document.querySelector("#delete-profile"),
  profileDeleteMenu: document.querySelector("#profile-delete-menu"),
  statusBadge: document.querySelector("#status-badge"),
  routeCard: document.querySelector(".route-card"),
  originName: document.querySelector("#origin-name"),
  originNetwork: document.querySelector("#origin-network"),
  transportLabel: document.querySelector("#transport-label"),
  httpProxyLabel: document.querySelector("#http-proxy-label"),
  appEyebrow: document.querySelector("#app-eyebrow"),
  routeTitle: document.querySelector(".header h1"),
  routeCopy: document.querySelector("#route-copy"),
  profileEyebrow: document.querySelector("#profile-eyebrow"),
  profileName: document.querySelector("#profile-name"),
  tunnelState: document.querySelector("#tunnel-state"),
  destinationIcon: document.querySelector("#destination-icon"),
  destinationName: document.querySelector("#destination-name"),
  compatibility: document.querySelector("#compatibility-label"),
  profileAction: document.querySelector("#profile-action"),
  tunnelAction: document.querySelector("#tunnel-action"),
  launchAction: document.querySelector("#launch-action"),
  refreshAction: document.querySelector("#refresh-action"),
  openLogs: document.querySelector("#open-logs"),
  currentVersion: document.querySelector("#current-version"),
  checkUpdates: document.querySelector("#check-updates"),
  updateNotice: document.querySelector("#update-notice"),
  setUpdateLink: document.querySelector("#set-update-link"),
  updateFeedback: document.querySelector("#update-feedback"),
  updateDialog: document.querySelector("#update-dialog"),
  updateDialogTitle: document.querySelector("#update-dialog-title"),
  restoreUpdateDefault: document.querySelector("#restore-update-default"),
  updateLink: document.querySelector("#update-link"),
  saveUpdateLink: document.querySelector("#save-update-link"),
  updateBanner: document.querySelector("#update-banner"),
  updateSymbol: document.querySelector("#update-symbol"),
  updateTitle: document.querySelector("#update-title"),
  updateMessage: document.querySelector("#update-message"),
  updateError: document.querySelector("#update-error"),
  updateProgress: document.querySelector("#update-progress"),
  downloadUpdate: document.querySelector("#download-update"),
  manualUpdate: document.querySelector("#manual-update"),
  browserUpdate: document.querySelector("#browser-update"),
  activity: document.querySelector(".activity"),
  activityTitle: document.querySelector("#activity-title"),
  activityMessage: document.querySelector("#activity-message"),
  loading: document.querySelector("#loading"),
  loadingMessage: document.querySelector("#loading-message"),
  modeAppOnly: document.querySelector("#mode-app-only"),
  modeWholeDevice: document.querySelector("#mode-whole-device"),
  scopeMessage: document.querySelector("#routing-scope-message"),
  scope: document.querySelector(".routing-scope"),
  companionRoute: document.querySelector("#companion-route"),
  installWireGuard: document.querySelector("#install-wireguard")
};

const appOnlyTitle = elements.routeTitle.textContent;
let state;
let busy = false;
let pinnedActivity = null;
let requestRevision = 0;
let pendingUpdate = null;
let updateFailure = null;
let updateFeedbackTimer;

const ERROR_PIN_MS = 20_000;
const NOTICE_PIN_MS = 8_000;

function setActivity(title, message, error = false, pinMs = 0) {
  elements.activity.classList.toggle("error", error);
  elements.activityTitle.textContent = title;
  elements.activityMessage.textContent = message;
  if (error && pinMs > 0) elements.activity.scrollIntoView({ block: "nearest" });
  if (pinMs > 0) {
    pinnedActivity = {
      title,
      message,
      error,
      until: Date.now() + pinMs
    };
  }
}

function applyDefaultActivity(profile, live, degraded, cliSelected, legacy, wholeDevice) {
  if (pinnedActivity) {
    if (Date.now() < pinnedActivity.until) {
      elements.activity.classList.toggle("error", pinnedActivity.error);
      elements.activityTitle.textContent = pinnedActivity.title;
      elements.activityMessage.textContent = pinnedActivity.message;
      return;
    }
    pinnedActivity = null;
  }
  if (degraded) setActivity("Route degraded", wholeDevice
    ? "The whole-device VPN is not healthy. Stop it to restore the network, then check your VPN profile."
    : "Wireproxy is running, but one or both local proxy ports are unavailable.", true);
  else if (wholeDevice && !live && (!state.tunnel.wholeDevice.available || state.tunnel.wholeDevice.queryFailed)) {
    setActivity("VPN unavailable", elements.scopeMessage.textContent, true);
  } else if (live && wholeDevice) setActivity("Whole-device VPN live", "All applications use the VPN, including their update traffic. Switch to App only when finished.");
  else if (live && legacy) setActivity("Legacy route adopted", "TunnelDeck 0.2 is safely reusing the healthy route started by TunnelDeck 0.1.");
  else if (live && cliSelected) setActivity("Route live", "Codex CLI was detected. Open it in a project folder when ready.");
  else if (live) setActivity("Route live", `${profile?.label || "Selected"} tunnel is ready for applications.`);
  else if (profile) setActivity("Route ready", "Start the tunnel when you are ready.");
  else setActivity("Profile required", "Import a WireGuard config to continue.");
}

function installPrerequisite() {
  if (state.wireGuardInstall?.busy) return "Wait for WireGuard installation to finish.";
  if (state.tunnel.busy) return "Wait for the route change to finish.";
  if (state.tunnel.wholeDevice?.running || (state.tunnel.mode === "whole-device" && state.tunnel.running)) {
    return "Stop the whole-device VPN before installing.";
  }
  if (state.tunnel.wholeDevice?.queryFailed) {
    return "Check the system VPN status before installing.";
  }
  if (state.platform === "win32" && state.tunnel.running) {
    return "Stop the shared tunnel before installing. Routed apps will disconnect.";
  }
  return "";
}

function renderInstallProgress() {
  if (busy) return;
  let message = "";
  if (state?.update.installing) message = `Installing TunnelDeck ${state.update.latestVersion} and restarting…`;
  else if (pendingUpdate === "install") message = "Preparing to update and restart TunnelDeck…";
  else if (state?.wireGuardInstall?.busy) {
    message = state.wireGuardInstall.phase === "downloading"
      ? "Downloading and verifying official WireGuard…"
      : "Installing WireGuard… Approve the Windows administrator prompt when it appears.";
  }
  document.querySelector(".sidebar").inert = Boolean(message);
  document.querySelector(".workspace").inert = Boolean(message);
  elements.loading.hidden = !message;
  if (message && elements.loadingMessage.textContent !== message) elements.loadingMessage.textContent = message;
}

// Avoid re-announcing unchanged live-region text on every state poll.
function updateText(element, text) {
  if (element.textContent !== text) element.textContent = text;
}

function renderUpdate(update) {
  renderInstallProgress();
  const checking = update.checking || pendingUpdate === "check" || pendingUpdate === "link";
  const downloading = update.downloading || (pendingUpdate === "download" && update.verifiedSource);
  const disabled = Boolean(busy || pendingUpdate || checking || downloading || update.installing);
  elements.currentVersion.textContent = state.testBuild
    ? `v${update.currentVersion} ${state.testBuild}`
    : `Private routing · v${update.currentVersion}`;
  elements.checkUpdates.disabled = disabled;
  elements.checkUpdates.textContent = checking ? "Checking…" : "Check for updates";
  elements.setUpdateLink.hidden = !update.configured || !update.canConfigure;
  elements.setUpdateLink.disabled = disabled;
  elements.saveUpdateLink.disabled = disabled;
  elements.restoreUpdateDefault.disabled = disabled;
  elements.restoreUpdateDefault.hidden = !update.hasDefault || !update.customLink;
  elements.updateBanner.hidden = !update.available;
  elements.updateNotice.hidden = !update.available;
  if (!update.available) return;

  updateText(elements.updateNotice, `v${update.latestVersion} ${update.ready ? "ready to install" : "available"}`);
  const progress = update.progress || 0;
  const fallback = update.browserFallback && !update.ready && !downloading;
  const project = state.runtimeMode === "project";
  const manual = update.ready && (project || update.manualFallback);
  const showSteps = Boolean(manual && update.manualSteps);
  const blocker = update.ready && installPrerequisite();
  let message = update.notes || "A newer TunnelDeck installer is available.";
  if (fallback) message = "Retry the download or open the Google Drive file in your browser.";
  if (update.ready) {
    message = "Save your work. TunnelDeck will restart after you confirm.";
    if (showSteps) message = update.manualSteps;
    else if (project) message = "Project builds can’t restart into an update. Open the installer to install TunnelDeck.";
    else if (update.manualFallback) message = "Retry the update or open the installer to complete it manually.";
  }
  elements.updateBanner.classList.toggle("manual-install", showSteps);
  const symbol = update.ready ? "M5 12l4 4L19 6" : "M12 4v12m-5-5 5 5 5-5M5 20h14";
  if (elements.updateSymbol.getAttribute("d") !== symbol) elements.updateSymbol.setAttribute("d", symbol);
  updateText(elements.updateTitle, showSteps
    ? `Install TunnelDeck ${update.latestVersion} manually`
    : `TunnelDeck ${update.latestVersion} ${update.ready ? "verified" : "available"}`);
  updateText(elements.updateMessage, blocker || message);
  updateText(elements.updateError, updateFailure && updateFailure.version === update.latestVersion ? updateFailure.message : "");
  elements.updateProgress.hidden = !downloading;
  elements.updateProgress.value = progress;
  elements.downloadUpdate.hidden = showSteps || (update.ready && project);
  elements.downloadUpdate.disabled = disabled || Boolean(blocker);
  updateText(elements.downloadUpdate, downloading ? `Downloading ${progress}%`
    : update.ready ? "Update & restart"
    : fallback ? "Retry download" : "Download update");
  elements.manualUpdate.hidden = !manual;
  elements.manualUpdate.disabled = disabled || Boolean(blocker);
  elements.browserUpdate.hidden = !fallback;
  elements.browserUpdate.disabled = disabled;
}

function render(next) {
  state = next;
  const profile = state.profiles.find((item) => item.id === state.selectedProfileId);
  const selectedApp = state.selectedApp;
  const companion = state.companionRoute;
  const cliSelected = selectedApp?.launchMode === "cli";
  const live = state.tunnel.healthy;
  const degraded = state.tunnel.degraded;
  const legacy = state.tunnel.legacy;
  const wholeDevice = state.tunnel.mode === "whole-device";
  const wholeDeviceStatus = state.tunnel.wholeDevice;
  const installingWireGuard = Boolean(state.wireGuardInstall?.busy);
  document.body.dataset.platform = state.platform;
  document.title = state.runtimeMode === "project" ? "TunnelDeck — Project" : "TunnelDeck";

  // Keep project builds visibly distinct while preserving the installed UI label.
  const platformName = state.platform === "darwin" ? "macOS" : state.platform === "win32" ? "Windows" : state.platform;
  elements.platform.textContent = state.runtimeMode === "project" ? `${platformName} · project` : platformName;
  elements.originName.textContent = state.platform === "win32" ? "This PC" : "This Mac";
  elements.originNetwork.textContent = wholeDevice && degraded ? "Check VPN" : wholeDevice && live ? "VPN routing" : "Usual network";
  elements.transportLabel.textContent = wholeDevice ? "WireGuard · system VPN" : "SOCKS5 · 25344";
  elements.httpProxyLabel.hidden = wholeDevice;
  elements.appEyebrow.textContent = wholeDevice ? "whole device" : selectedApp?.displayName || "selected app";
  elements.destinationIcon.textContent = wholeDevice ? "▣" : cliSelected ? ">_" : "⌘";
  elements.destinationName.textContent = wholeDevice ? "All applications" : selectedApp?.displayName || "Select app";
  elements.compatibility.textContent = wholeDevice ? "Whole-device routing" : selectedApp?.compatibilityLabel || "Compatibility not verified";
  elements.routeTitle.textContent = wholeDevice ? "Whole-device VPN" : appOnlyTitle;
  elements.routeCopy.textContent = wholeDevice
    ? degraded ? "VPN routing is incomplete. Stop the VPN to restore your usual network."
      : live ? "All applications use the VPN, including their updates."
      : "Start the VPN to route internet traffic for all applications through this profile."
    : companion?.enabled
    ? `macOS proxy for ${companion.domains}, including subdomains.`
    : cliSelected
    ? "Only Codex CLI sessions opened by TunnelDeck receive the private route settings. Everything else stays on the usual network."
    : selectedApp
    ? `Only ${selectedApp.displayName} receives the private route settings. Everything else stays on the usual network.`
    : "Select an application to use the private route.";

  elements.modeAppOnly.setAttribute("aria-pressed", String(!wholeDevice));
  elements.modeWholeDevice.setAttribute("aria-pressed", String(wholeDevice));
  elements.modeAppOnly.disabled = busy || installingWireGuard || state.tunnel.busy || legacy;
  elements.modeWholeDevice.disabled = busy || installingWireGuard || state.tunnel.busy || legacy || !wholeDeviceStatus.supported;
  elements.installWireGuard.hidden = !wholeDeviceStatus.automaticInstall || wholeDeviceStatus.available || wholeDeviceStatus.restartRequired;
  elements.installWireGuard.disabled = busy || Boolean(state.wireGuardInstall?.busy);
  elements.installWireGuard.textContent = state.wireGuardInstall?.busy ? "Installing WireGuard…" : "Install WireGuard";
  const scopeUnavailable = !wholeDeviceStatus.available || Boolean(wholeDeviceStatus.queryFailed);
  elements.scope.classList.toggle("unavailable", scopeUnavailable);
  elements.scopeMessage.textContent = legacy
    ? "Stop the legacy TunnelDeck route before changing scope."
    : wholeDeviceStatus.queryFailed ? "VPN status unavailable. Check WireGuard and refresh the route."
    : scopeUnavailable ? wholeDeviceStatus.message
    : wholeDevice
      ? `${platformName} may ask for admin approval to change routes and DNS. Reopen apps previously launched here.`
      : "Only apps launched here receive proxy settings. Other apps keep their usual network.";

  elements.companionRoute.hidden = !companion;
  if (companion) {
    elements.companionRoute.textContent = companion.enabled ? `Stop ${companion.name} proxy` : `Route ${companion.name}`;
    elements.companionRoute.disabled = busy || state.tunnel.busy || (!companion.enabled && !live);
    elements.companionRoute.setAttribute("aria-pressed", String(companion.enabled));
    if (scopeUnavailable && !companion.enabled) {
      elements.scopeMessage.textContent = `${elements.scopeMessage.textContent} ${companion.name} can use the App only proxy.`;
    } else {
      elements.scope.classList.toggle("unavailable", companion.enabled && !companion.active);
      elements.scopeMessage.textContent = companion.enabled
        ? companion.active ? `${companion.name} proxy on. Other apps using the system proxy share this route for these sites.`
          : "Temporary proxy unverified. Turn it off and check the tunnel."
        : live ? `Use the temporary proxy for ${companion.name} connection checks.`
          : `Start the tunnel to route ${companion.name} through a temporary macOS proxy.`;
    }
  }

  elements.profileSelect.replaceChildren();
  if (!state.profiles.length) {
    elements.profileSelect.add(new Option("No VPN profile", ""));
  } else {
    for (const item of state.profiles) {
      elements.profileSelect.add(new Option(item.label, item.id, false, item.id === state.selectedProfileId));
    }
  }
  elements.profileName.textContent = profile?.label || "No profile";
  elements.profileEyebrow.textContent = profile ? profile.label : "VPN profile";
  elements.profileSelect.disabled = busy || legacy;
  elements.profileSelect.setAttribute("aria-label", legacy
    ? "VPN profile, locked while a legacy TunnelDeck route is active"
    : "VPN profile");
  elements.deleteProfile.disabled = !state.profiles.length;
  elements.profileDeleteMenu.replaceChildren();
  for (const item of state.profiles) {
    const button = document.createElement("button");
    button.type = "button";
    const label = document.createElement("span");
    label.textContent = item.label;
    const stateLabel = document.createElement("small");
    const inUse = state.tunnel.running && state.tunnel.profileId === item.id;
    stateLabel.textContent = inUse ? "In use" : "Delete";
    button.append(label, stateLabel);
    button.addEventListener("click", () => {
      elements.profileDeleteMenu.hidden = true;
      elements.deleteProfile.setAttribute("aria-expanded", "false");
      if (inUse) {
        setActivity("Profile in use", "Stop the live tunnel before deleting this VPN profile.", true, ERROR_PIN_MS);
        return;
      }
      if (!confirm(`Delete ${item.label} and its copied config?`)) return;
      perform("Deleting VPN profile…", () => window.tunnelDeck.deleteProfile(item.id));
    });
    elements.profileDeleteMenu.append(button);
  }

  elements.registeredApps.replaceChildren();
  for (const app of state.registeredApps) {
    const button = document.createElement("button");
    button.className = `app-item ${selectedApp?.id === app.id ? "selected" : ""}`;
    button.disabled = !app.path;
    const appStatus = app.path
      ? app.launchMode === "cli" ? "Auto-detected" : app.compatibilityLabel
      : app.launchMode === "cli" ? "Not detected" : "Not installed";
    button.setAttribute("aria-label", app.path
      ? `Select ${app.displayName}, ${appStatus}`
      : `${app.displayName}, not detected`);
    const icon = document.createElement("i");
    icon.textContent = app.launchMode === "cli" ? ">_" : "⌘";
    const copy = document.createElement("span");
    const name = document.createElement("b");
    name.textContent = app.displayName;
    const label = document.createElement("small");
    label.textContent = appStatus;
    copy.append(name, label);
    button.append(icon, copy);
    button.addEventListener("click", () => perform("Selecting application…", () => window.tunnelDeck.selectRegisteredApp(app.id)));
    elements.registeredApps.append(button);
  }

  elements.customApps.replaceChildren();
  for (const app of state.customApps) {
    const item = document.createElement("div");
    item.className = `app-item custom-app-item ${selectedApp?.id === app.id ? "selected" : ""}`;
    const select = document.createElement("button");
    select.type = "button";
    select.className = "custom-app-select";
    const icon = document.createElement("i");
    icon.textContent = "◇";
    const copy = document.createElement("span");
    const name = document.createElement("b");
    name.textContent = app.displayName;
    const label = document.createElement("small");
    label.textContent = "Compatibility not verified";
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "remove-app";
    remove.textContent = "×";
    remove.setAttribute("aria-label", `Remove ${app.displayName}`);
    remove.addEventListener("click", (event) => {
      event.stopPropagation();
      if (!confirm(`Remove ${app.displayName} from TunnelDeck?`)) return;
      perform("Removing application…", () => window.tunnelDeck.removeCustomApp(app.id));
    });
    copy.append(name, label);
    select.append(icon, copy);
    select.addEventListener("click", () => perform("Selecting application…", () => window.tunnelDeck.selectSavedCustomApp(app.id)));
    item.append(select, remove);
    elements.customApps.append(item);
  }

  elements.routeCard.classList.toggle("live", live);
  elements.statusBadge.className = `status-badge ${live ? "live" : degraded ? "degraded" : ""}`;
  elements.statusBadge.innerHTML = `<span></span>${live ? "TUNNEL LIVE" : degraded ? "TUNNEL DEGRADED" : "TUNNEL IDLE"}`;
  elements.tunnelState.textContent = live ? wholeDevice ? "Whole-device VPN live" : "Private route live" : degraded ? "Route unavailable" : "Tunnel offline";
  elements.tunnelAction.querySelector("b").textContent = legacy
    ? "Legacy tunnel active"
    : state.tunnel.running ? wholeDevice ? "Stop whole-device VPN" : "Stop shared tunnel" : wholeDevice ? "Start whole-device VPN" : "Start tunnel";
  elements.tunnelAction.querySelector("span").textContent = legacy
    ? "Healthy TunnelDeck 0.1 route adopted"
    : state.tunnel.running ? wholeDevice ? "Restore the usual network" : "Disconnect routed applications" : profile ? `Connect through ${profile.label}` : "Import a VPN profile first";
  elements.profileAction.querySelector("b").textContent = profile ? "VPN profile ready" : "Import VPN config";
  elements.profileAction.querySelector("span").textContent = profile ? `${profile.label} is available` : "Choose a WireGuard .conf file";
  elements.launchAction.querySelector("b").textContent = cliSelected
    ? "Open Codex CLI"
    : selectedApp ? `Launch ${selectedApp.displayName}` : "Launch selected app";
  elements.launchAction.querySelector("span").textContent = cliSelected
    ? "Choose a project folder"
    : wholeDevice ? "Use the whole-device VPN" : selectedApp?.launchHint || "Add to the shared route";
  elements.launchAction.disabled = busy || !live || !selectedApp?.path;
  elements.tunnelAction.disabled = busy || installingWireGuard || state.tunnel.busy || legacy || (!state.tunnel.running && (!profile || wholeDeviceStatus.queryFailed || (wholeDevice && scopeUnavailable)));
  elements.profileAction.disabled = busy;
  elements.refreshAction.disabled = busy;
  renderUpdate(state.update);
  elements.refreshAction.querySelector("span").textContent = wholeDevice ? "Check VPN routes and connectivity" : "Read process and proxy health";
  if (!busy) {
    applyDefaultActivity(profile, live, degraded, cliSelected, legacy, wholeDevice);
  }
}

async function perform(message, action) {
  if (busy || pendingUpdate === "install" || state?.update.installing) return;
  busy = true;
  const revision = ++requestRevision;
  document.querySelector(".sidebar").inert = true;
  document.querySelector(".workspace").inert = true;
  elements.loading.hidden = false;
  elements.loadingMessage.textContent = message;
  try {
    const next = await action();
    busy = false;
    elements.loading.hidden = true;
    // An independent download may have completed while the route action was in flight.
    render(revision !== requestRevision && state ? { ...next, update: state.update } : next);
    if (next.notice) setActivity("Completed", next.notice, false, NOTICE_PIN_MS);
  } catch (error) {
    busy = false;
    elements.loading.hidden = true;
    const message = (error.message || String(error)).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, "");
    setActivity("Action failed", message, true, ERROR_PIN_MS);
    try { render(await window.tunnelDeck.getState()); } catch { if (state) render(state); }
  } finally {
    renderInstallProgress();
  }
}

elements.profileSelect.addEventListener("change", () => {
  const id = elements.profileSelect.value;
  const switchingLiveProfile = state?.tunnel.running && state.tunnel.profileId !== id;
  if (switchingLiveProfile) {
    const interruption = state.tunnel.mode === "whole-device"
      ? "All applications will be interrupted briefly. Your system may ask for administrator approval."
      : "Routed apps will be interrupted briefly.";
    const profile = state.profiles.find((item) => item.id === id);
    if (!confirm(`Switch the live tunnel to ${profile?.label || "this profile"}? ${interruption}`)) {
      render(state);
      return;
    }
    perform("Switching VPN profile…", () => window.tunnelDeck.switchProfile(id));
    return;
  }
  perform("Selecting VPN profile…", () => window.tunnelDeck.selectProfile(id));
});
elements.importProfile.addEventListener("click", () => perform("Importing VPN profile…", window.tunnelDeck.importProfile));
elements.profileAction.addEventListener("click", () => perform("Importing VPN profile…", window.tunnelDeck.importProfile));
elements.deleteProfile.addEventListener("click", () => {
  const willOpen = elements.profileDeleteMenu.hidden;
  elements.profileDeleteMenu.hidden = !willOpen;
  elements.deleteProfile.setAttribute("aria-expanded", String(willOpen));
});
document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape") return;
  elements.profileDeleteMenu.hidden = true;
  elements.deleteProfile.setAttribute("aria-expanded", "false");
});
elements.tunnelAction.addEventListener("click", () => perform(state?.tunnel.running ? "Stopping tunnel…" : "Starting tunnel…", state?.tunnel.running ? window.tunnelDeck.stopTunnel : window.tunnelDeck.startTunnel));
elements.modeAppOnly.addEventListener("click", () => perform("Switching to App only…", () => window.tunnelDeck.setRoutingMode("app-only")));
elements.modeWholeDevice.addEventListener("click", () => perform("Switching to whole-device VPN…", () => window.tunnelDeck.setRoutingMode("whole-device")));
elements.companionRoute.addEventListener("click", () => {
  const enabled = !state.companionRoute.enabled;
  perform(enabled ? "Setting up the temporary proxy…" : "Removing the temporary proxy…",
    () => window.tunnelDeck.setCompanionRoute(enabled));
});
elements.installWireGuard.addEventListener("click", () => perform("Downloading and installing WireGuard… Approve the Windows administrator prompt when it appears.", window.tunnelDeck.installWireGuard));
elements.selectCustom.addEventListener("click", () => perform("Selecting application…", window.tunnelDeck.selectCustomApp));
elements.launchAction.addEventListener("click", () => perform(state?.selectedApp?.launchMode === "cli" ? "Opening Codex CLI…" : "Launching selected app…", window.tunnelDeck.launchApp));
elements.refreshAction.addEventListener("click", () => perform("Refreshing route…", window.tunnelDeck.getState));
elements.openLogs.addEventListener("click", () => perform("Opening logs…", async () => {
  await window.tunnelDeck.openLogs();
  return state;
}));
function showUpdateFeedback(message, error = false) {
  clearTimeout(updateFeedbackTimer);
  elements.updateFeedback.classList.toggle("error", error);
  elements.updateFeedback.textContent = message;
  updateFeedbackTimer = setTimeout(() => {
    elements.updateFeedback.textContent = "";
  }, error ? ERROR_PIN_MS : NOTICE_PIN_MS);
}

// Keep route actions available during checks and downloads. Installation locks the controls.
async function performUpdate(kind, action) {
  if (busy || pendingUpdate || state.update.checking || state.update.downloading || state.update.installing) return;
  const revision = ++requestRevision;
  pendingUpdate = kind;
  const checking = kind === "check" || kind === "link";
  updateFailure = null;
  if (checking) showUpdateFeedback("");
  renderUpdate(state.update);
  try {
    const { update, notice } = await action();
    state = { ...state, update };
    if (notice && checking) showUpdateFeedback(notice);
    else if (notice) setActivity("Update", notice, false, NOTICE_PIN_MS);
    if (kind === "link") elements.updateLink.value = "";
    if (checking && update.available && revision === requestRevision) {
      renderUpdate(update);
      elements.updateBanner.scrollIntoView({ block: "nearest" });
    }
  } catch (error) {
    const message = (error.message || String(error)).replace(/^Error invoking remote method 'update:[^']+': (?:Error: )?/, "");
    if (checking) showUpdateFeedback(message, true);
    else {
      updateFailure = { version: state.update.latestVersion, message };
      setActivity("Update failed", message, true, ERROR_PIN_MS);
    }
    // Refresh verification and fallback status immediately, including after a failed install.
    try {
      const { update } = await window.tunnelDeck.getState();
      state = { ...state, update };
    } catch {
      state.update = { ...state.update, checking: false, downloading: false, installing: false };
    }
  } finally {
    requestRevision++;
    pendingUpdate = null;
    renderUpdate(state.update);
    if (kind === "install" && !state.update.installing) {
      const action = elements.downloadUpdate.hidden ? elements.manualUpdate : elements.downloadUpdate;
      action.focus({ preventScroll: true });
    }
    if (state.update.available && ["download", "install", "installer"].includes(kind)) {
      elements.updateBanner.scrollIntoView({ block: "nearest" });
    }
  }
}

function showUpdateDialog() {
  elements.updateDialogTitle.textContent = state.update.configured ? "Change update link" : "Set update link";
  if (state.update.hasDefault && !state.update.customLink) elements.updateDialogTitle.textContent = "Override default update link";
  elements.updateDialog.showModal();
  elements.updateLink.select();
}

// A background check must never steal focus or move the route out of view.
elements.updateNotice.addEventListener("click", () => {
  elements.updateBanner.scrollIntoView({ block: "nearest" });
  elements.updateBanner.focus({ preventScroll: true });
});
elements.checkUpdates.addEventListener("click", () => {
  if (state.update.configured) return performUpdate("check", window.tunnelDeck.checkForUpdates);
  if (state.update.canConfigure) return showUpdateDialog();
  showUpdateFeedback("Updates aren’t configured. Ask your administrator for an installer with an update link.", true);
});
elements.setUpdateLink.addEventListener("click", showUpdateDialog);
elements.restoreUpdateDefault.addEventListener("click", () => {
  elements.updateDialog.close();
  performUpdate("link", window.tunnelDeck.restoreUpdateDefault);
});
document.querySelector("#cancel-update-link").addEventListener("click", () => elements.updateDialog.close());
elements.updateDialog.querySelector("form").addEventListener("submit", (event) => {
  event.preventDefault();
  const url = elements.updateLink.value.trim();
  elements.updateDialog.close();
  performUpdate("link", () => window.tunnelDeck.setUpdateLink(url));
});
elements.downloadUpdate.addEventListener("click", () => state.update.ready
  ? performUpdate("install", window.tunnelDeck.installUpdate)
  : performUpdate("download", window.tunnelDeck.openUpdateDownload));
elements.manualUpdate.addEventListener("click", () => performUpdate("installer", window.tunnelDeck.openUpdateInstaller));
elements.browserUpdate.addEventListener("click", () => performUpdate("browser", window.tunnelDeck.openUpdateInBrowser));
perform("Reading route state…", window.tunnelDeck.getState);
setInterval(async () => {
  if (busy) return;
  const revision = requestRevision;
  try {
    const next = await window.tunnelDeck.getState();
    if (!busy && revision === requestRevision) render(next);
  } catch {}
}, 2000);
