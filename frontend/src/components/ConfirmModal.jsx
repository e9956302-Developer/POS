import { useEffect, useRef } from "react";
import { useLanguage } from "../context/LanguageContext.jsx";
import { CircleHelp, TriangleAlert, X } from "lucide-react";

export function ConfirmModal({
  isOpen,
  title,
  message,
  confirmText,
  cancelText,
  isDanger = true,
  onConfirm,
  onCancel,
  confirmDisabled = false,
  children
}) {
  const { isUrdu, isRtl } = useLanguage();
  const dialogRef = useRef(null);
  const cancelBtnRef = useRef(null);
  const confirmBtnRef = useRef(null);
  const onCancelRef = useRef(onCancel);

  // Callers commonly pass an inline onCancel, so its identity changes on
  // every parent render (for example, each keystroke in a Reason field).
  // Keep the latest callback for Escape without letting that identity
  // change rerun the initial-focus effect and steal focus while typing.
  useEffect(() => {
    onCancelRef.current = onCancel;
  }, [onCancel]);

  useEffect(() => {
    if (!isOpen) return;

    function handleKeyDown(e) {
      if (e.key === "Escape") {
        e.preventDefault();
        onCancelRef.current?.();
      }
    }

    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;

    // Focus only when the popup opens. Rerenders while it stays open --
    // typing, busy state, confirm becoming enabled, or a new inline
    // callback -- must never move focus away from the user.
    const timer = setTimeout(() => {
      const editableField = dialogRef.current?.querySelector(
        [
          'input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"]):not([type="file"]):not([type="button"]):not([type="submit"]):not([type="reset"]):not(:disabled):not([readonly])',
          "textarea:not(:disabled):not([readonly])",
          "select:not(:disabled)",
          '[contenteditable="true"]'
        ].join(", ")
      );

      if (editableField) {
        editableField.focus();
      } else if (confirmBtnRef.current && !confirmBtnRef.current.disabled) {
        confirmBtnRef.current.focus();
      } else {
        cancelBtnRef.current?.focus();
      }
    }, 40);

    return () => clearTimeout(timer);
  }, [isOpen]);

  if (!isOpen) return null;

  const defaultTitle = isUrdu ? "کیا آپ کو یقین ہے؟" : "Confirm Action";
  const defaultConfirmText = isDanger
    ? (isUrdu ? "ہاں، حذف کریں" : "Yes, Delete")
    : (isUrdu ? "تصدیق کریں" : "Confirm");
  const defaultCancelText = isUrdu ? "منسوخ کریں" : "Cancel";

  return (
    <div
      className="modal-backdrop"
      onClick={onCancel}
      style={{
        position: "fixed",
        top: 0,
        left: 0,
        right: 0,
        bottom: 0,
        background: "rgba(0, 0, 0, 0.65)",
        backdropFilter: "blur(4px)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        zIndex: 99999,
        padding: "1rem"
      }}
    >
      <div
        ref={dialogRef}
        className="modal-dialog"
        onClick={(e) => e.stopPropagation()}
        style={{
          maxWidth: "440px",
          width: "100%",
          background: "var(--surface)",
          border: "1px solid var(--border)",
          borderRadius: "14px",
          boxShadow: "var(--shadow-lg)",
          overflow: "hidden"
        }}
        dir={isRtl ? "rtl" : "ltr"}
      >
        <div
          className="modal-header"
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            padding: "1rem 1.25rem",
            borderBottom: "1px solid var(--border)"
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: "0.5rem" }}>
            <span style={{ fontSize: "1.3rem" }}>{isDanger ? <TriangleAlert size={18} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} /> : <CircleHelp size={18} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} />}</span>
            <h3 style={{ margin: 0, fontSize: "1.1rem", fontWeight: 600, color: "var(--text)" }}>
              {title || defaultTitle}
            </h3>
          </div>
          <button
            type="button"
            className="close-btn"
            onClick={onCancel}
            aria-label="Close"
            style={{
              background: "transparent",
              border: "none",
              color: "var(--text-muted)",
              fontSize: "1.2rem",
              cursor: "pointer",
              padding: "0.25rem"
            }}
          >
            <X size={16} strokeWidth={1.5} aria-hidden="true" style={{ verticalAlign: "-0.125em", flexShrink: 0 }} />
          </button>
        </div>

        <div
          className="modal-body"
          style={{
            padding: "1.5rem 1.25rem",
            fontSize: "0.95rem",
            color: "var(--text)",
            lineHeight: 1.5
          }}
        >
          {message}
          {children}
        </div>

        <div
          className="modal-footer"
          style={{
            display: "flex",
            justifyContent: "flex-end",
            gap: "0.75rem",
            padding: "1rem 1.25rem",
            borderTop: "1px solid var(--border)",
            background: "rgba(0, 0, 0, 0.1)"
          }}
        >
          <button
            ref={cancelBtnRef}
            type="button"
            className="secondary-btn"
            onClick={onCancel}
            style={{ padding: "0.5rem 1rem", fontSize: "0.9rem" }}
          >
            {cancelText || defaultCancelText}
          </button>
          <button
            ref={confirmBtnRef}
            type="button"
            className={isDanger ? "primary-btn btn-danger" : "primary-btn"}
            onClick={onConfirm}
            disabled={confirmDisabled}
            style={{
              padding: "0.5rem 1.25rem",
              fontSize: "0.9rem",
              fontWeight: 600,
              ...(isDanger ? { background: "var(--danger)", borderColor: "var(--danger)" } : {})
            }}
          >
            {confirmText || defaultConfirmText}
          </button>
        </div>
      </div>
    </div>
  );
}
