import { createHash } from "node:crypto";
import { fetchDriveFile } from "../desktop/main/services/google-drive.js";

// Check the same anonymous download the desktop client will receive before signing.
export async function verifyDriveInstaller(entry, { fetchImpl } = {}) {
  const { file, size, sha256, url } = entry;
  if (typeof file !== "string" || !/\.(dmg|exe)$/.test(file) || !Number.isSafeInteger(size) || size < 1 ||
      typeof sha256 !== "string" || !/^[a-f0-9]{64}$/.test(sha256)) {
    throw new Error("Invalid local installer metadata. Stage the release again.");
  }

  const platform = file.endsWith(".dmg") ? "macOS" : "Windows";
  const mismatch = new Error(`The ${platform} installer on Drive does not match the local size or SHA-256. Upload the staged file and retry.`);
  const signal = AbortSignal.timeout(15 * 60_000);
  const hash = createHash("sha256");
  let bytes = 0;
  try {
    const response = await fetchDriveFile(url, { fetchImpl, installer: true, signal });
    const length = response.headers.get("content-length");
    if (!response.body || (length !== null && Number(length) !== size)) {
      await response.body?.cancel();
      throw mismatch;
    }
    for await (const chunk of response.body) {
      bytes += chunk.byteLength;
      if (bytes > size) throw mismatch; // Exiting the iterator cancels the stream.
      hash.update(chunk);
    }
  } catch (error) {
    if (error === mismatch) throw error;
    if (signal.aborted || error?.name === "TimeoutError" || error?.name === "AbortError") {
      throw new Error(`The ${platform} installer download timed out or was cancelled. Retry verification.`);
    }
    throw new Error(`Could not download the ${platform} installer. Check Drive sharing, download limits and your connection.`);
  }
  if (bytes !== size || hash.digest("hex") !== sha256) throw mismatch;
}
