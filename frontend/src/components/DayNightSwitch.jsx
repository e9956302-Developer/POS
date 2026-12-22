import { useCallback, useEffect, useRef, useState } from "react";
import { Moon, Sun } from "lucide-react";
import {
  DEVICE_THEME_KEY,
  THEME_DARK,
  applyTheme,
  migrateTheme,
  readStoredTheme,
  saveStoredTheme,
  toggleThemeValue
} from "../utils/theme.js";

export const THEME_TRANSITION_MS = 700;

function initialDeviceTheme() {
  if (typeof document !== "undefined") {
    const domTheme = document.documentElement.getAttribute("data-theme");
    if (domTheme) return migrateTheme(domTheme);
  }
  return readStoredTheme(DEVICE_THEME_KEY);
}

/**
 * Shared Day/Night state for guest screens (landing and login). The saved
 * device choice is migrated to Emerald Light / Dark and saved back; with no
 * saved choice the theme is Emerald Light. There is no automatic mode: the
 * user's choice always wins.
 */
export function useDayNightTheme({ enabled = true } = {}) {
  const [theme, setTheme] = useState(() => (enabled ? initialDeviceTheme() : migrateTheme(null)));
  const [canAnimate, setCanAnimate] = useState(false);
  const transitionTimer = useRef(null);

  // Enable the slide only after first paint, so load never animates.
  useEffect(() => {
    if (!enabled) return undefined;
    const timer = setTimeout(() => {
      setCanAnimate(true);
      if (typeof document !== "undefined") {
        document.documentElement.classList.remove("theme-preload");
      }
    }, 60);
    return () => clearTimeout(timer);
  }, [enabled]);

  useEffect(() => {
    if (!enabled) return;
    applyTheme(theme);
  }, [enabled, theme]);

  useEffect(() => () => {
    if (transitionTimer.current) clearTimeout(transitionTimer.current);
  }, []);

  const handleToggleTheme = useCallback(() => {
    setTheme((previous) => {
      const next = toggleThemeValue(previous);
      saveStoredTheme(DEVICE_THEME_KEY, next);
      if (typeof document !== "undefined") {
        // Page colours blend over the same 700ms as the knob slide. A click
        // mid-slide flips the target and CSS reverses from the current
        // position, so the resting state always matches the saved theme.
        document.documentElement.classList.add("theme-transitioning");
        if (transitionTimer.current) clearTimeout(transitionTimer.current);
        transitionTimer.current = setTimeout(() => {
          document.documentElement.classList.remove("theme-transitioning");
        }, THEME_TRANSITION_MS);
      }
      applyTheme(next);
      return next;
    });
  }, []);

  // Kept for callers written against the old auto mode: resetting now means
  // returning to the Emerald Light default and saving that choice.
  const handleResetToAuto = useCallback(() => {
    const next = migrateTheme(null);
    saveStoredTheme(DEVICE_THEME_KEY, next);
    applyTheme(next);
    setTheme(next);
  }, []);

  return {
    theme,
    isAuto: false,
    canAnimate,
    handleToggleTheme,
    handleResetToAuto
  };
}

/**
 * The one Day/Night switch used in every portal header and on guest screens.
 * The whole button is the toggle: track, knob, icon and either label all
 * switch. Controlled when `theme`/`onToggle` are passed (portals, where the
 * choice is saved per user); otherwise it manages the device choice itself.
 */
export function DayNightSwitch({ theme: themeProp, canAnimate: canAnimateProp, onToggle }) {
  const controlled = themeProp !== undefined && typeof onToggle === "function";
  const internal = useDayNightTheme({ enabled: !controlled });
  const theme = migrateTheme(controlled ? themeProp : internal.theme);
  const canAnimate = controlled ? canAnimateProp !== false : internal.canAnimate;
  const isNight = theme === THEME_DARK;

  useEffect(() => {
    const timer = setTimeout(() => {
      if (typeof document !== "undefined") {
        document.documentElement.classList.remove("theme-preload");
      }
    }, 60);
    return () => clearTimeout(timer);
  }, []);

  return (
    <button
      type="button"
      role="switch"
      aria-checked={isNight}
      aria-label={isNight ? "Switch to Day theme" : "Switch to Night theme"}
      title={isNight ? "Night theme" : "Day theme"}
      className={`day-night-switch theme-toggle-switch ${isNight ? "is-night" : "is-day"} ${canAnimate ? "can-animate" : "no-animate"}`}
      onClick={controlled ? onToggle : internal.handleToggleTheme}
    >
      <span className="day-night-label day-night-label-day" aria-hidden="true">Day</span>
      <span className="theme-switch-track" aria-hidden="true">
        <span className="theme-switch-knob">
          <Sun className="theme-icon theme-icon-sun" size={16} strokeWidth={1.5} aria-hidden="true" />
          <Moon className="theme-icon theme-icon-moon" size={16} strokeWidth={1.5} aria-hidden="true" />
        </span>
      </span>
      <span className="day-night-label day-night-label-night" aria-hidden="true">Night</span>
    </button>
  );
}
