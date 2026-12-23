import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, renameSync, statSync } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";
import { driveStatus, importClient } from "./drive-auth.mjs";
import { localVersion } from "./deploy.mjs";

const root = path.resolve(import.meta.dirname, "..");
const build = path.join(root, ".build", "deployment");
const source = path.join(import.meta.dirname, "DeployWindow.swift");
const binary = path.join(build, "TunnelDeckDeploy");

export function buildDashboard() {
  mkdirSync(build, { recursive: true });
  const compiled = statSync(binary, { throwIfNoEntry: false });
  if (compiled?.mtimeMs >= statSync(source).mtimeMs) return binary;
  const temp = binary + "." + process.pid;
  execFileSync("/usr/bin/xcrun", ["swiftc", "-parse-as-library", "-module-cache-path", path.join(build, "modules"),
    "-target", (process.arch === "arm64" ? "arm64" : "x86_64") + "-apple-macosx13.0", source, "-o", temp],
    { stdio: "inherit" });
  renameSync(temp, binary);
  return binary;
}

// Only send structured status over private pipes. Build logs, URLs and OAuth
// responses never go to the window. All release decisions remain in Node.
export async function openDashboard(runAction, failure) {
  let executable;
  try { executable = buildDashboard(); } catch { return false; }
  const window = spawn(executable, [], { cwd: root, stdio: ["pipe", "pipe", "ignore"] });
  const closed = once(window, "close");
  let current, confirm, signingIn = false;
  const send = (kind, fields = {}) => {
    if (window.stdin.writable) window.stdin.write(JSON.stringify({ kind, ...fields }) + "\n");
  };
  const stop = () => { confirm?.(""); current?.abort(); };
  window.stdin.on("error", stop);
  window.once("exit", stop);
  const status = async () => send("status", {
    local: await localVersion(), node: process.versions.node, ...await driveStatus()
  });
  const messages = createInterface({ input: window.stdout });
  messages.on("line", async line => {
    let message;
    try { message = JSON.parse(line); } catch { return; }
    if (message?.action === "answer") {
      confirm?.(message.accept === true ? "confirmed" : "");
      confirm = null;
      return;
    }
    if (message?.action === "cancel") {
      if (signingIn) current?.abort();
      return;
    }
    if (current || !["login", "migrate", "reconnect", "preview", "prepare", "publish", "reveal", "import"].includes(message?.action)) return;
    current = new AbortController();
    const { action, notes = "" } = message;
    let reportMode;
    const ui = (kind, heading, detail, button) => {
      if (kind === "notes") return "notes:" + notes;
      if (kind === "confirm") {
        if (current.signal.aborted) return "";
        return new Promise(resolve => {
          confirm = resolve;
          send("confirm", { heading, detail, button });
        });
      }
      if (kind === "result") send("result", { heading,
        detail: action === "preview" ? `已核對版本同本機檔案，未改動 Drive。快速回報使用${reportMode}。` : detail });
    };
    try {
      if (typeof notes !== "string" || notes.length > 300) throw new Error("更新內容最多 300 字元。");
      if (action === "import") {
        await importClient(message.file);
        send("result", { heading: "已匯入專用 OAuth 用戶端", detail: "請按「登入 Google」完成授權。" });
      } else {
        await runAction(action, ui, undefined, detail => send("progress", { detail }), {
          signal: current.signal,
          onLogin(value) { signingIn = value; send("oauth", { waiting: value }); },
          onPlan({ version, previous, reuse, settings }) {
            reportMode = settings?.reportUrl ? "獨立 Drive 收件夾" : "離線 ZIP";
            send("plan", { version, previous, reuse });
          }
        });
        if (action === "reveal") send("result", { heading: "已在 Finder 顯示安裝檔" });
      }
    } catch (error) {
      const detail = current.signal.aborted ? "已取消 Google 登入。" :
        action === "import" ? "請選擇 Google Cloud 下載嘅電腦版 OAuth JSON，並確認有權讀取檔案。" : failure(error);
      send("error", { detail });
    } finally {
      try { await status(); } catch { send("error", { detail: "請檢查本機版本及 Drive 設定檔權限。" }); }
      current = null;
      send("idle");
    }
  });
  try { await status(); } catch { send("error", { detail: "請檢查本機版本及 Drive 設定檔權限。" }); }
  const [code] = await closed;
  return code === 0;
}

if (import.meta.main) buildDashboard();
