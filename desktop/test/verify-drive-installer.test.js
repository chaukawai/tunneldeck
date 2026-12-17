const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const test = require("node:test");
const { verifyDriveInstaller } = require("../../scripts/verify-drive-installer.mjs");

const bytes = Buffer.from("verified installer");
const entry = {
  file: "releases/0.3.5/TunnelDeck-0.3.5-universal.dmg",
  size: bytes.length,
  sha256: createHash("sha256").update(bytes).digest("hex"),
  url: "https://drive.google.com/file/d/installer/view?resourcekey=private-key"
};

test("publisher verifies a streamed anonymous Drive installer using the client confirmation flow", async () => {
  const requests = [];
  const fetchImpl = async (url, options) => {
    requests.push({ url, options });
    if (requests.length === 1) {
      return new Response(`<form id="download-form" method="get" action="https://drive.usercontent.google.com/download">
        <input type="hidden" name="id" value="installer">
        <input type="hidden" name="export" value="download">
        <input type="hidden" name="confirm" value="t"></form>`, { headers: { "content-type": "text/html" } });
    }
    return new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(bytes.subarray(0, 5));
        controller.enqueue(bytes.subarray(5));
        controller.close();
      }
    }));
  };
  await verifyDriveInstaller(entry, { fetchImpl });
  assert.equal(requests.length, 2);
  for (const { options } of requests) {
    assert.equal(options.credentials, "omit");
    assert.equal(options.redirect, "manual");
    assert.ok(options.signal instanceof AbortSignal);
    assert.equal(options.signal, requests[0].options.signal);
  }
});

test("publisher cancels oversized Drive downloads with or without a declared length", async () => {
  for (const headers of [{}, { "content-length": String(bytes.length + 1) }]) {
    let cancelled = false;
    const body = new ReadableStream({
      pull(controller) { controller.enqueue(bytes); },
      cancel() { cancelled = true; }
    });
    await assert.rejects(verifyDriveInstaller(entry, {
      fetchImpl: async () => new Response(body, { headers })
    }), /macOS.*size/);
    assert.equal(cancelled, true);
  }
});

test("publisher rejects missing, truncated or same-size modified bytes and invalid local metadata", async () => {
  const windows = { ...entry, file: "releases/0.3.5/TunnelDeck Setup 0.3.5.exe" };
  for (const payload of [null, bytes.subarray(1), Buffer.alloc(bytes.length)]) {
    await assert.rejects(verifyDriveInstaller(windows, {
      fetchImpl: async () => new Response(payload, { headers: { "content-length": String(bytes.length) } })
    }), /Windows.*SHA-256/);
  }
  await assert.rejects(verifyDriveInstaller({ ...entry, size: 0 }, { fetchImpl: assert.fail }), /metadata/);
});

test("publisher reports timeouts and interrupted transfers without disclosing Drive links", async () => {
  for (const [fetchImpl, reason] of [
    [async () => { throw new DOMException(entry.url, "AbortError"); }, /timed out/],
    [async () => new Response(null, { status: 403 }), /Drive sharing/],
    [async () => new Response(new ReadableStream({
      start(controller) { controller.error(new Error(entry.url)); }
    })), /connection/]
  ]) {
    await assert.rejects(verifyDriveInstaller(entry, { fetchImpl }), (error) => {
      assert.match(error.message, reason);
      assert.doesNotMatch(error.message, /private-key|drive\.google\.com/);
      return true;
    });
  }
});
