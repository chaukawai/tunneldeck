const assert = require("node:assert/strict");
const { createHash, generateKeyPairSync, sign } = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { UpdateService } = require("../main/services/update-service");
const { completeUpdate, checkUpdateSafety } = require("../main/services/self-update");

const link = (id) => `https://drive.google.com/file/d/${id}/view`;
const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const bytes = Buffer.from("verified update");
const digest = createHash("sha256").update(bytes).digest("hex");

function signed(data) {
  const signature = sign(null, Buffer.from(JSON.stringify(data)), privateKey).toString("base64");
  return { ...data, signature };
}

function entry(name, id) {
  return { file: `releases/0.3.3/${name}`, size: bytes.length, sha256: digest, url: link(id) };
}

function fixture(t, platform = "darwin") {
  const userDataPath = fs.mkdtempSync(path.join(os.tmpdir(), "tunneldeck-updates-"));
  t.after(() => fs.rmSync(userDataPath, { recursive: true, force: true }));
  const data = {
    version: "0.3.3", releaseNotes: "A new build.",
    mac: entry("TunnelDeck-0.3.3-universal.dmg", "mac"),
    windows: entry("TunnelDeck Setup 0.3.3.exe", "windows")
  };
  const calls = [];
  const feed = {
    default: () => Response.json(signed(data)),
    custom: () => Response.json(signed({ version: "0.3.2", releaseNotes: "Initial release" })),
    mac: () => new Response(bytes),
    windows: () => new Response(bytes)
  };
  const build = (manifestUrl = link("default")) => new UpdateService({
    currentVersion: "0.3.2", manifestUrl, userDataPath, platform,
    publicKey: publicKey.export({ type: "spki", format: "pem" }),
    markDownloadImpl: async (file, osName) => {
      assert.equal(osName, platform);
      assert.ok(file.endsWith(".part"));
      assert.deepEqual(fs.readFileSync(file), bytes);
    },
    fetchImpl: async (url) => {
      const id = new URL(url).searchParams.get("id");
      calls.push(id);
      return feed[id]();
    }
  });
  return { build, data, feed, calls, userDataPath, dir: path.join(userDataPath, "runtime", "updates") };
}

for (const platform of ["darwin", "win32"]) {
  test(`${platform} background checks announce only verified newer releases and never fetch installers`, async (t) => {
    const { build, calls, feed, data } = fixture(t, platform);
    const service = build();
    for (const version of ["0.3.1", "0.3.2"]) {
      feed.default = () => Response.json(signed({ version }));
      assert.equal((await service.check()).available, false);
    }
    feed.default = () => Response.json({ ...data, version: "0.3.4" });
    await assert.rejects(service.check(), /signature/);
    assert.equal(service.status().available, false);
    feed.default = () => Response.json(signed(data));
    const update = await service.check();
    assert.ok(update.available);
    assert.equal(update.latestVersion, data.version);
    assert.equal(update.notes, data.releaseNotes);
    assert.equal(update.downloadUrl, (platform === "darwin" ? data.mac : data.windows).url);
    assert.equal(update.ready, false);
    assert.deepEqual(calls, Array(4).fill("default"));
  });
}

test("Default link needs no input, persists a verified override and restores the default", async (t) => {
  const { build, calls, feed } = fixture(t);
  const service = build();
  assert.equal(service.status().hasDefault, true);
  assert.equal(service.status().customLink, false);
  assert.equal((await service.check()).available, true);
  assert.equal((await service.setLink(link("custom"))).available, false);
  const relaunched = build();
  assert.equal(relaunched.status().customLink, true);
  assert.equal((await relaunched.check()).latestVersion, "0.3.2");
  feed.invalid = () => Response.json({ version: "9.9.9" });
  await assert.rejects(relaunched.setLink(link("invalid")), /signature/);
  await assert.rejects(relaunched.setLink("https://drive.google.com/drive/folders/example"), /share link/);
  assert.equal(build().status().customLink, true);
  assert.equal((await relaunched.restoreDefault()).customLink, false);
  assert.equal((await build().check()).available, true);
  assert.deepEqual(calls, ["default", "custom", "custom", "invalid", "default", "default"]);
});

test("Without a built-in link, setup is local and works with a signed starter manifest", async (t) => {
  const { build, calls } = fixture(t);
  const service = build("");
  assert.equal((await service.check()).configured, false);
  assert.deepEqual(calls, []);
  assert.equal((await service.setLink(link("custom"))).configured, true);
  assert.equal((await build("").check()).available, false);
  await assert.rejects(service.restoreDefault(), /No default/);
});

test("A manual check during startup shares the result and always clears checking", async (t) => {
  const { build, calls } = fixture(t);
  const service = build();
  const result = await Promise.all([service.check(), service.check()]);
  assert.equal(result[0].available, true);
  assert.equal(result[1].checking, false);
  assert.deepEqual(result[1], result[0]);
  assert.deepEqual(calls, ["default"]);
});

for (const [platform, id] of [["win32", "windows"], ["darwin", "mac"]]) {
  test(`${platform} verifies before publishing and opens only after separate confirmation`, async (t) => {
    const { build, data, dir, calls } = fixture(t, platform);
    const service = build();
    await service.check();
    const transfer = service.download();
    assert.equal(service.status().downloading, true);
    await assert.rejects(service.download(), /in progress/);
    await assert.rejects(service.check(), /finish/);
    const result = await transfer;
    assert.equal(result.ready, true);
    assert.equal(result.progress, 100);
    assert.deepEqual(calls, ["default", id]);
    const file = path.join(dir, path.basename(data[id].file));
    assert.deepEqual(fs.readdirSync(dir), [path.basename(file)]);
    assert.equal(await service.openInstaller(() => false, assert.fail), false);
    assert.equal(await service.openInstaller(() => true, (p) => { assert.equal(p, file); return ""; }), true);
    fs.writeFileSync(file, Buffer.alloc(bytes.length));
    await assert.rejects(service.openInstaller(() => true, assert.fail), /missing or changed/);
    assert.equal(service.status().ready, false);
  });
}

test("Invalid signatures, installer paths and oversized metadata cannot be trusted", async (t) => {
  const { build, data, feed } = fixture(t);
  const service = build();
  feed.default = () => Response.json({ ...signed(data), version: "9.0.0" });
  await assert.rejects(service.check(), /signature/);
  feed.default = () => Response.json(signed({ ...data, mac: { ...data.mac, file: "../../bad.dmg" } }));
  await assert.rejects(service.check(), /invalid installer/);
  feed.default = () => new Response("x".repeat(65537));
  await assert.rejects(service.check(), /large/);
  assert.equal(service.status().checking, false);
  assert.equal(service.status().available, false);
  await assert.rejects(service.download(), /signed update/);
});

test("Tampered, short and oversized downloads leave no local file or browser fallback", async (t) => {
  const { build, dir, feed } = fixture(t);
  const service = build();
  await service.check();
  for (const size of [bytes.length, bytes.length - 1, bytes.length + 1]) {
    feed.mac = () => new Response(Buffer.alloc(size));
    await assert.rejects(service.download(), /does not match/);
    assert.deepEqual(fs.readdirSync(dir), []);
    assert.equal(service.status().ready, false);
    assert.throws(() => service.browserLink(), /No browser/);
  }
});

test("Restricted installer permissions allow a browser retry only for the signed Drive link", async (t) => {
  const { build, feed, dir } = fixture(t);
  const service = build();
  await service.check();
  feed.mac = () => new Response("access denied", { status: 403 });
  await assert.rejects(service.download(), /Drive access/);
  assert.deepEqual(fs.readdirSync(dir), []);
  assert.equal(service.browserLink(), link("mac"));
  feed.mac = () => new Response(bytes);
  assert.equal((await service.download()).browserFallback, false);
  assert.throws(() => service.browserLink(), /No browser/);
});


test("Cancelling Update & restart leaves the verified build ready and the app running", async (t) => {
  const { build, userDataPath } = fixture(t);
  const service = build();
  await service.check();
  await service.download();
  const result = await service.install({
    checkReady: async () => {},
    confirm: async (version) => { assert.equal(version, "0.3.3"); return false; },
    prepare: assert.fail
  });
  assert.equal(result, false);
  assert.equal(service.quittingForUpdate, false);
  assert.equal(service.status().ready, true);
  assert.equal(service.status().installing, false);
  assert.equal(await completeUpdate(userDataPath, "0.3.2"), null);
});

for (const platform of ["darwin", "win32"]) {
  test(`${platform} installation locks concurrent actions and acknowledges only after a successful handoff`, async (t) => {
    const { build, userDataPath } = fixture(t, platform);
    const service = build();
    await service.check();
    await service.download();
    const calls = [];
    const started = await service.install({
      checkReady: async () => { calls.push("ready"); },
      confirm: async () => { calls.push("confirmed"); return true; },
      prepare: async (options) => {
        calls.push("prepare");
        assert.equal(service.status().installing, true);
        assert.equal(service.quittingForUpdate, false);
        assert.equal(options.platform, platform);
        assert.equal(options.version, "0.3.3");
        assert.equal(options.sha256, digest);
        assert.equal(options.userDataPath, userDataPath);
        assert.deepEqual(options.publicKey, publicKey.export({ type: "spki", format: "pem" }));
        await assert.rejects(service.install({ confirm: assert.fail, checkReady: assert.fail }), /in progress/);
        await assert.rejects(service.check(), /finish/);
        await assert.rejects(service.openInstaller(assert.fail, assert.fail), /in progress/);
        return {
          cancel: assert.fail,
          async launch() {
            assert.equal(service.quittingForUpdate, false);
            const pending = JSON.parse(fs.readFileSync(path.join(userDataPath, "update-pending.json")));
            assert.deepEqual(pending, { version: options.version });
            calls.push("launch");
          }
        };
      }
    });
    assert.equal(started, true);
    assert.equal(service.quittingForUpdate, true);
    assert.deepEqual(calls, ["ready", "confirmed", "prepare", "ready", "launch"]);
    assert.equal(await completeUpdate(userDataPath, "0.3.3"), true);
    assert.equal(await completeUpdate(userDataPath, "0.3.3"), null);
  });
}

test("A second integrity check rejects post-download tampering before the installer can start", async (t) => {
  const { build, dir } = fixture(t);
  const service = build();
  await service.check();
  await service.download();
  const confirm = () => {
    fs.writeFileSync(path.join(dir, "TunnelDeck-0.3.3-universal.dmg"), Buffer.alloc(bytes.length));
    return true;
  };
  await assert.rejects(service.install({ checkReady: async () => {}, confirm, prepare: assert.fail }), /missing or changed/);
  assert.equal(service.status().ready, false);
  assert.equal(service.status().manualFallback, false);
  assert.equal(service.status().installing, false);
  assert.equal(service.quittingForUpdate, false);
});

test("A route change or helper failure cancels staging, clears the marker and never quits", async (t) => {
  for (const failure of ["route", "launch", "integrity"]) {
    const { build, userDataPath } = fixture(t);
    const service = build();
    await service.check();
    await service.download();
    let guards = 0;
    let cancelled = 0;
    const request = service.install({
      confirm: async () => true,
      async checkReady() {
        if (++guards === 2 && failure === "route") throw new Error("route");
      },
      prepare: async () => ({
        async launch() {
          assert.notEqual(failure, "route");
          throw Object.assign(new Error(failure), { manualFallback: failure === "launch", invalidInstaller: failure === "integrity" });
        },
        async cancel() { cancelled++; }
      })
    });
    await assert.rejects(request, new RegExp(failure));
    assert.equal(cancelled, 1);
    assert.equal(service.quittingForUpdate, false);
    assert.equal(service.status().installing, false);
    assert.equal(service.status().ready, failure !== "integrity");
    assert.equal(service.status().manualFallback, failure === "launch");
    assert.equal(await completeUpdate(userDataPath, "0.3.2"), null);
  }
});

test("Startup detects an incomplete installation once without treating the prior version as success", async (t) => {
  const { userDataPath } = fixture(t);
  fs.writeFileSync(path.join(userDataPath, "update-pending.json"), JSON.stringify({ version: "0.3.3" }));
  assert.equal(await completeUpdate(userDataPath, "0.3.2"), false);
  assert.equal(await completeUpdate(userDataPath, "0.3.2"), null);
});

test("A failed automatic Mac update offers drag instructions and rechecks the installer after consent", async (t) => {
  const { build, calls, dir, data } = fixture(t);
  const service = build();
  await service.check();
  await service.download();
  await assert.rejects(service.install({
    checkReady: async () => {}, confirm: async () => true,
    prepare: async () => { throw Object.assign(new Error("Automatic update blocked"), { manualFallback: true }); }
  }), /blocked/);
  assert.equal(service.status().manualFallback, true);
  assert.match(service.status().manualSteps, /quit TunnelDeck.*Drag TunnelDeck into Applications.*Replace.*reopen/i);
  assert.equal(service.quittingForUpdate, false);
  assert.equal(await service.openInstaller(() => false, assert.fail), false);
  const file = path.join(dir, path.basename(data.mac.file));
  assert.equal(await service.openInstaller(() => true, (p) => { assert.equal(p, file); return ""; }), true);
  assert.deepEqual(calls, ["default", "mac"]);
  await assert.rejects(service.openInstaller(() => {
    fs.writeFileSync(file, Buffer.alloc(bytes.length));
    return true;
  }, assert.fail), /missing or changed/);
  assert.equal(service.status().manualFallback, false);
  assert.equal(service.status().ready, false);
});

test("After rollback only the matching signed Mac release can recover a verified installer", async (t) => {
  const { build, calls, dir, data, feed, userDataPath } = fixture(t);
  const previous = build();
  await previous.check();
  await previous.download();
  const service = build();
  fs.writeFileSync(path.join(userDataPath, "update-pending.json"), JSON.stringify({ version: data.version, file: "../bad" }));
  assert.equal(await completeUpdate(userDataPath, "0.3.2", v => service.noteIncompleteUpdate(v)), false);
  const getRelease = feed.default;
  feed.default = () => Response.json(data);
  await assert.rejects(service.check(), /signature/);
  assert.equal(service.status().ready, false);
  feed.default = getRelease;
  const recovered = await service.check();
  assert.equal(recovered.manualFallback, true);
  assert.equal(recovered.ready, true);
  assert.deepEqual(calls, ["default", "mac", "default", "default"]);
  const file = path.join(dir, path.basename(data.mac.file));
  await service.openInstaller(() => true, p => { assert.equal(p, file); return ""; });
  const other = build();
  other.noteIncompleteUpdate("0.3.4");
  assert.equal((await other.check()).ready, false);
  fs.writeFileSync(file, Buffer.alloc(bytes.length));
  const tampered = build();
  tampered.noteIncompleteUpdate(data.version);
  assert.equal((await tampered.check()).ready, false);
  await assert.rejects(tampered.openInstaller(() => true, assert.fail), /Download/);
  assert.equal((await tampered.download()).manualFallback, true);
});

test("Windows keeps its installation flow after an incomplete update", async (t) => {
  const { build } = fixture(t, "win32");
  const service = build();
  service.noteIncompleteUpdate("0.3.3");
  await service.check();
  const update = await service.download();
  assert.equal(update.manualSteps, "");
  assert.equal(update.manualFallback, false);
});

test("Update safety prevents interruption of the Windows proxy, native VPN and route changes", async () => {
  const guard = (platform, { busy = false, installing = false, running = false, wholeDevice = {} } = {}) =>
    checkUpdateSafety({
      platform,
      wireGuardInstallService: { busy: installing },
      routingService: { busy, status: async () => ({ running, wholeDevice }) }
    });
  await guard("darwin", { running: true });
  await guard("win32");
  await assert.rejects(guard("win32", { running: true }), /Stop the shared tunnel/);
  await assert.rejects(guard("win32", { wholeDevice: { running: true } }), /whole-device VPN/);
  await assert.rejects(guard("win32", { wholeDevice: { queryFailed: true } }), /VPN status/);
  await assert.rejects(guard("darwin", { wholeDevice: { running: true } }), /whole-device VPN/);
  await assert.rejects(guard("darwin", { wholeDevice: { queryFailed: true } }), /VPN status/);
  await assert.rejects(guard("darwin", { busy: true }), /route change/);
  await assert.rejects(guard("win32", { installing: true }), /WireGuard installation/);
});
