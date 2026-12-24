import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { readdirSync, rmSync, statSync } from "node:fs";
import { join, relative } from "node:path";

// Landing lightening (24 Dec 2026): keep heavy/unused public files out of
// dist. The GitHub connector push is upsert-only, so old binaries cannot be
// deleted from the remote tree; this prune runs on every build (Railway
// included) so they are never copied to the served output either way.
// - .b64 chunks: build-time source for the decoded video/brand assets
// - old 3 landing videos + posters: replaced by the single product video
// - unreferenced images: hero/repair/login backgrounds, client logos
// - duplicate heavy logos: logo.webp + favicon-64.png replace them
const PRUNE_FILES = new Set([
  "logo.png",
  "logo.jpg",
  "favicon.png",
  "landing_hero_showcase.jpg",
  "landing_repair_imei.jpg",
  "login_bg.jpg",
  "videos/digitalmarkaz360_product_intro.webm",
  "videos/digitalmarkaz360_product_intro_poster.webp",
  "videos/digitalmarkaz360_mobile_reel.webm",
  "videos/digitalmarkaz360_mobile_reel_poster.webp",
  "videos/digitalmarkaz360_enterprise_security.webm",
  "videos/digitalmarkaz360_enterprise_security_poster.webp"
]);
const PRUNE_DIRS = new Set(["clients"]);

function pruneDistPlugin() {
  let outDir = "dist";
  return {
    name: "prune-heavy-public-files",
    apply: "build",
    configResolved(config) {
      outDir = join(config.root, config.build.outDir);
    },
    closeBundle() {
      const walk = (dir) => {
        for (const entry of readdirSync(dir)) {
          const full = join(dir, entry);
          const rel = relative(outDir, full).split("\\").join("/");
          if (statSync(full).isDirectory()) {
            if (PRUNE_DIRS.has(rel)) {
              rmSync(full, { recursive: true, force: true });
            } else {
              walk(full);
            }
          } else if (PRUNE_FILES.has(rel) || /\.b64\.\d+$/.test(entry)) {
            rmSync(full, { force: true });
          }
        }
      };
      walk(outDir);
    }
  };
}

export default defineConfig({
  plugins: [react(), pruneDistPlugin()],
  resolve: {
    // One React copy for app, tests (SSR) and build; a second copy in the
    // workspace root breaks element identity ("Objects are not valid as a
    // React child") when icons are stored as elements in data arrays.
    dedupe: ["react", "react-dom"]
  },
  ssr: { noExternal: ["lucide-react"] },
  server: {
    host: true,
    port: 5173
  }
});
