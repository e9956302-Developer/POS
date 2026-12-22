import { DayNightSwitch } from "./DayNightSwitch.jsx";
import { THEMES, migrateTheme, toggleThemeValue } from "../utils/theme.js";

export { THEMES };

/**
 * Former theme picker, now the Day/Night switch. Emerald Light and Dark are
 * the only themes, so there is no list to pick from; clicking switches.
 * Kept under this name for existing imports.
 */
export function ThemeSwitcher({ currentTheme, onSelectTheme }) {
  const theme = migrateTheme(currentTheme);
  return (
    <DayNightSwitch
      theme={theme}
      onToggle={() => onSelectTheme?.(toggleThemeValue(theme))}
    />
  );
}
