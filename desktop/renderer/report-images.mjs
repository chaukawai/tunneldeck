// The file picker is just a convenience. Pasted and dropped files go through
// the same checks and must also decode to pixels before they can be attached.
const formats = [
  { mime: "image/png", extensions: ["png"], matches: (s) => s.startsWith("\x89PNG\r\n\x1a\n") },
  { mime: "image/jpeg", extensions: ["jpg", "jpeg", "jfif"], matches: (s) => s.startsWith("\xff\xd8\xff") },
  { mime: "image/webp", extensions: ["webp"], matches: (s) => s.startsWith("RIFF") && s.slice(8) === "WEBP" },
  { mime: "image/gif", extensions: ["gif"], matches: (s) => s.startsWith("GIF87a") || s.startsWith("GIF89a") },
  { mime: "image/bmp", extensions: ["bmp"], matches: (s) => s.startsWith("BM") },
  { mime: "image/avif", extensions: ["avif"], matches: (s) => ["ftypavif", "ftypavis"].includes(s.slice(4)) }
];

export const acceptedImages = formats.flatMap(({ mime, extensions }) =>
  [mime, ...extensions.map((ext) => "." + ext)]).join(",");

const mimeAliases = new Map([
  ["image/jpg", "image/jpeg"], ["image/pjpeg", "image/jpeg"],
  ["image/x-png", "image/png"], ["image/x-ms-bmp", "image/bmp"]
]);

// During a system drag only the types are available. Copy the File objects
// synchronously on drop, before opening a dialog or doing any async work.
export function bindImageDrop(target, { busy, hover, attach }) {
  function track(event) {
    event.preventDefault();
    const accept = !busy() && event.dataTransfer.types.includes("Files");
    event.dataTransfer.dropEffect = accept ? "copy" : "none";
    hover(accept);
  }
  target.addEventListener("dragenter", track);
  target.addEventListener("dragover", track);
  target.addEventListener("dragleave", (event) => {
    if (!target.contains(event.relatedTarget)) hover(false);
  });
  target.addEventListener("drop", (event) => {
    event.preventDefault();
    hover(false);
    if (busy() || !event.dataTransfer.files.length) return;
    attach([...event.dataTransfer.files]);
  });
}

export async function screenshotFormat(file) {
  if (file.size > 12 * 1024 * 1024) throw new Error("Choose an image up to 12 MB.");
  const extension = file.name.match(/\.([^.]+)$/)?.[1].toLowerCase();
  const type = mimeAliases.get(file.type) || file.type;
  if (/^image\/hei[cf]$/.test(type) || ["heic", "heif"].includes(extension)) {
    throw new Error("Export the HEIC or HEIF photo as PNG or JPEG first.");
  }
  // Some file pickers supply no MIME type. Only fall back to known extensions
  // in that case, and still verify the signature and decode the image.
  const format = formats.find(({ mime, extensions }) => type ? mime === type : extensions.includes(extension));
  if (!format) throw new Error("Choose a PNG, JPEG, WebP, GIF, BMP or AVIF image.");
  const header = new Uint8Array(await file.slice(0, 12).arrayBuffer());
  if (header.length !== 12 || !format.matches(String.fromCharCode(...header))) {
    throw new Error("The file content does not match its image type.");
  }
  return format.mime === "image/jpeg" ? "jpeg" : "png";
}
