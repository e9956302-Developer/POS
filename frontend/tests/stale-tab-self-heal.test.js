import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  CHUNK_RELOAD_COOLDOWN_MS,
  CHUNK_RELOAD_STORAGE_KEY,
  attemptChunkReload,
  installPreloadErrorHandler,
  isChunkLoadError,
  loadWithChunkReload
} from "../src/utils/chunkReload.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const read = (rel) => fs.readFileSync(path.join(__dirname, rel), "utf8");

function fakeStorage() {
  const map = new Map();
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    map
  };
}

// Increasing base times: the module-level in-memory guard is shared
// across tests in this file, like one long-lived tab.
let clock = 1_000_000_000;
const tick = (ms = CHUNK_RELOAD_COOLDOWN_MS * 10) => (clock += ms);

test("isChunkLoadError recognises stale-chunk failures only", () => {
  assert.equal(isChunkLoadError(new Error("Failed to fetch dynamically imported module: https://x/assets/SalesPage-abc.js")), true);
  assert.equal(isChunkLoadError(new Error("error loading dynamically imported module")), true);
  assert.equal(isChunkLoadError(new Error("Importing a module script failed.")), true);
  assert.equal(isChunkLoadError(new Error("Failed to load module script: Expected a JavaScript-or-Wasm module script but the server responded with a MIME type of \"text/html\"")), true);
  const named = new Error("Loading chunk 42 failed.");
  named.name = "ChunkLoadError";
  assert.equal(isChunkLoadError(named), true);

  assert.equal(isChunkLoadError(new Error("Package is not defined")), false);
  assert.equal(isChunkLoadError(new TypeError("Cannot read properties of undefined")), false);
  assert.equal(isChunkLoadError(null), false);
  assert.equal(isChunkLoadError(undefined), false);
});

test("attemptChunkReload reloads once, then the cooldown guard blocks loops", () => {
  const storage = fakeStorage();
  let reloads = 0;
  const reload = () => { reloads += 1; };
  const t0 = tick();

  assert.equal(attemptChunkReload({ storage, reload, now: t0 }), true);
  assert.equal(reloads, 1);
  assert.equal(storage.map.get(CHUNK_RELOAD_STORAGE_KEY), String(t0));

  // Still failing right after the reload: no second reload (no loop).
  assert.equal(attemptChunkReload({ storage, reload, now: t0 + 1_000 }), false);
  assert.equal(reloads, 1);

  // A later deploy in the same long-lived tab may self-heal again.
  assert.equal(attemptChunkReload({ storage, reload, now: t0 + CHUNK_RELOAD_COOLDOWN_MS + 1 }), true);
  assert.equal(reloads, 2);
});

test("attemptChunkReload survives unavailable sessionStorage", () => {
  const broken = {
    getItem() { throw new Error("denied"); },
    setItem() { throw new Error("denied"); }
  };
  let reloads = 0;
  const t0 = tick();
  assert.equal(attemptChunkReload({ storage: broken, reload: () => { reloads += 1; }, now: t0 }), true);
  assert.equal(attemptChunkReload({ storage: broken, reload: () => { reloads += 1; }, now: t0 + 1_000 }), false);
  assert.equal(reloads, 1);
});

test("loadWithChunkReload passes successful imports through untouched", async () => {
  let reloads = 0;
  const mod = await loadWithChunkReload(async () => ({ SalesPage: "ok" }), {
    storage: fakeStorage(),
    reload: () => { reloads += 1; },
    now: tick()
  });
  assert.deepEqual(mod, { SalesPage: "ok" });
  assert.equal(reloads, 0);
});

test("loadWithChunkReload reloads once on chunk failure and stays suspended", async () => {
  let reloads = 0;
  const pending = loadWithChunkReload(
    async () => { throw new Error("Failed to fetch dynamically imported module: /assets/SalesPage-old.js"); },
    { storage: fakeStorage(), reload: () => { reloads += 1; }, now: tick() }
  );
  const outcome = await Promise.race([
    pending.then(() => "settled", () => "rejected"),
    new Promise((resolve) => setTimeout(() => resolve("pending"), 50))
  ]);
  assert.equal(outcome, "pending", "caller stays on loading fallback while the page reloads");
  assert.equal(reloads, 1);
});

test("loadWithChunkReload rethrows non-chunk errors without reloading", async () => {
  let reloads = 0;
  await assert.rejects(
    loadWithChunkReload(
      async () => { throw new ReferenceError("Package is not defined"); },
      { storage: fakeStorage(), reload: () => { reloads += 1; }, now: tick() }
    ),
    /Package is not defined/
  );
  assert.equal(reloads, 0);
});

test("loadWithChunkReload rethrows chunk errors inside the cooldown window", async () => {
  const storage = fakeStorage();
  const t0 = tick();
  storage.setItem(CHUNK_RELOAD_STORAGE_KEY, String(t0));
  let reloads = 0;
  await assert.rejects(
    loadWithChunkReload(
      async () => { throw new Error("Failed to fetch dynamically imported module"); },
      { storage, reload: () => { reloads += 1; }, now: t0 + 1_000 }
    ),
    /dynamically imported module/
  );
  assert.equal(reloads, 0, "error boundary shows instead of a reload loop");
});

test("vite:preloadError handler reloads once and only then preventDefaults", () => {
  const listeners = new Map();
  const target = {
    addEventListener: (type, fn) => listeners.set(type, fn),
    removeEventListener: (type) => listeners.delete(type)
  };
  const storage = fakeStorage();
  let reloads = 0;
  const t0 = tick();
  const uninstall = installPreloadErrorHandler(target, {
    storage,
    reload: () => { reloads += 1; },
    now: t0
  });

  let prevented = 0;
  listeners.get("vite:preloadError")({ preventDefault: () => { prevented += 1; } });
  assert.equal(reloads, 1);
  assert.equal(prevented, 1);

  uninstall();
  assert.equal(listeners.has("vite:preloadError"), false);
});

test("wiring: lazyNamed, entry preload handler, backend assets 404", () => {
  const app = read("../src/App.jsx");
  assert.match(app, /import \{ loadWithChunkReload \} from "\.\/utils\/chunkReload\.js";/);
  assert.match(app, /lazy\(\(\) => loadWithChunkReload\(load\)\.then/);
  assert.match(app, /const SalesPage = lazyNamed\(\(\) => import\("\.\/pages\/SalesPage\.jsx"\), "SalesPage"\);/);

  const main = read("../src/main.jsx");
  assert.match(main, /installPreloadErrorHandler\(window\);/);

  const backendApp = read("../../backend/src/app.js");
  assert.match(backendApp, /req\.path\.startsWith\("\/assets\/"\)/);
  assert.match(backendApp, /res\.status\(404\)\.json\(\{ message: "Asset not found" \}\)/);
});
