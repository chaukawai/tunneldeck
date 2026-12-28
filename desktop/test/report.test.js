const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const { unzipSync, strFromU8 } = require("fflate");
const { ReportService, reportEndpoint, reportZip, saveReportZip } = require("../main/services/report-service");

const endpoint = "https://script.google.com/macros/s/testReceiver123/exec";
// Synthetic one-pixel frame for the mock JPEG encoder and decoder.
const screenshot = Buffer.from("ffd8ffc0000b080001000101011100ffd9", "hex").toString("base64");

const png = Buffer.from("89504e470d0a1a0a0000000d", "hex");
const pixel = { format: "jpeg", width: 1, height: 1, pixels: new Uint8ClampedArray([1, 2, 3, 255]) };
const nativeImage = {
  createFromBitmap(bitmap, dimensions) {
    assert.deepEqual(dimensions, { width: 1, height: 1 });
    assert.deepEqual([...bitmap], [3, 2, 1, 255]);
    return { toJPEG: () => Buffer.from(screenshot, "base64"), toPNG: () => png };
  }
};

function fixture(t, options = {}) {
  const userDataPath = fs.mkdtempSync(path.join(os.tmpdir(), "tunneldeck-report-"));
  t.after(() => fs.rmSync(userDataPath, { recursive: true, force: true }));
  const service = new ReportService({ userDataPath, version: "0.3.5", nativeImage, ...options });
  fs.mkdirSync(path.dirname(service.proxyLog), { recursive: true });
  return service;
}

function draft(preview, overrides = {}) {
  return { id: preview.id, message: "連接失敗", includeLog: true, images: [pixel], ...overrides };
}

test("report drop targets copy files on drop and ignore URLs, cancelled drags and busy drafts", async () => {
  const { bindImageDrop } = await import("../renderer/report-images.mjs");
  const target = new EventTarget();
  const child = {};
  target.contains = (node) => node === child;
  const batches = [];
  let busy = false;
  let active = false;
  bindImageDrop(target, {
    busy: () => busy,
    hover: (value) => { active = value; },
    attach: (items) => batches.push(items)
  });
  function drag(type, dataTransfer, relatedTarget = null) {
    const event = new Event(type, { cancelable: true });
    target.dispatchEvent(Object.assign(event, { dataTransfer, relatedTarget }));
    if (type !== "dragleave") assert.ok(event.defaultPrevented);
  }
  // System drags don't expose files until drop, and revoke them afterwards.
  const data = { types: ["Files"], files: [] };
  drag("dragenter", data);
  assert.equal(active, true);
  drag("dragleave", data, child);
  assert.equal(active, true);
  drag("dragleave", data);
  assert.equal(active, false);
  const link = { types: ["text/uri-list"], files: [] };
  drag("dragover", link);
  assert.equal(link.dropEffect, "none");
  drag("drop", link);
  drag("dragover", data);
  assert.equal(data.dropEffect, "copy");
  data.files.push(new File([png], "one.png"), new File([png], "two.png"));
  drag("drop", data);
  assert.equal(active, false);
  busy = true;
  drag("dragover", data);
  assert.equal(data.dropEffect, "none");
  drag("drop", data);
  data.files.length = 0;
  assert.deepEqual(batches.map((items) => items.map((file) => file.name)), [["one.png", "two.png"]]);
});

test("report picker and header checks agree on supported raster formats", async () => {
  const { acceptedImages, screenshotFormat } = await import("../renderer/report-images.mjs");
  for (const [type, ext, signature, output] of [
    ["image/png", "png", png, "png"],
    ["image/jpeg", "jpg", Buffer.from(screenshot, "base64"), "jpeg"],
    ["image/webp", "webp", "RIFF1234WEBP", "png"],
    ["image/gif", "gif", "GIF87a123456", "png"],
    ["image/gif", "gif", "GIF89a123456", "png"],
    ["image/bmp", "bmp", "BM1234567890", "png"],
    ["image/avif", "avif", "1234ftypavif", "png"]
  ]) {
    assert.ok(acceptedImages.split(",").includes(type));
    assert.equal(await screenshotFormat(new File([signature], "image." + ext, { type })), output);
    assert.equal(await screenshotFormat(new File([signature], "IMAGE." + ext.toUpperCase())), output);
    await assert.rejects(screenshotFormat(new File(["fake content"], "image." + ext, { type })), /does not match/);
  }
  assert.equal(await screenshotFormat(new File([png], "pasted", { type: "image/x-png" })), "png");
  assert.equal(await screenshotFormat(new File([Buffer.from(screenshot, "base64")], "photo.jpg", { type: "image/jpg" })), "jpeg");
  await assert.rejects(screenshotFormat(new File([png], "image.jpg", { type: "image/jpeg" })), /does not match/);
  await assert.rejects(screenshotFormat(new File([png], "image.png", { type: "image/svg+xml" })), /Choose a PNG/);
  await assert.rejects(screenshotFormat(new File([png], "image.exe")), /Choose a PNG/);
  await assert.rejects(screenshotFormat(new File([png], "image.heic")), /HEIC/);
  await assert.rejects(screenshotFormat({ size: 12 * 1024 * 1024 + 1 }), /12 MB/);
});

test("mixed ZIP exports use the main process encoders and fixed PNG or JPEG names", async (t) => {
  const service = fixture(t);
  const preview = await service.preview({});
  const lossless = { ...pixel, format: "png", extension: "../../bad", name: "private.png", bytes: "raw data" };
  const payload = service.prepare(draft(preview, { message: "", images: [lossless, pixel, lossless] }));
  const zip = unzipSync(reportZip(payload));
  assert.deepEqual(Object.keys(zip), ["screenshot-1.png", "screenshot-2.jpg", "screenshot-3.png"]);
  assert.deepEqual(Buffer.from(zip["screenshot-1.png"]), png);
  assert.equal(Buffer.from(zip["screenshot-2.jpg"]).toString("base64"), screenshot);
  assert.deepEqual(Buffer.from(zip["screenshot-3.png"]), png);
  assert.throws(() => reportZip({ images: [{ extension: "../../run.exe", bytes: png }] }), /format/);
  for (const format of ["gif", "svg", "../../run.exe", null, undefined]) {
    assert.throws(() => service.prepare(draft(preview, { images: [{ ...pixel, format }] })), /unreadable/);
  }
});

test("offline ZIP accepts detailed screenshots without relaxing upload size limits", async (t) => {
  const large = Buffer.alloc(1_500_001);
  const service = fixture(t, { endpoint, fetchImpl: () => assert.fail("oversized upload"),
    nativeImage: { createFromBitmap: () => ({ toPNG: () => large, toJPEG: () => large }) } });
  const input = draft(await service.preview({}), { images: [{ ...pixel, format: "png" }] });
  assert.equal(service.prepare(input).images[0].bytes.length, large.length);
  await assert.rejects(service.send(input), /Crop/);
});

test("ZIP contains the exact diagnostic preview, Unicode report and numbered screenshots only", async (t) => {
  const service = fixture(t);
  fs.writeFileSync(service.proxyLog, [
    "INFO browsing secret.example",
    "2026/01/01 01:02:03 ERROR connection refused 192.0.2.100 user@example.org",
    "WARN PrivateKey = secret",
    "ERROR token=myToken /Users/test/secret.conf"
  ].join("\n"));
  service.record("tunnel:start", new Error("EADDRINUSE secret 10.0.0.1"));
  const preview = await service.preview({ mode: "whole-device", running: true, profileId: "private" });
  assert.equal(preview.canSend, false);
  assert.match(preview.summary, /Whole device · Degraded/);
  assert.match(preview.log, /tunnel:start · Proxy port already in use/);
  assert.match(preview.log, /2026\/01\/01 01:02:03 · wireproxy · Connection refused/);
  assert.doesNotMatch(JSON.stringify(preview), /private|secret|token|myToken|192\.0|10\.0|example|Users/i);
  service.record("app:launch", new Error("permission denied"));
  fs.appendFileSync(service.proxyLog, "\nERROR timeout");
  const input = draft(preview, { log: "untrusted", path: "/etc/passwd" });
  const zip = unzipSync(reportZip(service.prepare(input)));
  assert.deepEqual(Object.keys(zip), ["report.txt", "error-log.txt", "screenshot-1.jpg"]);
  assert.equal(strFromU8(zip["error-log.txt"]), preview.log);
  assert.equal(strFromU8(zip["report.txt"]), "連接失敗");
  assert.equal(Buffer.from(zip["screenshot-1.jpg"]).toString("base64"), screenshot);
  const minimal = unzipSync(reportZip(service.prepare({ ...input, includeLog: false, images: [] })));
  assert.deepEqual(Object.keys(minimal), ["report.txt"]);
  await assert.rejects(service.send(input), /unavailable/);
});

test("Report now uses the selected failure, omits private text and leaves manual reports blank", async (t) => {
  const service = fixture(t);
  service.record("app:launch", new Error("permission denied"));
  const selected = await service.preview({}, {
    title: "Action failed", message: "EADDRINUSE /Users/private/secret.conf token=secret 192.0.2.1"
  });
  assert.equal(selected.prefill, "Action failed — Proxy port already in use.");
  const report = service.prepare(draft(selected, { message: selected.prefill, includeLog: false }));
  assert.doesNotMatch(JSON.stringify(report), /secret|192\.0|denied|Users/);
  assert.equal(report.log, "");
  const edited = service.prepare(draft(selected, { message: "Edited text" }));
  assert.match(edited.report, /Edited text/);
  assert.equal((await service.preview({})).prefill, "");
  assert.equal((await service.preview({}, { title: "private", message: "secret" })).prefill, "Action failed.");
  assert.equal((await service.preview({}, { title: "Update failed", message: "checksum mismatch" })).prefill,
    "Update failed — Verification failed.");
});

test("Launch reports distinguish restart failures without including desktop paths", async (t) => {
  const service = fixture(t);
  for (const [message, reason] of [
    ["Windows could not check the desktop process.", "Desktop process check failed"],
    ["PrivateApp did not close.", "Desktop app still running"],
    ["Windows blocked launch.", "Windows blocked app launch"]
  ]) {
    const error = new Error(`${message} /private/secret.exe`);
    service.record("app:launch", error);
    const preview = await service.preview({}, { title: "Action failed", message: error.message });
    assert.equal(preview.prefill, `Action failed — ${reason}.`);
    assert.ok(preview.log.includes(`app:launch · ${reason}`));
    assert.doesNotMatch(preview.log, /private|secret/i);
  }
});

test("diagnostics are bounded and work without a proxy log", async (t) => {
  const service = fixture(t);
  const preview = await service.preview(null);
  assert.equal(preview.log, "");
  fs.writeFileSync(service.proxyLog, "ERROR handshake\n" + "INFO".repeat(10000) + "\nERROR timeout\n".repeat(40));
  for (let i = 0; i < 20; i++) service.record("update:check", new Error("Permission denied"));
  const next = await service.preview({});
  assert.equal(next.log.split("\n").length, 25);
  assert.doesNotMatch(next.log, /handshake/i);
  assert.throws(() => service.prepare(draft(preview)), /Reopen/);
});

test("report validation rejects empty text, obvious credentials and oversized or invalid images", async (t) => {
  const service = fixture(t);
  const preview = await service.preview({});
  for (const message of ["   ", "x".repeat(3001), "PrivateKey = abc", "Bearer secret", "password=abc", "a".repeat(43) + "=", "API_KEY: test", "token=test", "code\0hidden", "a\u202eb"]) {
    assert.throws(() => service.prepare(draft(preview, { message, images: [] })));
  }
  for (const images of [null, [123], Array(4).fill(pixel), [screenshot], [{ ...pixel, width: 1921 }], [{ ...pixel, height: -1 }], [{ ...pixel, pixels: new Uint8ClampedArray(3) }], ["not an image"], ["a".repeat(2000001)]]) {
    assert.throws(() => service.prepare(draft(preview, { images })));
  }
});

test("image-only and text-only exports exclude device data and errors unless explicitly selected", async (t) => {
  const service = fixture(t, { fetchImpl: () => assert.fail("offline report attempted a fetch") });
  service.record("app:launch", new Error("timeout"));
  const { id } = await service.preview({ mode: "whole-device" });
  const text = service.prepare({ id, message: "text", images: [], includeLog: "true" });
  assert.deepEqual(text, { report: "text", log: "", images: [] });
  const imageOnly = service.prepare({ id, message: " ", images: [pixel] });
  assert.deepEqual(Object.keys(unzipSync(reportZip(imageOnly))), ["screenshot-1.jpg"]);
  await assert.rejects(service.send({ id, message: "text", images: [] }), /unavailable/);
});

test("export restricts file type, replaces permissions and ignores linked logs", async (t) => {
  const service = fixture(t);
  const root = path.dirname(service.proxyLog);
  const payload = { report: "描述", log: "", images: [] };
  const file = path.join(root, "report.zip");
  fs.writeFileSync(file, "old", { mode: 0o644 });
  await saveReportZip(file, payload);
  assert.equal(strFromU8(unzipSync(fs.readFileSync(file))["report.txt"]), "描述");
  await assert.rejects(saveReportZip(path.join(root, "report.exe"), payload), /zip/);
  if (process.platform !== "win32") {
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    const target = path.join(root, "private");
    fs.writeFileSync(target, "ERROR timeout");
    fs.symlinkSync(target, service.proxyLog);
    assert.equal((await service.preview({})).log, "");
    const link = path.join(root, "linked.zip");
    fs.symlinkSync(target, link);
    await assert.rejects(saveReportZip(link, payload), /regular file/);
    assert.equal(fs.readFileSync(target, "utf8"), "ERROR timeout");
  }
});

test("only deployed receiver URLs are accepted and redirects never receive attachments", async (t) => {
  for (const url of [endpoint + "?key=secret", endpoint.replace("https", "http"), endpoint.replace("google.com", "example.org"), endpoint.replace("/exec", "/dev")]) {
    assert.throws(() => reportEndpoint(url), /exec URL/);
  }
  const calls = [];
  const service = fixture(t, { endpoint, fetchImpl: async (url, options) => {
    calls.push({ url, options });
    if (calls.length === 1) return Response.redirect("https://script.googleusercontent.com/macros/echo?token=test", 302);
    return Response.json({ ok: true, id: "012345abcdef" });
  } });
  service.record("app:launch", new Error("Launch failed"));
  const preview = await service.preview({});
  assert.equal(preview.canSend, true);
  const input = draft(preview, { includeLog: false, endpoint: "https://example.org" });
  assert.equal(await service.send(input), "012345abcdef");
  assert.equal(calls[0].url, endpoint);
  assert.equal(calls[0].options.method, "POST");
  assert.equal(calls[0].options.redirect, "manual");
  assert.equal(JSON.parse(calls[0].options.body).log, "");
  assert.equal(calls[1].options.body, undefined);
  assert.equal(calls[1].options.method, undefined);
  await assert.rejects(service.send(input), /Reopen/);
});

test("failures, unexpected redirects and fake receipts retain the draft without disclosing details", async (t) => {
  for (const response of [Response.redirect("https://example.com"), Response.redirect("https://script.googleusercontent.com", 307),
    Response.json({ ok: false }), new Response("sensitive error"), new Response("a".repeat(2049))]) {
    let count = 0;
    const service = fixture(t, { endpoint, fetchImpl: async () => { count++; return response; } });
    const input = draft(await service.preview({}));
    await assert.rejects(service.send(input), /could not be confirmed/);
    assert.equal(count, 1);
    assert.ok(service.prepare(input).report);
  }
});

function receiverFixture() {
  const properties = {};
  const notifications = [], warnings = [], files = [], conversions = [], trash = [];
  let locked = false;
  const inbox = { id: "private", mimeType: "application/vnd.google-apps.folder", shared: false, trashed: false, ownedByMe: true };
  function newBlob(data, type, name) {
    return {
      getAs(next) { conversions.push(next); return newBlob(data, next, name); },
      setName(next) { return newBlob(data, type, next); },
      getName: () => name, getContentType: () => type, getBytes: () => data
    };
  }
  const mock = {
    Session: { getEffectiveUser: () => ({ getEmail: () => "owner@example.test" }) },
    MailApp: { sendEmail: (...args) => notifications.push(args) },
    console: { log: () => {}, warn: message => warnings.push(message) },
    ContentService: { createTextOutput: json => ({ setMimeType: () => JSON.parse(json) }), MimeType: { JSON: "json" } },
    PropertiesService: { getScriptProperties: () => ({
      getProperty: key => properties[key], setProperty: (key, value) => { properties[key] = value; },
      setProperties: values => Object.assign(properties, values)
    }) },
    LockService: { getScriptLock: () => ({
      tryLock: () => { if (locked) return false; locked = true; return true; },
      releaseLock: () => { locked = false; }
    }) },
    Drive: { Files: {
      get: id => { assert.equal(id, inbox.id); return inbox; },
      create(meta, blob) {
        if (!meta.parents) { assert.equal(meta.name, "TunnelDeck reports"); return inbox; }
        if (!blob) { assert.equal(meta.parents[0], inbox.id); return { id: "receipt" }; }
        assert.equal(meta.parents[0], "receipt");
        files.push([meta.name, meta.mimeType, blob.getBytes()]);
      },
      update: (meta, id) => trash.push([meta.trashed, id])
    } },
    Utilities: { getUuid: () => "abcdef00-0000-test", base64Decode: data => Buffer.from(data, "base64"), newBlob }
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../../reports/Receiver.gs"), "utf8"), mock);
  const submit = (data, type = "application/json") => {
    const contents = JSON.stringify(data);
    return mock.doPost({ postData: { contents, type }, contentLength: Buffer.byteLength(contents) });
  };
  return { mock, properties, notifications, warnings, files, conversions, inbox, trash, submit };
}

test("Send report stores text and re-encoded images privately, with diagnostics only on request", async t => {
  const { mock, properties, notifications, files, conversions, submit } = receiverFixture();
  assert.equal(mock.doGet().ready, false);
  mock.setup();
  assert.equal(properties.notificationEmail, "owner@example.test");
  assert.deepEqual(mock.doGet(), { service: "TunnelDeck reports", ready: true });
  const service = fixture(t, { endpoint, fetchImpl: async (url, { body, method }) => {
    assert.equal(url, endpoint);
    assert.equal(method, "POST");
    return Response.json(submit(JSON.parse(body)));
  } });
  service.record("tunnel:start", new Error("timeout"));
  const preview = await service.preview({});
  assert.equal(preview.canSend, true);
  assert.equal(files.length, 0);
  assert.equal(await service.send(draft(preview, { images: [{ ...pixel, format: "png" }] })), "abcdef000000");
  assert.deepEqual(conversions, ["image/png", "image/jpeg"]);
  assert.deepEqual(files.map(([name, type]) => [name, type]), [
    ["screenshot-1.jpg", "image/jpeg"], ["report.txt", "text/plain"], ["error-log.txt", "text/plain"]
  ]);
  assert.equal(files[1][2], "連接失敗");
  assert.equal(files[2][2], preview.log);
  assert.deepEqual(notifications, [[
    "owner@example.test", "TunnelDeck 新回報 abcdef000000",
    "回報編號 abcdef000000\n\n喺 Google Drive 查看回報\nhttps://drive.google.com/drive/folders/receipt"
  ]]);
  const text = await service.preview({});
  await service.send({ id: text.id, message: "Hello", images: [] });
  assert.deepEqual(files.slice(3), [["report.txt", "text/plain", "Hello"]]);
  const image = await service.preview({});
  await service.send({ id: image.id, message: "", images: [pixel] });
  assert.deepEqual(files.slice(4).map(([name]) => name), ["screenshot-1.jpg"]);
});

test("receiver refuses unexpected fields, malformed uploads, unsafe folders and excess submissions", () => {
  const { mock, properties, inbox, files, notifications, submit } = receiverFixture();
  const payload = { report: "hello", log: "", images: [] };
  assert.equal(submit(payload).ok, false);
  mock.setup();
  assert.equal(submit(payload, "text/plain").ok, false);
  for (const invalid of [
    { notificationEmail: "other@example.test" }, { report: "a".repeat(3001) }, { log: "a".repeat(8193) },
    { images: ["invalid"] }, { images: [screenshot.repeat(2)] }, { images: Array(4).fill(screenshot) },
    { images: [Buffer.from("ffd8ffc0000b087fff000101011100ffd9", "hex").toString("base64")] }
  ]) assert.equal(submit({ ...payload, ...invalid }).ok, false);
  for (const key of ["shared", "trashed", "ownedByMe"]) {
    inbox[key] = !inbox[key];
    assert.equal(mock.doGet().ready, false);
    assert.equal(submit(payload).ok, false);
    inbox[key] = !inbox[key];
  }
  properties.count = "30";
  assert.equal(submit(payload).ok, false);
  assert.equal(files.length, 0);
  assert.equal(notifications.length, 0);
});

test("Drive failures trash partial reports, mail failures preserve saved reports", () => {
  const { mock, warnings, files, notifications, trash, submit } = receiverFixture();
  const payload = { report: "hello", log: "", images: [] };
  mock.setup();
  mock.MailApp.sendEmail = () => { throw new Error("mail quota exceeded"); };
  assert.equal(submit(payload).id, "abcdef000000");
  assert.equal(warnings.length, 1);
  assert.equal(files.length, 1);
  assert.equal(trash.length, 0);
  const create = mock.Drive.Files.create;
  mock.Drive.Files.create = (meta, blob) => {
    if (blob) throw new Error("storage");
    return create(meta);
  };
  assert.equal(submit(payload).ok, false);
  assert.deepEqual(trash, [[true, "receipt"]]);
  assert.equal(notifications.length, 0);
  assert.equal(warnings.length, 1);
});
