const assert = require("node:assert/strict");
const test = require("node:test");
const { findDriveInstallers, folderUrl } = require("../../scripts/drive-folder.mjs");

const version = "0.3.5";
const names = { mac: "TunnelDeck-0.3.5-universal.dmg", windows: "TunnelDeck Setup 0.3.5.exe" };
const folder = id => `https://drive.google.com/drive/folders/${id}`;
const link = id => `https://drive.google.com/file/d/${id}/view?usp=sharing`;
const row = (id, name) => `<tr data-selectable data-id="${id}"><td><div data-id="${id}"><span><strong class="item">${name}</strong></span></div></td></tr>`;
const packages = row("mac-123", names.mac) + row("windows_123", names.windows);
function fixture(pages) {
  const visited = [];
  const fetchImpl = async (url, options) => {
    assert.equal(options.credentials, "omit");
    assert.equal(options.redirect, "manual");
    assert.equal(options.cache, "no-store");
    const id = new URL(url).pathname.split("/").pop();
    visited.push(id);
    assert.ok(Object.hasOwn(pages, id));
    return new Response(pages[id], { headers: { "content-type": "text/html; charset=utf-8" } });
  };
  return { visited, find: id => findDriveInstallers(folder(id), version, names, { fetchImpl }) };
}

test("Drive release finds the exact version from the root, releases or version folder", async () => {
  const pages = {
    root: row("releases_id", "releases") + row("ignore", "latest.json"),
    releases_id: row("prev", "0.3.4") + row("next", "0.3.50") + row("release", version),
    release: row("wrong", names.mac + ".blockmap") + packages
  };
  for (const [i, id] of Object.keys(pages).entries()) {
    const f = fixture(pages);
    assert.deepEqual(await f.find(id), { mac: link("mac-123"), windows: link("windows_123") });
    assert.deepEqual(f.visited, Object.keys(pages).slice(i));
  }
});

test("Drive folder links require Google HTTPS, with only an optional resource key retained", () => {
  assert.equal(folderUrl("https://drive.google.com/drive/u/0/folders/F_1?usp=share&resourcekey=key-1"),
    folder("F_1") + "?resourcekey=key-1");
  for (const value of [link("x"), "https://drive.google.com.example.com/drive/folders/id",
    "http://drive.google.com/drive/folders/id", "https://user@drive.google.com/drive/folders/id",
    folder("id") + "?resourcekey=x&resourcekey=y", folder("bad%20id"), undefined]) {
    assert.throws(() => folderUrl(value), /folder link/);
  }
});

test("Drive discovery fails on wrong versions, duplicates, incomplete and private folders", async () => {
  await assert.rejects(fixture({ root: row("a","0.3.50") }).find("root"), /0\.3\.5/);
  await assert.rejects(fixture({ root: row("a", version) + row("b", version) }).find("root"), /Multiple/);
  await assert.rejects(fixture({ root: packages + row("other", names.windows) }).find("root"), /Multiple/);
  await assert.rejects(fixture({ root: row("one", names.mac) }).find("root"), /Missing/);
  await assert.rejects(findDriveInstallers(folder("private"), version, names, {
    fetchImpl: async () => Response.redirect("https://accounts.google.com/")
  }), /anonymously/);
});
