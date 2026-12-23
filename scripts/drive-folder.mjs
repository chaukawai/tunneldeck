// Only the publisher reads public folder listings. Clients still consume a signed
// latest.json and never pick installers by name or follow links from HTML.
const DRIVE = "https://drive.google.com";
const MAX_FOLDER_BYTES = 8 * 1024 * 1024;
const FOLDER_ERROR = "Use a public Google Drive folder link for TunnelDeck or releases.";
const TOKEN = /^[a-zA-Z0-9_-]{1,256}$/;

export function folderUrl(input) {
  const url = URL.parse(input);
  const id = url?.pathname.match(/^\/drive\/(?:u\/\d+\/)?folders\/([a-zA-Z0-9_-]+)\/?$/)?.[1];
  const keys = url?.searchParams.getAll("resourcekey") || [];
  if (!id || !TOKEN.test(id) || url.origin !== DRIVE || url.username || url.password ||
      keys.length > 1 || (keys.length && !TOKEN.test(keys[0]))) throw new Error(FOLDER_ERROR);
  return `${DRIVE}/drive/folders/${id}${keys.length ? "?resourcekey=" + keys[0] : ""}`;
}

export async function listing(url, fetchImpl = globalThis.fetch) {
  url = folderUrl(url);
  const response = await fetchImpl(url, {
    redirect: "manual", credentials: "omit", cache: "no-store", signal: AbortSignal.timeout(20000)
  });
  if (!response.ok || !response.body || !/^text\/html\b/i.test(response.headers.get("content-type") || "")) {
    await response.body?.cancel();
    throw new Error("Cannot read the Drive folder anonymously. Check the folder link and sharing permissions.");
  }
  let bytes = 0;
  const chunks = [];
  for await (const chunk of response.body) {
    bytes += chunk.byteLength;
    if (bytes > MAX_FOLDER_BYTES) throw new Error("Drive listing too large. Use the version folder or explicit file links.");
    chunks.push(chunk);
  }

  // Match the full visible name in each row, independent of translated labels.
  // Drive may change its markup or paginate. Never infer missing IDs.
  const html = Buffer.concat(chunks).toString("utf8");
  const entries = new Map();
  for (const [, attrs, body] of html.matchAll(/<tr\b([^>]*)>([\s\S]*?)<\/tr>/gi)) {
    const id = attrs.match(/\sdata-id="([A-Za-z0-9_-]+)"/i)?.[1];
    const name = body.match(/<strong\b[^>]*>([^<>]+)<\/strong>/i)?.[1];
    if (!name || !id || !TOKEN.test(id)) continue;
    if (!entries.has(name)) entries.set(name, new Set());
    entries.get(name).add(id);
  }
  return (name) => {
    const ids = entries.get(name);
    if (ids?.size > 1) throw new Error(`Multiple Drive items named "${name}". Use explicit file links.`);
    return ids?.values().next().value;
  };
}

export async function findDriveInstallers(input, version, names, { fetchImpl = globalThis.fetch } = {}) {
  const readFolder = (id) => listing(`${DRIVE}/drive/folders/${id}`, fetchImpl);
  let find = await listing(folderUrl(input), fetchImpl);
  if (!find(names.mac) && !find(names.windows)) {
    if (!find(version) && find("releases")) find = await readFolder(find("releases"));
    const id = find(version);
    if (!id) throw new Error(`Drive folder "${version}" not found. Check releases or supply --folder-url for this version.`);
    find = await readFolder(id);
  }
  const fileUrl = (name) => {
    const id = find(name);
    if (!id) throw new Error(`Missing "${name}" in the public folder. Check uploads or specify both file links.`);
    return `${DRIVE}/file/d/${id}/view?usp=sharing`;
  };
  return { mac: fileUrl(names.mac), windows: fileUrl(names.windows) };
}
