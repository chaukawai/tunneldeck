const { execFile, spawn } = require("node:child_process");
const { createHash, createPublicKey } = require("node:crypto");
const { constants, createReadStream } = require("node:fs");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { promisify } = require("node:util");

const APP = "TunnelDeck.app";
const ID = "local.tunneldeck.desktop";
const INSTALL_LOCATION = "Install TunnelDeck in Applications or your home Applications folder before updating.";
const INVALID_UPDATE = "The Mac update failed verification. Download it again or contact the publisher.";
const MANUAL_STEPS = "Open the installer, then quit TunnelDeck (⌘Q). Drag TunnelDeck into Applications, choose Replace and reopen it from Applications.";

function invalidInstaller() {
  return Object.assign(new Error(INVALID_UPDATE), { invalidInstaller: true });
}

function manualError(message) {
  return Object.assign(new Error(message), { manualFallback: true });
}

async function command(tool, args) {
  const { stdout } = await promisify(execFile)(`/usr/bin/${tool}`, args, {
    timeout: ["hdiutil", "ditto"].includes(tool) ? 120_000 : 30_000,
    killSignal: "SIGKILL", encoding: "utf8"
  });
  return stdout.trim();
}

async function identity(dir) {
  const info = await fs.lstat(dir, { bigint: true });
  if (!info.isDirectory()) throw invalidInstaller();
  return `${info.dev}:${info.ino}`;
}

async function checkDestination(appPath, applications) {
  const parent = path.dirname(appPath);
  if (!applications.includes(parent) || path.join(parent, APP) !== appPath) throw manualError(INSTALL_LOCATION);
  if (await fs.realpath(appPath) !== appPath) throw manualError(INSTALL_LOCATION);
  const dir = await fs.stat(parent);
  const app = await fs.stat(appPath);
  // /Applications is normally root:admin 0775. Never stage in a public writable directory.
  const system = parent === "/Applications" && dir.uid === 0 && dir.gid === 80;
  if ((dir.mode & (system ? 0o002 : 0o022)) || (app.mode & 0o022) ||
      ![0, process.getuid()].includes(dir.uid) || ![0, process.getuid()].includes(app.uid)) {
    throw manualError("Install TunnelDeck in a private, writable Applications folder.");
  }
  await fs.access(parent, constants.W_OK | constants.X_OK);
  return identity(appPath);
}

async function verifyBundle(bundle, version, publicKey, run) {
  try {
    for (const file of ["", "Contents/Info.plist", "Contents/MacOS/TunnelDeck", "Contents/Resources/update-config.json"]) {
      const item = path.join(bundle, file);
      if (await fs.realpath(item) !== item) throw new Error();
    }
    const plist = path.join(bundle, "Contents/Info.plist");
    const info = JSON.parse(await run("plutil", ["-convert", "json", "-o", "-", plist]));
    if (info.CFBundleIdentifier !== ID || info.CFBundleExecutable !== "TunnelDeck" ||
        info.CFBundleShortVersionString !== version) throw new Error();
    const config = JSON.parse(await fs.readFile(path.join(bundle, "Contents/Resources/update-config.json"), "utf8"));
    const pinned = typeof publicKey === "string" ? createPublicKey(publicKey) : publicKey;
    if (pinned.asymmetricKeyType !== "ed25519" || !pinned.equals(createPublicKey(config.publicKey))) throw new Error();
    await run("codesign", ["--verify", "--deep", "--strict", bundle]);
  } catch {
    throw invalidInstaller();
  }
}

async function stageBundle({ file, version, publicKey, sha256 }, work, run) {
  const image = path.join(work, "verified.dmg");
  const bundle = path.join(work, APP);
  // Freeze the bytes in private staging before the native image parser sees them.
  await run("ditto", ["--qtn", file, image]);
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(image)) hash.update(chunk);
  if (hash.digest("hex") !== sha256) throw invalidInstaller();
  const quarantine = (await run("xattr", ["-px", "com.apple.quarantine", image])
    .catch(() => { throw invalidInstaller(); })).replace(/\s/g, "");
  if (!/^[a-fA-F0-9]{2,4096}$/.test(quarantine)) throw invalidInstaller();

  // The mountpoint is outside the removable staging tree, including on a failed detach.
  const mount = await fs.mkdtemp(path.join(path.dirname(work), ".mount-"));
  const original = await identity(mount);
  let attached = false;
  try {
    await run("hdiutil", ["attach", image, "-readonly", "-nobrowse", "-noautoopen", "-mountpoint", mount]);
    attached = true;
    const source = path.join(mount, APP);
    if (!(await fs.lstat(source)).isDirectory()) throw invalidInstaller();
    await run("ditto", ["--qtn", source, bundle]);
  } finally {
    const mounted = await identity(mount).catch(() => null);
    if (attached || (mounted && mounted !== original)) {
      try {
        await run("hdiutil", ["detach", mount]);
      } catch {
        await run("hdiutil", ["detach", mount, "-force"]);
      }
    }
    await fs.rmdir(mount).catch(() => {});
  }
  // LaunchServices must still enforce the downloaded app's Gatekeeper checks.
  await run("xattr", ["-wx", "com.apple.quarantine", quarantine, bundle]);
  await verifyBundle(bundle, version, publicKey, run);
  // Only LaunchServices opening the installed app can create a user-facing
  // approval request. The detached helper handles that after replacement.
  await fs.unlink(image);
  return identity(bundle);
}

async function prepareMacUpdate(options, {
  applications = ["/Applications", path.join(os.homedir(), "Applications")],
  run = command, spawnImpl = spawn
} = {}) {
  const { file, version, appPath, userDataPath, pid = process.pid, sha256 } = options;
  const root = path.join(userDataPath, "runtime", "updates");
  if (!Number.isSafeInteger(pid) || pid <= 1 || !/^\d+\.\d+\.\d+$/.test(version) ||
      !/^[a-f0-9]{64}$/.test(sha256) || !path.isAbsolute(root) ||
      file !== path.join(root, `TunnelDeck-${version}-universal.dmg`)) throw invalidInstaller();
  let work;
  try {
    const oldId = await checkDestination(appPath, applications);
    const dir = await fs.lstat(root);
    if (!dir.isDirectory() || dir.uid !== process.getuid() || (dir.mode & 0o022) ||
        !(await fs.lstat(file)).isFile()) throw invalidInstaller();
    if (dir.dev !== (await fs.stat(appPath)).dev) throw manualError("The app and its update must be on the same disk.");
    work = await fs.mkdtemp(path.join(await fs.realpath(root), ".app-update-"));
    const newId = await stageBundle(options, work, run);
    const helper = await fs.readFile(path.join(__dirname, "mac-update.sh"));
    await fs.writeFile(path.join(work, "install.sh"), helper, { mode: 0o600, flag: "wx" });
    let armed = false;
    return {
      async launch() {
        if (armed) throw new Error("The update is already scheduled.");
        armed = true;
        try {
          const pending = path.join(userDataPath, "update-pending.json");
          const child = spawnImpl("/bin/sh", ["./install.sh", String(pid), appPath, oldId, newId, pending], {
            cwd: work, detached: true, stdio: "ignore",
            env: { PATH: "/usr/bin:/bin", HOME: os.homedir(), TMPDIR: os.tmpdir() }
          });
          await new Promise((resolve, reject) => {
            child.once("error", reject);
            child.once("spawn", resolve);
          });
          child.unref();
        } catch {
          armed = false;
          throw manualError("macOS could not start the update helper. Try again or open the installer.");
        }
      },
      async cancel() {
        if (!armed) await fs.rm(work, { recursive: true, force: true });
      }
    };
  } catch (error) {
    if (work) await fs.rm(work, { recursive: true, force: true }).catch(() => {});
    if (error.manualFallback || error.invalidInstaller) throw error;
    if (["EACCES", "EPERM", "EROFS", "ENOSPC", "EDQUOT"].includes(error.code) ||
        /no space left on device|read-only file system/i.test(error.stderr || "")) {
      throw manualError("Check that Applications is writable and your Mac has free space, or open the installer.");
    }
    throw Object.assign(manualError("Could not prepare the automatic update. Your current app is unchanged."), { cause: error });
  }
}

module.exports = { prepareMacUpdate, MANUAL_STEPS };
