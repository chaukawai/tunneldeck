import { existsSync } from "node:fs";
import { lstat, mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { exchange, pickFiles, revokeToken, scope } from "./drive-oauth.mjs";

export const authDir = path.join(homedir(), ".tunneldeck", "drive");
const legacy = path.join(authDir, "rclone.conf");
const config = path.join(authDir, "drive-file.json");
const pending = path.join(authDir, "desktop-client.json");

async function ensureAuthDir() {
  await mkdir(authDir, { recursive: true, mode: 0o700 });
  const dir = await lstat(authDir);
  if (!dir.isDirectory() || (dir.mode & 0o077)) throw new Error("Protect ~/.tunneldeck/drive with mode 700.");
}

async function privateFile(file) {
  const info = await lstat(file);
  if (!info.isFile() || info.nlink !== 1 || (info.mode & 0o077) || info.size > 65536) {
    throw new Error("請檢查 Drive 憑證檔案，只有擁有者可以讀寫。");
  }
  return readFile(file, "utf8");
}

async function save(file, data) {
  const tmp = await mkdtemp(path.join(authDir, ".save-"));
  try {
    const dest = path.join(tmp, "config.json");
    await writeFile(dest, JSON.stringify(data), { mode: 0o600, flag: "wx" });
    await rename(dest, file);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
}

export function desktopClient(text) {
  let client;
  try { client = JSON.parse(text).installed; } catch {}
  if (typeof client?.client_id !== "string" || !/^[a-zA-Z0-9_-]{1,200}\.apps\.googleusercontent\.com$/.test(client.client_id) ||
      typeof client.client_secret !== "string" || !/^[a-zA-Z0-9_-]{8,256}$/.test(client.client_secret)) {
    throw new Error("請選擇 Google Cloud 下載嘅「電腦版應用程式」OAuth JSON，唔支援網頁或服務帳戶金鑰。");
  }
  return { installed: { client_id: client.client_id, client_secret: client.client_secret } };
}

export async function importClient(file) {
  const info = await lstat(file).catch(() => null);
  if (!info?.isFile() || info.size > 65536 || !/\.json$/i.test(file)) throw new Error("請選擇本機 OAuth JSON 檔案（最多 64 KB）。");
  const client = desktopClient(await readFile(file, "utf8"));
  await ensureAuthDir();
  await save(pending, client);
}

// Never hand legacy credentials to rclone or use them to read or write Drive.
// A revocation affects every grant for this user in the dedicated Cloud project.
async function oldCredentials() {
  const text = await privateFile(legacy);
  if (!/^\[tunneldeck\]\s*$/m.test(text) || text.match(/^\[/gm)?.length !== 1 ||
      !/^type\s*=\s*drive\s*$/m.test(text)) throw new Error("無法辨認舊版 TunnelDeck 憑證。");
  const field = key => text.match(new RegExp("^" + key + "[ \\t]*=[ \\t]*(.*)$", "m"))?.[1].trim();
  const client_id = field("client_id");
  const client = client_id ? desktopClient(JSON.stringify({ installed: { client_id, client_secret: field("client_secret") } })) : null;
  let token;
  try { token = JSON.parse(field("token")).refresh_token; } catch {}
  return { client, token };
}

async function readConfig() {
  const text = await privateFile(config);
  let data;
  try { data = JSON.parse(text); } catch {}
  if (data?.scope !== scope || !data.refresh || !data.manifestId || !data.releasesId) {
    throw new Error("本機授權唔符合 drive.file 要求，請重新匯入 OAuth JSON。");
  }
  return { ...data, ...desktopClient(text) };
}

export async function driveStatus() {
  const hasPending = existsSync(pending);
  if (existsSync(legacy)) return { custom: hasPending || !!(await oldCredentials()).client, saved: false, legacy: true };
  if (hasPending) return { custom: true, saved: false };
  if (!existsSync(config)) return { custom: false, saved: false };
  await readConfig();
  return { custom: true, saved: true };
}

export async function migrateDrive(options) {
  await ensureAuthDir();
  if (!existsSync(legacy)) throw new Error("無需撤銷舊授權。");
  const { client, token } = await oldCredentials();
  if (!client || !token) {
    throw new Error("請先喺 Google 帳戶移除舊版 rclone 授權，移走 ~/.tunneldeck/drive/rclone.conf，再匯入專用 OAuth JSON。");
  }
  if (!existsSync(pending)) await save(pending, client);
  await revokeToken(token, options);
  await rm(legacy);
}

export async function authorizeDrive({ manifestId, releasesId }, check, options = {}) {
  const { signal, onLogin, reconnect } = options;
  await ensureAuthDir();
  const status = await driveStatus();
  if (status.legacy) throw new Error("舊版 Drive 授權已停用。請喺部署管理選擇「轉用 drive.file」。");
  if (!status.custom) throw new Error("請先匯入專用 Google 電腦版 OAuth JSON。");
  const saved = status.saved ? await readConfig() : null;
  const client = saved?.installed ?? desktopClient(await privateFile(pending)).installed;
  async function resume(refresh) {
    return exchange(client, { grant_type: "refresh_token", refresh_token: refresh }, options);
  }
  let token;
  if (!saved || reconnect) {
    onLogin?.(true);
    try {
      const grant = await pickFiles(client, [releasesId, manifestId], options);
      token = await exchange(client, grant, options);
    } finally {
      onLogin?.(false);
    }
  } else {
    if (saved.manifestId !== manifestId || saved.releasesId !== releasesId) {
      throw new Error("發版項目 ID 已變更，請核對設定後重新授權。");
    }
    token = await resume(saved.refresh);
  }
  signal?.throwIfAborted();
  await check(token.access);
  signal?.throwIfAborted();
  const persist = () => save(config, { installed: client, scope, manifestId, releasesId, refresh: token.refresh });
  if (reconnect || token.refresh !== saved?.refresh) await persist();
  if (!saved) await rm(pending, { force: true });
  return async () => {
    if (token.expiry < Date.now() + 300000) {
      const old = token.refresh;
      token = await resume(old);
      if (old !== token.refresh) await persist();
    }
    return { access_token: token.access, expiry: new Date(token.expiry).toISOString(), token_type: "Bearer" };
  };
}
