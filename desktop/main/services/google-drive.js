const MAX_REDIRECTS = 5;
const MAX_CONFIRM_BYTES = 64 * 1024;
const DOWNLOAD_ACTION = "https://drive.usercontent.google.com/download";
const LINK_ERROR = "Use the HTTPS Google Drive share link for an individual file.";
const ACCESS_ERROR = "Google Drive did not provide a public file. Check that anyone with the link can download it.";
const TOKEN = /^[A-Za-z0-9_-]{1,256}$/;

function secureUrl(url) {
  return url?.protocol === "https:" && !url.port && !url.username && !url.password;
}

function googleDriveDownloadUrl(value) {
  if (typeof value !== "string" || value.length > 4096 || /[\x00-\x20\\]/.test(value) ||
      !/^https:\/\/drive\.google\.com(?::443)?\//i.test(value)) throw new Error(LINK_ERROR);
  const url = URL.parse(value);
  if (!url) throw new Error(LINK_ERROR);
  const match = url.pathname.match(/^\/file\/(?:u\/\d+\/)?d\/([A-Za-z0-9_-]+)(?:\/view|\/edit)?\/?$/);
  const ids = url.searchParams.getAll("id");
  let id = "";
  if (match && !ids.length) id = match[1];
  if (["/open", "/uc"].includes(url.pathname) && ids.length === 1) id = ids[0];
  const keys = url.searchParams.getAll("resourcekey");
  if (!TOKEN.test(id) || keys.length > 1 || (keys.length && !TOKEN.test(keys[0]))) throw new Error(LINK_ERROR);
  return `https://drive.google.com/uc?export=download&id=${id}${keys.length ? `&resourcekey=${keys[0]}` : ""}`;
}

function redirectTarget(location, current, fileId) {
  const target = location && URL.parse(location, current);
  if (!secureUrl(target)) throw new Error(ACCESS_ERROR);
  const ids = target.searchParams.getAll("id");
  if (ids.length > 1 || (ids.length && ids[0] !== fileId)) throw new Error(ACCESS_ERROR);
  if (target.hostname === "drive.google.com" && target.pathname === "/uc") return target;
  if (target.hostname === "drive.usercontent.google.com" && /^\/(?:u\/\d+\/)?(?:uc|download)$/.test(target.pathname)) return target;
  if (/^doc-[a-z0-9-]+-docs\.googleusercontent\.com$/.test(target.hostname) && target.pathname.startsWith("/docs/")) return target;
  throw new Error(ACCESS_ERROR);
}

async function confirmationPage(response) {
  if (Number(response.headers.get("content-length")) > MAX_CONFIRM_BYTES || !response.body) {
    await response.body?.cancel();
    throw new Error(ACCESS_ERROR);
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > MAX_CONFIRM_BYTES) throw new Error(ACCESS_ERROR);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function attributes(tag) {
  return Object.fromEntries(Array.from(tag.matchAll(/\s([\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g),
    ([, name, doubleQuoted, singleQuoted]) => [name, doubleQuoted ?? singleQuoted]));
}

// Drive asks for confirmation on large files. Never run page scripts or submit an arbitrary form.
function confirmedDownload(html, original) {
  const form = html.match(/<form\b([^>]*)>([\s\S]*?)<\/form>/i);
  if (!form) throw new Error(ACCESS_ERROR);
  const { id, action, method } = attributes(form[1]);
  if (id !== "download-form" || action !== DOWNLOAD_ACTION || method?.toLowerCase() !== "get") throw new Error(ACCESS_ERROR);
  const target = new URL(DOWNLOAD_ACTION);
  const params = target.searchParams;
  for (const [tag] of form[2].matchAll(/<input\b[^>]*>/gi)) {
    const { type, name, value } = attributes(tag);
    if (type !== "hidden") continue;
    // Anonymous Drive pages can include the default account selector. No account is sent.
    if (name === "authuser" && value === "0") continue;
    if (!["id", "export", "confirm", "uuid", "at", "resourcekey"].includes(name) ||
        params.has(name) || !value || !/^[a-zA-Z0-9_+.:/=-]{1,1024}$/.test(value)) throw new Error(ACCESS_ERROR);
    params.set(name, value);
  }
  if (params.get("id") !== original.get("id") || params.get("export") !== "download" || params.get("confirm") !== "t") {
    throw new Error(ACCESS_ERROR);
  }
  if (params.has("resourcekey") && params.get("resourcekey") !== original.get("resourcekey")) throw new Error(ACCESS_ERROR);
  if (original.has("resourcekey")) params.set("resourcekey", original.get("resourcekey"));
  return target;
}

async function fetchDriveFile(shareUrl, { fetchImpl = global.fetch, signal, installer = false } = {}) {
  let url = new URL(googleDriveDownloadUrl(shareUrl));
  const original = url.searchParams;
  let confirmed = false;
  let redirects = 0;
  while (true) {
    let response;
    try {
      response = await fetchImpl(url.href, {
        signal,
        redirect: "manual",
        credentials: "omit",
        cache: "no-store",
        headers: { Accept: installer ? "*/*" : "application/json" }
      });
    } catch (error) {
      if (error.name === "AbortError" || signal?.aborted) throw error;
      throw new Error("Could not reach Google Drive. Check your connection and try again.");
    }
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      await response.body?.cancel();
      if (++redirects > MAX_REDIRECTS) throw new Error("Too many Google Drive redirects. Check the file link.");
      url = redirectTarget(response.headers.get("location"), url, original.get("id"));
      continue;
    }
    if (!response.ok) {
      await response.body?.cancel();
      if (response.status === 429) throw new Error("Google Drive download limit reached. Try again later.");
      if ([401, 403, 404].includes(response.status)) throw new Error(ACCESS_ERROR);
      throw new Error(`Google Drive request failed (${response.status}). Try again later.`);
    }
    if (!/^(?:text\/html|application\/xhtml\+xml)\b/i.test(response.headers.get("content-type"))) return response;
    if (!installer || confirmed) {
      await response.body?.cancel();
      throw new Error(ACCESS_ERROR);
    }
    url = confirmedDownload(await confirmationPage(response), original);
    confirmed = true;
  }
}

module.exports = { googleDriveDownloadUrl, fetchDriveFile };
