import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, existsSync } from "node:fs";
import { lstat, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseArgs, parseEnv } from "node:util";
import { isNewerVersion, UpdateService } from "../desktop/main/services/update-service.js";
import { connectDrive, driveTarget, publish } from "./drive-publisher.mjs";
import { migrateDrive } from "./drive-auth.mjs";
import { publisherKey } from "./drive-release.mjs";
import { checkReceiver, reportUrlFrom, verifyReportUrl } from "./report-config.mjs";

const project = path.resolve(import.meta.dirname, "..");
const require = createRequire(import.meta.url);
const output = path.join(project, "dist", "drive", "TunnelDeck");
const readJson = async (file) => JSON.parse(await readFile(file, "utf8"));
const run = (...args) => execFileSync(process.execPath, args, { cwd: project, stdio: "inherit" });
const npm = (...args) => run(process.env.npm_execpath, ...args);
// The standalone release CLI prints manual upload instructions. In this flow
// rclone performs those steps, so only surface the CLI's errors.
const release = (...args) => execFileSync(process.execPath,
  ["scripts/drive-release.mjs", ...args, "--output", output], { cwd: project, stdio: ["inherit", "ignore", "inherit"] });

export function targetVersion(local, live) {
  if (![local, live].every((v) => /^\d+\.\d+\.\d+$/.test(v))) throw new Error("Use numeric X.Y.Z versions.");
  if (isNewerVersion(live, local)) throw new Error("Drive is newer than this checkout. Update the project first.");
  if (isNewerVersion(local, live)) return local;
  const [major, minor, patch] = local.split(".");
  return [major, minor, Number(patch) + 1].join(".");
}

export function installerNames(version) {
  return [`TunnelDeck-${version}-universal.dmg`, `TunnelDeck Setup ${version}.exe`];
}

async function verifyArtifact(file, reportPath) {
  const name = path.basename(file);
  const stat = await lstat(file);
  if (!stat.isFile() || stat.nlink !== 1 || !stat.size) throw new Error("Expected a regular installer at " + file);
  const report = await readFile(reportPath, "utf8");
  const entries = [...report.matchAll(/- url: (.*)\r?\n\s+sha512: (\S+)\r?\n\s+size: (\d+)/g)];
  const entry = entries.find(([, url]) => decodeURIComponent(url) === name.replaceAll(" ", "-"));
  const hash = createHash("sha512");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  if (!entry || Number(entry[3]) !== stat.size || entry[2] !== hash.digest("base64")) {
    throw new Error("The staged file does not match the build. Stopped before upload: " + name);
  }
}

// A retry must not pick up a new build, an extra VPN config or a replaced installer.
export async function verifyStage(dir, build, version) {
  const names = installerNames(version);
  if (!(await lstat(dir)).isDirectory()) throw new Error("Invalid release folder.");
  // Opening this directory in Finder can create a local .DS_Store. It must
  // never enter the two-name upload list. Reject links and other extra files.
  const files = (await readdir(dir, { withFileTypes: true }))
    .filter(entry => entry.name !== ".DS_Store" || !entry.isFile()).map(entry => entry.name);
  if (files.length !== 2 || names.some((name) => !files.includes(name))) {
    throw new Error("Stage exactly the DMG and EXE in the version folder. Do not include other files.");
  }
  for (const [index, name] of names.entries()) {
    await verifyArtifact(path.join(dir, name), path.join(build, index === 0 ? "latest-mac.yml" : "latest.yml"));
  }
}

// After cleanup, verify the same two resources without recreating a launchable .app.
export async function withMacResources(build, version, check) {
  const app = path.join(build, "mac-universal", "TunnelDeck.app");
  const unpacked = path.join(app, "Contents", "Resources");
  const names = ["app.asar", "update-config.json"];
  let complete = true;
  try {
    if (!(await lstat(app)).isDirectory()) throw new Error("Expected an unpacked Mac app directory.");
    for (const name of names) {
      if (!(await lstat(path.join(unpacked, name))).isFile()) throw new Error("Expected a regular Mac resource: " + name);
    }
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    complete = false;
  }
  if (complete) return check(unpacked);
  const zip = path.join(build, `TunnelDeck-${version}-universal.zip`);
  if (!existsSync(zip)) throw new Error(`搵唔到 ${version} 嘅完整 macOS 打包檔或 ZIP。請還原打包檔或重新打包。`);
  await verifyArtifact(zip, path.join(build, "latest-mac.yml"));
  const dir = await mkdtemp(path.join(tmpdir(), "td-mac-check-"));
  try {
    for (const name of names) {
      const data = execFileSync("/usr/bin/unzip", ["-p", zip, "TunnelDeck.app/Contents/Resources/" + name],
        { maxBuffer: 16 * 1024 * 1024 });
      await writeFile(path.join(dir, name), data, { flag: "wx", mode: 0o600 });
    }
    return await check(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export async function verifyBuild(build, version, settings) {
  const asar = require("@electron/asar");
  const sources = (await readdir(path.join(project, "desktop"), { recursive: true, withFileTypes: true }))
    .filter((item) => item.isFile()).map((item) => path.relative(project, path.join(item.parentPath, item.name)))
    .filter((file) => !file.startsWith("desktop/test/")).sort();
  async function checkResources(dir, location) {
    const archive = path.join(dir, "app.asar");
    const config = await readJson(path.join(dir, "update-config.json"));
    verifyReportUrl(config, settings.reportUrl);
    if (config.manifestUrl !== settings.manifestUrl || config.publicKey !== settings.publicKey ||
        JSON.parse(asar.extractFile(archive, "package.json").toString()).version !== version) {
      throw new Error("Unexpected version or update settings in " + location);
    }
    const entries = asar.listPackage(archive);
    const packaged = entries.filter((name) => name.startsWith("/desktop/") && !asar.statFile(archive, name.slice(1)).files)
      .map((name) => name.slice(1)).sort();
    if (JSON.stringify(sources) !== JSON.stringify(packaged) || entries.some((name) => /\.(conf|log|pem)$|\.env\.local/.test(name))) {
      throw new Error("Unexpected packaged files. Check the build before publishing.");
    }
    for (const file of sources) {
      if (!asar.extractFile(archive, file).equals(await readFile(path.join(project, file)))) {
        throw new Error("Staged build is stale. Run npm version patch --no-git-tag-version to build a new version.");
      }
    }
  }
  await withMacResources(build, version, dir => checkResources(dir, "macOS"));
  await checkResources(path.join(build, "win-unpacked", "resources"), "Windows");
}

export async function localVersion() {
  const { version } = await readJson(path.join(project, "package.json"));
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error("Use a numeric X.Y.Z version.");
  return version;
}

export async function installerFolder() {
  const version = await localVersion();
  const dir = path.join(output, "releases", version);
  if (!existsSync(dir)) throw new Error(`未有 ${version} 嘅安裝檔，請先選擇「只打包」。`);
  await verifyStage(dir, path.join(project, "dist", "desktop", version), version);
  return dir;
}

async function driveSettings() {
  const env = { ...parseEnv(await readFile(path.join(project, ".env.local"), "utf8")), ...process.env };
  const folder = env.TUNNELDECK_RELEASE_FOLDER_URL;
  const manifestUrl = env.TUNNELDECK_UPDATE_MANIFEST_URL;
  return { folder, manifestUrl, target: driveTarget(folder, manifestUrl), env };
}

export async function login(options) {
  const { target } = await driveSettings();
  if (options?.migrate) await migrateDrive(options);
  await connectDrive(target, options);
}

// Both the native menu and CLI use the same signed live version and local checks.
// Keep the selected version fixed while the publisher reviews the confirmation.
export async function releasePlan() {
  const local = await localVersion();
  const { folder, manifestUrl, target, env } = await driveSettings();
  const settings = {
    manifestUrl,
    reportUrl: reportUrlFrom(env),
    publicKey: await readFile(path.join(project, "updates", "release-public.pem"), "utf8")
  };
  const readLive = async () => {
    const userDataPath = await mkdtemp(path.join(tmpdir(), "td-release-"));
    try {
      const service = new UpdateService({ ...settings, currentVersion: local, platform: "darwin", userDataPath });
      return (await service.check()).latestVersion;
    } finally {
      await rm(userDataPath, { recursive: true, force: true });
    }
  };
  const previous = await readLive();
  const version = targetVersion(local, previous);
  const build = path.join(project, "dist", "desktop", version);
  const staged = path.join(output, "releases", version);
  const reuse = existsSync(staged);
  console.log(settings.reportUrl ? "Reports: Google Drive + email notification" : "Reports: offline ZIP only");
  console.log(`TunnelDeck ${previous} → ${version} · ${reuse ? "verify staged installers" : "build macOS and Windows"}`);
  if (reuse) {
    if (local !== version) throw new Error("A different pending release already exists. Check the local version first.");
    await verifyStage(staged, build, version);
    await verifyBuild(build, version, settings);
  }
  if (settings.reportUrl) await checkReceiver(settings.reportUrl);
  return { local, previous, version, reuse, build, staged, settings, target, folder, readLive };
}

export async function prepareRelease(plan, progress = console.log) {
  const { local, version, reuse, build, staged, settings } = plan;
  if (await localVersion() !== local) throw new Error("Local version changed. Preview the release again.");
  verifyReportUrl(settings, reportUrlFrom((await driveSettings()).env));
  progress("檢查程式碼同執行測試…");
  if (version !== local) npm("version", version, "--no-git-tag-version", "--ignore-scripts");
  npm("run", "desktop:check");
  npm("run", "desktop:test");
  if (!reuse) {
    progress("準備執行環境同打包 Windows 版…");
    npm("run", "desktop:fetch-runtime");
    npm("run", "desktop:prepare-update");
    const builder = require.resolve("electron-builder/cli.js");
    const flags = ["--publish", "never", "--config.directories.output=" + build];
    run(builder, "--win", "nsis", "--x64", ...flags);
    progress("打包 macOS 通用版…");
    run(builder, "--mac", "--universal", ...flags);
  }
  // A confirmation dialog, OAuth or tests may have kept the plan open for a while.
  await verifyBuild(build, version, settings);
  if (!reuse) release("stage", "--installers", build, "--version", version);
  await verifyStage(staged, build, version);
}

export async function publishRelease(plan, notes, progress = console.log, options) {
  const { target, previous, version, folder, readLive } = plan;
  if (notes.length > 300) throw new Error("Keep release notes to 300 characters.");
  await publisherKey(output);
  progress("連接 Google Drive，首次使用請在瀏覽器登入…");
  const drive = await connectDrive(target, options);
  await prepareRelease(plan, progress);
  progress("上載 macOS 同 Windows 安裝檔…");
  await publish({
    drive, manifestId: target.manifestId, previous, version, output, names: installerNames(version), readLive,
    signManifest: () => {
      progress("核對公開下載同簽署 latest.json…");
      release("manifest", "--folder-url", folder, "--version", version, "--notes=" + notes);
    }
  });
  console.log(`Verified public TunnelDeck ${version}. Users will see it on their next update check.`);
}

async function main() {
  const { values, positionals } = parseArgs({ options: {
    "dry-run": { type: "boolean" }, help: { type: "boolean" },
    login: { type: "boolean" }, "migrate-drive": { type: "boolean" }, reconnect: { type: "boolean" }
  }, allowPositionals: true });
  if (values.help) {
    console.log('npm run deploy -- [--dry-run] ["Release notes"]\nPublishes the pending version or builds the next patch. Dry run never signs in or uploads.');
    console.log("Auth only: --login checks or connects, --reconnect opens Picker, --migrate-drive revokes the old dedicated project grant and connects with drive.file.");
    return;
  }
  const notes = positionals.join(" ").trim();
  if (notes.length > 300) throw new Error("Keep release notes to 300 characters.");
  if (process.platform !== "darwin" || !process.env.npm_execpath) throw new Error("Run npm run deploy on the release Mac.");
  const auth = ["login", "migrate-drive", "reconnect"].filter(key => values[key]);
  if (auth.length) {
    if (auth.length !== 1 || positionals.length || values["dry-run"] || process.env.npm_config_dry_run === "true") {
      throw new Error("Use one authorization option on its own.");
    }
    console.log("drive.file · 如 Google Picker 開啟，請同時選取 releases 同 latest.json。");
    await login({ migrate: values["migrate-drive"], reconnect: values.reconnect });
    console.log("已確認 drive.file 同兩個發版項目嘅編輯權限，未上載檔案。");
    return;
  }
  const plan = await releasePlan();
  if (values["dry-run"] || process.env.npm_config_dry_run === "true") {
    console.log("Dry run only. No sign-in, version changes, uploads or signing.");
    return;
  }
  await publishRelease(plan, notes);
}

if (import.meta.main) main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
