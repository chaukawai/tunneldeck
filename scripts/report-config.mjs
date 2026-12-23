import { lstat, readFile, rename, rm, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { parseEnv } from "node:util";
import reports from "../desktop/main/services/report-service.js";

const key = "TUNNELDECK_REPORT_URL";
const localFile = path.resolve(import.meta.dirname, "..", ".env.local");

export function reportUrlFrom(env) {
  return reports.reportEndpoint((env[key] ?? "").trim());
}

export function verifyReportUrl(config, expected) {
  if ((config.reportUrl ?? "") !== expected) {
    throw new Error("回報收件設定同安裝檔唔一致。請用新版本重新打包，避免將回報送去錯誤位置。");
  }
}

// Only request the receiver's readiness flag. Never send a test report or Google credentials.
export async function checkReceiver(url, fetchImpl = fetch) {
  if (!reports.reportEndpoint(url)) throw new Error("Missing report receiver.");
  const options = { signal: AbortSignal.timeout(15000), redirect: "manual", credentials: "omit", cache: "no-store" };
  try {
    let response = await fetchImpl(url, options);
    if ([302, 303].includes(response.status)) {
      await response.body?.cancel();
      const location = URL.parse(response.headers.get("location"));
      if (location?.origin !== "https://script.googleusercontent.com" || location.username || location.password) {
        throw new Error();
      }
      response = await fetchImpl(location.href, options);
    }
    if (!response.ok || !response.body) throw new Error();
    const chunks = [];
    let size = 0;
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > 2048) throw new Error();
      chunks.push(chunk);
    }
    const result = JSON.parse(Buffer.concat(chunks).toString());
    if (result.service !== "TunnelDeck reports" || result.ready !== true) throw new Error();
  } catch {
    throw new Error("未能確認收件端可用。請確認已執行 setup、收件夾保持私人，並使用最新部署嘅 /exec 網址。");
  }
}

export async function configureReceiver(value, file = localFile, fetchImpl = fetch) {
  if (!value?.trim()) throw new Error("Usage: npm run reports:configure -- <Google Apps Script /exec URL | --offline>");
  const url = value === "--offline" ? "" : reports.reportEndpoint(value.trim());
  if (url) await checkReceiver(url, fetchImpl);
  const info = await lstat(file).catch(error => { if (error.code !== "ENOENT") throw error; });
  if (info && (!info.isFile() || info.nlink !== 1)) throw new Error("Expected a regular .env.local file.");
  const previous = info ? await readFile(file, "utf8") : "";
  const lines = previous.split(/\r?\n/).filter(line => !/^\s*(?:export\s+)?TUNNELDECK_REPORT_URL\s*=/.test(line));
  if (lines.at(-1) === "") lines.pop();
  if (url) lines.push(key + "=" + url);
  const next = lines.join("\n") + "\n";
  if (reportUrlFrom(parseEnv(next)) !== url) throw new Error("Check .env.local formatting.");
  const temp = file + "." + randomUUID();
  try {
    await writeFile(temp, next, { flag: "wx", mode: 0o600 });
    await rename(temp, file);
  } finally {
    await rm(temp, { force: true });
  }
}

if (import.meta.main) {
  try {
    const value = process.argv[2];
    await configureReceiver(value);
    console.log(value === "--offline" ? "已設定離線回報。" : "已確認收件端回應，並儲存 Send report 設定。");
    console.log("設定喺重新打包後生效。未傳送回報或發佈版本。");
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
