const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const path = require("node:path").win32;
const { PassThrough } = require("node:stream");
const test = require("node:test");
const { prepareWindowsUpdate } = require("../main/services/windows-update");

const profile = "C:\\Users\\Lee & Co '測試'";
const app = path.join(profile, "AppData", "Local", "Programs", "TunnelDeck", "TunnelDeck.exe");
const userDataPath = path.join(profile, "AppData", "Roaming", "TunnelDeck");
const file = path.join(userDataPath, "runtime", "updates", "TunnelDeck Setup 0.4.0.exe");

function fixture() {
  const calls = [];
  const child = Object.assign(new EventEmitter(), {
    stdout: new PassThrough(),
    unref() { this.unreferenced = true; },
    kill() { this.killed = true; }
  });
  const options = {
    execPath: app, userDataPath, file, version: "0.4.0", sha256: "6b".repeat(32), pid: 715,
    environment: { SystemRoot: "C:\\Windows" },
    files: {
      async lstat(filename) {
        if (filename !== file && filename !== path.join(path.dirname(app), "Uninstall TunnelDeck.exe")) throw new Error("ENOENT");
        return { isFile: () => true, nlink: 1 };
      },
      async realpath(p) { return p; },
      async readFile(filename) {
        assert.equal(filename, file + ":Zone.Identifier");
        return "[ZoneTransfer]\r\nZoneId=3\r\n";
      }
    },
    spawnImpl(command, args, options) {
      calls.push({ command, args, options });
      return child;
    }
  };
  return { child, calls, options };
}

test("Windows arms the per-user NSIS update only after a readiness acknowledgement", async () => {
  const { options, child, calls } = fixture();
  const handoff = await prepareWindowsUpdate(options);
  assert.equal(calls.length, 0);
  let ready = false;
  const launched = handoff.launch().then(() => { ready = true; });
  assert.equal(calls.length, 1);
  const { command, args, options: spawn } = calls[0];
  assert.equal(command, "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe");
  assert.equal(spawn.cwd, path.dirname(file));
  assert.equal(spawn.shell, false);
  assert.equal(spawn.detached, true);
  assert.equal(spawn.env.TD_UPDATE_FILE, file);
  assert.equal(spawn.env.TD_UPDATE_APP, app);
  assert.equal(spawn.env.TD_UPDATE_PID, String(options.pid));
  assert.equal(spawn.env.TD_UPDATE_SHA256, options.sha256);
  assert.ok(!args.join(" ").includes(profile));
  assert.doesNotMatch(args.join(" "), /-ExecutionPolicy|RunAs|Unblock-File|\/S\b|Stop-Process|taskkill/i);
  const script = args.at(-1);
  assert.match(script, /UseShellExecute = \$true/);
  assert.match(script, /Verb = 'open'/);
  assert.match(script, /'--updated --force-run'/);
  assert.match(script, /ComputeHash\(\$locked\)[\s\S]+WriteLine\('READY'\)[\s\S]+WaitForExit\(60000\)[\s\S]+::Start\(\$setup\)/);
  child.stdout.write("REA");
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(ready, false);
  child.stdout.write("DY\r\n");
  await launched;
  assert.equal(ready, true);
  assert.equal(child.unreferenced, true);
  assert.equal(child.killed, undefined);
  await assert.rejects(handoff.launch(), /no longer pending/);
  assert.equal(calls.length, 1);
});

test("Windows cancellation before launch leaves the app and installer untouched", async () => {
  const { options, calls } = fixture();
  const handoff = await prepareWindowsUpdate(options);
  await handoff.cancel();
  await assert.rejects(handoff.launch(), /no longer pending/);
  assert.equal(calls.length, 0);
});

test("Windows rejects substituted installers, links, bad paths and missing origin metadata", async () => {
  const { options, calls } = fixture();
  for (const overrides of [
    { version: "../0.4.0" }, { sha256: "" }, { file: path.join(userDataPath, path.basename(file)) },
    { file: file + ".cmd" }, { file: file + ":alternate-stream" },
    { files: { ...options.files, realpath: async () => "D:\\elsewhere" } },
    { files: { ...options.files, lstat: async () => ({ isFile: () => false, nlink: 1 }) } },
    { files: { ...options.files, lstat: async () => ({ isFile: () => true, nlink: 2 }) } },
    { files: { ...options.files, readFile: async () => "[ZoneTransfer]\r\nZoneId=0\r\n" } }
  ]) {
    await assert.rejects(prepareWindowsUpdate({ ...options, ...overrides }), error => error.invalidInstaller && !error.manualFallback);
  }
  assert.equal(calls.length, 0);
});

test("An unpacked Windows app can offer the verified manual installer instead", async () => {
  const { options, calls } = fixture();
  options.execPath = "C:\\temp\\win-unpacked\\TunnelDeck.exe";
  await assert.rejects(prepareWindowsUpdate(options), { manualFallback: true });
  assert.equal(calls.length, 0);
});

test("Windows launch failures keep the main app open without disclosing paths", async () => {
  for (const event of ["throw", "error", "exit", "timeout", "integrity"]) {
    const { options, child } = fixture();
    if (event === "throw") options.spawnImpl = () => { throw new Error(file); };
    if (event === "timeout") options.timeout = 10;
    const handoff = await prepareWindowsUpdate(options);
    const launched = handoff.launch();
    if (event === "error") child.emit("error", new Error(file));
    if (event === "exit") child.emit("exit", 1);
    if (event === "integrity") child.emit("exit", 42);
    await assert.rejects(launched, error => {
      assert.equal(error.message.includes(profile), false);
      assert.equal(Boolean(error.manualFallback), event !== "integrity");
      assert.equal(Boolean(error.invalidInstaller), event === "integrity");
      return true;
    });
    if (event === "timeout") assert.equal(child.killed, true);
  }
});
