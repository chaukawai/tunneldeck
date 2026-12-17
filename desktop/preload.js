const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("tunnelDeck", {
  getState: () => ipcRenderer.invoke("state:get"),
  selectProfile: (id) => ipcRenderer.invoke("profile:select", id),
  switchProfile: (id) => ipcRenderer.invoke("profile:switch", id),
  importProfile: () => ipcRenderer.invoke("profile:import"),
  deleteProfile: (id) => ipcRenderer.invoke("profile:delete", id),
  startTunnel: () => ipcRenderer.invoke("tunnel:start"),
  stopTunnel: () => ipcRenderer.invoke("tunnel:stop"),
  setRoutingMode: (mode) => ipcRenderer.invoke("routing:set-mode", mode),
  installWireGuard: () => ipcRenderer.invoke("routing:install-wireguard"),
  selectRegisteredApp: (id) => ipcRenderer.invoke("app:select-registered", id),
  selectCustomApp: () => ipcRenderer.invoke("app:select-custom"),
  selectSavedCustomApp: (id) => ipcRenderer.invoke("app:select-custom-saved", id),
  removeCustomApp: (id) => ipcRenderer.invoke("app:remove-custom", id),
  launchApp: () => ipcRenderer.invoke("app:launch"),
  downloadRoutedInstaller: () => ipcRenderer.invoke("app:download-routed-installer"),
  enableUpdaterProxy: () => ipcRenderer.invoke("app:enable-updater-proxy"),
  disableUpdaterProxy: () => ipcRenderer.invoke("app:disable-updater-proxy"),
  openLogs: () => ipcRenderer.invoke("runtime:open-logs"),
  checkForUpdates: () => ipcRenderer.invoke("update:check"),
  setUpdateLink: (url) => ipcRenderer.invoke("update:set-link", url),
  restoreUpdateDefault: () => ipcRenderer.invoke("update:restore-default"),
  openUpdateDownload: () => ipcRenderer.invoke("update:open-download"),
  installUpdate: () => ipcRenderer.invoke("update:install"),
  openUpdateInstaller: () => ipcRenderer.invoke("update:open-installer"),
  openUpdateInBrowser: () => ipcRenderer.invoke("update:open-browser")
});
