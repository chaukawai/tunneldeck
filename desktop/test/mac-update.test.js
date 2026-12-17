const assert = require("node:assert/strict");
const { execFileSync, spawn, spawnSync } = require("node:child_process");
const { createHash, generateKeyPairSync } = require("node:crypto");
const { once } = require("node:events");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { prepareMacUpdate } = require("../main/services/mac-update");

const macTest = process.platform === "darwin" ? test : test.skip;
const key = generateKeyPairSync("ed25519").publicKey.export({ type: "spki", format: "pem" });
const signed = (bytes) => createHash("sha256").update(bytes).digest("hex");

function fixture(t, version = "0.3.3") {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "mac update ' ")));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const applications = path.join(home, "Applications");
  const appPath = path.join(applications, "TunnelDeck.app");
  const userDataPath = path.join(home, "Library", "Application Support", "TunnelDeck");
  const root = path.join(userDataPath, "runtime", "updates");
  const file = path.join(root, `TunnelDeck-${version}-universal.dmg`);
  const pending = path.join(userDataPath, "update-pending.json");
  fs.mkdirSync(appPath, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(appPath, "old"), "0.3.2");
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, "mac fixture");
  const args = { file, version, appPath, userDataPath, publicKey: key, sha256: signed("mac fixture") };
  const plist = { CFBundleIdentifier: "local.tunneldeck.desktop", CFBundleExecutable: "TunnelDeck", CFBundleShortVersionString: args.version };
  const calls = [];
  const run = async (tool, argv) => {
    calls.push([tool, ...argv]);
    if (tool === "ditto") fs.cpSync(argv[1], argv[2], { recursive: true });
    if (tool === "xattr" && argv[0] === "-px") return "30 30";
    if (tool === "plutil") return JSON.stringify(plist);
    if (tool === "hdiutil" && argv[0] === "attach") {
      const contents = path.join(argv.at(-1), "TunnelDeck.app", "Contents");
      fs.mkdirSync(path.join(contents, "MacOS"), { recursive: true });
      fs.mkdirSync(path.join(contents, "Resources"));
      fs.writeFileSync(path.join(contents, "Info.plist"), "fixture");
      fs.writeFileSync(path.join(contents, "MacOS", "TunnelDeck"), "fixture");
      fs.writeFileSync(path.join(contents, "Resources", "update-config.json"), JSON.stringify({ publicKey: key }));
    }
    if (tool === "hdiutil" && argv[0] === "detach") fs.rmSync(argv[1], { recursive: true });
  };
  const deps = { applications: [applications], run };
  return { home, args, deps, calls, root, appPath, file, pending, plist };
}

macTest("Mac update rejects mounted or redirected destinations and validates the frozen DMG before mounting", async (t) => {
  const { args, deps, calls, root } = fixture(t);
  await assert.rejects(prepareMacUpdate(args), e => e.manualFallback && /Applications/.test(e.message));
  await assert.rejects(prepareMacUpdate({ ...args, sha256: "1".repeat(64) }, deps), e => e.invalidInstaller && !e.manualFallback && /verification/.test(e.message));
  assert.equal(calls.some(([tool]) => tool === "hdiutil"), false);
  assert.deepEqual(fs.readdirSync(root), [path.basename(args.file)]);
});

macTest("Mac update detaches the read-only image and removes staging on copy or verification failure", async (t) => {
  const { args, deps, calls, root, plist } = fixture(t);
  const run = deps.run;
  for (const kind of ["copy", "version", "id", "signature", "key"]) {
    calls.length = 0;
    plist.CFBundleIdentifier = kind === "id" ? "wrong" : "local.tunneldeck.desktop";
    plist.CFBundleShortVersionString = kind === "version" ? "0.3.2" : args.version;
    const publicKey = kind === "key" ? generateKeyPairSync("ed25519").publicKey : args.publicKey;
    deps.run = async (tool, argv) => {
      if (kind === "copy" && tool === "ditto" && argv[1].endsWith(".app")) throw new Error("copy failed");
      if (kind === "signature" && tool === "codesign") throw new Error("bad signature");
      return run(tool, argv);
    };
    await assert.rejects(prepareMacUpdate({ ...args, publicKey }, deps), e =>
      kind === "copy" ? e.manualFallback === true : e.invalidInstaller && !e.manualFallback);
    const attach = calls.find(c => c[0] === "hdiutil" && c[1] === "attach");
    assert.ok(["-readonly", "-nobrowse", "-noautoopen"].every(flag => attach.includes(flag)));
    assert.ok(calls.some(c => c[0] === "hdiutil" && c[1] === "detach" && c[2] === attach.at(-1)));
    assert.deepEqual(fs.readdirSync(root), [path.basename(args.file)]);
  }
});

macTest("Mac update preserves quarantine, is cancellable and cleans up when the helper cannot start", async (t) => {
  const { args, deps, calls, root } = fixture(t);
  deps.spawnImpl = () => { throw new Error("launch failed"); };
  const task = await prepareMacUpdate(args, deps);
  assert.ok(calls.some(c => c[0] === "xattr" && c[1] === "-wx" && c[2] === "com.apple.quarantine" && c[3] === "3030"));
  assert.ok(calls.some(c => c[0] === "codesign" && c.includes("--deep") && c.includes("--strict")));
  assert.equal(calls.at(-1)[0], "codesign");
  assert.equal(calls.some(([name]) => name === "spctl" || name === "open"), false);
  await assert.rejects(task.launch(), /could not start/);
  await task.cancel();
  assert.deepEqual(fs.readdirSync(root), [path.basename(args.file)]);
});

// Execute the handoff in a private synthetic HOME. Replace launch and process lookup
// with fixture commands so no copy of the real app or an unrelated process is touched.
async function handoff(f, failAt, onOpen, {
  assess = "return 0", verify = "true", running = "false", settings = "return 0", tick = "exit 9",
  signature = "true", before = 'echo "Open TunnelDeck"', prompt = 'echo "Open Privacy & Security"'
} = {}) {
  const { args, deps, pending, home } = f;
  args.pid = 99999999;
  let exit;
  deps.spawnImpl = (tool, argv, options) => {
    const script = path.join(options.cwd, "install.sh");
    const contents = fs.readFileSync(script, "utf8");
    const open = onOpen || (failAt === "launch" ? "return 1" : '/bin/rm -f "$pending"');
    const testScript = contents.replaceAll("/usr/bin/open", "test_open").replaceAll("/usr/bin/pgrep", "test_running")
      .replace("/usr/sbin/spctl", "test_assess")
      .replace("/usr/bin/codesign -dv", `${signature} -dv`).replaceAll("/usr/bin/codesign --verify", `${verify} --verify`)
      .replaceAll("/usr/bin/osascript", "test_prompt")
      .replace("set -u", `set -u
elapsed=0
test_running() { ${running}; }
test_prompt() {
  case "$2" in
    *"Before you open TunnelDeck"*)
      matches "$target" "$new_id" || exit 16
      echo guide >> "$HOME/events"
      ${before}
      ;;
    *"TunnelDeck could not open"*)
      echo prompt >> "$HOME/events"
      ${prompt}
      ;;
    *) exit 15 ;;
  esac
}
test_open() {
  if [ "$1" = 'x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension?Security' ]; then
    echo settings >> "$HOME/events"
    ${settings}
    return 0
  fi
  [ "$1" = "$target" ] || exit 8
  if [ -f "$target/old" ]; then echo old >> "$HOME/events"; else echo new >> "$HOME/events"; fi
  ${open}
}
test_assess() {
  [ "$4" = "$target" ] && matches "$target" "$new_id" || exit 7
  echo assessment >> "$HOME/events"
  ${assess}
}`)
      .replace("/bin/sleep 1", `elapsed=$((elapsed + 1)); [ "$elapsed" -lt 500 ] || exit 12; ${tick}`);
    fs.writeFileSync(script, failAt === "swap" ? testScript.replace("if move_bundle ./TunnelDeck.app", "if false && move_bundle ./TunnelDeck.app") : testScript);
    const child = spawn(tool, argv, { ...options, env: { ...options.env, HOME: home } });
    exit = once(child, "exit");
    return { once: child.once.bind(child), unref() {} };
  };
  const task = await prepareMacUpdate(args, deps);
  fs.writeFileSync(pending, JSON.stringify({ version: args.version }));
  await task.launch();
  await assert.rejects(task.launch(), /already/);
  return (await exit)[0];
}

const adHoc = "printf 'Signature=adhoc\\n'";

macTest("Mac explains Done before opening an ad-hoc update and waits for the Settings choice after denial", async (t) => {
  for (const status of [0, 1]) {
    const f = fixture(t);
    assert.equal(await handoff(f, "blocked", `return ${status}`, {
      signature: adHoc, assess: "return 3",
      tick: 'if [ -f "$HOME/prompted" ]; then /bin/rm -f "$pending"; fi',
      settings: 'touch "$HOME/prompted"'
    }), 0);
    assert.equal(fs.readFileSync(path.join(f.home, "events"), "utf8"), "guide\nnew\nassessment\nprompt\nsettings\n");
    assert.equal(fs.existsSync(path.join(f.appPath, "old")), false);
    assert.deepEqual(fs.readdirSync(f.root), [path.basename(f.file)]);
  }
});

macTest("Restoring, failing the guide or changing the signature prevents even the first launch", async (t) => {
  for (const options of [{ before: 'echo "Restore Previous Version"' }, { before: "return 1" }, { verify: "false" }]) {
    const f = fixture(t);
    assert.equal(await handoff(f, "before", undefined, { signature: adHoc, ...options }), 1);
    assert.equal(fs.readFileSync(path.join(f.home, "events"), "utf8"), "guide\nold\n");
    assert.equal(fs.existsSync(path.join(f.appPath, "old")), true);
  }
});

macTest("The pre-launch guide does not relaunch an acknowledged app or interrupt a regular signed release", async (t) => {
  for (const [signature, events] of [[adHoc, "guide\n"], ["printf 'Authority=Developer ID Application\\n'", "new\n"]]) {
    const f = fixture(t);
    assert.equal(await handoff(f, false, undefined, {
      signature, before: '/bin/rm -f "$pending"; echo "Open TunnelDeck"'
    }), 0);
    assert.equal(fs.readFileSync(path.join(f.home, "events"), "utf8"), events);
  }
});

macTest("Mac restores the previous version on request without opening Settings", async (t) => {
  const f = fixture(t);
  const open = 'if [ -f "$target/old" ]; then /bin/rm -f "$pending"; fi; return 1';
  assert.equal(await handoff(f, "blocked", open, {
    assess: "return 3", prompt: 'echo "Restore Previous Version"'
  }), 1);
  assert.equal(fs.readFileSync(path.join(f.home, "events"), "utf8"), "new\nassessment\nprompt\nold\n");
  assert.equal(fs.existsSync(path.join(f.appPath, "old")), true);
});

macTest("Gatekeeper can hold the process for 47 seconds before Done and approval has no two-minute deadline", async (t) => {
  const f = fixture(t);
  const result = await handoff(f, "blocked", "return 0", {
    running: '[ "$elapsed" -lt 47 ]',
    assess: '[ "$elapsed" -eq 47 ] || exit 11; return 3',
    settings: 'echo "$elapsed" >> "$HOME/events"',
    // Approve three minutes after dismissing the initial warning.
    tick: 'if [ "$elapsed" -eq 227 ]; then /bin/rm -f "$pending"; fi'
  });
  assert.equal(result, 0);
  assert.equal(fs.readFileSync(path.join(f.home, "events"), "utf8"), "new\nassessment\nprompt\nsettings\n47\n");
  assert.deepEqual(fs.readdirSync(f.root), [path.basename(f.file)]);
});

macTest("A stale Mac reminder cannot open Settings after the new window acknowledges or the app disappears", async (t) => {
  for (const removed of [false, true]) {
    const f = fixture(t);
    const change = removed ? '/bin/mv "$target" "$HOME/removed.app"' : '/bin/rm -f "$pending"';
    const result = await handoff(f, "stale", "return 1", {
      assess: "return 3", prompt: `${change}; echo "Open Privacy & Security"`
    });
    assert.equal(result, removed ? 1 : 0);
    assert.equal(fs.readFileSync(path.join(f.home, "events"), "utf8"), "new\nassessment\nprompt\n" + (removed ? "old\n" : ""));
  }
});

macTest("Mac stops waiting on a late window acknowledgement or a deleted replacement without opening Settings", async (t) => {
  for (const removed of [false, true]) {
    const f = fixture(t);
    const finish = removed ? '/bin/mv "$target" "$HOME/rejected.app"' : '/bin/rm -f "$pending"';
    const result = await handoff(f, "waiting", "return 0", {
      running: "true", assess: "exit 11",
      tick: `if [ "$elapsed" -eq 20 ]; then ${finish}; fi`
    });
    assert.equal(result, removed ? 1 : 0);
    assert.equal(fs.readFileSync(path.join(f.home, "events"), "utf8"), removed ? "new\nold\n" : "new\n");
  }
});

macTest("Mac never prompts for a slow launch, a check error, a changed signature or a late acknowledgement", async (t) => {
  for (const [opts, result, events] of [
    [{ running: "true", tick: '/bin/rm -f "$pending"' }, 0, "new\n"],
    [{ assess: "return 1" }, 1, "new\nassessment\nold\n"],
    [{ assess: "return 3", verify: "false" }, 1, "new\nassessment\nold\n"],
    [{ assess: '/bin/rm -f "$pending"; return 3' }, 0, "new\nassessment\n"]
  ]) {
    const f = fixture(t);
    assert.equal(await handoff(f, "other", opts.running ? "return 0" : "return 1", opts), result);
    assert.equal(fs.readFileSync(path.join(f.home, "events"), "utf8"), events);
  }
});

macTest("Mac helper swaps only after exit, removes the old copy on acknowledgement and restores it on launch failure", async (t) => {
  for (const failAt of ["launch", "swap", null]) {
    const f = fixture(t);
    assert.equal(await handoff(f, failAt), failAt ? 1 : 0);
    assert.equal(fs.existsSync(path.join(f.appPath, "old")), Boolean(failAt));
    assert.equal(fs.existsSync(path.join(f.appPath, "Contents/Info.plist")), !failAt);
    assert.deepEqual(fs.readdirSync(f.root), [path.basename(f.file)]);
  }
});

macTest("Mac helper restores the original immediately if the new bundle disappears before acknowledgement", async (t) => {
  for (const status of [0, 1]) {
    const f = fixture(t);
    const oldInode = fs.statSync(f.appPath).ino;
    const open = `if [ -f "$target/old" ]; then /bin/rm -f "$pending"; return 0; fi
      /bin/mv "$target" "$HOME/rejected.app" || exit 2
      return ${status}`;
    assert.equal(await handoff(f, "removed", open), 1);
    assert.equal(fs.statSync(f.appPath).ino, oldInode);
    assert.equal(fs.existsSync(f.pending), false);
    assert.equal(fs.existsSync(path.join(f.home, "rejected.app/Contents/Info.plist")), true);
    assert.deepEqual(fs.readdirSync(f.root), [path.basename(f.file)]);
  }
});

macTest("Mac helper leaves a different app or symlink in place and refuses an unrecognized previous bundle", async (t) => {
  for (const replacement of ["directory", "link", "previous"]) {
    const f = fixture(t);
    const oldInode = fs.statSync(f.appPath).ino;
    const change = {
      directory: '/bin/mkdir "$target"',
      link: '/bin/ln -s "$HOME/missing" "$target"',
      previous: '/bin/mv ./previous.app "$HOME/original.app" && /bin/mkdir ./previous.app'
    }[replacement];
    const open = `/bin/mv "$target" "$HOME/rejected.app" || exit 2
      ${change} || exit 2
      return 0`;
    assert.equal(await handoff(f, "replaced", open), 1);
    const stage = fs.readdirSync(f.root).find(name => name.startsWith(".app-update-"));
    const original = replacement === "previous" ? path.join(f.home, "original.app") : path.join(f.root, stage, "previous.app");
    assert.equal(fs.statSync(original).ino, oldInode);
    if (replacement === "directory") assert.deepEqual(fs.readdirSync(f.appPath), []);
    if (replacement === "link") assert.equal(fs.readlinkSync(f.appPath), path.join(f.home, "missing"));
    if (replacement === "previous") assert.equal(fs.existsSync(f.appPath), false);
  }
});

if (process.env.TUNNELDECK_TEST_REAL_MAC_UPDATE === "1") {
  macTest("Mac integration checks the installed copy from the actual DMG after a simulated launch", async (t) => {
    const { version } = require("../../package.json");
    const f = fixture(t, version);
    const oldBuild = process.env.TUNNELDECK_TEST_FROM_VERSION || "0.3.3";
    assert.match(oldBuild, /^\d+\.\d+\.\d+$/);
    delete f.deps.run;
    fs.rmSync(f.appPath, { recursive: true });
    execFileSync("/usr/bin/ditto", [`dist/desktop/${oldBuild}/mac-universal/TunnelDeck.app`, f.appPath]);
    fs.copyFileSync(`dist/desktop/${version}/TunnelDeck-${version}-universal.dmg`, f.file);
    f.args.publicKey = fs.readFileSync("updates/release-public.pem", "utf8");
    f.args.sha256 = signed(fs.readFileSync(f.file));
    const quarantine = "0081;69416a37;TunnelDeck;00000000-0000-0000-0000-000000000000";
    execFileSync("/usr/bin/xattr", ["-w", "com.apple.quarantine", quarantine, f.file]);
    const assessment = spawnSync("/usr/sbin/spctl", ["--assess", "--type", "execute",
      `dist/desktop/${version}/mac-universal/TunnelDeck.app`]);
    assert.ok([0, 3].includes(assessment.status), assessment.stderr?.toString());
    const denied = assessment.status === 3;
    const adhoc = spawnSync("/usr/bin/codesign", ["-dv",
      `dist/desktop/${version}/mac-universal/TunnelDeck.app`], { encoding: "utf8" }).stderr.includes("Signature=adhoc");
    const result = await handoff(f, false, denied ? "return 1" : undefined, {
      assess: '/usr/sbin/spctl --assess --type execute "$target"',
      signature: "/usr/bin/codesign", verify: "/usr/bin/codesign", settings: '/bin/rm -f "$pending"'
    });
    assert.equal(result, 0);
    assert.equal(fs.readFileSync(path.join(f.home, "events"), "utf8"),
      (adhoc ? "guide\n" : "") + (denied ? "new\nassessment\nprompt\nsettings\n" : "new\n"));
    execFileSync("/usr/bin/codesign", ["--verify", "--deep", "--strict", f.appPath]);
    assert.equal(execFileSync("/usr/bin/xattr", ["-p", "com.apple.quarantine", f.appPath], { encoding: "utf8" }).trim(), quarantine);
    assert.equal(execFileSync("/usr/bin/plutil", ["-extract", "CFBundleShortVersionString", "raw", "-o", "-",
      path.join(f.appPath, "Contents/Info.plist")], { encoding: "utf8" }).trim(), version);
    assert.deepEqual(fs.readdirSync(f.root), [path.basename(f.file)]);
  });
}
