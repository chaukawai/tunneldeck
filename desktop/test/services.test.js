const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { ConfigStore } = require("../main/services/config-store");
const { AppStore } = require("../main/services/app-store");

const validConfig = `[Interface]
PrivateKey = ${"A".repeat(43)}=
Address = 10.14.0.2/16

[Peer]
PublicKey = ${"B".repeat(43)}=
AllowedIPs = 0.0.0.0/0, ::/0
Endpoint = vpn.example.test:51820
`;

function temporaryDirectory(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "tunneldeck-test-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return directory;
}

test("ConfigStore imports, persists and removes a validated WireGuard config", (t) => {
  const root = temporaryDirectory(t);
  const source = path.join(root, "Hong Kong.conf");
  fs.writeFileSync(source, validConfig);
  const store = new ConfigStore(path.join(root, "user-data"));
  const profile = store.import(source);

  assert.equal(profile.label, "Hong Kong");
  assert.equal(store.load().length, 1);
  assert.equal(fs.readFileSync(profile.configPath, "utf8"), validConfig);

  store.remove(profile.id);
  assert.deepEqual(store.load(), []);
  assert.equal(fs.existsSync(profile.configPath), false);
});

test("ConfigStore rejects wrong extensions and incomplete configs", (t) => {
  const root = temporaryDirectory(t);
  const store = new ConfigStore(path.join(root, "user-data"));
  const wrongExtension = path.join(root, "profile.txt");
  const incomplete = path.join(root, "incomplete.conf");
  fs.writeFileSync(wrongExtension, validConfig);
  fs.writeFileSync(incomplete, "[Interface]\nAddress = 10.0.0.2/24\n");

  assert.throws(() => store.import(wrongExtension), /WireGuard \.conf/);
  assert.throws(() => store.import(incomplete), /not a complete WireGuard config/);
});

test("AppStore persists one entry per custom application", (t) => {
  const root = temporaryDirectory(t);
  const userData = path.join(root, "user-data");
  fs.mkdirSync(userData);
  const selectedPath = process.platform === "darwin"
    ? path.join(root, "Example.app")
    : path.join(root, "Example.exe");
  if (process.platform === "darwin") fs.mkdirSync(selectedPath);
  else fs.writeFileSync(selectedPath, "test");

  const store = new AppStore(userData);
  const first = store.add(selectedPath);
  const duplicate = store.add(selectedPath);

  assert.equal(first.id, duplicate.id);
  assert.equal(store.load().length, 1);
  store.remove(first.id);
  assert.deepEqual(store.load(), []);
});
