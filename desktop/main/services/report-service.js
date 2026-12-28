const fs = require("node:fs/promises");
const path = require("node:path");
const { constants } = require("node:fs");
const { randomUUID } = require("node:crypto");
const { zipSync, strToU8 } = require("fflate");

// Never copy raw errors, command lines, provider data or connection destinations.
// Only these fixed descriptions and known codes can enter a diagnostic snapshot.
const reasons = [
  [/could not check the desktop process/i, "Desktop process check failed"],
  [/did not close|fully quit the desktop app/i, "Desktop app still running"],
  [/Windows blocked launch/i, "Windows blocked app launch"],
  [/brew install wireguard-tools|needs wireguard/i, "WireGuard tools required"],
  [/whole-device VPN is not healthy/i, "Whole-device VPN health check failed"],
  [/wireproxy is running/i, "Local proxy ports unavailable"],
  [/updates aren’t configured|set the google drive link/i, "Update source not configured"],
  [/EADDRINUSE|address already in use|port is already in use/i, "Proxy port already in use"],
  [/ECONNREFUSED|connection refused/i, "Connection refused"],
  [/ECONNRESET|connection reset/i, "Connection reset"],
  [/ETIMEDOUT|timed? out|timeout|deadline exceeded/i, "Connection timed out"],
  [/ENOTFOUND|no such host|lookup failed|name resolution/i, "DNS lookup failed"],
  [/unreachable|could not reach the internet|no route to host/i, "Network unreachable"],
  [/handshake/i, "Handshake failed"],
  [/permission denied|EACCES|EPERM/i, "Permission denied"],
  [/administrator|authoriz/i, "Administrator approval or VPN action failed"],
  [/ENOENT|not found|is missing/i, "Required file or app missing"],
  [/signature|integrity|checksum/i, "Verification failed"],
  [/dns server|dns setting/i, "Invalid or missing DNS settings"],
  [/wireguard config|wireguard profile|\.conf file/i, "Invalid or missing WireGuard profile"],
  [/wireproxy|local proxy/i, "Local proxy failed"],
  [/VPN status|interface/i, "VPN interface unavailable"],
  [/already in progress|before updating/i, "Conflicting operation"],
  [/download|fetch failed/i, "Download failed"]
];

function reasonFor(value) {
  return reasons.find(([pattern]) => pattern.test(value))?.[1];
}

// Classify the error that the user clicked. A newer, unrelated log entry
// must never replace it, and no original message text goes into the draft.
function reportPrefill(context) {
  if (!context) return "";
  const titles = ["Action failed", "Route degraded", "VPN unavailable", "Profile in use",
    "Update failed", "Update check failed"];
  const title = titles.includes(context.title) ? context.title : "Action failed";
  const reason = typeof context.message === "string" && reasonFor(context.message.slice(0, 2048));
  return reason ? `${title} — ${reason}.` : `${title}.`;
}

async function proxyErrors(file) {
  let handle;
  try {
    const before = await fs.lstat(file);
    if (!before.isFile() || before.nlink !== 1) return [];
    handle = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0));
    const stat = await handle.stat();
    if (!stat.isFile() || stat.ino !== before.ino || stat.dev !== before.dev) return [];
    const tail = Buffer.alloc(Math.min(32768, stat.size));
    const { bytesRead } = await handle.read(tail, 0, tail.length, stat.size - tail.length);
    const lines = tail.toString("utf8", 0, bytesRead).split(/\r?\n/);
    if (stat.size > tail.length) lines.shift();
    return lines.filter((line) => /error|warn|fail|denied|refused|timeout|timed out|unreachable|fatal|no such host|reset by peer|deadline exceeded/i.test(line))
      .slice(-12).map((line) => {
        const time = line.match(/\b\d{4}[-/]\d{2}[-/]\d{2}[T ]\d{2}:\d{2}:\d{2}/)?.[0];
        return [time, "wireproxy", reasonFor(line) || "Proxy warning or error"].filter(Boolean).join(" · ");
      });
  } catch (error) {
    return error.code === "ENOENT" ? [] : ["Proxy log unavailable"];
  } finally {
    await handle?.close().catch(() => {});
  }
}

function reportEndpoint(value) {
  if (!value) return "";
  if (typeof value !== "string" || !/^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]{10,256}\/exec$/.test(value)) {
    throw new Error("Set TUNNELDECK_REPORT_URL to a deployed Google Apps Script /exec URL.");
  }
  return value;
}

// Only accept bounded RGBA pixels from the isolated renderer. Original file
// bytes, names and metadata cannot be written into the archive via IPC.
function encodeScreenshot(image, nativeImage, forUpload) {
  const { format, width, height, pixels } = image || {};
  if (!["jpeg", "png"].includes(format) ||
      ![width, height].every((n) => Number.isInteger(n) && n > 0 && n <= 1920) ||
      !(pixels instanceof Uint8ClampedArray) || pixels.byteLength !== width * height * 4) {
    throw new Error("Remove the unreadable screenshot and try again.");
  }
  const bitmap = Buffer.from(pixels);
  for (let i = 0; i < bitmap.length; i += 4) {
    const red = bitmap[i];
    bitmap[i] = bitmap[i + 2];
    bitmap[i + 2] = red;
    bitmap[i + 3] = 255;
  }
  const source = nativeImage.createFromBitmap(bitmap, { width, height });
  // The optional receiver expects small JPEGs. Local exports can keep text
  // sharp in PNG screenshots without sending the original file across IPC.
  const png = !forUpload && format === "png";
  const bytes = png ? source.toPNG() : source.toJPEG(87);
  if (!bytes.length || bytes.length > (forUpload ? 1_500_000 : 12 * 1024 * 1024)) {
    throw new Error("Crop the screenshot and try again.");
  }
  return { extension: png ? "png" : "jpg", bytes };
}

function reportZip({ report, log, images }) {
  const files = {};
  if (report) files["report.txt"] = strToU8(report);
  if (log) files["error-log.txt"] = strToU8(log);
  images.forEach(({ extension, bytes }, i) => {
    if (!["png", "jpg"].includes(extension)) throw new Error("Invalid screenshot format.");
    files[`screenshot-${i + 1}.${extension}`] = bytes;
  });
  return zipSync(files, { level: 0 });
}

async function saveReportZip(destination, payload) {
  if (path.extname(destination).toLowerCase() !== ".zip") throw new Error("Choose a .zip file.");
  const existing = await fs.lstat(destination).catch((error) => {
    if (error.code !== "ENOENT") throw error;
  });
  if (existing && !existing.isFile()) throw new Error("Choose a regular file.");
  // Replace atomically so an existing file cannot retain broader permissions.
  const temp = path.join(path.dirname(destination), `.tunneldeck-${randomUUID()}.tmp`);
  const handle = await fs.open(temp, "wx", 0o600);
  try {
    try { await handle.writeFile(reportZip(payload)); } finally { await handle.close(); }
    await fs.rename(temp, destination);
  } catch (error) {
    await fs.rm(temp, { force: true }).catch(() => {});
    throw error;
  }
}

class ReportService {
  constructor({ userDataPath, version, nativeImage, endpoint, fetchImpl = fetch }) {
    this.proxyLog = path.join(userDataPath, "runtime", "log", "wireproxy.log");
    this.version = version;
    this.nativeImage = nativeImage;
    this.endpoint = reportEndpoint(endpoint);
    this.fetchImpl = fetchImpl;
    this.errors = [];
    this.snapshot = null;
    this.sending = false;
  }

  record(channel, error) {
    const reason = reasonFor(`${error?.code} ${error?.message}`) || "Action failed";
    this.errors.push(`${new Date().toISOString()} · ${channel} · ${reason}`);
    if (this.errors.length > 12) this.errors.shift();
  }

  async preview(tunnel, context) {
    const proxy = await proxyErrors(this.proxyLog);
    const mode = tunnel?.mode === "whole-device" ? "Whole device" : "App only";
    const status = !tunnel ? "Unknown" : tunnel.healthy ? "Live" : tunnel.running ? "Degraded" : "Idle";
    const platform = { darwin: "macOS", win32: "Windows" }[process.platform] || process.platform;
    const summary = `TunnelDeck ${this.version} · ${platform} ${process.arch} · ${mode} · ${status}`;
    const entries = [...this.errors, ...proxy];
    const log = entries.length ? [summary, ...entries].join("\n") : "";
    this.snapshot = { id: randomUUID(), summary, log };
    return { ...this.snapshot, prefill: reportPrefill(context), canSend: Boolean(this.endpoint) };
  }

  prepare(input, { forUpload = false } = {}) {
    if (!this.snapshot || input?.id !== this.snapshot.id) throw new Error("Reopen the report to refresh its preview.");
    const { message, images, includeLog } = input;
    if (!Array.isArray(images) || images.length > 3) throw new Error("Attach up to three screenshots.");
    if (typeof message !== "string" || message.length > 3000 || (!message.trim() && !images.length) ||
        /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(message)) {
      throw new Error("Add a screenshot or up to 3,000 characters of plain text.");
    }
    if (/(?:private[ _-]?key|preshared[ _-]?key|password|api[ _-]?key|(?:access[ _-]?|refresh[ _-]?)?token|authorization|cookie)\s*[:=]|\bBearer\s+\S+|[A-Za-z0-9+/]{43}=/i.test(message)) {
      throw new Error("Remove keys, passwords and tokens from your message first.");
    }
    return {
      report: message.trim(),
      log: includeLog === true ? this.snapshot.log : "",
      images: Array.from(images, (image) => encodeScreenshot(image, this.nativeImage, forUpload))
    };
  }

  async send(input) {
    if (!this.endpoint) throw new Error("Online reporting is unavailable. Save a ZIP to share instead.");
    if (this.sending) throw new Error("A report is already being sent.");
    const { report, log, images } = this.prepare(input, { forUpload: true });
    const payload = { report, log, images: images.map(({ bytes }) => bytes.toString("base64")) };
    this.sending = true;
    try {
      const options = { signal: AbortSignal.timeout(30000), redirect: "manual", credentials: "omit", cache: "no-store" };
      let response = await this.fetchImpl(this.endpoint, {
        ...options, method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload)
      });
      // Apps Script returns ContentService responses via a one-time GET.
      // Never forward the report body to a redirect.
      if ([302, 303].includes(response.status)) {
        await response.body?.cancel();
        const target = URL.parse(response.headers.get("location"));
        if (target?.origin !== "https://script.googleusercontent.com" || target.username || target.password) throw new Error();
        response = await this.fetchImpl(target.href, options);
      }
      if (!response.ok || !response.body) throw new Error();
      const chunks = [];
      let size = 0;
      for await (const chunk of response.body) {
        size += chunk.length;
        if (size > 2048) throw new Error();
        chunks.push(chunk);
      }
      const receipt = JSON.parse(Buffer.concat(chunks).toString());
      if (receipt.ok !== true || typeof receipt.id !== "string" || !/^[a-f0-9]{12}$/.test(receipt.id)) throw new Error();
      this.snapshot = null;
      return receipt.id;
    } catch {
      throw new Error("Delivery could not be confirmed. Your draft is here. Save a ZIP or try again.");
    } finally {
      this.sending = false;
    }
  }
}

module.exports = { ReportService, reportZip, saveReportZip, reportEndpoint };
