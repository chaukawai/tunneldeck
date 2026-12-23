const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { createHash } = require("node:crypto");
const { execFileSync } = require("node:child_process");

const previous = "0.3.5";
const version = "0.3.6";
const names = ["TunnelDeck-0.3.6-universal.dmg", "TunnelDeck Setup 0.3.6.exe"];

test("Google client import accepts only desktop credentials and ignores untrusted endpoints", async () => {
  const { desktopClient } = await import("../../scripts/drive-auth.mjs");
  const client = { client_id: "123-demo.apps.googleusercontent.com", client_secret: "GOCSPX-fake-123" };
  assert.deepEqual(desktopClient(JSON.stringify({ installed: { ...client, auth_uri: "https://example.org/" } })),
    { installed: client });
  for (const input of [{ web: client }, null, { installed: { ...client, client_secret: "line\nkey=value" } },
    { installed: { ...client, client_id: "example.org" } }, { type: "service_account" }]) {
    assert.throws(() => desktopClient(JSON.stringify(input)), /OAuth JSON/);
  }
  assert.throws(() => desktopClient("not-json"), /OAuth JSON/);
});

test("Mac launcher selects the newest usable Node 24 and paired npm ahead of Homebrew", {
  skip: process.platform !== "darwin"
}, t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "td node selection "));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const nvm = path.join(root, "nvm");
  const makePair = (bin, works) => {
    fs.mkdirSync(bin, { recursive: true });
    if (works) fs.symlinkSync(process.execPath, path.join(bin, "node"));
    else fs.writeFileSync(path.join(bin, "node"), "#!/bin/bash\nexit 0\n", { mode: 0o755 });
    fs.symlinkSync(process.env.npm_execpath || path.join(path.dirname(process.execPath), "npm"), path.join(bin, "npm"));
    return bin;
  };
  const brew = makePair(path.join(root, "brew", "bin"), false);
  const installed = path.join(nvm, "versions", "node");
  const older = makePair(path.join(installed, "v24.19.0", "bin"), true);
  const expected = makePair(path.join(installed, "v24.100.0", "bin"), true);
  makePair(path.join(installed, "v24.101.0", "bin"), false);
  const launcher = path.resolve(__dirname, "../../scripts/project-node.sh");
  const result = execFileSync("/bin/bash", [launcher, "-p",
    "JSON.stringify([process.env.NODE_BINARY, process.env.npm_execpath, process.env.PATH.split(':')[0]])"
  ], {
    cwd: root, encoding: "utf8",
    env: { ...process.env, NVM_DIR: nvm, PATH: [brew, older, process.env.PATH].join(":") }
  });
  assert.deepEqual(JSON.parse(result), [path.join(expected, "node"), path.join(expected, "npm"), expected]);
});

test("deploy selects the pending release or increments a published patch, never a rollback", async () => {
  const { targetVersion, installerNames } = await import("../../scripts/deploy.mjs");
  assert.equal(targetVersion(version, previous), version);
  assert.equal(targetVersion("0.3.9", "0.3.9"), "0.3.10");
  assert.throws(() => targetVersion(previous, version), /newer/);
  assert.throws(() => targetVersion("0.3.7-beta", version), /numeric/);
  assert.deepEqual(installerNames(version), names);
});

test("only unchanged staged installers are eligible for upload", async (t) => {
  const { verifyStage } = await import("../../scripts/deploy.mjs");
  const build = fs.mkdtempSync(path.join(os.tmpdir(), "td-deploy-"));
  t.after(() => fs.rmSync(build, { recursive: true, force: true }));
  const dir = path.join(build, "staged");
  fs.mkdirSync(dir);
  for (const [i, name] of names.entries()) {
    const digest = createHash("sha512").update(name).digest("base64");
    fs.writeFileSync(path.join(dir, name), name);
    fs.writeFileSync(path.join(build, i ? "latest.yml" : "latest-mac.yml"),
      `files:\n  - url: ${name.replaceAll(" ", "-")}\n    sha512: ${digest}\n    size: ${name.length}\n`);
  }
  await verifyStage(dir, build, version);
  fs.writeFileSync(path.join(dir, ".DS_Store"), "Finder");
  await verifyStage(dir, build, version);
  fs.writeFileSync(path.join(dir, "profile.conf"), "test");
  await assert.rejects(verifyStage(dir, build, version), /exactly/);
  fs.unlinkSync(path.join(dir, "profile.conf"));
  fs.writeFileSync(path.join(dir, names[0]), "x".repeat(names[0].length));
  await assert.rejects(verifyStage(dir, build, version), /does not match/);
  fs.unlinkSync(path.join(dir, names[0]));
  fs.linkSync(path.join(dir, names[1]), path.join(dir, names[0]));
  await assert.rejects(verifyStage(dir, build, version), /regular/);
});

test("deploy checks the Mac ZIP after cleanup and leaves no app or temporary resources", {
  skip: process.platform !== "darwin"
}, async (t) => {
  const { withMacResources } = await import("../../scripts/deploy.mjs");
  const { zipSync, strToU8 } = require("fflate");
  const build = fs.mkdtempSync(path.join(os.tmpdir(), "td archived build "));
  t.after(() => fs.rmSync(build, { recursive: true, force: true }));
  const name = `TunnelDeck-${version}-universal.zip`;
  const zip = path.join(build, name);
  const resources = "TunnelDeck.app/Contents/Resources";
  const bytes = zipSync({
    [resources + "/app.asar"]: strToU8("packaged"),
    [resources + "/update-config.json"]: strToU8("{}"),
    "TunnelDeck.app/Contents/MacOS/TunnelDeck": strToU8("unused")
  });
  fs.writeFileSync(zip, bytes);
  const digest = createHash("sha512").update(bytes).digest("base64");
  fs.writeFileSync(path.join(build, "latest-mac.yml"),
    `files:\n  - url: ${name}\n    sha512: ${digest}\n    size: ${bytes.length}\n`);
  let temp;
  await withMacResources(build, version, async dir => {
    temp = dir;
    assert.deepEqual(fs.readdirSync(dir).sort(), ["app.asar", "update-config.json"]);
    assert.equal(await fs.promises.readFile(path.join(dir, "app.asar"), "utf8"), "packaged");
  });
  assert.equal(fs.existsSync(temp), false);
  assert.equal(fs.existsSync(path.join(build, "mac-universal")), false);
  await assert.rejects(withMacResources(build, version, async dir => {
    temp = dir;
    throw new Error("stale");
  }), /stale/);
  assert.equal(fs.existsSync(temp), false);
  const unpacked = path.join(build, "mac-universal", resources);
  fs.mkdirSync(unpacked, { recursive: true });
  fs.writeFileSync(path.join(unpacked, "app.asar"), "incomplete");
  await withMacResources(build, version, dir => {
    assert.notEqual(dir, unpacked);
    assert.equal(fs.readFileSync(path.join(dir, "app.asar"), "utf8"), "packaged");
    assert.equal(fs.readFileSync(path.join(dir, "update-config.json"), "utf8"), "{}");
  });
  fs.unlinkSync(zip);
  await assert.rejects(withMacResources(build, version, assert.fail), /重新打包/);
  fs.writeFileSync(zip, Buffer.alloc(bytes.length));
  await assert.rejects(withMacResources(build, version, assert.fail), /does not match/);
  fs.writeFileSync(path.join(unpacked, "update-config.json"), "{}");
  await withMacResources(build, version, dir => assert.equal(dir, unpacked));
});

function fixture() {
  const events = [];
  const root = [
    { Name: "latest.json", ID: "current", IsDir: false },
    { Name: "releases", ID: "releases", IsDir: true }
  ];
  let live = previous;
  const drive = {
    checkRoot: id => {
      const files = root.filter(item => item.Name === "latest.json");
      if (files.length !== 1 || files[0].ID !== id) throw new Error("latest.json");
      return root[1].ID;
    },
    checkVersion: () => {},
    list: () => [],
    upload: (src, dest) => {
      assert.equal(path.basename(src), path.basename(dest));
      events.push(dest);
    },
    update: (src) => { events.push(path.basename(src)); live = version; }
  };
  return {
    events, root,
    options: {
      drive, manifestId: "current", output: "local", names, previous, version,
      readLive: async () => live, signManifest: async () => events.push("verified and signed"),
      pause: async () => {}
    }
  };
}

test("publish updates the existing manifest only after the two uploads and verification", async () => {
  const { publish, driveTarget } = await import("../../scripts/drive-publisher.mjs");
  assert.deepEqual(driveTarget("https://drive.google.com/drive/folders/project?resourcekey=abc",
    "https://drive.google.com/file/d/current/view"), { folderId: "project", resourceKey: "abc", manifestId: "current" });
  const { events, options } = fixture();
  await publish(options);
  assert.deepEqual(events, [...names.map((name) => "releases/" + version + "/" + name), "verified and signed", "latest.json"]);
});

test("wrong Drive folder, duplicate manifest or concurrent publication cannot overwrite latest.json", async () => {
  const { publish } = await import("../../scripts/drive-publisher.mjs");
  for (const mode of ["wrong", "duplicate", "changed"]) {
    const { root, events, options } = fixture();
    if (mode === "wrong") root[0].ID = "wrong";
    if (mode === "duplicate") root.push(root[0]);
    if (mode === "changed") {
      let live = previous;
      options.readLive = async () => live;
      options.signManifest = async () => { live = "0.3.7"; };
    }
    await assert.rejects(publish(options), /latest.json|changed/);
    assert.ok(!events.includes("latest.json"));
    if (mode !== "changed") assert.equal(events.length, 0);
  }
});

test("interrupted upload or failed anonymous verification leaves the previous release live", async () => {
  const { publish } = await import("../../scripts/drive-publisher.mjs");
  for (const mode of ["upload", "verify"]) {
    const { events, options } = fixture();
    if (mode === "upload") options.drive.upload = () => { throw new Error("upload"); };
    else options.signManifest = () => { throw new Error("verify"); };
    await assert.rejects(publish(options), new RegExp(mode));
    assert.ok(!events.includes("latest.json"));
  }
});

test("publish reports delayed or unconfirmed public updates without writing twice", async () => {
  const { publish } = await import("../../scripts/drive-publisher.mjs");
  for (const delayed of [true, false]) {
    const { events, options } = fixture();
    let reads = 0;
    options.readLive = async () => ++reads >= 4 && delayed ? version : previous;
    if (delayed) await publish(options);
    else await assert.rejects(publish(options), /unconfirmed/);
    assert.equal(events.filter((item) => item === "latest.json").length, 1);
  }
});

async function simulateMenu(action, replies, plan = { previous, version, local: version, reuse: true }) {
  const { runAction } = await import("../../scripts/deploy-menu.mjs");
  const events = [];
  const dialogs = [];
  const ui = (operation, heading, detail, button) => {
    dialogs.push({ operation, heading, detail, button });
    return replies.shift() ?? "";
  };
  await runAction(action, ui, {
    installerNames: () => names,
    releasePlan: async () => { events.push("plan"); return plan; },
    login: async () => events.push("login"),
    prepareRelease: async selected => { assert.equal(selected, plan); events.push("prepare"); },
    publishRelease: async (selected, notes) => { assert.equal(selected, plan); events.push(["publish", notes]); }
  }, () => {});
  return { events, dialogs };
}

test("a long-running deployment menu picks up updated build checks on the next preview", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "td-menu-refresh-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const menu = path.join(root, "deploy-menu.mjs");
  fs.copyFileSync(path.resolve(__dirname, "../../scripts/deploy-menu.mjs"), menu);
  fs.writeFileSync(path.join(root, "drive-auth.mjs"), "export function driveStatus() {}");
  fs.writeFileSync(path.join(root, "deploy-window.mjs"), "export function openDashboard() {}");
  const script = path.join(root, "deploy.mjs");
  fs.writeFileSync(script, 'export function releasePlan() { throw new Error("missing update-config.json"); }');
  fs.utimesSync(script, 1000, 1000);
  const { runAction } = await import(require("node:url").pathToFileURL(menu).href);
  const preview = () => runAction("preview", (kind, _heading, detail) => {
    assert.equal(kind, "result");
    return detail;
  }, undefined, () => {});
  await assert.rejects(preview(), /missing update-config/);
  fs.writeFileSync(script, `
    export function installerNames() { return ["verified"]; }
    export function releasePlan() { return { local: "0.3.7", previous: "0.3.6", version: "0.3.7", reuse: true }; }
  `);
  assert.match(await preview(), /verified/);
});

test("deployment menu keeps preview, Drive sign-in and local packaging separate", async () => {
  const preview = await simulateMenu("preview", []);
  assert.deepEqual(preview.events, ["plan"]);
  assert.equal(preview.dialogs[0].operation, "result");
  for (const value of [previous, version, ...names]) assert.ok(preview.dialogs[0].detail.includes(value));
  assert.deepEqual((await simulateMenu("login", ["confirmed"])).events, ["login"]);
  for (const action of ["migrate", "reconnect"]) {
    assert.deepEqual((await simulateMenu(action, [""])).events, []);
    const accepted = await simulateMenu(action, ["confirmed"]);
    assert.deepEqual(accepted.events, ["login"]);
    assert.match(accepted.dialogs[0].detail, /drive.file/);
    if (action === "migrate") assert.match(accepted.dialogs[0].detail, /撤銷/);
  }
  const local = await simulateMenu("prepare", ["confirmed"], { previous, version, local: previous, reuse: false });
  assert.deepEqual(local.events, ["plan", "prepare"]);
  assert.match(local.dialogs[0].detail, /package-lock.json/);
});

test("cancelled or unexpected menu responses never authorize publishing or other changes", async () => {
  assert.deepEqual((await simulateMenu("login", [""])).events, []);
  assert.deepEqual((await simulateMenu("prepare", [""])).events, ["plan"]);
  assert.deepEqual((await simulateMenu("unknown", ["confirmed"])).events, []);
  for (const replies of [[""], ["notes:confirmed", ""], ["notes:", "yes"], ["notes:" + "a".repeat(301), ""]]) {
    assert.deepEqual((await simulateMenu("publish", replies)).events, ["plan"]);
  }
});

test("the menu shows the reviewed plan and exact notes before a single confirmed publish", async () => {
  for (const notes of ["", '修正 "VPN" 同 $HOME', "文".repeat(300)]) {
    const { events, dialogs } = await simulateMenu("publish", ["notes:" + "字".repeat(301), "notes:" + notes, "confirmed"]);
    assert.deepEqual(events, ["plan", ["publish", notes]]);
    assert.deepEqual(dialogs.map(item => item.operation), ["notes", "notes", "confirm", "result"]);
    assert.equal(dialogs[2].button, "正式發佈");
    for (const value of [previous, version, ...names, "latest.json", notes]) assert.ok(dialogs[2].detail.includes(value));
  }
});

test("report setup checks a public receipt-free GET and preserves unrelated release settings", async t => {
  const { configureReceiver, reportUrlFrom, verifyReportUrl } = await import("../../scripts/report-config.mjs");
  const { parseEnv } = require("node:util");
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "td-reports-"));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const file = path.join(folder, ".env.local");
  const original = 'TUNNELDECK_UPDATE_MANIFEST_URL="unchanged"\n# keep this comment\n';
  fs.writeFileSync(file, original);
  const url = "https://script.google.com/macros/s/testReceiver123/exec";
  const redirect = "https://script.googleusercontent.com/macros/echo?test=1";
  const calls = [];
  await configureReceiver(url, file, async (target, options) => {
    calls.push(target);
    assert.equal(options.body, undefined);
    assert.equal(options.headers, undefined);
    assert.equal(options.credentials, "omit");
    assert.equal(options.redirect, "manual");
    return target === url ? Response.redirect(redirect, 302) : Response.json({ service: "TunnelDeck reports", ready: true });
  });
  assert.deepEqual(calls, [url, redirect]);
  const env = parseEnv(fs.readFileSync(file, "utf8"));
  assert.equal(env.TUNNELDECK_UPDATE_MANIFEST_URL, "unchanged");
  assert.equal(reportUrlFrom(env), url);
  assert.equal(reportUrlFrom({}), "");
  assert.throws(() => reportUrlFrom({ TUNNELDECK_REPORT_URL: "https://example.org" }), /exec URL/);
  verifyReportUrl({ reportUrl: url }, url);
  verifyReportUrl({}, "");
  assert.throws(() => verifyReportUrl({ reportUrl: url }, ""), /收件設定/);
  assert.throws(() => verifyReportUrl({ reportUrl: "" }, url), /收件設定/);
  assert.throws(() => verifyReportUrl({ reportUrl: url.replace("123", "456") }, url), /收件設定/);
  await configureReceiver("--offline", file, assert.fail);
  assert.equal(fs.readFileSync(file, "utf8"), original);
});

test("report setup rejects unexpected redirects and unready inboxes before changing the local URL", async t => {
  const { configureReceiver } = await import("../../scripts/report-config.mjs");
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "td-reports-"));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const file = path.join(folder, ".env.local");
  fs.writeFileSync(file, "KEEP=yes\n");
  for (const result of [Response.redirect("https://example.org"), Response.redirect("https://accounts.google.com/"),
    Response.json({ ready: true }), Response.json({ service: "TunnelDeck reports", ready: false }), new Response("a".repeat(2049))]) {
    let count = 0;
    await assert.rejects(configureReceiver("https://script.google.com/macros/s/testReceiver123/exec", file, async () => {
      count++;
      return result;
    }), /未能確認/);
    assert.equal(count, 1);
    assert.equal(fs.readFileSync(file, "utf8"), "KEEP=yes\n");
  }
});
