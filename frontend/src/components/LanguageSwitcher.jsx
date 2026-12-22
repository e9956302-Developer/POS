import React from "react";
import { useLanguage } from "../context/LanguageContext.jsx";
import { Globe } from "lucide-react";

export function LanguageSwitcher({
  variant = "pill", // "pill" | "compact" | "badge" | "icon"
  className = "",
  style = {},
  isLocked = false,
  hasAccess = true
}) {
  const { language, toggleLanguage, setLanguage } = useLanguage();
  const isUrdu = language === "ur";

  if (isLocked || hasAccess === false) {
    return null;
  }

  if (variant === "compact" || variant === "icon") {
    return (
      <button
        type="button"
        className={`lang-switcher-compact ${className}`}
        onClick={toggleLanguage}
        title={isUrdu ? "Switch to English" : "اردو زبان میں دیکھیں (Switch to Urdu)"}
        aria-label="Toggle language"
        style={{
          display: "inline-flex",
          alignItems: "center",
          justifyContent: "center",
          gap: "0.25rem",
          padding: "0.25rem 0.75rem",
          borderRadius: "8px",
          border: "1px solid var(--border)",
          background: "var(--surface-strong)",
          color: "var(--text)",
          fontSize: "0.82rem",
          fontWeight: "600",
          cursor: "pointer",
          transition: "background-color 0.15s ease, color 0.15s ease, border-color 0.15s ease",
          ...style
        }}
      >
        <span style={{ fontSize: "1rem", lineHeight: 1 }}><Globe size={18} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} /></span>
        <span style={{ fontFamily: isUrdu ? "var(--font-sans)" : "'Noto Nastaliq Urdu', 'Noto Sans Arabic', sans-serif" }}>
          {isUrdu ? "EN" : "اردو"}
        </span>
      </button>
    );
  }

  return (
    <button
      type="button"
      className={`lang-switcher-btn ${isUrdu ? "is-urdu" : "is-english"} ${className}`}
      onClick={toggleLanguage}
      title={isUrdu ? "Switch to English" : "اردو زبان میں تبدیل کریں"}
      aria-label="Toggle language between Urdu and English"
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: "0.5rem",
        padding: "0.5rem 0.75rem",
        borderRadius: "9999px",
        border: isUrdu
          ? "1.5px solid var(--positive)"
          : "1.5px solid var(--border)",
        background: isUrdu
          ? "var(--positive-bg)"
          : "var(--surface)",
        color: isUrdu ? "var(--positive)" : "var(--text)",
        fontSize: "0.85rem",
        fontWeight: 600,
        cursor: "pointer",
        transition: "background-color 0.2s cubic-bezier(0.4, 0, 0.2, 1), color 0.2s cubic-bezier(0.4, 0, 0.2, 1), border-color 0.2s cubic-bezier(0.4, 0, 0.2, 1)",
        boxShadow: "var(--shadow-xs)",
        userSelect: "none",
        ...style
      }}
    >
      <span style={{ fontSize: "1.05rem", lineHeight: 1 }}><Globe size={18} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} /></span>
      <span
        style={{
          fontFamily: isUrdu
            ? "Inter, -apple-system, sans-serif"
            : "'Noto Sans Arabic', 'Noto Nastaliq Urdu', sans-serif",
          fontSize: isUrdu ? "0.84rem" : "0.9rem",
          letterSpacing: isUrdu ? "0.3px" : "0"
        }}
      >
        {isUrdu ? "English" : "اردو"}
      </span>
    </button>
  );
}

export default LanguageSwitcher;
