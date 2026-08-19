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
  appEyebrow: document.querySelector("#app-eyebrow"),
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
  checkUpdates: document.querySelector("#check-updates"),
  updateBanner: document.querySelector("#update-banner"),
  updateTitle: document.querySelector("#update-title"),
  updateMessage: document.querySelector("#update-message"),
  downloadUpdate: document.querySelector("#download-update"),
  appUpdateBanner: document.querySelector("#app-update-banner"),
  appUpdateTitle: document.querySelector("#app-update-title"),
  appUpdateMessage: document.querySelector("#app-update-message"),
  builtInUpdaterAction: document.querySelector("#built-in-updater-action"),
  activity: document.querySelector(".activity"),
  activityTitle: document.querySelector("#activity-title"),
  activityMessage: document.querySelector("#activity-message"),
  loading: document.querySelector("#loading"),
  loadingMessage: document.querySelector("#loading-message")
};

let state;
let busy = false;
let pinnedActivity = null;

const ERROR_PIN_MS = 20_000;
const NOTICE_PIN_MS = 8_000;

function setActivity(title, message, error = false, pinMs = 0) {
  elements.activity.classList.toggle("error", error);
  elements.activityTitle.textContent = title;
  elements.activityMessage.textContent = message;
  if (pinMs > 0) {
    pinnedActivity = {
      title,
      message,
      error,
      until: Date.now() + pinMs
    };
  }
}

function applyDefaultActivity(profile, live, degraded, cliSelected, legacy, updaterProxy) {
  if (pinnedActivity) {
    if (Date.now() < pinnedActivity.until) {
      elements.activity.classList.toggle("error", pinnedActivity.error);
      elements.activityTitle.textContent = pinnedActivity.title;
      elements.activityMessage.textContent = pinnedActivity.message;
      return;
    }
    pinnedActivity = null;
  }
  if (updaterProxy.active && !live) setActivity("Restore updater settings", "The tunnel is not live. Restore the original macOS network settings now.", true);
  else if (updaterProxy.active) setActivity("Updater mode active", "OpenAI update traffic is using the tunnel. Restore the network after the built-in update finishes.");
  else if (degraded) setActivity("Route degraded", "Wireproxy is running, but one or both local proxy ports are unavailable.", true);
  else if (live && legacy) setActivity("Legacy route adopted", "TunnelDeck 0.2 is safely reusing the healthy route started by TunnelDeck 0.1.");
  else if (live && cliSelected) setActivity("Route live", "Codex CLI was detected. Open it in a project folder when ready.");
  else if (live) setActivity("Route live", `${profile?.label || "Selected"} tunnel is ready for applications.`);
  else if (profile) setActivity("Route ready", "Start the tunnel when you are ready.");
  else setActivity("Profile required", "Import a WireGuard config to continue.");
}

function render(next) {
  state = next;
  const profile = state.profiles.find((item) => item.id === state.selectedProfileId);
  const selectedApp = state.selectedApp;
  const cliSelected = selectedApp?.launchMode === "cli";
  const live = state.tunnel.healthy;
  const degraded = state.tunnel.degraded;
  const legacy = state.tunnel.legacy;
  const update = state.update;
  const updaterProxy = state.updaterProxy;
  document.body.dataset.platform = state.platform;
  document.title = state.runtimeMode === "project" ? "TunnelDeck — Project" : "TunnelDeck";

  // Keep project builds visibly distinct while preserving the installed UI label.
  const platformName = state.platform === "darwin" ? "macOS" : state.platform === "win32" ? "Windows" : state.platform;
  elements.platform.textContent = state.runtimeMode === "project" ? `${platformName} · project` : platformName;
  elements.originName.textContent = state.platform === "win32" ? "This PC" : "This Mac";
  elements.appEyebrow.textContent = selectedApp?.displayName || "selected app";
  elements.destinationIcon.textContent = cliSelected ? ">_" : "⌘";
  elements.destinationName.textContent = selectedApp?.displayName || "Select app";
  elements.compatibility.textContent = selectedApp?.compatibilityLabel || "Compatibility not verified";
  elements.routeCopy.textContent = cliSelected
    ? "Only Codex CLI sessions opened by TunnelDeck receive the private route settings. Everything else stays on the usual network."
    : selectedApp
    ? `Only ${selectedApp.displayName} receives the private route settings. Everything else stays on the usual network.`
    : "Select an application to use the private route.";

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
    button.setAttribute("aria-label", app.path
      ? `Select ${app.displayName}, ${app.launchMode === "cli" ? "automatically detected" : "verified route"}`
      : `${app.displayName}, not detected`);
    const icon = document.createElement("i");
    icon.textContent = app.launchMode === "cli" ? ">_" : "⌘";
    const copy = document.createElement("span");
    const name = document.createElement("b");
    name.textContent = app.displayName;
    const label = document.createElement("small");
    label.textContent = app.path
      ? app.launchMode === "cli" ? "Auto-detected" : "Verified route"
      : app.launchMode === "cli" ? "Not detected" : "Not installed";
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
  elements.tunnelState.textContent = live ? "Private route live" : degraded ? "Proxy unavailable" : "Tunnel offline";
  elements.tunnelAction.querySelector("b").textContent = legacy
    ? "Legacy tunnel active"
    : state.tunnel.running ? "Stop shared tunnel" : "Start tunnel";
  elements.tunnelAction.querySelector("span").textContent = legacy
    ? "Healthy TunnelDeck 0.1 route adopted"
    : state.tunnel.running ? "Disconnect routed applications" : profile ? `Connect through ${profile.label}` : "Import a VPN profile first";
  elements.profileAction.querySelector("b").textContent = profile ? "VPN profile ready" : "Import VPN config";
  elements.profileAction.querySelector("span").textContent = profile ? `${profile.label} is available` : "Choose a WireGuard .conf file";
  elements.launchAction.querySelector("b").textContent = cliSelected
    ? "Open Codex CLI"
    : selectedApp ? `Launch ${selectedApp.displayName}` : "Launch selected app";
  elements.launchAction.querySelector("span").textContent = cliSelected
    ? "Choose a project folder"
    : "Add to the shared route";
  elements.launchAction.disabled = busy || !live || !selectedApp?.path;
  elements.tunnelAction.disabled = busy || legacy || (!state.tunnel.running && !profile);
  elements.profileAction.disabled = busy;
  elements.refreshAction.disabled = busy;
  elements.checkUpdates.disabled = busy || !update.configured || update.checking;
  elements.checkUpdates.textContent = update.checking
    ? "Checking for updates…"
    : update.configured ? "Check for updates" : "Updates not configured";
  elements.updateBanner.hidden = !update.available;
  if (update.available) {
    elements.updateTitle.textContent = `TunnelDeck ${update.latestVersion} available`;
    elements.updateMessage.textContent = update.notes || "A newer TunnelDeck installer is ready to download.";
    elements.downloadUpdate.disabled = busy;
  }
  const builtInUpdater = selectedApp?.builtInUpdater;
  elements.appUpdateBanner.hidden = !builtInUpdater && !updaterProxy.active;
  if (updaterProxy.active) {
    const restoreMinutes = updaterProxy.expiresAt
      ? Math.max(1, Math.ceil((updaterProxy.expiresAt - Date.now()) / 60_000))
      : null;
    elements.appUpdateTitle.textContent = live ? "Updater mode active" : "Restore updater settings";
    elements.appUpdateMessage.textContent = live
      ? `OpenAI domains use the tunnel; all other domains stay direct.${restoreMinutes ? ` Automatic restore in ${restoreMinutes} min.` : ""}`
      : "The tunnel is not live. Restore the original macOS network settings now.";
    elements.builtInUpdaterAction.textContent = "Restore network";
    elements.builtInUpdaterAction.disabled = busy;
    elements.builtInUpdaterAction.setAttribute("aria-label", "Restore original macOS network settings");
  } else if (builtInUpdater) {
    elements.appUpdateTitle.textContent = builtInUpdater.title;
    elements.appUpdateMessage.textContent = live
      ? builtInUpdater.message
      : builtInUpdater.unavailableMessage;
    elements.builtInUpdaterAction.textContent = builtInUpdater.actionLabel;
    elements.builtInUpdaterAction.disabled = busy || !live;
    elements.builtInUpdaterAction.setAttribute(
      "aria-label",
      `${builtInUpdater.actionLabel} for ${selectedApp.displayName}`
    );
  }
  if (!busy) {
    applyDefaultActivity(profile, live, degraded, cliSelected, legacy, updaterProxy);
  }
}

async function perform(message, action) {
  if (busy) return;
  busy = true;
  elements.loading.hidden = false;
  elements.loadingMessage.textContent = message;
  try {
    const next = await action();
    busy = false;
    elements.loading.hidden = true;
    render(next);
    if (next.notice) setActivity("Completed", next.notice, false, NOTICE_PIN_MS);
  } catch (error) {
    busy = false;
    elements.loading.hidden = true;
    setActivity("Action failed", error.message || String(error), true, ERROR_PIN_MS);
    if (state) render(state);
  }
}

elements.profileSelect.addEventListener("change", () => {
  const id = elements.profileSelect.value;
  const switchingLiveProfile = state?.tunnel.running && state.tunnel.profileId !== id;
  if (switchingLiveProfile) {
    const profile = state.profiles.find((item) => item.id === id);
    if (!confirm(`Switch the live tunnel to ${profile?.label || "this profile"}? Routed apps will be interrupted briefly.`)) {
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
elements.selectCustom.addEventListener("click", () => perform("Selecting application…", window.tunnelDeck.selectCustomApp));
elements.launchAction.addEventListener("click", () => perform(state?.selectedApp?.launchMode === "cli" ? "Opening Codex CLI…" : "Launching selected app…", window.tunnelDeck.launchApp));
elements.refreshAction.addEventListener("click", () => perform("Refreshing route…", window.tunnelDeck.getState));
elements.openLogs.addEventListener("click", () => perform("Opening logs…", async () => {
  await window.tunnelDeck.openLogs();
  return state;
}));
elements.checkUpdates.addEventListener("click", () => perform("Checking for updates…", window.tunnelDeck.checkForUpdates));
elements.downloadUpdate.addEventListener("click", () => perform("Opening update download…", window.tunnelDeck.openUpdateDownload));
elements.builtInUpdaterAction.addEventListener("click", () => perform(
  state?.updaterProxy?.active ? "Restoring network settings…" : "Enabling built-in updater mode…",
  state?.updaterProxy?.active ? window.tunnelDeck.disableUpdaterProxy : window.tunnelDeck.enableUpdaterProxy
));

perform("Reading route state…", window.tunnelDeck.getState);
setInterval(async () => {
  if (busy) return;
  try { render(await window.tunnelDeck.getState()); } catch {}
}, 2000);
