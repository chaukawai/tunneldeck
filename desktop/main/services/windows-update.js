const { spawn } = require("node:child_process");
const fs = require("node:fs/promises");
const path = require("node:path").win32;

// Windows PowerShell is only the short-lived handoff. Use the system's Open verb
// so Windows can check the original internet-marked file. No command data is interpolated.
// NSIS --updated preserves user data and --force-run starts the new app exactly once.
const HANDOFF = `
$ErrorActionPreference = 'Stop'
$parent = [Diagnostics.Process]::GetProcessById([int]$env:TD_UPDATE_PID)
if ($parent.MainModule.FileName -ine $env:TD_UPDATE_APP) { exit 1 }
$setup = [Diagnostics.ProcessStartInfo]::new()
$setup.FileName = $env:TD_UPDATE_FILE
$setup.WorkingDirectory = [IO.Path]::GetDirectoryName($setup.FileName)
$setup.Arguments = '--updated --force-run'
$setup.UseShellExecute = $true
$setup.Verb = 'open'
try { $locked = [IO.File]::Open($setup.FileName, 'Open', 'Read', 'Read') }
catch { exit 42 }
try {
  $hash = [Security.Cryptography.SHA256]::Create()
  try { $digest = [BitConverter]::ToString($hash.ComputeHash($locked)).Replace('-', '') }
  finally { $hash.Dispose() }
  if ($digest -ine $env:TD_UPDATE_SHA256) { exit 42 }
  [Console]::WriteLine('READY')
  if (-not $parent.WaitForExit(60000)) { exit 1 }
  try {
    $installer = [Diagnostics.Process]::Start($setup)
    if ($null -eq $installer) { throw 'Installer did not start' }
  } catch {
    Start-Process -FilePath $env:TD_UPDATE_APP -Verb Open
    exit 1
  }
} finally { $locked.Dispose() }
# A failed installer may leave the previous app in place. Its pending update
# marker will explain the failure on restart. NSIS handles success itself.
if ($installer.WaitForExit(600000) -and $installer.ExitCode -ne 0 -and [IO.File]::Exists($env:TD_UPDATE_APP)) {
  Start-Process -FilePath $env:TD_UPDATE_APP -Verb Open
}
`;

function fallback(message) {
  return Object.assign(new Error(message), { manualFallback: true });
}

function invalidInstaller() {
  return Object.assign(new Error("The Windows installer is missing or changed. Download the update again."), {
    invalidInstaller: true
  });
}

function startHandoff(spawnImpl, options, timeout) {
  return new Promise((resolve, reject) => {
    const unavailable = () => fallback("Windows could not start the update. Open the installer manually or check your administrator's policy.");
    let child;
    try {
      const root = options.env.SystemRoot || options.env.SYSTEMROOT || "C:\\Windows";
      const powershell = path.join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
      child = spawnImpl(powershell, ["-NoProfile", "-NonInteractive", "-Command", HANDOFF], options);
    } catch {
      reject(unavailable());
      return;
    }

    let settled = false;
    const abort = () => {
      if (settled) return;
      child.kill();
      finish(unavailable());
    };
    const timer = setTimeout(abort, timeout);
    const finish = (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.stdout.destroy();
      child.unref();
      if (error) reject(error);
      else resolve();
    };
    child.once("error", () => finish(unavailable()));
    child.once("exit", (code) => finish(code === 42 ? invalidInstaller() : unavailable()));
    child.stdout.once("error", abort);
    let output = "";
    child.stdout.on("data", (chunk) => {
      output += chunk.toString("ascii");
      if (output.trim() === "READY") finish();
    });
  });
}

async function prepareWindowsUpdate({
  file, version, userDataPath, sha256, pid = process.pid, execPath = process.execPath,
  spawnImpl = spawn, files = fs, environment = process.env, timeout = 30_000
}) {
  if (typeof userDataPath !== "string" || typeof version !== "string" || typeof sha256 !== "string") throw invalidInstaller();
  const directory = path.join(userDataPath, "runtime", "updates");
  const name = `TunnelDeck Setup ${version}.exe`;
  if (!/^\d+\.\d+\.\d+$/.test(version) || !/^[a-f0-9]{64}$/.test(sha256) ||
      !/^[A-Za-z]:\\/.test(userDataPath) || file !== path.join(directory, name)) throw invalidInstaller();

  try {
    const stat = await files.lstat(file);
    const actual = await files.realpath(file);
    const expected = path.join(await files.realpath(userDataPath), "runtime", "updates", name);
    if (!stat.isFile() || stat.nlink !== 1 || actual.toLowerCase() !== expected.toLowerCase()) throw invalidInstaller();
    const marker = await files.readFile(`${file}:Zone.Identifier`, "utf8");
    const lines = marker.trim().split(/\r?\n/);
    if (lines[0] !== "[ZoneTransfer]" || !lines.includes("ZoneId=3")) throw invalidInstaller();
  } catch {
    throw invalidInstaller();
  }

  const installed = path.join(path.dirname(execPath), "Uninstall TunnelDeck.exe");
  if (!Number.isSafeInteger(pid) || pid <= 0 || !/^[A-Za-z]:\\/.test(execPath) ||
      path.basename(execPath) !== "TunnelDeck.exe" || !await files.lstat(installed).then((s) => s.isFile(), () => false)) {
    throw fallback("Update and restart needs an installed copy of TunnelDeck. Open the Windows installer manually.");
  }
  let used = false;
  return {
    async launch() {
      if (used) throw new Error("This Windows update is no longer pending.");
      used = true;
      return startHandoff(spawnImpl, {
        cwd: directory, shell: false, detached: true, windowsHide: true, stdio: ["ignore", "pipe", "ignore"],
        env: {
          ...environment, TD_UPDATE_PID: String(pid), TD_UPDATE_APP: execPath,
          TD_UPDATE_FILE: file, TD_UPDATE_SHA256: sha256
        }
      }, timeout);
    },
    async cancel() { used = true; }
  };
}

module.exports = { prepareWindowsUpdate };
