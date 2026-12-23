const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { recoverLegacyProxy } = require("../main/services/legacy-proxy-recovery");
const { registeredApps } = require("../main/services/app-launcher");

test("registered apps no longer advertise temporary updater routing", () => {
  for (const platform of ["darwin", "win32"]) {
    const apps = registeredApps({ platform });
    assert.ok(apps.length > 0);
    assert.ok(apps.every(app => !("builtInUpdater" in app)));
  }
});

const macTest = process.platform === "win32" ? test.skip : test;
function fixture(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "td-recovery-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const file = path.join(home, "runtime", "updater-proxy.json");
  fs.mkdirSync(path.dirname(file));
  const write = snapshots => fs.writeFileSync(file, JSON.stringify({ version: 1, snapshots }), { mode: 0o600 });
  return { file, write, run: (confirm, options) => recoverLegacyProxy(home, confirm, { platform: "darwin", ...options }) };
}
const wifi = { name: "Wi-Fi", enabled: false, url: null };

macTest("no prompt or network operation for a fresh install, Windows or a replaced setting", async t => {
  const { file, write, run } = fixture(t);
  const unexpected = () => assert.fail("unexpected proxy operation");
  await run(unexpected, { matches: unexpected, apply: unexpected });
  write([wifi]);
  await run(unexpected, { platform: "win32", matches: unexpected, apply: unexpected });
  assert.ok(fs.existsSync(file));
  await run(unexpected, { matches: async () => false, apply: unexpected });
  assert.ok(!fs.existsSync(file));
});

macTest("recovery requires approval, retries on failure and rechecks ownership before each restore", async t => {
  const { file, write, run } = fixture(t);
  const restored = [];
  const ethernet = { name: "Ethernet", enabled: true, url: "https://example.org/old.pac" };
  write([wifi, ethernet]);
  let changed = false;
  const options = { matches: name => !changed || name !== wifi.name, apply: item => restored.push(item) };
  await run(() => false, options);
  assert.deepEqual(restored, []);
  assert.ok(fs.existsSync(file));
  await assert.rejects(run(() => true, { ...options, apply: () => { throw new Error("cancelled"); } }), /cancelled/);
  assert.ok(fs.existsSync(file));
  await run(() => { changed = true; return true; }, options);
  assert.deepEqual(restored, [ethernet]);
  assert.ok(!fs.existsSync(file));
});

macTest("invalid or symlinked snapshots are never passed to the network tools", async t => {
  const { file, write, run } = fixture(t);
  const unexpected = () => assert.fail("unexpected network operation");
  const attempt = () => run(unexpected, { matches: unexpected, apply: unexpected });
  write([{ ...wifi, name: "-bad" }]);
  await assert.rejects(attempt(), /Invalid/);
  fs.renameSync(file, file + ".bak");
  fs.symlinkSync(file + ".bak", file);
  await assert.rejects(attempt(), /Invalid/);
});
