// Teal Fresh / Dark are the only themes. Every older stored value is
// migrated by the lightness of the palette it named, then saved back so the
// removed name does not linger in storage.
export const THEME_TEAL = "teal";
// Back-compat alias for older imports; stored "emerald" migrates to teal.
export const THEME_EMERALD = THEME_TEAL;
export const THEME_DARK = "dark";
export const DEFAULT_THEME = THEME_TEAL;

export const THEMES = [
  { key: THEME_TEAL, label: "Day", name: "Teal Fresh" },
  { key: THEME_DARK, label: "Night", name: "Dark" }
];

export const DEVICE_THEME_KEY = "dm360-theme-mode";

// Removed palettes, grouped by whether they were light or dark surfaces.
const REMOVED_LIGHT_THEMES = new Set([
  "cobalt",
  "high-contrast",
  "high_contrast",
  "contrast",
  "day",
  "light",
  "guest-day",
  "emerald"
]);
const REMOVED_DARK_THEMES = new Set([
  "crimson",
  "night",
  "obsidian",
  "guest-night"
]);

export function isTheme(value) {
  return value === THEME_TEAL || value === THEME_DARK;
}

/**
 * Map any stored value to one of the two live themes.
 * Removed light (incl. former emerald) -> Teal Fresh, removed dark -> Dark,
 * no/unknown choice -> Teal Fresh (or the migrated fallback when one is supplied).
 */
export function migrateTheme(value, fallback) {
  const key = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (isTheme(key)) return key;
  if (REMOVED_LIGHT_THEMES.has(key)) return THEME_TEAL;
  if (REMOVED_DARK_THEMES.has(key)) return THEME_DARK;
  if (fallback !== undefined && fallback !== null && fallback !== "") {
    return migrateTheme(fallback);
  }
  return DEFAULT_THEME;
}

export function toggleThemeValue(theme) {
  return migrateTheme(theme) === THEME_DARK ? THEME_TEAL : THEME_DARK;
}

/**
 * Resolve the layers in priority order: the user's own saved choice wins,
 * then the last choice saved on this device (login screen), then a company
 * default, then Teal Fresh. A removed value at the winning layer is
 * migrated, not skipped in favour of a lower layer.
 */
export function resolveTheme({ userChoice, deviceChoice, companyDefault } = {}) {
  for (const candidate of [userChoice, deviceChoice, companyDefault]) {
    if (candidate !== undefined && candidate !== null && String(candidate).trim() !== "") {
      return migrateTheme(candidate);
    }
  }
  return DEFAULT_THEME;
}

export function getThemeStorageKey(user) {
  if (!user || !user.id) return "mp_theme_guest";
  const bizId = user.business_id || user.businessId || "0";
  const brId = user.branch_id || user.branchId || "0";
  return `mp_theme_biz_${bizId}_br_${brId}_user_${user.id}`;
}

function safeStorage(storage) {
  if (storage) return storage;
  try {
    return typeof localStorage !== "undefined" ? localStorage : null;
  } catch {
    return null;
  }
}

/** Read a stored theme, migrate it, and save the migrated value back. */
export function readStoredTheme(key, { storage, fallback } = {}) {
  const store = safeStorage(storage);
  let raw = null;
  try {
    raw = store?.getItem(key) ?? null;
  } catch {
    raw = null;
  }
  const theme = migrateTheme(raw, fallback);
  if (raw !== theme) {
    try {
      store?.setItem(key, theme);
    } catch {
      // Storage may be unavailable; the in-memory theme still applies.
    }
  }
  return theme;
}

export function saveStoredTheme(key, theme, { storage } = {}) {
  const migrated = migrateTheme(theme);
  try {
    safeStorage(storage)?.setItem(key, migrated);
  } catch {
    // Ignore unavailable storage.
  }
  return migrated;
}

/** Apply a theme to the document root without any transition class. */
export function applyTheme(theme, doc) {
  const migrated = migrateTheme(theme);
  const root = doc?.documentElement
    || (typeof document !== "undefined" ? document.documentElement : null);
  if (root) {
    root.setAttribute("data-theme", migrated);
    root.removeAttribute("data-theme-auto");
  }
  return migrated;
}
