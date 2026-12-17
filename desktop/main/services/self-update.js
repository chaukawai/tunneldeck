const fs = require("node:fs/promises");
const path = require("node:path");

// NSIS replaces the bundled wireproxy.exe, while a detached macOS proxy can
// continue running from the previous inode until the user stops the route.
async function checkUpdateSafety({ platform, routingService, wireGuardInstallService, updaterProxyService }) {
  if (wireGuardInstallService.busy) throw new Error("Wait for WireGuard installation to finish before updating.");
  if (routingService.busy) throw new Error("Wait for the route change to finish before updating.");
  if (updaterProxyService.status().active) throw new Error("Choose Restore network before updating TunnelDeck.");
  const route = await routingService.status();
  if (route.busy) throw new Error("Wait for the route change to finish before updating.");
  if (route.wholeDevice.running) throw new Error("Stop the whole-device VPN before updating TunnelDeck.");
  if (platform === "win32") {
    if (route.wholeDevice.queryFailed) throw new Error("Check the Windows VPN status before updating TunnelDeck.");
    if (route.running) throw new Error("Stop the shared tunnel before updating TunnelDeck on Windows.");
  }
}

async function prepareUpdate({ platform, execPath = process.execPath, ...options }) {
  if (platform === "darwin") {
    const { prepareMacUpdate } = require("./mac-update");
    return prepareMacUpdate({ ...options, appPath: path.resolve(execPath, "../../..") });
  }
  if (platform === "win32") {
    const { prepareWindowsUpdate } = require("./windows-update");
    return prepareWindowsUpdate({ ...options, execPath });
  }
  throw new Error("Update and restart is available on macOS and Windows.");
}

function pendingFile(userDataPath) {
  return path.join(userDataPath, "update-pending.json");
}

// Only the installed app that has finished opening its first window can
// acknowledge the handoff. Never use data from this marker as an install path.
async function completeUpdate(userDataPath, currentVersion, onIncomplete) {
  const file = pendingFile(userDataPath);
  let previous;
  try {
    previous = await fs.readFile(file, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
  let version;
  try { version = JSON.parse(previous).version; } catch {}
  await fs.unlink(file);
  if (version === currentVersion) return true;
  if (typeof version === "string" && /^\d+\.\d+\.\d+$/.test(version)) onIncomplete?.(version);
  return false;
}

async function startUpdate({ options, checkReady, prepare = prepareUpdate }) {
  const { userDataPath, version } = options;
  const operation = await prepare(options);
  const file = pendingFile(userDataPath);
  let recorded = false;
  try {
    // Mounting and verifying a disk image can take time. Recheck route safety
    // before arming a helper that will outlive this process.
    await checkReady();
    await fs.writeFile(file, JSON.stringify({ version }), { flag: "wx", mode: 0o600 });
    recorded = true;
    await operation.launch();
  } catch (error) {
    if (recorded) await fs.unlink(file).catch(() => {});
    await operation.cancel().catch(() => {});
    if (error.code === "EEXIST") throw new Error("An earlier update is pending. Reopen TunnelDeck before trying again.");
    throw error;
  }
}

module.exports = { checkUpdateSafety, completeUpdate, startUpdate };
