const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { createHash, createPublicKey, verify } = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { version } = require("../../package.json");

const script = path.resolve(__dirname, "../../scripts/drive-release.mjs");
const mac = `TunnelDeck-${version}-universal.dmg`;
const windows = `TunnelDeck Setup ${version}.exe`;
const macUrl = "https://drive.google.com/file/d/mac-123/view?resourcekey=0-Foo";
const windowsUrl = "https://drive.google.com/open?id=win_123";

function run(...args) {
  const result = spawnSync(process.execPath, [script, ...args], { encoding: "utf8" });
  if (result.error) throw result.error;
  return result;
}

function success(...args) {
  const result = run(...args);
  assert.equal(result.status, 0, result.stderr);
}

function failure(pattern, ...args) {
  const result = run(...args);
  assert.equal(result.status, 1);
  assert.match(result.stderr, pattern);
}

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "drive-release-"));
  t.after(() => fs.rmSync(dir, { force: true, recursive: true }));
  const keys = path.join(dir, "keys");
  const output = path.join(dir, "Google Drive release");
  const installers = path.join(dir, "installers");
  fs.mkdirSync(installers);
  fs.writeFileSync(path.join(installers, mac), "disk image");
  fs.writeFileSync(path.join(installers, windows), "executable");
  fs.writeFileSync(path.join(installers, "sample.conf"), "Never publish");
  return {
    dir, output, installers, keys,
    latest: path.join(output, "latest.json"),
    staged: path.join(output, "releases", version),
    init: ["init", "--key-dir", keys],
    stage: ["stage", "--installers", installers, "--output", output],
    manifest: ["manifest", "--output", output, "--key-dir", keys],
    urls: ["--mac-url", macUrl, "--windows-url", windowsUrl]
  };
}

test("Drive release keys are private and cannot be overwritten", (t) => {
  const f = fixture(t);
  success(...f.init);
  const privateKey = path.join(f.keys, "private.pem");
  const publicKey = fs.readFileSync(path.join(f.keys, "public.pem"));
  assert.equal(createPublicKey(publicKey).asymmetricKeyType, "ed25519");
  if (process.platform !== "win32") {
    assert.equal(fs.statSync(f.keys).mode & 0o777, 0o700);
    assert.equal(fs.statSync(privateKey).mode & 0o777, 0o600);
  }
  failure(/not be replaced/, ...f.init);
  assert.equal(createPublicKey(fs.readFileSync(privateKey)).equals(createPublicKey(publicKey)), true);
});

test("Drive release stages only installers and signs their exact sizes, SHA-256, notes and links", (t) => {
  const f = fixture(t);
  success(...f.init);
  success(...f.stage);
  assert.deepEqual(fs.readdirSync(f.staged).sort(), [mac, windows].sort());
  assert.equal(fs.existsSync(f.latest), false);
  failure(/already exists/, ...f.stage);
  success(...f.manifest, ...f.urls, "--notes", "測試更新");
  const { signature, ...data } = JSON.parse(fs.readFileSync(f.latest));
  const expected = (name, url) => {
    const content = fs.readFileSync(path.join(f.installers, name));
    assert.deepEqual(fs.readFileSync(path.join(f.staged, name)), content);
    const sha256 = createHash("sha256").update(content).digest("hex");
    return { file: `releases/${version}/${name}`, size: content.length, sha256, url };
  };
  assert.deepEqual(data, {
    version, releaseNotes: "測試更新",
    mac: expected(mac, macUrl),
    windows: expected(windows, windowsUrl)
  });
  const key = fs.readFileSync(path.join(f.keys, "public.pem"));
  const isValid = () => verify(null, Buffer.from(JSON.stringify(data)), key, Buffer.from(signature, "base64"));
  assert.ok(isValid());
  data.windows.url = macUrl;
  assert.ok(!isValid());
});

test("Drive release rejects bad links and mismatched keys without replacing the last manifest", (t) => {
  const f = fixture(t);
  success(...f.init);
  success(...f.stage);
  success(...f.manifest, ...f.urls);
  const previous = fs.readFileSync(f.latest);
  failure(/--windows-url/, ...f.manifest, "--mac-url", macUrl);
  failure(/Google Drive/, ...f.manifest, "--mac-url", "https://example.com/download", "--windows-url", windowsUrl);
  failure(/different Google Drive/, ...f.manifest, "--mac-url", macUrl, "--windows-url", "https://drive.google.com/open?id=mac-123");
  const other = path.join(f.dir, "different-keys");
  success("init", "--key-dir", other);
  fs.copyFileSync(path.join(other, "public.pem"), path.join(f.keys, "public.pem"));
  failure(/does not match/, ...f.manifest, ...f.urls, "--notes", "Edited release");
  assert.deepEqual(fs.readFileSync(f.latest), previous);
});

test("Drive release validates versions and refuses partial or linked installer pairs", (t) => {
  const f = fixture(t);
  failure(/X.Y.Z/, ...f.stage, "--version", "../1.2.3");
  fs.unlinkSync(path.join(f.installers, windows));
  failure(/ENOENT/, ...f.stage);
  assert.deepEqual(fs.readdirSync(path.join(f.output, "releases")), []);
  fs.linkSync(path.join(f.installers, "sample.conf"), path.join(f.installers, windows));
  failure(/without links/, ...f.stage);
  assert.equal(fs.existsSync(f.staged), false);
  if (process.platform !== "win32") {
    fs.symlinkSync(f.installers, f.staged);
    failure(/already exists/, ...f.stage);
    assert.equal(fs.existsSync(f.latest), false);
  }
});

test("Starter manifest signs the current version without inventing file links or overwriting releases", async (t) => {
  const f = fixture(t);
  success(...f.init);
  const args = ["starter", "--output", f.output, "--key-dir", f.keys];
  success(...args);
  const { signature, ...payload } = JSON.parse(fs.readFileSync(f.latest, "utf8"));
  assert.deepEqual(payload, { version, releaseNotes: "Initial release" });
  assert.ok(verify(null, Buffer.from(JSON.stringify(payload)), fs.readFileSync(path.join(f.keys, "public.pem")), Buffer.from(signature, "base64")));
  failure(/EEXIST/, ...args);
  success(...f.stage);
  success(...f.manifest, ...f.urls);
  assert.equal(JSON.parse(fs.readFileSync(f.latest, "utf8")).mac.url, macUrl);
});

test("Auto manifest derives the package version and checks both public installers before replacing latest.json", (t) => {
  const f = fixture(t);
  success(...f.init);
  success(...f.stage);
  success(...f.manifest, ...f.urls);
  const original = fs.readFileSync(f.latest);
  const mock = path.join(f.dir, "mock-drive.cjs");
  fs.writeFileSync(mock, `
    const row = (id, name) => '<tr data-id="' + id + '"><td><strong>' + name + '</strong></td></tr>';
    const html = text => new Response(text, {headers: {'Content-Type':'text/html'}});
    globalThis.fetch = async (input, options) => {
      const url = new URL(input);
      if (url.pathname === '/drive/folders/parent') return html(row('build', '${version}'));
      if (url.pathname === '/drive/folders/build') return html(row('exact-mac', '${mac}')+row('exact-win', '${windows}'));
      if (url.searchParams.get('id') === 'exact-mac') return new Response("disk image");
      if (url.searchParams.get('id') === 'exact-win') return new Response(process.env.TEST_WINDOWS_BYTES);
      throw new Error('unexpected read');
    };
  `);
  const generate = (bytes) => spawnSync(process.execPath, ["--require", mock, script, ...f.manifest], {
    env: { ...process.env, TUNNELDECK_RELEASE_FOLDER_URL: "https://drive.google.com/drive/folders/parent", TEST_WINDOWS_BYTES: bytes },
    encoding: "utf8"
  });
  const mismatch = generate("wrong file");
  assert.equal(mismatch.status, 1);
  assert.match(mismatch.stderr, /SHA-256/);
  assert.deepEqual(fs.readFileSync(f.latest), original);
  const successResult = generate("executable");
  assert.equal(successResult.status, 0, successResult.stderr);
  const { signature, ...data } = JSON.parse(fs.readFileSync(f.latest));
  assert.equal(data.version, version);
  assert.equal(data.mac.url, "https://drive.google.com/file/d/exact-mac/view?usp=sharing");
  assert.equal(data.windows.url, "https://drive.google.com/file/d/exact-win/view?usp=sharing");
  assert.ok(verify(null, Buffer.from(JSON.stringify(data)), fs.readFileSync(path.join(f.keys, "public.pem")), Buffer.from(signature, "base64")));
});
