// Google Picker for desktop apps runs inside Google's consent flow. Only the
// authorization code returns to loopback. Never send a token to browser JS.
import { execFile } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { promisify } from "node:util";

export const scope = "https://www.googleapis.com/auth/drive.file";
const oauth = "https://oauth2.googleapis.com/";
const nonce = () => randomBytes(32).toString("base64url");
const selectionError = "請在 Google Picker 同時選取 releases 資料夾同原本嘅 latest.json，再按「插入」。";
const scopeError = "Google 未確認只有 drive.file 權限。請喺 Google 帳戶移除 TunnelDeck Deploy 嘅舊授權，再重新登入。";

export function pickerRequest(client, ids, redirect) {
  const state = nonce();
  const verifier = nonce();
  const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  url.search = new URLSearchParams({
    client_id: client.client_id, redirect_uri: redirect, response_type: "code", scope,
    access_type: "offline", prompt: "consent", include_granted_scopes: "false",
    trigger_onepick: "true", allow_multiple: "true", allow_folder_selection: "true",
    file_ids: ids.join(","), state, code_challenge_method: "S256",
    code_challenge: createHash("sha256").update(verifier).digest("base64url")
  });
  return { url, state, verifier };
}

export function pickerResult(params, state, ids) {
  const one = key => params.getAll(key).length === 1 ? params.get(key) : null;
  if (one("state") !== state) throw new Error("無效嘅 Google 登入回應。");
  if (params.has("error")) throw new Error("Google 授權已取消或未獲批准。");
  if (params.has("scope") && one("scope") !== scope) throw new Error(scopeError);
  const picked = one("picked_file_ids")?.split(",");
  if (!one("code") || picked?.length !== ids.length || !ids.every(id => picked.includes(id))) {
    throw new Error(selectionError);
  }
  return one("code");
}

async function openBrowser(url) {
  try { await promisify(execFile)("/usr/bin/open", [url.href]); }
  catch { throw new Error("未能開啟登入頁，請檢查預設瀏覽器。"); }
}

export async function pickFiles(client, ids, { signal, open = openBrowser } = {}) {
  const limit = AbortSignal.timeout(300000);
  const stop = signal ? AbortSignal.any([signal, limit]) : limit;
  const server = createServer({ requestTimeout: 10000, headersTimeout: 10000 });
  try {
    stop.throwIfAborted();
    server.listen(0, "127.0.0.1");
    await once(server, "listening", { signal: stop });
    const host = "127.0.0.1:" + server.address().port;
    const redirect = "http://" + host + "/";
    const { url, state, verifier } = pickerRequest(client, ids, redirect);
    const result = new Promise((resolve, reject) => {
      stop.addEventListener("abort", () => reject(stop.reason), { once: true });
      let done = false;
      server.on("request", (req, res) => {
        res.setHeader("Cache-Control", "no-store");
        res.setHeader("Referrer-Policy", "no-referrer");
        res.setHeader("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'");
        res.setHeader("Content-Type", "text/plain; charset=utf-8");
        const params = new URLSearchParams(req.url.slice(2));
        if (done || req.method !== "GET" || req.headers.host !== host || !req.url.startsWith("/?") ||
            params.getAll("state").length !== 1 || params.get("state") !== state) {
          res.writeHead(400).end("Invalid request");
          return;
        }
        done = true;
        try {
          const code = pickerResult(params, state, ids);
          res.end("TunnelDeck 已收到選擇，請關閉此頁並返回部署管理確認驗證結果。");
          resolve(code);
        } catch (error) {
          res.writeHead(400).end(error.message);
          reject(error);
        }
      });
    });
    const [code] = await Promise.all([result, open(url)]);
    return { grant_type: "authorization_code", code, redirect_uri: redirect, code_verifier: verifier };
  } catch (error) {
    if (signal?.aborted) throw new Error("已取消登入。");
    if (limit.aborted) throw new Error("Google 登入等候已逾時，請重新登入。");
    throw error;
  } finally {
    server.close();
    server.closeIdleConnections();
  }
}

async function googleForm(action, fields, { fetchImpl = fetch, signal } = {}) {
  const timeout = AbortSignal.timeout(30000);
  try {
    const response = await fetchImpl(oauth + action, {
      method: "POST", body: new URLSearchParams(fields), redirect: "error", credentials: "omit",
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout
    });
    return { status: response.status, data: await response.json().catch(() => ({})) };
  } catch {
    throw new Error("未能連接 Google 授權服務，請檢查網絡再試。");
  }
}

export async function revokeToken(token, options) {
  const { status, data } = await googleForm("revoke", { token }, options);
  if (status !== 200 && !(status === 400 && data?.error === "invalid_token")) {
    throw new Error("未能撤銷舊授權，請到 Google 帳戶移除 TunnelDeck Deploy 後重試。");
  }
}

export async function exchange(client, grant, options) {
  const { status, data } = await googleForm("token", { ...client, ...grant }, options);
  if (status !== 200 || !data?.access_token || data.token_type !== "Bearer" || !(data.expires_in > 60)) {
    throw new Error("Google 授權失效或未完成，請按「重新授權」。");
  }
  // The config's scope label is never proof of the actual grant. Check Google's
  // response on the initial exchange and on every access token renewal.
  if (data.scope !== scope) throw new Error(scopeError);
  const refresh = data.refresh_token || grant.refresh_token;
  if (!refresh) throw new Error("Google 未提供離線授權，請重新登入。");
  return {
    refresh, access: data.access_token, expiry: Date.now() + data.expires_in * 1000
  };
}
