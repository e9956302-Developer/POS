import React from "react";
import ReactDOM from "react-dom/client";
import { App } from "./App.jsx";
import { LanguageProvider } from "./context/LanguageContext.jsx";
import "./styles.css";
import { DEVICE_THEME_KEY, applyTheme, readStoredTheme } from "./utils/theme.js";
import { installPreloadErrorHandler } from "./utils/chunkReload.js";
import { installEscBehaviour } from "./utils/escBehaviour.js";

// A tab left open across a deploy can fail to preload its hashed chunks;
// reload once to pick up the fresh build (guarded against loops).
installPreloadErrorHandler(window);

// Esc clears the focused field, otherwise closes the top popup.
installEscBehaviour(window);

// index.html already applied the migrated theme before first paint; repeat
// it here so a stale cached document cannot flash a removed palette, then
// lift the preload guard so the Day/Night slide can animate on toggle.
applyTheme(readStoredTheme(DEVICE_THEME_KEY));

ReactDOM.createRoot(document.getElementById("root")).render(
  <React.StrictMode>
    <LanguageProvider>
      <App />
    </LanguageProvider>
  </React.StrictMode>
);


requestAnimationFrame(() => {
  setTimeout(() => document.documentElement.classList.remove("theme-preload"), 60);
});
