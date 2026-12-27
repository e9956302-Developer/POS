import React, { useState, useEffect, useRef } from "react";
import { Keyboard } from "lucide-react";

/**
 * PurchaseHeaderShortcuts
 * 
 * Displays the 4 active shortcuts on the Purchase Counter (Inward Counter):
 * F2 Save Vendor Purchase · F8 Scan Field · F9 Discount · F10 Payment Modes
 * 
 * - Aligned to the RIGHT side on a single line
 * - Collapses to "Shortcuts" trigger on < 80rem (1280px) with popover
 * - Popover closes on Esc or outside click
 * - tabIndex={-1}, muted theme text color
 */
export default function PurchaseHeaderShortcuts({ isUrdu = false }) {
  const [popoverOpen, setPopoverOpen] = useState(false);
  const containerRef = useRef(null);

  // Close on outside click or Escape key
  useEffect(() => {
    if (!popoverOpen) return;

    const handleKeyDown = (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        setPopoverOpen(false);
      }
    };

    const handlePointerDown = (e) => {
      if (containerRef.current && !containerRef.current.contains(e.target)) {
        setPopoverOpen(false);
      }
    };

    document.addEventListener("keydown", handleKeyDown);
    document.addEventListener("pointerdown", handlePointerDown);
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
      document.removeEventListener("pointerdown", handlePointerDown);
    };
  }, [popoverOpen]);

  const shortcutItems = [
    { key: "F2", label: isUrdu ? "خریداری محفوظ کریں" : "Save Vendor Purchase" },
    { key: "F8", label: isUrdu ? "اسکین فیلڈ" : "Scan Field" },
    { key: "F9", label: isUrdu ? "رعایت" : "Discount" },
    { key: "F10", label: isUrdu ? "ادائیگی طریقے" : "Payment Modes" }
  ];

  return (
    <div
      ref={containerRef}
      className="purchase-shortcuts-bar"
      tabIndex={-1}
      aria-hidden="true"
      onMouseEnter={() => setPopoverOpen(true)}
      onMouseLeave={() => setPopoverOpen(false)}
    >
      {/* Full horizontal line for widths >= 80rem */}
      <div className="purchase-shortcuts-full" tabIndex={-1}>
        <span className="shortcut-chunk">
          <kbd className="shortcut-kbd">F2</kbd> {isUrdu ? "خریداری محفوظ کریں" : "Save Vendor Purchase"}
        </span>
        <span className="shortcut-sep">·</span>
        <span className="shortcut-chunk">
          <kbd className="shortcut-kbd">F8</kbd> {isUrdu ? "اسکین فیلڈ" : "Scan Field"}
        </span>
        <span className="shortcut-sep">·</span>
        <span className="shortcut-chunk">
          <kbd className="shortcut-kbd">F9</kbd> {isUrdu ? "رعایت" : "Discount"}
        </span>
        <span className="shortcut-sep">·</span>
        <span className="shortcut-chunk">
          <kbd className="shortcut-kbd">F10</kbd> {isUrdu ? "ادائیگی طریقے" : "Payment Modes"}
        </span>
      </div>

      {/* Collapsed trigger for widths < 80rem */}
      <div className="purchase-shortcuts-collapsed-wrap" tabIndex={-1}>
        <button
          type="button"
          tabIndex={-1}
          className="purchase-shortcuts-trigger"
          onClick={() => setPopoverOpen((prev) => !prev)}
          title="Keyboard Shortcuts"
        >
          <Keyboard size={16} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} /> {isUrdu ? "شارٹ کٹس" : "Shortcuts"}
        </button>

        {popoverOpen && (
          <div className="purchase-shortcuts-popover" tabIndex={-1}>
            <div className="purchase-shortcuts-popover-header">
              <span><Keyboard size={16} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} /> {isUrdu ? "کی بورڈ شارٹ کٹس" : "Keyboard Shortcuts"}</span>
            </div>
            <div className="purchase-shortcuts-popover-content">
              {shortcutItems.map((item) => (
                <div key={item.key} className="purchase-shortcuts-popover-item">
                  <kbd className="shortcut-kbd">{item.key}</kbd>
                  <span className="shortcut-label">{item.label}</span>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
