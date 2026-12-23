// Standalone Apps Script with its own project and drive.file grant. Run setup in the editor.
const FOLDER = "application/vnd.google-apps.folder";
const LIMIT = 30;

function setup() {
  const properties = PropertiesService.getScriptProperties();
  const owner = Session.getEffectiveUser().getEmail();
  if (!owner) throw new Error("Run setup as the account receiving notifications.");
  if (!properties.getProperty("inbox")) {
    const inbox = Drive.Files.create({ name: "TunnelDeck reports", mimeType: FOLDER });
    properties.setProperty("inbox", inbox.id);
  }
  const inbox = privateInbox(properties);
  properties.setProperty("notificationEmail", owner);
  console.log("https://drive.google.com/drive/folders/" + inbox.id);
}

function privateInbox(properties) {
  const id = properties.getProperty("inbox");
  if (!id) throw new Error("Run setup first.");
  const inbox = Drive.Files.get(id, { fields: "id,mimeType,trashed,ownedByMe,shared" });
  if (inbox.id !== id || inbox.mimeType !== FOLDER || !inbox.ownedByMe || inbox.shared !== false || inbox.trashed !== false) {
    throw new Error("Use a private folder owned by this account.");
  }
  return inbox;
}

function reply(data) {
  return ContentService.createTextOutput(JSON.stringify(data)).setMimeType(ContentService.MimeType.JSON);
}

// Anonymous preflight discloses no Drive IDs, recipient addresses or report data.
function doGet() {
  let ready = false;
  try {
    const properties = PropertiesService.getScriptProperties();
    ready = !!properties.getProperty("notificationEmail") && !!privateInbox(properties);
  } catch (_) {}
  return reply({ service: "TunnelDeck reports", ready });
}

function reserveSlot(properties, day) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(3000)) return false;
  try {
    const count = properties.getProperty("day") === day ? Number(properties.getProperty("count")) : 0;
    if (!Number.isInteger(count) || count < 0 || count >= LIMIT) return false;
    properties.setProperties({ day, count: String(count + 1) });
    return true;
  } finally {
    lock.releaseLock();
  }
}

function validText(value, limit) {
  return typeof value === "string" && value.length <= limit &&
    !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(value);
}

// Bound the frame before conversion. The image decoder must still accept the JPEG.
function checkFrame(bytes) {
  const word = i => ((bytes[i] & 255) << 8) | (bytes[i + 1] & 255);
  if (bytes.length < 16 || word(0) !== 0xffd8 || word(bytes.length - 2) !== 0xffd9) return false;
  let offset = 2;
  while (offset + 4 <= bytes.length) {
    const marker = word(offset);
    const size = word(offset + 2);
    if (size < 2 || offset + 2 + size > bytes.length) return false;
    if (marker === 0xffc0 || marker === 0xffc2) {
      const h = word(offset + 5), w = word(offset + 7);
      return size >= 11 && w > 0 && h > 0 && w <= 1920 && h <= 1920;
    }
    if (marker !== 0xffdb && marker !== 0xffc4 && marker !== 0xfffe &&
        (marker < 0xffe0 || marker > 0xffef)) return false;
    offset += 2 + size;
  }
  return false;
}

function screenshot(value, index) {
  const bytes = Utilities.base64Decode(value);
  if (bytes.length > 1500000 || !checkFrame(bytes)) throw new Error("Invalid screenshot");
  // Never save sender-supplied bytes. Force decoding through a different raster format.
  const clean = Utilities.newBlob(bytes, "image/jpeg", "input.jpg").getAs("image/png").getAs("image/jpeg");
  const result = clean.getBytes();
  if (result.length > 2500000 || !checkFrame(result)) throw new Error("Invalid conversion");
  return clean.setName("screenshot-" + (index + 1) + ".jpg");
}

function doPost(event) {
  let folder;
  try {
    const post = event.postData;
    if (!/^application\/json(?:\s*;|$)/i.test(post.type) || event.contentLength > 6100000 ||
        typeof post.contents !== "string" || post.contents.length > 6100000) return reply({ ok: false });
    const input = JSON.parse(post.contents);
    const { report, log, images } = input;
    if (Object.keys(input).length !== 3 || !validText(report, 3000) || !validText(log, 8192) ||
        !Array.isArray(images) || images.length > 3 || (!report.trim() && !images.length) ||
        images.some(value => typeof value !== "string" || value.length > 2000000 || value.length % 4 ||
          !value.startsWith("/9j/") || /[^A-Za-z0-9+/=]|=[^=]|===/.test(value))) return reply({ ok: false });

    const properties = PropertiesService.getScriptProperties();
    const recipient = properties.getProperty("notificationEmail");
    const day = new Date().toISOString().slice(0, 10);
    if (!recipient || !reserveSlot(properties, day)) return reply({ ok: false });
    const attachments = images.map(screenshot);
    if (report.trim()) attachments.push(Utilities.newBlob(report, "text/plain", "report.txt"));
    if (log) attachments.push(Utilities.newBlob(log, "text/plain", "error-log.txt"));
    const inbox = privateInbox(properties);
    const id = Utilities.getUuid().replace(/-/g, "").slice(0, 12).toLowerCase();
    folder = Drive.Files.create({ name: day + " " + id, mimeType: FOLDER, parents: [inbox.id] });
    for (const blob of attachments) {
      Drive.Files.create({ name: blob.getName(), mimeType: blob.getContentType(), parents: [folder.id] }, blob);
    }
    try {
      MailApp.sendEmail(recipient, "TunnelDeck 新回報 " + id,
        "回報編號 " + id + "\n\n喺 Google Drive 查看回報\nhttps://drive.google.com/drive/folders/" + folder.id);
    } catch (_) {
      console.warn("Notification failed for " + id + ". Check mail permissions and quota.");
    }
    return reply({ ok: true, id });
  } catch (_) {
    if (folder) {
      try { Drive.Files.update({ trashed: true }, folder.id); }
      catch (_) { console.warn("Check the inbox for an incomplete submission."); }
    }
    return reply({ ok: false });
  }
}
