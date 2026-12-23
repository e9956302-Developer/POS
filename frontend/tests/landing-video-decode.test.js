import test from "node:test";
import assert from "node:assert/strict";
import { copyFileSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { decodeLandingVideo, MANIFEST } from "../scripts/decode-landing-video.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const videosDir = join(here, "../public/videos");
const pkg = JSON.parse(readFileSync(join(here, "../package.json"), "utf8"));

test("video chunks decode byte-identical to the manifest hashes", () => {
  const dir = mkdtempSync(join(tmpdir(), "landing-video-"));
  try {
    for (const file of readdirSync(videosDir).filter((f) => f.includes(".b64."))) {
      copyFileSync(join(videosDir, file), join(dir, file));
    }
    const results = decodeLandingVideo(dir);
    assert.equal(results.length, MANIFEST.files.length);
    for (const entry of MANIFEST.files) {
      const result = results.find((r) => r.name === entry.name);
      assert.ok(result, entry.name);
      assert.equal(result.sha256, entry.sha256);
      assert.equal(result.bytes, entry.bytes);
      assert.ok(result.chunks >= 1, `${entry.name} has chunks`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a missing chunk fails loudly instead of shipping a broken video", () => {
  const dir = mkdtempSync(join(tmpdir(), "landing-video-"));
  try {
    const chunks = readdirSync(videosDir).filter((f) => f.includes(".b64."));
    for (const file of chunks.slice(1)) copyFileSync(join(videosDir, file), join(dir, file));
    assert.throws(() => decodeLandingVideo(dir), /mismatch|missing/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("decode runs before dev and build so Railway and local dev both get the video", () => {
  assert.match(pkg.scripts.prebuild, /decode-landing-video/);
  assert.match(pkg.scripts.predev, /decode-landing-video/);
  assert.match(pkg.scripts.build, /decode-landing-video.*vite build/);
});
