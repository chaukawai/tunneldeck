const assert = require("node:assert/strict");
const test = require("node:test");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const http = require("node:http");
const { createHash } = require("node:crypto");

const client = { client_id: "123-demo.apps.googleusercontent.com", client_secret: "dummy-not-real" };
const target = { folderId: "root", manifestId: "manifest", releasesId: "releases-id" };
const files = [target.releasesId, target.manifestId];
const scope = "https://www.googleapis.com/auth/drive.file";
const example = (fields = {}) => new URLSearchParams({
  code: "dummy-code", state: "expected", scope, picked_file_ids: "manifest,releases-id", ...fields
});
const row = (id, name) => '<tr data-id="' + id + '"><td><strong>' + name + '</strong></td></tr>';
const folder = {
  id: "releases-id", name: "releases", mimeType: "application/vnd.google-apps.folder",
  isAppAuthorized: true, capabilities: { canAddChildren: true }
};
const manifest = {
  id: "manifest", name: "latest.json", mimeType: "application/json", parents: ["root"],
  isAppAuthorized: true, capabilities: { canModifyContent: true }
};

test("Picker asks only for drive.file and requires an exact, state-bound pair in either order", async () => {
  const { pickerRequest, pickerResult } = await import("../../scripts/drive-oauth.mjs");
  const { url, verifier, state } = pickerRequest(client, files, "http://127.0.0.1:1234/");
  const q = url.searchParams;
  assert.equal(url.origin, "https://accounts.google.com");
  assert.equal(q.get("scope"), scope);
  assert.equal(q.get("file_ids"), files.join(","));
  for (const key of ["allow_multiple", "allow_folder_selection", "trigger_onepick"]) assert.equal(q.get(key), "true");
  assert.equal(q.get("include_granted_scopes"), "false");
  assert.equal(q.get("code_challenge_method"), "S256");
  assert.equal(q.get("code_challenge"), createHash("sha256").update(verifier).digest("base64url"));
  assert.ok(!url.href.includes(client.client_secret) && !url.href.includes(verifier));
  assert.equal(pickerResult(example({ state }), state, files), "dummy-code");
  for (const fields of [{ state: "wrong" }, { scope: scope + " openid" }, { error: "access_denied" },
    { picked_file_ids: "" }, { picked_file_ids: "manifest" }, { picked_file_ids: "manifest,wrong" },
    { picked_file_ids: "manifest,manifest" }, { picked_file_ids: "manifest,releases-id,extra" }, { code: "" }]) {
    assert.throws(() => pickerResult(example(fields), "expected", files));
  }
  const duplicate = example();
  duplicate.append("state", "expected");
  assert.throws(() => pickerResult(duplicate, "expected", files));
});

test("token exchange and refresh fail closed on missing, broad or combined scopes", async () => {
  const { exchange } = await import("../../scripts/drive-oauth.mjs");
  const grant = { grant_type: "refresh_token", refresh_token: "offline" };
  for (const actual of [undefined, scope.replace(".file", ""), scope + " openid"]) {
    await assert.rejects(exchange(client, grant, { fetchImpl: async () =>
      Response.json({ scope: actual, token_type: "Bearer", expires_in: 3600, access_token: "dummy" })
    }), /drive.file/);
  }
});

// Use a real ephemeral loopback listener and fake Google responses. No browser,
// network outside localhost, real rclone or user credentials are involved.
test("migrate, cancel, check and renew without ever falling back to the legacy Drive grant", {
  skip: process.platform === "win32", timeout: 20000
}, async t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "td-oauth-"));
  const oldHome = process.env.HOME, oldPath = process.env.PATH;
  t.after(() => {
    process.env.HOME = oldHome;
    process.env.PATH = oldPath;
    fs.rmSync(home, { recursive: true, force: true });
  });
  process.env.HOME = home;
  process.env.PATH = home;
  // Load auth only after changing HOME in this isolated test process.
  const dir = path.join(home, ".tunneldeck/drive");
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const { authDir, driveStatus, migrateDrive, importClient } = await import("../../scripts/drive-auth.mjs");
  assert.equal(authDir, dir);
  const { connectDrive } = await import("../../scripts/drive-publisher.mjs");
  const legacy = path.join(dir, "rclone.conf");
  const config = path.join(dir, "drive-file.json");
  const pending = path.join(dir, "desktop-client.json");
  fs.writeFileSync(legacy, `[tunneldeck]
type = drive
client_id = ${client.client_id}
client_secret = ${client.client_secret}
scope = drive
token = {"refresh_token":"legacy-secret"}
`, { mode: 0o600 });
  const events = [];
  let root = row("manifest", "latest.json") + row("releases-id", "releases");
  let response = "success";
  const fetchImpl = async (url, opts) => {
    if (url.startsWith("https://drive.google.com/")) {
      assert.equal(opts.credentials, "omit");
      assert.equal(opts.headers, undefined);
      return new Response(url.endsWith("root") ? root : row("hidden", "0.3.7"), { headers: { "Content-Type": "text/html" } });
    }
    assert.equal(opts.redirect, "error");
    if (url === "https://oauth2.googleapis.com/revoke") {
      assert.equal(opts.body.get("token"), "legacy-secret");
      events.push("revoked");
      return Response.json({});
    }
    if (url === "https://oauth2.googleapis.com/token") {
      events.push(opts.body.get("grant_type"));
      assert.equal(opts.body.get("client_secret"), client.client_secret);
      assert.ok(!opts.body.toString().includes("legacy-secret"));
      if (response === "denied") return Response.json({ error: "dummy-not-real" }, { status: 403 });
      return Response.json({ access_token: "temp-access", expires_in: 3600, scope, token_type: "Bearer", refresh_token: "offline" });
    }
    assert.equal(opts.headers.Authorization, "Bearer temp-access");
    if (opts.method === "PATCH") {
      assert.equal(new URL(url).pathname, "/upload/drive/v3/files/manifest");
      assert.equal(opts.body.toString(), "signed");
      events.push("patch");
    }
    return Response.json(url.includes("releases-id") ? folder : manifest);
  };
  const open = async url => {
    const q = url.searchParams;
    const call = state => new Promise((resolve, reject) => {
      const params = example({ state, picked_file_ids: q.get("file_ids") });
      http.get(q.get("redirect_uri") + "?" + params, { agent: false }, res => {
        res.resume();
        resolve(res.statusCode);
      }).on("error", reject);
    });
    assert.equal(await call("wrong"), 400);
    assert.equal(await call(q.get("state")), 200);
  };
  const connect = (options = {}) => connectDrive(target, { fetchImpl, open, ...options });
  assert.deepEqual(await driveStatus(), { saved: false, custom: true, legacy: true });
  await assert.rejects(connect(), /轉用/);
  assert.deepEqual(events, []);
  await assert.rejects(migrateDrive({ fetchImpl: async () => Response.json({}, { status: 500 }) }), /撤銷/);
  assert.ok(fs.existsSync(legacy));
  await migrateDrive({ fetchImpl });
  assert.ok(!fs.existsSync(legacy));
  assert.equal(fs.statSync(pending).mode & 0o777, 0o600);
  assert.ok(!fs.readFileSync(pending, "utf8").includes("legacy-secret"));
  const controller = new AbortController();
  await assert.rejects(connect({ signal: controller.signal, open: () => controller.abort() }), /取消/);
  assert.ok(!fs.existsSync(config));
  response = "denied";
  await assert.rejects(connect(), e => /重新授權/.test(e.message) && !e.message.includes("dummy-not-real"));
  assert.ok(!fs.existsSync(config));
  response = "success";
  await connect();
  assert.ok(!fs.existsSync(pending));
  assert.equal(fs.statSync(config).mode & 0o777, 0o600);
  const stored = fs.readFileSync(config, "utf8");
  assert.ok(!stored.includes("temp-access") && !stored.includes("legacy-secret"));
  assert.equal(JSON.parse(stored).scope, scope);
  const drive = await connect({ open: () => assert.fail("should renew without opening a browser") });
  assert.deepEqual(events, ["revoked", "authorization_code", "authorization_code", "refresh_token"]);
  await drive.checkRoot(target.manifestId);
  await assert.rejects(drive.checkVersion("0.3.7", undefined), /版本/);
  await drive.checkVersion("0.3.8", undefined);
  fs.writeFileSync(path.join(home, "rclone"), `#!/bin/sh
/usr/bin/grep -q '^scope = drive[.]file$' "$2" || exit 5
/usr/bin/grep -q '^root_folder_id = releases-id$' "$2" || exit 6
/usr/bin/grep -q temp-access "$2" || exit 7
/usr/bin/grep -Eq 'offline|legacy-secret|client_secret' "$2" && exit 8
case "$*" in *temp-access*|*offline*) exit 9;; esac
case "$3" in
  lsjson) test "$4" = "tunneldeck:" || exit 10; echo '[]';;
  copyto) test "$5" = "tunneldeck:0.3.8/TunnelDeck-0.3.8-universal.dmg" || exit 11;;
  *) exit 12;;
esac
`, { mode: 0o755 });
  assert.deepEqual(await drive.list("releases"), []);
  await drive.upload("source", "releases/0.3.8/TunnelDeck-0.3.8-universal.dmg");
  assert.deepEqual(fs.readdirSync(dir), ["drive-file.json"]);
  const file = path.join(home, "latest.json");
  fs.writeFileSync(file, "signed");
  await drive.update(file);
  assert.equal(events.at(-1), "patch");
  root += row("duplicate", "latest.json");
  await assert.rejects(connect(), /Multiple/);
  root = row("other", "latest.json") + row("releases-id", "releases");
  await assert.rejects(connect(), /latest.json/);
  root = row("manifest", "latest.json") + row("new-id", "releases");
  await assert.rejects(connect(), /ID/);
  const input = path.join(home, "client.json");
  fs.writeFileSync(input, JSON.stringify({ installed: client }));
  await importClient(input);
  assert.deepEqual(await driveStatus(), { custom: true, saved: false });
  assert.equal(fs.readFileSync(config, "utf8"), stored);
});

test("check both item IDs, parent when visible, file types, grants and edit capabilities", async () => {
  const { checkAccess } = await import("../../scripts/drive-publisher.mjs");
  const verify = (dir, file) => checkAccess(target, "access", async url =>
    Response.json(url.includes("releases-id") ? dir : file));
  await verify(folder, manifest);
  for (const change of [{ isAppAuthorized: false }, { trashed: true }, { capabilities: {} },
    { parents: ["elsewhere"] }, { id: "other" }, { mimeType: "application/vnd.google-apps.shortcut" }]) {
    await assert.rejects(verify({ ...folder, ...change }, manifest), /編輯權限/);
    await assert.rejects(verify(folder, { ...manifest, ...change }), /編輯權限/);
  }
});
