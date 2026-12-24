// Reassembles the landing product video from base64 text chunks.
//
// Why: the GitHub connector snapshot push is UTF-8 text only, so the video
// binaries cannot travel to the remote branch as binaries. They are stored
// as <name>.b64.001, <name>.b64.002, ... text chunks beside where the binary
// belongs (frontend/public/videos/), and this script decodes them back
// before `vite build` / `vite` (prebuild / predev), so Railway and local
// dev both serve the real files. Same route as GoldVault promo/brand assets.
//
// Safety: every decoded file is verified against the SHA-256 and byte size
// in landing-video-manifest.json. A missing chunk or a hash mismatch fails
// the build loudly instead of shipping a broken video. If chunks are absent
// but a binary already exists (developer machine with the original file),
// it is verified and kept. The poster decodes the same way, so local dev
// always has a poster even before the video itself is fetched.
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
export const DEFAULT_VIDEOS_DIR = join(here, "..", "public", "videos");
export const DEFAULT_PUBLIC_DIR = join(here, "..", "public");
export const MANIFEST = JSON.parse(
  readFileSync(join(here, "landing-video-manifest.json"), "utf8"),
);

export function sha256(buffer) {
  return createHash("sha256").update(buffer).digest("hex");
}

export function chunkNamesFor(videosDir, name) {
  if (!existsSync(videosDir)) return [];
  return readdirSync(videosDir)
    .filter((file) => file.startsWith(`${name}.b64.`))
    .sort();
}

function decodeEntries(dir, entries, label) {
  const results = [];
  for (const entry of entries) {
    const target = join(dir, entry.name);
    const chunks = chunkNamesFor(dir, entry.name);
    let buffer;
    if (chunks.length > 0) {
      const base64 = chunks
        .map((chunk) => readFileSync(join(dir, chunk), "utf8").replace(/\s+/g, ""))
        .join("");
      buffer = Buffer.from(base64, "base64");
      writeFileSync(target, buffer);
    } else if (existsSync(target)) {
      buffer = readFileSync(target);
    } else {
      throw new Error(
        `Landing ${label} asset missing: ${entry.name} (no .b64 chunks and no binary in ${dir})`,
      );
    }
    const digest = sha256(buffer);
    if (buffer.length !== entry.bytes || digest !== entry.sha256) {
      throw new Error(
        `Landing ${label} asset mismatch: ${entry.name} decoded ${buffer.length} bytes sha256 ${digest}, ` +
          `expected ${entry.bytes} bytes sha256 ${entry.sha256}. A chunk is missing or corrupted.`,
      );
    }
    results.push({ name: entry.name, bytes: buffer.length, sha256: digest, chunks: chunks.length });
  }
  return results;
}

export function decodeLandingVideo(videosDir = DEFAULT_VIDEOS_DIR, manifest = MANIFEST) {
  return decodeEntries(videosDir, manifest.files, "video");
}

// Optimized brand assets (logo.webp, favicon-64.png) travel as .b64 text
// chunks for the same connector reason; decoded beside the old logo.png,
// which is then pruned from dist (see vite.config.js).
export function decodeBrandAssets(publicDir = DEFAULT_PUBLIC_DIR, manifest = MANIFEST) {
  return decodeEntries(publicDir, manifest.brandFiles || [], "brand");
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const results = [...decodeLandingVideo(), ...decodeBrandAssets()];
  for (const result of results) {
    console.log(
      `landing asset: ${result.name} ${result.bytes} bytes from ${result.chunks} chunk(s), sha256 verified`,
    );
  }
}
