import { useEffect, useState } from "react";

const THEME_STORAGE_KEY = "dm360-theme-mode";

/**
 * Computes auto Day/Night theme from local time (06:00-18:59 Day, 19:00-05:59 Night)
 * with Intl timezone and prefers-color-scheme fallbacks.
 */
export function computeAutoTheme() {
  try {
    const localHour = new Date().getHours();
    if (typeof localHour === "number" && !Number.isNaN(localHour)) {
      return localHour >= 6 && localHour < 19 ? "day" : "night";
    }
  } catch (e) {}

  try {
    const tz = Intl.DateTimeFormat().resolvedOptions?.().timeZone;
    const hourStr = new Intl.DateTimeFormat("en-US", {
      ...(tz ? { timeZone: tz } : {}),
      hour: "numeric",
      hourCycle: "h23",
      hour12: false
    }).format(new Date());
    const hour = parseInt(hourStr, 10);
    if (!Number.isNaN(hour)) {
      return hour >= 6 && hour < 19 ? "day" : "night";
    }
  } catch (e) {}

  if (typeof window !== "undefined" && window.matchMedia && window.matchMedia("(prefers-color-scheme: light)").matches) {
    return "day";
  }
  return "night";
}

function getInitialDayNightState() {
  try {
    if (typeof localStorage !== "undefined") {
      const saved = localStorage.getItem(THEME_STORAGE_KEY);
      if (saved === "day" || saved === "night") {
        return { theme: saved, isAuto: false };
      }
    }
  } catch (e) {}

  if (typeof document !== "undefined") {
    const domTheme = document.documentElement.getAttribute("data-theme");
    const domAuto = document.documentElement.getAttribute("data-theme-auto");
    if ((domTheme === "day" || domTheme === "night") && domAuto !== "false") {
      return { theme: domTheme, isAuto: true };
    }
  }

  return { theme: computeAutoTheme(), isAuto: true };
}

/**
 * Shared Day/Night theme state hook for guest views (Landing and Login).
 * Continues any manual selection saved in localStorage ('dm360-theme-mode'); otherwise auto-switches by local time.
 */
export function useDayNightTheme() {
  const [{ theme, isAuto }, setThemeState] = useState(getInitialDayNightState);
  const [canAnimate, setCanAnimate] = useState(false);

  // Enable animation after initial paint (prevents initial slide animation on load)
  useEffect(() => {
    const timer = setTimeout(() => {
      setCanAnimate(true);
      if (typeof document !== "undefined") {
        document.documentElement.classList.remove("theme-preload");
      }
    }, 60);
    return () => clearTimeout(timer);
  }, []);

  // Sync theme to DOM and handle auto timezone boundary re-checks (15m + visibility/focus)
  useEffect(() => {
    if (typeof document !== "undefined") {
      document.documentElement.setAttribute("data-theme", theme);
      document.documentElement.setAttribute("data-theme-auto", isAuto ? "true" : "false");
    }

    if (!isAuto) return;

    const checkAutoBoundary = () => {
      const calculated = computeAutoTheme();
      setThemeState((prev) => {
        if (!prev.isAuto) return prev;
        if (prev.theme !== calculated) {
          if (typeof document !== "undefined") {
            document.documentElement.setAttribute("data-theme", calculated);
          }
          return { theme: calculated, isAuto: true };
        }
        return prev;
      });
    };

    const interval = setInterval(checkAutoBoundary, 15 * 60 * 1000);

    const handleVisibilityChange = () => {
      if (typeof document !== "undefined" && document.visibilityState === "visible") {
        checkAutoBoundary();
      }
    };
    const handleFocus = () => {
      checkAutoBoundary();
    };

    if (typeof window !== "undefined") {
      window.addEventListener("visibilitychange", handleVisibilityChange);
      window.addEventListener("focus", handleFocus);
    }

    return () => {
      clearInterval(interval);
      if (typeof window !== "undefined") {
        window.removeEventListener("visibilitychange", handleVisibilityChange);
        window.removeEventListener("focus", handleFocus);
      }
    };
  }, [isAuto, theme]);

  const handleToggleTheme = () => {
    const nextTheme = theme === "night" ? "day" : "night";
    setThemeState({ theme: nextTheme, isAuto: false });
    if (typeof document !== "undefined") {
      document.documentElement.setAttribute("data-theme", nextTheme);
      document.documentElement.setAttribute("data-theme-auto", "false");
    }
    try {
      if (typeof localStorage !== "undefined") {
        localStorage.setItem(THEME_STORAGE_KEY, nextTheme);
      }
    } catch (e) {}
  };

  const handleResetToAuto = () => {
    try {
      if (typeof localStorage !== "undefined") {
        localStorage.removeItem(THEME_STORAGE_KEY);
      }
    } catch (e) {}
    const autoTheme = computeAutoTheme();
    setThemeState({ theme: autoTheme, isAuto: true });
    if (typeof document !== "undefined") {
      document.documentElement.setAttribute("data-theme", autoTheme);
      document.documentElement.setAttribute("data-theme-auto", "true");
    }
  };

  return {
    theme,
    isAuto,
    canAnimate,
    handleToggleTheme,
    handleResetToAuto
  };
}

/**
 * Animated Day/Night switch control with AUTO badge and reset-to-auto button.
 */
export function DayNightSwitch({ theme, isAuto, canAnimate, onToggle, onResetToAuto }) {
  return (
    <div className="landing-theme-switch-wrapper">
      <button
        type="button"
        role="switch"
        aria-checked={theme === "night" ? "true" : "false"}
        aria-label="Switch day/night theme"
        title={theme === "night" ? "Night mode — tap for Day" : "Day mode — tap for Night"}
        className={`theme-toggle-switch ${theme === "night" ? "is-night" : "is-day"} ${canAnimate ? "can-animate" : "no-animate"}`}
        onClick={onToggle}
      >
        <span className="theme-switch-track">
          <span className="theme-switch-knob">
            <svg
              className="theme-icon theme-icon-sun"
              width="14"
              height="14"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <circle cx="12" cy="12" r="4" />
              <path d="M12 2v2" />
              <path d="M12 20v2" />
              <path d="m4.93 4.93 1.41 1.41" />
              <path d="m17.66 17.66 1.41 1.41" />
              <path d="M2 12h2" />
              <path d="M20 12h2" />
              <path d="m6.34 17.66-1.41 1.41" />
              <path d="m19.07 4.93-1.41 1.41" />
            </svg>
            <svg
              className="theme-icon theme-icon-moon"
              width="14"
              height="14"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z" />
            </svg>
          </span>
        </span>
      </button>
      {isAuto ? (
        <button
          type="button"
          className="theme-auto-badge"
          onClick={onResetToAuto}
          title="Auto Day/Night mode active (06:00–18:59 Day, 19:00–05:59 Night) • Click to re-sync"
          aria-label="Automatic day/night mode active"
        >
          AUTO
        </button>
      ) : (
        <button
          type="button"
          className="theme-reset-auto-btn"
          onClick={onResetToAuto}
          title="Reset to automatic Day/Night mode based on time of day"
          aria-label="Reset to automatic day/night mode"
        >
          Auto ↺
        </button>
      )}
    </div>
  );
}
