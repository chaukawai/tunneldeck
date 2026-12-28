const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const test = require("node:test");
const { MacCompanionProxy, proxyForHost } = require("../main/services/mac-companion-proxy");
const { registeredApps } = require("../main/services/app-launcher");
const { TunnelManager } = require("../main/services/tunnel-manager");

const app = { companionProxy: true };
const tunnel = { mode: "app-only", healthy: true, pid: 923 };
const direct = "proxy #1\n<dictionary> {\n  ProxyAutoConfigEnable : 0\n}\n";
const local = `proxy #1
<dictionary> {
  HTTPEnable : 1
  HTTPPort : 25345
  HTTPProxy : 127.0.0.1
  HTTPSEnable : 1
  HTTPSPort : 25345
  HTTPSProxy : 127.0.0.1
}
`;
const other = direct.replace("Enable : 0", "Enable : 1");

function fixture() {
  const state = { prompts: [], guards: 0, ends: 0, installed: false };
  const service = new MacCompanionProxy({
    platform: "darwin",
    wait: async () => {},
    guard: () => {
      state.guards++;
      return { pid: 234, stdin: { end() {
        state.ends++;
        if (!state.stuck) state.installed = false;
      } } };
    },
    execute: async (command, args) => {
      if (command === "/usr/bin/osascript") {
        state.prompts.push(args);
        if (state.denied) throw Object.assign(new Error("private"), { stderr: "User canceled. (-128)" });
        state.installed = true;
        return {};
      }
      assert.equal(command, "/usr/sbin/scutil");
      assert.equal(args[0], "--proxy");
      const host = args[1];
      assert.ok(["chatgpt.com", "api.openai.com", "unrelated.invalid"].includes(host));
      const proxied = state.installed && (host !== "unrelated.invalid" || state.global) && host !== state.missing;
      return { stdout: "server = " + host + "\n\n" + (proxied ? local : state.existing || direct) };
    }
  });
  const enable = (confirm = () => true, pid = 923) => service.enable(app, tunnel, confirm, () => pid);
  return { service, state, enable };
}

test("Only macOS Codex desktop offers optional proxy routing during App only", async t => {
  const { service } = fixture();
  const exists = fs.existsSync;
  t.mock.method(fs, "existsSync", name => name === "/Applications/ChatGPT.app" || exists(name));
  const apps = registeredApps({ platform: "darwin" });
  assert.deepEqual(apps.filter(x => x.companionProxy).map(x => x.id), ["registered:codex"]);
  assert.equal((await service.status(app, tunnel)).name, "Skydive");
  assert.equal(await service.status({}, tunnel), null);
  assert.equal(await service.status(app, { ...tunnel, mode: "whole-device" }), null);
  assert.equal(await service.status(app, { ...tunnel, legacy: true }), null);
  assert.equal(await new MacCompanionProxy({ platform: "win32" }).status(app, tunnel), null);
  await assert.rejects(service.enable(app, { ...tunnel, healthy: false }, () => assert.fail()), /healthy/);
  await assert.rejects(service.enable(app, { ...tunnel, pid: "1; echo" }, () => assert.fail()), /healthy/);
});

test("Scoped proxy uses only temporary entries and verifies macOS routing before reporting success", async () => {
  const { service, enable, state } = fixture();
  assert.equal(await enable(), true);
  const [args] = state.prompts;
  assert.match(args[1], /quoted form.*argument/);
  assert.deepEqual(args.slice(3), ["tunneldeck", String(process.pid), "923", "234"]);
  assert.match(args[2], /d.add SupplementalMatchDomains \* chatgpt\.com api\.openai\.com\n/);
  assert.match(args[2], /add State:.*\/Proxies temporary/);
  assert.doesNotMatch(args[2], /networksetup|Setup:|Global\/Proxies|ProxyAutoConfig|DIRECT/);
  if (process.platform === "darwin") {
    assert.equal(spawnSync("/bin/sh", ["-n", "-c", args[2]]).status, 0);
  }
  assert.equal((await service.status({}, tunnel)).active, true);
  assert.equal((await service.status(app, { ...tunnel, pid: 900 })).active, false);
  await assert.rejects(enable(), /healthy/);
  await service.stop();
  await service.stop();
  assert.equal(state.ends, 1);
  assert.equal((await service.status(app, tunnel)).enabled, false);
});

test("Cancel, an occupied proxy or an unrelated listener cannot silently change macOS routes", async () => {
  const { enable, state, service } = fixture();
  assert.equal(await enable(() => false), false);
  await assert.rejects(enable(() => true, 999), /HTTP proxy changed/);
  state.existing = other;
  await assert.rejects(enable(), /macOS proxy settings/);
  assert.equal(state.guards, 0);
  assert.equal(state.prompts.length, 0);
  state.existing = null;
  state.denied = true;
  assert.equal(await enable(), false);
  assert.equal(state.ends, 1);
  assert.equal(service.session, null);
});

test("The macOS rule expires if any one of its three owner processes exits", {
  skip: process.platform !== "darwin"
}, async () => {
  const { enable, state } = fixture();
  await enable();
  // Exercise only the loop predicate. Never execute the network setup script.
  const condition = state.prompts[0][2].match(/while (.+); do/)[1];
  assert.match(condition, /^(?:kill -0 "\$[123]" 2>\/dev\/null(?: && )?)+$/);
  const owners = Array(3).fill(String(process.pid));
  const alive = args => spawnSync("/bin/sh", ["-c", condition, "test", ...args]).status === 0;
  assert.equal(alive(owners), true);
  for (let index = 0; index < owners.length; index++) {
    assert.equal(alive(owners.with(index, "2147483647")), false);
  }
});

test("Missing domain or unexpected global proxy closes the temporary session", async () => {
  for (const failure of [{ missing: "api.openai.com" }, { global: true }]) {
    const { enable, state, service } = fixture();
    Object.assign(state, failure);
    await assert.rejects(enable(), /did not confirm/);
    assert.equal(state.ends, 1);
    assert.equal(service.session, null);
  }
});

test("Stopping a tunnel waits for the temporary rule to disappear and allows a retry", async t => {
  const { service, state, enable } = fixture();
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "td-companion-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const manager = new TunnelManager({ userDataPath: home, projectRoot: home, platform: "darwin",
    portReady: () => false, listenerPid: () => null, beforeStop: () => service.stop() });
  await enable();
  state.stuck = true;
  await assert.rejects(manager.stop(), /confirm removal/);
  assert.ok(service.session);
  state.stuck = false;
  await manager.stop();
  assert.equal(service.session, null);
});

test("The primary macOS proxy must match both protocols and the fixed loopback port", () => {
  assert.equal(proxyForHost(direct), "direct");
  assert.equal(proxyForHost(other + local.replace("#1", "#2")), "other");
  assert.equal(proxyForHost(local.replace("25345", "8080")), "other");
  assert.equal(proxyForHost(local.replace("127.0.0.1", "192.0.2.5")), "other");
  assert.throws(() => proxyForHost("No proxy configuration available"));
});
