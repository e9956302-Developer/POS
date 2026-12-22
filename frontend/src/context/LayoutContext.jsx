import { createContext, useContext, useEffect } from "react";

// One layout shell for every portal. The former Classic / Executive / Modern
// choice is retired: any stored or server value resolves to the single shell
// and is saved back as such, so no dead layout name lingers.
export const ACTIVE_LAYOUT = "classic";
const LAYOUT_STORAGE_KEY = "pos_platform_layout";

const LayoutContext = createContext({
  activeLayout: ACTIVE_LAYOUT,
  setLayout: () => {},
  isModernCompact: false,
  isMidnightExecutive: false,
  isClassic: true,
  isLoadingLayout: false,
  refreshLayout: async () => ACTIVE_LAYOUT
});

export function LayoutProvider({ children }) {
  useEffect(() => {
    try {
      if (typeof localStorage !== "undefined"
        && localStorage.getItem(LAYOUT_STORAGE_KEY) !== ACTIVE_LAYOUT) {
        localStorage.setItem(LAYOUT_STORAGE_KEY, ACTIVE_LAYOUT);
      }
    } catch {
      // Storage may be unavailable; the shell is unaffected.
    }
    if (typeof document !== "undefined") {
      document.documentElement?.setAttribute("data-layout", ACTIVE_LAYOUT);
      document.body?.classList.remove("layout-modern-compact", "layout-midnight-executive");
      document.body?.classList.add("layout-classic");
    }
  }, []);

  const value = {
    activeLayout: ACTIVE_LAYOUT,
    // Accepted for existing callers; every value resolves to the one shell.
    setLayout: () => {},
    isModernCompact: false,
    isMidnightExecutive: false,
    isClassic: true,
    isLoadingLayout: false,
    refreshLayout: async () => ACTIVE_LAYOUT
  };

  return <LayoutContext.Provider value={value}>{children}</LayoutContext.Provider>;
}

export function useLayout() {
  const context = useContext(LayoutContext);
  if (!context) {
    throw new Error("useLayout must be used within a LayoutProvider");
  }
  return context;
}
