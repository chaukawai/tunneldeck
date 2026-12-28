const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { wholeDeviceConfig, WholeDeviceVpnService } = require("../main/services/whole-device-vpn-service");
const { RoutingService } = require("../main/services/routing-service");
const { WindowsVpnAdapter, psLiteral } = require("../main/services/windows-vpn-adapter");
const { launch } = require("../main/services/app-launcher");

const config = `[Interface]
PrivateKey = ${"A".repeat(43)}=
Address = 10.14.0.2/16
DNS = 1.1.1.1, 2606:4700:4700::1111

[Peer]
PublicKey = ${"B".repeat(43)}=
AllowedIPs = 10.0.0.0/8
Endpoint = vpn.example.test:51820
PersistentKeepalive = 25
`;

function temporary(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tunneldeck-routing-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

function nativeFixture(t) {
  const root = temporary(t);
  const profile = { id: "profile-a", configPath: path.join(root, "profile.conf") };
  fs.writeFileSync(profile.configPath, config);
  const adapter = {
    current: { exists: false, running: false, healthy: false },
    availability: () => ({ supported: true, available: true }),
    status: async function () { return this.current; },
    install: async function () { this.current = { exists: true, running: true, healthy: true }; },
    remove: async function () { this.current = { exists: false, running: false, healthy: false }; }
  };
  const service = new WholeDeviceVpnService({ userDataPath: root, adapter, attempts: 2, wait: async () => {} });
  return { root, profile, adapter, service };
}

test("Whole-device config uses both default routes without changing the imported profile", (t) => {
  const { profile, service } = nativeFixture(t);
  const result = service.prepare(profile);
  assert.match(result, /AllowedIPs = 0\.0\.0\.0\/0, ::\/0/);
  assert.match(result, /DNS = 1\.1\.1\.1, 2606:4700:4700::1111/);
  assert.equal(fs.readFileSync(profile.configPath, "utf8"), config);
});

test("Whole-device config rejects hooks, multiple peers, missing DNS and invalid DNS", () => {
  for (const contents of [
    config.replace("DNS =", "PostUp = arbitrary-command\nDNS ="),
    `${config}\n[Peer]\nPublicKey = ${"C".repeat(43)}=\n`,
    config.replace(/^DNS = .*\n/m, ""),
    config.replace("1.1.1.1, 2606:4700:4700::1111", "vpn-dns.example"),
    config.replace("Address =", "PrivateKey = duplicate\nAddress =")
  ]) assert.throws(() => wholeDeviceConfig(contents), /Whole-device VPN/);
});

test("Native VPN stores ownership before install and removes all generated state on stop", async (t) => {
  const { service, adapter, profile } = nativeFixture(t);
  let ownedAtInstall = false;
  const install = adapter.install.bind(adapter);
  adapter.install = async () => {
    ownedAtInstall = service.readState()?.profileId === profile.id;
    await install();
  };
  assert.equal((await service.start(profile)).healthy, true);
  assert.equal(ownedAtInstall, true);
  if (process.platform !== "win32") assert.equal(fs.statSync(service.configPath).mode & 0o777, 0o600);
  assert.equal((await service.stop()).running, false);
  assert.equal(fs.existsSync(service.configPath), false);
  assert.equal(service.readState(), null);
});

test("Cancelled elevation cleans pending state without claiming a VPN connection", async (t) => {
  const { service, adapter, profile } = nativeFixture(t);
  adapter.install = async () => { throw new Error("authorization cancelled"); };
  await assert.rejects(service.start(profile), /authorization cancelled/);
  assert.equal((await service.status()).running, false);
  assert.equal(service.readState(), null);
});

test("Partial install that cannot be removed keeps recovery data and never reports healthy", async (t) => {
  const { service, adapter, profile } = nativeFixture(t);
  adapter.install = async () => {
    adapter.current = { exists: true, running: false, healthy: false };
    throw new Error("install failed");
  };
  adapter.remove = async () => { throw new Error("removal denied"); };
  await assert.rejects(service.start(profile), /Cleanup also failed/);
  const state = await service.status();
  assert.equal(state.running, true);
  assert.equal(state.healthy, false);
  assert.equal(state.recoveryRequired, true);
  assert.equal(service.readState().profileId, profile.id);
});

test("A restarted service finds its owned native route and can remove it", async (t) => {
  const { root, service, adapter, profile } = nativeFixture(t);
  await service.start(profile);
  const recovered = new WholeDeviceVpnService({ userDataPath: root, adapter, attempts: 2, wait: async () => {} });
  assert.equal((await recovered.status()).profileId, profile.id);
  assert.equal((await recovered.stop()).running, false);
});

test("Native service ownership and status uncertainty fail closed", async (t) => {
  const { service, adapter, profile } = nativeFixture(t);
  adapter.current = { exists: true, running: true, healthy: true };
  await assert.rejects(service.stop(), /without TunnelDeck ownership/);
  await assert.rejects(service.start(profile), /needs to be stopped/);
  adapter.status = async () => { throw new Error("query failed"); };
  await assert.rejects(service.start(profile), /status is unavailable/);
});

function routingFixture(t) {
  const root = temporary(t);
  const events = [];
  const profile = { id: "a" };
  function transport(name) {
    return {
      current: { running: false, healthy: false, profileId: null, supported: true, available: true },
      status: async function () { return { ...this.current }; },
      prepare: () => events.push(`${name}:prepare`),
      start: async function (selected) {
        events.push(`${name}:start:${selected.id}`);
        this.current = { ...this.current, running: true, healthy: true, profileId: selected.id };
      },
      stop: async function () {
        events.push(`${name}:stop`);
        this.current = { ...this.current, running: false, healthy: false, profileId: null };
      }
    };
  }
  const appTunnel = transport("app");
  const wholeDevice = transport("whole");
  const routing = new RoutingService({ userDataPath: root, appTunnel, wholeDevice });
  return { root, profile, events, appTunnel, wholeDevice, routing };
}

test("Choosing an idle routing scope only persists a preference", async (t) => {
  const { root, events, routing, appTunnel, wholeDevice } = routingFixture(t);
  await routing.change("whole-device");
  assert.deepEqual(events, []);
  assert.equal((await routing.status()).mode, "whole-device");
  const reopened = new RoutingService({ userDataPath: root, appTunnel, wholeDevice });
  assert.equal((await reopened.status()).mode, "whole-device");
  await assert.rejects(routing.change("all; arbitrary command"), /Choose App only/);
});

test("Live mode switches never run proxy and native WireGuard transports together", async (t) => {
  const { routing, events, profile, wholeDevice, appTunnel } = routingFixture(t);
  await routing.start(profile);
  events.length = 0;
  await routing.change("whole-device", profile);
  assert.deepEqual(events, ["whole:prepare", "app:stop", "whole:start:a"]);
  assert.equal(appTunnel.current.running, false);
  events.length = 0;
  await routing.change("app-only", profile);
  assert.deepEqual(events, ["whole:stop", "app:start:a"]);
  assert.equal(wholeDevice.current.running, false);
});

test("Missing native prerequisite preserves an existing app-only connection", async (t) => {
  const { routing, events, profile, wholeDevice, appTunnel } = routingFixture(t);
  await routing.start(profile);
  events.length = 0;
  wholeDevice.prepare = () => { throw new Error("Install WireGuard"); };
  await assert.rejects(routing.change("whole-device", profile), /Install WireGuard/);
  assert.deepEqual(events, []);
  assert.equal(appTunnel.current.healthy, true);
  assert.equal((await routing.status()).mode, "app-only");
});

test("Failed native start restores the previous app route", async (t) => {
  const { routing, events, profile, wholeDevice } = routingFixture(t);
  await routing.start(profile);
  events.length = 0;
  wholeDevice.start = async () => { throw new Error("authorization cancelled"); };
  await assert.rejects(routing.change("whole-device", profile), /authorization cancelled/);
  assert.deepEqual(events, ["whole:prepare", "app:stop", "app:start:a"]);
  assert.equal((await routing.status()).mode, "app-only");
  assert.equal((await routing.status()).healthy, true);
});

test("Uncertain native state prevents starting or restoring a second transport", async (t) => {
  const { routing, events, profile, wholeDevice } = routingFixture(t);
  await routing.start(profile);
  events.length = 0;
  wholeDevice.start = async () => {
    wholeDevice.current.queryFailed = true;
    throw new Error("Lost VPN status");
  };
  await assert.rejects(routing.change("whole-device", profile), /Lost VPN status/);
  await routing.change("app-only");
  await assert.rejects(routing.start(profile), /status is unavailable/);
  assert.deepEqual(events, ["whole:prepare", "app:stop"]);
});

test("Failed native cleanup blocks app-only fallback and preserves actual scope", async (t) => {
  const { routing, events, profile, wholeDevice } = routingFixture(t);
  await routing.start(profile);
  events.length = 0;
  wholeDevice.start = async () => {
    wholeDevice.current = { ...wholeDevice.current, running: true, healthy: false, profileId: "a" };
    throw new Error("Cleanup failed");
  };
  await assert.rejects(routing.change("whole-device", profile), /Cleanup failed/);
  assert.deepEqual(events, ["whole:prepare", "app:stop"]);
  assert.equal((await routing.status()).mode, "whole-device");
  wholeDevice.stop = async () => { throw new Error("removal cancelled"); };
  await assert.rejects(routing.change("app-only", profile), /removal cancelled/);
  assert.equal((await routing.status()).mode, "whole-device");
});

test("Profile switch failure restores the previous profile in the same scope", async (t) => {
  const { routing, profile, appTunnel } = routingFixture(t);
  await routing.start(profile);
  const start = appTunnel.start.bind(appTunnel);
  appTunnel.start = async (selected) => {
    if (selected.id === "b") throw new Error("bad profile");
    return start(selected);
  };
  await assert.rejects(routing.switch({ id: "b" }, profile), /bad profile/);
  assert.equal((await routing.status()).profileId, "a");
  assert.equal((await routing.status()).healthy, true);
});

test("Concurrent route changes and legacy route takeover are rejected", async (t) => {
  const { routing, profile, appTunnel } = routingFixture(t);
  let release;
  appTunnel.start = () => new Promise((resolve) => { release = resolve; });
  const pending = routing.start(profile);
  await new Promise((resolve) => setImmediate(resolve));
  await assert.rejects(routing.change("whole-device", profile), /already in progress/);
  release();
  await pending;
  appTunnel.current = { ...appTunnel.current, running: true, legacy: true, profileId: "a" };
  await assert.rejects(routing.change("whole-device", profile), /legacy TunnelDeck/);
});

test("Whole-device desktop launch does not inject local proxy flags or environment", async (t) => {
  const root = temporary(t);
  const executable = path.join(root, "Example.exe");
  fs.writeFileSync(executable, "fixture");
  let invocation;
  await launch({ path: executable, displayName: "Example", launchMode: "desktop" }, {
    platform: "win32", routingMode: "whole-device",
    runningCheck: () => false,
    processSpawner: async (...args) => { invocation = args; }
  });
  assert.deepEqual(invocation[1], []);
  assert.equal(invocation[2].env.HTTP_PROXY, process.env.HTTP_PROXY);
  assert.equal(invocation[2].env.ALL_PROXY, process.env.ALL_PROXY);
});

test("Windows health requires both default routes and a successful egress probe", async () => {
  let probeCount = 0;
  let routed = true;
  const adapter = new WindowsVpnAdapter({
    platform: "win32",
    execute: async () => JSON.stringify({ exists: true, running: true, routed }),
    fetchImpl: async () => { probeCount++; return { ok: true, json: async () => ({ ip: "198.51.100.1" }) }; }
  });
  assert.equal((await adapter.status("TunnelDeck-aabbccddeeff")).healthy, true);
  assert.equal((await adapter.status("TunnelDeck-aabbccddeeff")).healthy, true);
  assert.equal(probeCount, 1);
  routed = false;
  assert.equal((await adapter.status("TunnelDeck-aabbccddeeff")).healthy, false);
  const offline = new WindowsVpnAdapter({ platform: "win32", execute: adapter.execute, fetchImpl: async () => { throw new Error("offline"); } });
  routed = true;
  assert.equal((await offline.status("TunnelDeck-aabbccddeeff")).healthy, false);
});

test("Windows adapter uses an encoded, narrowly scoped elevated action and verifies the signer", async (t) => {
  const root = temporary(t);
  const executable = path.join(root, "wireguard.exe");
  fs.writeFileSync(executable, "signed fixture");
  let command;
  let script;
  const adapter = new WindowsVpnAdapter({ platform: "win32", execute: async (file, args) => {
    command = file;
    script = Buffer.from(args.at(-1), "base64").toString("utf16le");
    return "";
  } });
  adapter.binaryPath = executable;
  await adapter.install("TunnelDeck-aabbccddeeff", "C:\\User's data\\tunnel.conf");
  assert.match(command, /System32\\WindowsPowerShell\\v1\.0\\powershell\.exe$/);
  assert.match(script, /-Verb RunAs -Wait -PassThru/);
  const inner = script.match(/FromBase64String\('([^']+)'\)/)[1];
  const action = Buffer.from(inner, "base64").toString("utf16le");
  assert.match(action, /Get-AuthenticodeSignature/);
  assert.match(action, /WireGuard LLC/);
  assert.match(action, /SetAccessRuleProtection\(\$true, \$false\)/);
  assert.match(action, /C:\\User''s data\\tunnel\.conf/);
  assert.match(action, /'\/installtunnelservice'/);
  await assert.rejects(adapter.change("run anything", "TunnelDeck-aabbccddeeff"), /invalid/);
  assert.equal(psLiteral("a'b"), "'a''b'");
});
