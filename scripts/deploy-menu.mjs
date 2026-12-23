import { execFileSync } from "node:child_process";
import { stat } from "node:fs/promises";
import path from "node:path";
import { driveStatus } from "./drive-auth.mjs";
import { openDashboard } from "./deploy-window.mjs";

const script = path.join(import.meta.dirname, "deploy-menu.applescript");
const title = "TunnelDeck · 部署管理";
const actions = {
  preview: "預演發佈（只檢查）",
  login: "登入或檢查 Google Drive",
  migrate: "撤銷舊授權並轉用 drive.file",
  reconnect: "重新授權發版項目",
  prepare: "只打包 macOS 同 Windows",
  reveal: "在 Finder 顯示安裝檔",
  publish: "正式發佈到 Google Drive…"
};
const access = "只要求 drive.file。首次登入請喺 Google Picker 同時選取 releases 資料夾同 latest.json，再按「插入」。";

function dialog(operation, heading, detail, ...args) {
  return execFileSync("/usr/bin/osascript", [script, operation, heading, detail, ...args],
    { encoding: "utf8" }).trimEnd();
}

function progress(detail) {
  // Notifications are optional. A disabled notification must not interrupt publication.
  try { dialog("progress", title, detail); } catch {}
}

// The window can stay open across edits to the packaging and verification code.
// Refresh between actions, keeping one implementation for the entire confirmed plan.
async function currentRelease() {
  const url = new URL("./deploy.mjs", import.meta.url);
  url.searchParams.set("rev", String((await stat(url, { bigint: true })).mtimeNs));
  return import(url.href);
}

function summary({ previous, version, reuse, local, settings }, names) {
  const files = names.join("\n");
  const build = reuse ? "已核對兩個安裝檔，會沿用現有檔案。" : "會打包 macOS 通用版同 Windows x64 版。";
  const bump = local === version ? "" : "\n會更新本機 package.json 同 package-lock.json。";
  const reports = settings?.reportUrl ? "Send report 會送到獨立 Drive 收件夾，並通知收件人。" : "快速回報只提供離線 ZIP。";
  return `線上 ${previous}  →  目標 ${version}\n${build}${bump}\n${reports}\n\n${files}`;
}

export async function runAction(action, ui = dialog, deploy, notify = progress, options = {}) {
  deploy ??= await currentRelease();
  const confirm = async (heading, detail, button) => (await ui("confirm", heading, detail, button)) === "confirmed";
  if (["login", "reconnect", "migrate"].includes(action)) {
    const migrate = action === "migrate";
    const warning = migrate ? "會先撤銷此帳戶對舊版專用 Google Cloud 專案嘅所有授權。同一專案嘅其他用戶端亦要重新登入。取消新登入唔會恢復舊權限。\n\n" : "";
    if (!await confirm(migrate ? "轉用 drive.file" : "檢查 Google Drive",
      warning + access + "\n\n只會核對發版項目，唔會上載檔案。", migrate ? "撤銷並重新登入" : "繼續")) return;
    notify("連接 Google Drive…");
    await deploy.login({ ...options, migrate, reconnect: action === "reconnect" });
    return ui("result", "已驗證 drive.file", "已核對 releases 同 latest.json 嘅編輯權限。未上載檔案。");
  }
  if (action === "reveal") {
    notify("核對本機安裝檔…");
    execFileSync("/usr/bin/open", [await deploy.installerFolder()]);
    return;
  }
  if (!["preview", "prepare", "publish"].includes(action)) return;
  notify("檢查線上版本同本機安裝檔…");
  const plan = await deploy.releasePlan();
  options.onPlan?.(plan);
  const details = summary(plan, deploy.installerNames(plan.version));
  if (action === "preview") {
    return ui("result", "預演完成", details + "\n\n未登入、改版、打包或上載。");
  }
  if (action === "prepare") {
    const button = plan.reuse ? "執行測試" : "開始打包";
    if (!await confirm("只準備本機安裝檔", details + "\n\n會執行測試，唔會登入或上載。", button)) return;
    await deploy.prepareRelease(plan, notify);
    options.onPlan?.({ ...plan, reuse: true });
    return ui("result", `已準備好 ${plan.version}`, "兩個安裝檔已通過檢查。可以在 Finder 查看，或者返回選單正式發佈。");
  }

  let notes = "";
  do {
    const prompt = notes ? "內容超過 300 字元，請縮短後再試。" : "輸入用戶會見到嘅更新內容（可留空，最多 300 字元）。";
    const response = await ui("notes", `TunnelDeck ${plan.version} · 更新內容`, prompt, notes);
    if (!response.startsWith("notes:")) return;
    notes = response.slice(6).trim();
  } while (notes.length > 300);
  const message = `${details}\n\n更新內容\n${notes || "（留空）"}\n\n${access}\n會上載兩個安裝檔，驗證公開下載後更新 latest.json。用戶下次檢查更新就會見到新版。`;
  if (!await confirm("確認正式發佈到 Google Drive", message, "正式發佈")) return;
  await deploy.publishRelease(plan, notes, notify, options);
  options.onPlan?.({ ...plan, previous: plan.version, reuse: true });
  ui("result", `已發佈 TunnelDeck ${plan.version}`, "已核對線上版本。用戶下次檢查更新就會見到新版。");
}

function failure(error) {
  if (error.code === "ENOENT" && error.path?.endsWith(".env.local")) return "請先在 .env.local 設定兩條 Google Drive 連結。";
  if (error.code === "ENOENT" && error.path?.includes("release-signing")) return "搵唔到發版金鑰，請在已設定金鑰嘅 Mac 發佈。";
  if (error.status != null) return "外部工具執行失敗。請先檢查本機打包結果，再預演確認線上版本。";
  return error.message.replace(/https?:\/\/\S+/g, "[連結]").slice(0, 450);
}

async function main() {
  if (process.platform !== "darwin" || !process.env.npm_execpath || process.env.npm_config_dry_run === "true") {
    throw new Error("Use ./menu deploy on the release Mac.");
  }
  if (await openDashboard(runAction, failure)) return;
  while (true) {
    const auth = await driveStatus();
    const status = auth.legacy ? "請先轉用 drive.file" : auth.saved ? "已儲存 drive.file 授權" : "未有 Drive 授權";
    const release = await currentRelease();
    const prompt = `本機 ${await release.localVersion()}　·　Node ${process.versions.node}\n${status}。只有「正式發佈」會上載檔案。`;
    const picked = dialog("choose", title, prompt, ...Object.values(actions));
    if (!picked) return;
    const action = Object.keys(actions).find(key => actions[key] === picked);
    try {
      await runAction(action);
    } catch (error) {
      dialog("result", "未能完成操作", failure(error));
    }
  }
}

if (import.meta.main) await main();
