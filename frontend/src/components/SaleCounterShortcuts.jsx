import React, { useState, useEffect, useRef } from "react";
import { Keyboard, X } from "lucide-react";

export function SaleCounterShortcuts() {
  const [isOpen, setIsOpen] = useState(false);
  const containerRef = useRef(null);

  // Close popover on click outside or Escape
  useEffect(() => {
    if (!isOpen) return;

    function handleClickOutside(event) {
      if (containerRef.current && !containerRef.current.contains(event.target)) {
        setIsOpen(false);
      }
    }

    function handleKeyDown(event) {
      if (event.key === "Escape") {
        event.preventDefault();
        setIsOpen(false);
      }
    }

    document.addEventListener("mousedown", handleClickOutside);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [isOpen]);

  return (
    <div
      ref={containerRef}
      className="pos-shortcuts-container"
      style={{
        position: "relative",
        display: "inline-flex",
        alignItems: "center",
        flexShrink: 0,
        whiteSpace: "nowrap",
        marginInlineStart: "auto",
        paddingInlineStart: "0.5rem"
      }}
    >
      {/* Full inline indicators on viewports >= 80rem (1280px) */}
      <span
        className="pos-shortcuts-inline muted small"
        style={{
          fontSize: "0.75rem",
          fontWeight: "500",
          color: "var(--text-muted)",
          userSelect: "none",
          whiteSpace: "nowrap"
        }}
      >
        F2 Complete Sale · F8 Scan Field · F9 Discount · F10 Payment Modes
      </span>

      {/* Collapsed button on viewports < 80rem */}
      <button
        type="button"
        className="pos-shortcuts-btn ghost-btn btn-sm"
        onClick={() => setIsOpen((prev) => !prev)}
        title="View keyboard shortcuts"
        aria-label="View keyboard shortcuts"
        aria-expanded={isOpen}
        style={{
          fontSize: "0.74rem",
          padding: "2px 8px",
          height: "24px",
          borderRadius: "4px",
          border: "1px solid var(--border)",
          background: "var(--surface)",
          color: "var(--text-muted)",
          display: "none", // toggled via CSS media queries
          alignItems: "center",
          gap: "4px",
          cursor: "pointer"
        }}
      >
        <span><Keyboard size={18} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} /></span>
        <span>Shortcuts</span>
      </button>

      {/* Shortcuts popover */}
      {isOpen && (
        <div
          className="pos-shortcuts-popover"
          style={{
            position: "absolute",
            top: "calc(100% + 4px)",
            right: 0,
            zIndex: 1000,
            background: "var(--surface)",
            border: "1px solid var(--border)",
            borderRadius: "8px",
            boxShadow: "var(--shadow-md)",
            padding: "0.5rem 0.75rem",
            minWidth: "15.5rem",
            color: "var(--text)"
          }}
        >
          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              marginBottom: "0.5rem",
              paddingBottom: "0.25rem",
              borderBottom: "1px solid var(--border)"
            }}
          >
            <span style={{ fontSize: "0.75rem", fontWeight: 600, color: "var(--text-muted)", }}>
              Keyboard Shortcuts
            </span>
            <button
              type="button"
              className="ghost-btn"
              onClick={() => setIsOpen(false)}
              style={{ fontSize: "0.75rem", padding: "0 4px", color: "var(--text-muted)", cursor: "pointer" }}
              aria-label="Close shortcuts"
            >
              <X size={16} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} />
            </button>
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: "0.5rem", fontSize: "0.8rem" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "0.5rem" }}>
              <kbd style={{ background: "var(--surface-hover)", padding: "2px 4px", borderRadius: "4px", border: "1px solid var(--border)", fontSize: "0.75rem", fontWeight: "600" }}>
                F2 / Ctrl+Enter
              </kbd>
              <span style={{ color: "var(--text)", fontWeight: "500" }}>Complete Sale</span>
            </div>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "0.5rem" }}>
              <kbd style={{ background: "var(--surface-hover)", padding: "2px 4px", borderRadius: "4px", border: "1px solid var(--border)", fontSize: "0.75rem", fontWeight: "600" }}>
                F8
              </kbd>
              <span style={{ color: "var(--text)", fontWeight: "500" }}>Scan Field</span>
            </div>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "0.5rem" }}>
              <kbd style={{ background: "var(--surface-hover)", padding: "2px 4px", borderRadius: "4px", border: "1px solid var(--border)", fontSize: "0.75rem", fontWeight: "600" }}>
                F9
              </kbd>
              <span style={{ color: "var(--text)", fontWeight: "500" }}>Discount</span>
            </div>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "0.5rem" }}>
              <kbd style={{ background: "var(--surface-hover)", padding: "2px 4px", borderRadius: "4px", border: "1px solid var(--border)", fontSize: "0.75rem", fontWeight: "600" }}>
                F10
              </kbd>
              <span style={{ color: "var(--text)", fontWeight: "500" }}>Payment Modes</span>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default SaleCounterShortcuts;
