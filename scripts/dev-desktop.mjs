import { spawn } from "node:child_process";
import { watch } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const electronPath = require("electron");
const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const desktopRoot = path.join(projectRoot, "desktop");
const restartDelayMs = 150;

let electronProcess = null;
let restartTimer = null;
let restartPending = false;
let shuttingDown = false;

function launch() {
  if (shuttingDown) return;
  electronProcess = spawn(electronPath, [projectRoot], {
    cwd: projectRoot,
    env: { ...process.env, TUNNELDECK_PROJECT_DEV: "1" },
    stdio: "inherit",
    windowsHide: false
  });
  const startedAt = Date.now();
  process.stdout.write(`[TunnelDeck dev] Project app started (PID ${electronProcess.pid}).\n`);

  electronProcess.once("error", (error) => {
    process.stderr.write(`[TunnelDeck dev] Electron could not start: ${error.message}\n`);
  });
  electronProcess.once("exit", (code, signal) => {
    electronProcess = null;
    if (shuttingDown) {
      process.exit(0);
      return;
    }
    if (restartPending) {
      restartPending = false;
      launch();
      return;
    }
    if (Date.now() - startedAt < 2_000 && code === 0) {
      process.stderr.write("[TunnelDeck dev] Project app exited immediately. Close any installed TunnelDeck instance and try again.\n");
    } else {
      process.stdout.write(`[TunnelDeck dev] Project app closed${signal ? ` (${signal})` : ` (code ${code ?? 0})`}.\n`);
    }
    process.exit(code ?? 0);
  });
}

function requestRestart(changedPath) {
  if (shuttingDown) return;
  clearTimeout(restartTimer);
  restartTimer = setTimeout(() => {
    restartTimer = null;
    process.stdout.write(`[TunnelDeck dev] ${changedPath} changed; restarting project app…\n`);
    if (!electronProcess) {
      launch();
      return;
    }
    restartPending = true;
    electronProcess.kill();
  }, restartDelayMs);
}

const watchers = [
  watch(desktopRoot, { recursive: true }, (_event, filename) => {
    if (filename) requestRestart(path.join("desktop", String(filename)));
  }),
  watch(projectRoot, (_event, filename) => {
    const changed = String(filename || "");
    if (changed === "package.json") requestRestart(changed);
  })
];

function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  clearTimeout(restartTimer);
  for (const watcher of watchers) watcher.close();
  if (electronProcess) {
    electronProcess.kill();
    return;
  }
  process.exit(0);
}

process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
launch();
