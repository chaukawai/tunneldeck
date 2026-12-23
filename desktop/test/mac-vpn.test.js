const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { createHash } = require("node:crypto");
const { execFileSync } = require("node:child_process");
const { MacVpnAdapter } = require("../main/services/mac-vpn-adapter");
const { WholeDeviceVpnService, wholeDeviceConfig } = require("../main/services/whole-device-vpn-service");
const { WireGuardInstallService } = require("../main/services/wireguard-install-service");

const profileText = `[Interface]
PrivateKey = ${"A".repeat(43)}=
Address = 10.14.0.2/16, fd00::1/128
DNS = 1.1.1.1
MTU = 1420
[Peer]
PublicKey = ${"B".repeat(43)}=
AllowedIPs = 10.0.0.0/8
Endpoint = [2001:db8::1]:51820
`;

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "TunnelDeck's VPN "));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const profile = { id: "test", configPath: path.join(root, "profile.conf") };
  fs.writeFileSync(profile.configPath, profileText);
  const events = [];
  const network = { device: null, broken: null, online: true, cancel: false };
  const adapter = new MacVpnAdapter({
    isExecutable: () => true,
    readInterface: async () => network.device,
    execute: async (command, args) => {
      events.push({ command, args });
      if (command === "/usr/bin/osascript") {
        if (network.cancel) throw new Error(profileText);
        network.device = args[5] === "up" ? "utun16" : null;
      } else if (command === "/sbin/route") {
        return { stdout: `   interface: ${network.broken === args.at(-1) ? "en0" : network.device}\n` };
      } else if (command === "/usr/bin/curl") {
        if (!network.online) throw new Error("offline");
        return { stdout: "198.51.100.10" };
      } else assert.fail(command);
    }
  });
  const service = new WholeDeviceVpnService({ userDataPath: root, adapter, attempts: 2, wait: async () => {} });
  return { root, profile, adapter, events, network, service };
}

test("macOS detects complete Homebrew toolsets and cannot invoke the Windows installer", async (t) => {
  const { root, adapter, service, profile, events } = fixture(t);
  for (const prefix of ["/usr/local/bin", "/opt/homebrew/bin"]) {
    adapter.isExecutable = (file) => file.startsWith(prefix + "/");
    assert.equal(adapter.findTools(), prefix);
  }
  adapter.isExecutable = (file) => !file.endsWith("wireguard-go");
  assert.equal(adapter.availability().automaticInstall, false);
  assert.throws(() => service.prepare(profile), /brew install wireguard-tools/);
  const installer = new WireGuardInstallService({ userDataPath: root, adapter, fetchImpl: () => assert.fail("unexpected download") });
  await assert.rejects(installer.install(), /available on Windows/);
  assert.deepEqual(events, []);
});

test("macOS authorizes a short, owned name with a pinned config and no credentials in arguments", async (t) => {
  const { root, profile, adapter, service, events } = fixture(t);
  assert.match(service.name, /^td-[a-f0-9]{12}$/);
  await assert.rejects(adapter.remove("../other"), /Invalid/);
  await assert.rejects(adapter.change("anything", service.name), /Invalid/);
  assert.equal((await service.start(profile)).healthy, true);
  const { command, args } = events[0];
  assert.equal(command, "/usr/bin/osascript");
  assert.match(args[1], /quoted form/);
  assert.match(args[1], /with administrator privileges/);
  assert.doesNotMatch(args.join(" "), /PrivateKey|PublicKey|Address =/);
  assert.deepEqual(args.slice(5), ["up", service.name, service.configPath,
    createHash("sha256").update(wholeDeviceConfig(profileText)).digest("hex")]);
  assert.equal(fs.readFileSync(profile.configPath, "utf8"), profileText);
  const recovered = new WholeDeviceVpnService({ userDataPath: root, adapter });
  assert.equal((await recovered.status()).healthy, true);
  assert.equal((await recovered.stop()).running, false);
  assert.deepEqual(events.at(-1).args.slice(5), ["down", service.name]);
  assert.equal(fs.existsSync(service.configPath), false);
});

test("macOS checks both halves of both address families and binds egress to the owned utun", async (t) => {
  const { service, adapter, events, network } = fixture(t);
  const status = () => adapter.status(service.name);
  network.device = "utun1; anything";
  assert.equal((await status()).healthy, false);
  assert.equal(events.length, 0);
  network.device = "utun16";
  assert.equal((await status()).healthy, true);
  assert.equal((await status()).healthy, true);
  const probes = events.filter(({ command }) => command === "/usr/bin/curl");
  assert.equal(probes.length, 1);
  assert.ok(probes[0].args.includes("if!utun16"));
  assert.ok(probes[0].args.includes("--noproxy"));
  for (network.broken of ["1.1.1.1", "208.67.222.222", "2606:4700:4700::1111", "8000::1"]) {
    assert.equal((await status()).healthy, false);
  }
  network.broken = null;
  network.online = false;
  assert.equal((await status()).healthy, false);
});

test("macOS cancellation redacts errors and preserves recovery only for an active tunnel", async (t) => {
  const { network, service, profile } = fixture(t);
  network.cancel = true;
  await assert.rejects(service.start(profile), (error) => /administrator/.test(error.message) && !error.message.includes("PrivateKey"));
  assert.equal(service.readState(), null);
  network.cancel = false;
  await service.start(profile);
  network.cancel = true;
  await assert.rejects(service.stop(), /could not stop/);
  assert.equal(service.readState().profileId, profile.id);
  network.cancel = false;
  await service.stop();
  network.online = false;
  await assert.rejects(service.start(profile), /could not reach/);
  assert.equal(network.device, null);
  assert.equal(service.readState(), null);
});

test("invalid WireGuard fields are rejected before elevation", () => {
  for (const [from, to] of [
    ["10.14.0.2/16", "bogus/33"], ["fd00::1/128", "fd00::1/129"], ["1420", "1420; echo unsafe"],
    ["51820", "65536"], ["[2001:db8::1]", "bad*host"], ["DNS =", "PostUp = echo unsafe\nDNS ="]
  ]) assert.throws(() => wholeDeviceConfig(profileText.replace(from, to)), /Whole-device VPN/);
});

test("macOS shell verifies the private snapshot before calling wg-quick", { skip: process.platform !== "darwin" }, async (t) => {
  const { root, adapter, service } = fixture(t);
  // Run as the current user, with an isolated marker and a fake wg-quick only.
  const marker = path.join(root, service.name + ".name");
  fs.symlinkSync("/bin/bash", path.join(root, "bash"));
  fs.writeFileSync(path.join(root, "wg-quick"), 'test "$1" = up && test -s "$2" && echo utun16 > "$marker"\n');
  let script;
  adapter.execute = async (_file, args) => { script = args[2]; };
  const config = wholeDeviceConfig(profileText);
  await adapter.install(service.name, service.configPath, config);
  const source = script.replace('marker="/var/run/wireguard/$name.name"', 'export marker="$bin/$name.name"');
  const run = () => execFileSync("/bin/sh", ["-c", source, "tunneldeck", root, "up", service.name,
    service.configPath, createHash("sha256").update(config).digest("hex")]);
  fs.mkdirSync(path.dirname(service.configPath), { recursive: true });
  fs.writeFileSync(service.configPath, config + "PostUp = unsafe\n");
  assert.throws(run);
  assert.equal(fs.existsSync(marker), false);
  fs.writeFileSync(service.configPath, config);
  run();
  assert.equal(fs.readFileSync(marker, "utf8").trim(), "utun16");
});
