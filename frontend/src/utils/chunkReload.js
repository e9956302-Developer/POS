// Stale-tab self-heal after a deploy.
//
// Portal pages are React.lazy hashed chunks. A tab opened before a deploy
// keeps the old entry JS in memory; the first navigation after the deploy
// asks for a hashed chunk that no longer exists in the replaced dist, the
// dynamic import rejects, and the error boundary shows "Something went
// wrong while opening this page."
//
// Recovery: reload the tab once so it picks up the fresh index.html and
// chunk names. A sessionStorage timestamp guards against reload loops —
// if the chunk still fails right after the reload, the error is allowed
// through to the error boundary instead of reloading forever. The guard
// is a cooldown rather than once-per-session so a long-lived tab can
// self-heal again after a later deploy.

export const CHUNK_RELOAD_STORAGE_KEY = "dm360:chunk-reload-at";
export const CHUNK_RELOAD_COOLDOWN_MS = 30_000;

const CHUNK_ERROR_PATTERNS = [
  /failed to fetch dynamically imported module/i,
  /error loading dynamically imported module/i,
  /importing a module script failed/i,
  /failed to load module script/i,
  /loading chunk [\w-]+ failed/i,
  /chunkloaderror/i,
  // Missing chunk answered with the SPA index.html (MIME mismatch).
  /expected a javascript(-or-wasm)? module script/i,
  /mime type .* is not a valid javascript/i
];

export function isChunkLoadError(error) {
  if (!error) return false;
  if (error.name === "ChunkLoadError") return true;
  const message = String(error.message || error);
  return CHUNK_ERROR_PATTERNS.some((pattern) => pattern.test(message));
}

// In-memory fallback if sessionStorage is unavailable (privacy mode):
// still reload at most once per cooldown window in this tab.
let memoryReloadAt = 0;

function defaultStorage() {
  try {
    return typeof window !== "undefined" ? window.sessionStorage : null;
  } catch {
    return null;
  }
}

function defaultReload() {
  if (typeof window !== "undefined") window.location.reload();
}

/**
 * Reload the page if the cooldown guard allows it.
 * Returns true when a reload was triggered.
 */
export function attemptChunkReload({
  storage = defaultStorage(),
  reload = defaultReload,
  now = Date.now()
} = {}) {
  let lastAttempt = memoryReloadAt;
  try {
    const stored = storage?.getItem(CHUNK_RELOAD_STORAGE_KEY);
    const parsed = stored ? Number(stored) : NaN;
    if (Number.isFinite(parsed)) lastAttempt = Math.max(lastAttempt, parsed);
  } catch {
    // Storage unreadable — fall back to the in-memory guard.
  }

  if (lastAttempt && now - lastAttempt < CHUNK_RELOAD_COOLDOWN_MS) {
    return false;
  }

  memoryReloadAt = now;
  try {
    storage?.setItem(CHUNK_RELOAD_STORAGE_KEY, String(now));
  } catch {
    // In-memory guard above still prevents a loop in this tab.
  }
  reload();
  return true;
}

/**
 * Run a dynamic import; on a chunk-load failure (stale tab after deploy)
 * reload once and keep the caller suspended while the page reloads.
 * Any other error, or a chunk failure inside the cooldown window, is
 * rethrown so the error boundary can show it.
 */
export async function loadWithChunkReload(load, deps = {}) {
  try {
    return await load();
  } catch (error) {
    if (isChunkLoadError(error) && attemptChunkReload(deps)) {
      // Never settles: React.lazy stays on the loading fallback until
      // the reload replaces the page, instead of flashing the error.
      return new Promise(() => {});
    }
    throw error;
  }
}

/**
 * Vite fires `vite:preloadError` when a preloaded chunk fails to load.
 * Reload once (same guard); only preventDefault when we actually reload,
 * otherwise let the error surface.
 */
export function installPreloadErrorHandler(target, deps = {}) {
  if (!target?.addEventListener) return () => {};
  const handler = (event) => {
    if (attemptChunkReload(deps)) {
      event?.preventDefault?.();
    }
  };
  target.addEventListener("vite:preloadError", handler);
  return () => target.removeEventListener?.("vite:preloadError", handler);
}
