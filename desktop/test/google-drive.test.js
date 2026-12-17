const test = require("node:test");
const assert = require("node:assert/strict");
const { googleDriveDownloadUrl, fetchDriveFile } = require("../main/services/google-drive");

const SHARE = "https://drive.google.com/file/d/abc_123/view?usp=sharing&resourcekey=0-demo-key";
const DOWNLOAD = "https://drive.google.com/uc?export=download&id=abc_123&resourcekey=0-demo-key";
const ACTION = "https://drive.usercontent.google.com/download";
const FORM = `<form id="download-form" action="${ACTION}" method="get">
  <input type="submit" value="Download anyway">
  <input type="hidden" name="id" value="abc_123">
  <input name="export" value="download" type="hidden">
  <input type="hidden" name="authuser" value="0">
  <input type="hidden" name="confirm" value="t">
  <input type="hidden" name="uuid" value="example-uuid">
  <input type="hidden" name="at" value="example:123">
</form>`;

function html(text) {
  return new Response(text, { headers: { "content-type": "text/html; charset=utf-8" } });
}

test("public links retain only the Drive file ID and its resource key", () => {
  assert.equal(googleDriveDownloadUrl(SHARE), DOWNLOAD);
  assert.equal(googleDriveDownloadUrl(DOWNLOAD), DOWNLOAD);
  assert.equal(googleDriveDownloadUrl("https://drive.google.com/open?id=abc_123&resourcekey=0-demo-key&authuser=1"), DOWNLOAD);
  for (const link of [
    "http://drive.google.com/open?id=foo",
    "https:drive.google.com/open?id=foo",
    "https://@drive.google.com/open?id=foo",
    "https://user:password@drive.google.com/open?id=foo",
    "https://drive.google.com:444/open?id=foo",
    "https://drive.google.com.example.com/open?id=foo",
    "https://drive.google.com/drive/folders/foo?id=foo",
    "https://drive.google.com/open?id=foo&id=bar",
    "https://drive.google.com/file/d/abc%2Fdef/view",
    "https://drive.google.com/file/d/foo/view?id=other",
    "https://drive.google.com/open?id=abc\r\ndef",
    "https://drive.google.com/open?id=abc&resourcekey=key%26other"
  ]) assert.throws(() => googleDriveDownloadUrl(link), /Google Drive share link/);
});

test("anonymous Drive downloads follow only validated redirects and preserve streaming", async () => {
  const signal = new AbortController().signal;
  const destination = ACTION + "?id=abc_123&export=download";
  const payload = new Response("installer");
  const requests = [];
  const fetchImpl = async (url, options) => {
    requests.push({ url, options });
    return url === DOWNLOAD ? Response.redirect(destination) : payload;
  };
  assert.equal(await fetchDriveFile(SHARE, { fetchImpl, signal, installer: true }), payload);
  assert.equal(payload.bodyUsed, false);
  assert.deepEqual(requests.map(({ url }) => url), [DOWNLOAD, destination]);
  for (const { options } of requests) {
    assert.equal(options.signal, signal);
    assert.equal(options.redirect, "manual");
    assert.equal(options.credentials, "omit");
    assert.equal(options.cache, "no-store");
  }
});

test("redirects cannot send requests to sign-in pages, unrelated files or arbitrary hosts", async () => {
  for (const destination of [
    "https://accounts.google.com/ServiceLogin",
    "https://drive.usercontent.google.com.evil.example/download",
    "https://drive.usercontent.google.com:444/download",
    "https://user@drive.usercontent.google.com/download",
    "http://drive.usercontent.google.com/download",
    ACTION + "?id=other",
    ACTION + "?id=abc_123&id=other"
  ]) {
    let requests = 0;
    const fetchImpl = async () => { requests++; return Response.redirect(destination); };
    await assert.rejects(fetchDriveFile(SHARE, { fetchImpl }), /public file/);
    assert.equal(requests, 1);
  }
  await assert.rejects(fetchDriveFile(SHARE, { fetchImpl: async () => Response.redirect(DOWNLOAD) }), /Too many/);
});

test("a large installer can receive one same-file Drive confirmation with its original resource key", async () => {
  const requests = [];
  const fetchImpl = async (url) => {
    requests.push(url);
    return requests.length === 1 ? html(FORM) : new Response("data");
  };
  const result = await fetchDriveFile(SHARE, { fetchImpl, installer: true });
  assert.equal(await result.text(), "data");
  assert.equal(requests.length, 2);
  const target = new URL(requests[1]);
  assert.equal(target.origin + target.pathname, ACTION);
  assert.deepEqual(Object.fromEntries(target.searchParams), {
    id: "abc_123", export: "download", confirm: "t", uuid: "example-uuid", at: "example:123", resourcekey: "0-demo-key"
  });
});

test("Drive rejects HTML for manifests, unrelated or repeated forms, and oversized confirmation pages", async () => {
  for (const [page, installer] of [
    [FORM, false], ["<html>Sign in</html>", true], [FORM.replace(ACTION, "https://example.com/download"), true],
    [FORM.replace("abc_123", "other"), true], [FORM.replace("uuid", "acknowledgeAbuse"), true],
    [FORM.replace("get", "post"), true], [FORM + "x".repeat(65536), true]
  ]) {
    let count = 0;
    const fetchImpl = async () => { count++; return html(page); };
    await assert.rejects(fetchDriveFile(SHARE, { fetchImpl, installer }), /public file/);
    assert.equal(count, 1);
  }
  let count = 0;
  const fetchImpl = async () => { count++; return html(FORM); };
  await assert.rejects(fetchDriveFile(SHARE, { fetchImpl, installer: true }), /public file/);
  assert.equal(count, 2);
});

test("Drive errors preserve cancellation and describe quota and access failures without exposing links", async () => {
  for (const [status, message] of [[429, /limit reached/], [403, /public file/], [503, /Try again later/]]) {
    await assert.rejects(fetchDriveFile(SHARE, { fetchImpl: async () => new Response(null, { status }) }), message);
  }
  await assert.rejects(fetchDriveFile(SHARE, { fetchImpl: async (url) => { throw new Error(url); } }),
    (error) => !error.message.includes("abc_123") && error.message.includes("connection"));
  const abort = new DOMException("Cancelled", "AbortError");
  await assert.rejects(fetchDriveFile(SHARE, { fetchImpl: async () => { throw abort; } }), (error) => error === abort);
});
