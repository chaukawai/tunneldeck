const fs = require("node:fs/promises");
const path = require("node:path");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");

const run = promisify(execFile);
const temporaryUrl = "http://127.0.0.1:25346/proxy.pac";

// Recovery only. Never start the old PAC server, replace a later user setting,
// or apply a value received from the renderer.
const restoreScript = `
on run argv
  set serviceName to quoted form of item 1 of argv
  set oldURL to item 2 of argv
  set oldState to item 3 of argv
  set restoreCommand to "/usr/sbin/networksetup -setautoproxystate " & serviceName & " " & quoted form of oldState
  if oldURL is not "" then
    set restoreCommand to "/usr/sbin/networksetup -setautoproxyurl " & serviceName & " " & quoted form of oldURL & " && " & restoreCommand
  end if
  do shell script restoreCommand with administrator privileges
end run`;

async function stillTemporary(name) {
  const { stdout } = await run("/usr/sbin/networksetup", ["-getautoproxyurl", name], { timeout: 15000 });
  const url = stdout.match(/^URL:[ \t]*(.*)$/im)?.[1].trim();
  const enabled = stdout.match(/^Enabled:[ \t]*(Yes|No)$/im)?.[1];
  if (url === undefined || !enabled) throw new Error("Cannot check automatic proxy settings.");
  return url === temporaryUrl && enabled.toLowerCase() === "yes";
}

async function restore({ name, url, enabled }) {
  await run("/usr/bin/osascript", ["-e", restoreScript, name, url || "", enabled ? "on" : "off"], { timeout: 120000 });
}

function validSnapshot(item) {
  const text = value => typeof value === "string" && value.length > 0 && !/[\x00-\x1f\x7f]/.test(value);
  if (!text(item?.name) || item.name.startsWith("-") || typeof item.enabled !== "boolean") return false;
  if (!item.url) return !item.enabled && item.url === null;
  return text(item.url) && item.url !== temporaryUrl && ["http:", "https:", "file:"].includes(URL.parse(item.url)?.protocol);
}

async function recoverLegacyProxy(userDataPath, confirm, {
  platform = process.platform, matches = stillTemporary, apply = restore
} = {}) {
  if (platform !== "darwin") return;
  const file = path.join(userDataPath, "runtime", "updater-proxy.json");
  const info = await fs.lstat(file).catch(error => {
    if (error.code !== "ENOENT") throw error;
  });
  if (!info) return;
  if (!info.isFile() || info.nlink !== 1 || info.uid !== process.getuid() || (info.mode & 0o077) ||
      info.size > 65536) throw new Error("Invalid recovery file.");
  const saved = JSON.parse(await fs.readFile(file, "utf8"));
  if (saved?.version !== 1 || !Array.isArray(saved.snapshots) || !saved.snapshots.every(validSnapshot)) {
    throw new Error("Invalid automatic proxy backup.");
  }
  const affected = [];
  for (const item of saved.snapshots) {
    if (await matches(item.name)) affected.push(item);
  }
  if (affected.length && !await confirm()) return;
  for (const item of affected) {
    if (await matches(item.name)) await apply(item);
  }
  await fs.unlink(file);
}

module.exports = { recoverLegacyProxy };
