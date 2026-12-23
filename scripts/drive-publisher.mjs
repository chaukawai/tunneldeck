import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { googleDriveDownloadUrl } from "../desktop/main/services/google-drive.js";
import { folderUrl, listing } from "./drive-folder.mjs";
import { authDir, authorizeDrive } from "./drive-auth.mjs";

export function driveTarget(folder, manifest) {
  const root = new URL(folderUrl(folder));
  return {
    folderId: root.pathname.split("/").pop(),
    resourceKey: root.searchParams.get("resourcekey"),
    manifestId: new URL(googleDriveDownloadUrl(manifest)).searchParams.get("id")
  };
}

const publicUrl = id => "https://drive.google.com/drive/folders/" + id;

// Discover the two IDs anonymously. The app never needs a grant on the parent.
async function discover({ folderId, manifestId, resourceKey }, fetchImpl) {
  const find = await listing(publicUrl(folderId) + (resourceKey ? "?resourcekey=" + resourceKey : ""), fetchImpl);
  const releasesId = find("releases");
  if (!releasesId || releasesId === manifestId || find("latest.json") !== manifestId) {
    throw new Error("Drive releases or latest.json does not match the configured update link.");
  }
  return releasesId;
}

async function metadata(id, access, fetchImpl) {
  const fields = "id,name,mimeType,parents,trashed,isAppAuthorized,capabilities(canAddChildren,canModifyContent)";
  const response = await fetchImpl("https://www.googleapis.com/drive/v3/files/" + id + "?supportsAllDrives=true&fields=" + fields, {
    headers: { Authorization: "Bearer " + access }, redirect: "error", signal: AbortSignal.timeout(30000)
  });
  if (!response.ok) throw new Error("未能核對 Drive 項目，請重新授權 releases 同 latest.json。");
  return response.json();
}

export async function checkAccess({ folderId, manifestId, releasesId }, access, fetchImpl) {
  const [folder, file] = await Promise.all([releasesId, manifestId].map(id => metadata(id, access, fetchImpl)));
  // parents may be absent because the parent itself isn't selected.
  const matches = (item, id, name) => item.id === id && item.name === name && item.isAppAuthorized === true &&
    !item.trashed && (!item.parents?.length || item.parents.includes(folderId));
  if (!matches(folder, releasesId, "releases") || folder.mimeType !== "application/vnd.google-apps.folder" ||
      !folder.capabilities?.canAddChildren || !matches(file, manifestId, "latest.json") ||
      !file.mimeType || file.mimeType.startsWith("application/vnd.google-apps.") || !file.capabilities?.canModifyContent) {
    throw new Error("請確認所選嘅 releases 同 latest.json 屬於發版資料夾，並且有編輯權限。");
  }
}

// Give rclone only a short-lived drive.file token, never the client secret,
// offline refresh token or a user's default remotes, filters or logging flags.
async function rclone(token, releasesId, args) {
  const dir = await mkdtemp(path.join(authDir, ".transfer-"));
  try {
    const config = path.join(dir, "rclone.conf");
    await writeFile(config, "[tunneldeck]\ntype = drive\nscope = drive.file\nroot_folder_id = " + releasesId +
      "\ntoken = " + JSON.stringify(token) + "\n", { flag: "wx", mode: 0o600 });
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("RCLONE_")));
    try {
      return execFileSync("rclone", ["--config", config, ...args, "--drive-skip-shortcuts", "--drive-scope", "drive.file"], {
        env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 8 * 1024 * 1024
      });
    } catch (error) {
      if (error.code === "ENOENT") throw new Error("Install rclone with brew install rclone.");
      throw new Error("rclone failed. Check the Drive account and folder permissions, then retry.");
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export async function connectDrive(target, options = {}) {
  const { fetchImpl = fetch } = options;
  const releasesId = await discover(target, fetchImpl);
  const ids = { ...target, releasesId };
  const check = access => checkAccess(ids, access, fetchImpl);
  const token = await authorizeDrive(ids, check, options);
  const remote = dir => {
    if (!/^releases(?:\/\d+\.\d+\.\d+(?:\/[^/]+)?)?$/.test(dir)) throw new Error("Invalid release path.");
    return "tunneldeck:" + dir.split("/").slice(1).join("/");
  };
  return {
    async checkRoot(manifestId) {
      if (target.manifestId !== manifestId || await discover(target, fetchImpl) !== releasesId) {
        throw new Error("Drive releases or latest.json changed. Stopped.");
      }
      await check((await token()).access_token);
      return releasesId;
    },
    async checkVersion(version, existing) {
      // Older versions created manually can be invisible to drive.file. Never
      // silently create a duplicate with the same public name on a retry.
      const find = await listing(publicUrl(releasesId), fetchImpl);
      if (find(version) !== existing) throw new Error("公開版本資料夾同已授權項目唔一致，請核對版本後重試。");
    },
    async list(dir) {
      return JSON.parse(await rclone(await token(), releasesId, ["lsjson", remote(dir), "--no-modtime", "--no-mimetype"]));
    },
    async upload(source, destination) {
      await rclone(await token(), releasesId, ["copyto", source, remote(destination),
        "--immutable", "--checksum", "--no-update-modtime"]);
    },
    async update(source) {
      // PATCH by ID. Path-based copy can create another latest.json when a
      // same-name file is hidden from the per-file grant.
      const url = "https://www.googleapis.com/upload/drive/v3/files/" + target.manifestId +
        "?uploadType=media&supportsAllDrives=true&fields=id";
      const response = await fetchImpl(url, {
        method: "PATCH", redirect: "error", signal: AbortSignal.timeout(30000),
        headers: { Authorization: "Bearer " + (await token()).access_token, "Content-Type": "application/json" },
        body: await readFile(source)
      });
      if (!response.ok || (await response.json()).id !== target.manifestId) {
        throw new Error("未能確認 latest.json 已更新，請預演核對線上版本。");
      }
    }
  };
}

function unique(items, name, directory, optional = false) {
  const matches = items.filter((item) => item.Name === name);
  if (optional && !matches.length) return;
  if (matches.length !== 1 || !matches[0].ID || matches[0].IsDir !== directory) {
    throw new Error(`Expected one Drive ${directory ? "folder" : "file"} named ${name}.`);
  }
  return matches[0].ID;
}

export async function publish({ drive, manifestId, previous, version, output, names, readLive, signManifest, pause = wait }) {
  const releasesId = await drive.checkRoot(manifestId);
  if (await readLive() !== previous) throw new Error("The live release changed. Stopped before uploading.");
  const dir = "releases/" + version;
  const existing = unique(await drive.list("releases"), version, true, true);
  await drive.checkVersion(version, existing);
  if (existing) {
    const contents = await drive.list(dir);
    if (contents.some((item) => !names.includes(item.Name))) throw new Error("Unexpected files in the Drive version folder.");
    for (const name of names) unique(contents, name, false, true);
  }
  // Never recursively upload a release folder. A retry can only reuse identical files.
  for (const name of names) {
    console.log("Uploading " + name);
    await drive.upload(path.join(output, dir, name), dir + "/" + name);
  }
  // The existing release tool anonymously downloads and hashes both installers before signing.
  await signManifest();
  if (await drive.checkRoot(manifestId) !== releasesId || await readLive() !== previous) {
    throw new Error("The live release changed. Stopped before updating latest.json.");
  }
  await drive.update(path.join(output, "latest.json"));
  await drive.checkRoot(manifestId);
  for (const delay of [0, 2000, 5000, 10000]) {
    if (delay) await pause(delay);
    if (await readLive() === version) return;
  }
  throw new Error("Drive accepted latest.json but its public version is unconfirmed. Check the live version before retrying.");
}
