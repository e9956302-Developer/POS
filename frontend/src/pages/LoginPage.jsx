import { useState, useEffect } from "react";
import { api } from "../api.js";
import { useLanguage } from "../context/LanguageContext.jsx";
import { DayNightSwitch, useDayNightTheme } from "../components/DayNightSwitch.jsx";
import { ShieldCheck, CheckCircle2 } from "lucide-react";

export function LoginPage({ onLogin, onCompleteLogin, error, onBackToLanding, onMfaSetupRequired }) {
  const { t, isRtl } = useLanguage();
  const {
    theme: dayNightTheme,
    canAnimate: canAnimateTheme,
    handleToggleTheme
  } = useDayNightTheme();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [localError, setLocalError] = useState("");

  // MFA Challenge State
  const [step, setStep] = useState("credentials"); // 'credentials' | 'mfa_verify' | 'mfa_enroll'
  const [mfaTicket, setMfaTicket] = useState("");
  const [mfaCode, setMfaCode] = useState("");
  const [useRecoveryCode, setUseRecoveryCode] = useState(false);
  const [recoveryCode, setRecoveryCode] = useState("");

  // MFA Enrollment State (forced first-login)
  const [enrollmentToken, setEnrollmentToken] = useState("");
  const [enrollData, setEnrollData] = useState(null); // { secret, uri, recoveryCodes, ... }
  const [enrollCode, setEnrollCode] = useState("");
  const [enrollDone, setEnrollDone] = useState(false);

  // Load QR + recovery codes from server when entering enroll step
  useEffect(() => {
    if (step === "mfa_enroll" && enrollmentToken && !enrollData) {
      setBusy(true);
      api.mfaEnrollSetup(enrollmentToken)
        .then((data) => setEnrollData(data))
        .catch((err) => setLocalError(err.message || "Failed to load MFA setup. Please try again."))
        .finally(() => setBusy(false));
    }
  }, [step, enrollmentToken, enrollData]);

  async function handleSubmit(event) {
    event?.preventDefault();
    setBusy(true);
    setLocalError("");
    try {
      const result = await onLogin({ email, password });
      if (result?.mfaRequired) {
        setMfaTicket(result.mfaTicket);
        setStep("mfa_verify");
        setMfaCode("");
        setRecoveryCode("");
      } else if (result?.mfaSetupRequired) {
        // User hasn't enrolled MFA yet (mandatory all portals) — inline enrollment
        setEnrollmentToken(result.enrollmentToken);
        setEnrollData(null);
        setEnrollCode("");
        setEnrollDone(false);
        setStep("mfa_enroll");
        // Also notify App.jsx if it wants to open its own modal
        if (onMfaSetupRequired) {
          onMfaSetupRequired({ enrollmentToken: result.enrollmentToken, user: result.user });
        }
      }
    } catch (loginError) {
      setLocalError(loginError.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleMfaVerifySubmit(event) {
    event?.preventDefault();
    setBusy(true);
    setLocalError("");
    try {
      const payload = useRecoveryCode
        ? { mfaTicket, recoveryCode: recoveryCode.trim() }
        : { mfaTicket, code: mfaCode.replace(/\D/g, "") };

      if (!useRecoveryCode && payload.code.length !== 6) {
        throw new Error("Please enter your full 6-digit authenticator code.");
      }
      if (useRecoveryCode && !payload.recoveryCode) {
        throw new Error("Please enter an emergency recovery code.");
      }

      const verifyRes = await api.mfaVerify(payload);
      if (onCompleteLogin) {
        onCompleteLogin(verifyRes);
      }
    } catch (verifyError) {
      setLocalError(verifyError.message || "Invalid verification code or recovery code");
    } finally {
      setBusy(false);
    }
  }

  async function handleEnrollConfirm(event) {
    event?.preventDefault();
    if (!enrollData) return;
    setBusy(true);
    setLocalError("");
    try {
      const cleanCode = enrollCode.replace(/\D/g, "");
      if (cleanCode.length !== 6) throw new Error("Please enter your full 6-digit authenticator code.");
      await api.mfaEnrollConfirm({
        enrollmentToken,
        secret: enrollData.secret,
        code: cleanCode,
        recoveryCodes: enrollData.recoveryCodes
      });
      setEnrollDone(true);
      setLocalError("");
    } catch (err) {
      setLocalError(err.message || "MFA enrollment failed. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  const activeError = error || localError;
  const isDeactivatedAlert =
    activeError &&
    (activeError.toLowerCase().includes("deactivated") ||
      activeError.toLowerCase().includes("disabled") ||
      activeError.toLowerCase().includes("inactive") ||
      activeError.toLowerCase().includes("suspended"));

  return (
    <div className="login-shell" style={{ position: "relative" }}>
      <div className="login-topbar">
        {onBackToLanding ? (
          <button
            type="button"
            onClick={onBackToLanding}
            className="login-back-to-landing-btn"
          >
            <span>{isRtl ? "→" : "←"}</span> Main page
          </button>
        ) : (
          <span />
        )}

        <DayNightSwitch
          theme={dayNightTheme}
          canAnimate={canAnimateTheme}
          onToggle={handleToggleTheme}
        />
      </div>

      <div className="login-main-center">
      {step === "mfa_enroll" ? (
        /* ========================================================
           STEP: FORCED MFA ENROLLMENT (first login, all portals)
           ======================================================== */
        <div className="login-card login-mfa-step">
          <div className="login-mfa-icon-badge"><ShieldCheck size={20} /></div>
          <h2 className="login-title">Set up two-factor authentication</h2>
          <p className="muted small" style={{ margin: "0 0 1rem" }}>
            Two-factor authentication is required for all accounts. Set it up to continue.
          </p>

          {activeError && <div className="alert error" style={{ marginBottom: "1rem" }}>{activeError}</div>}

          {enrollDone ? (
            <div style={{ textAlign: "center" }}>
              <div style={{ marginBottom: "0.5rem" }}><CheckCircle2 size={28} /></div>
              <p style={{ fontWeight: 600, marginBottom: "0.5rem" }}>Two-factor authentication is on</p>
              <p className="muted small" style={{ marginBottom: "1rem" }}>Please log in again with your authenticator app.</p>
              <button className="primary-btn" onClick={() => { setStep("credentials"); setLocalError(""); setEnrollData(null); }}>
                Back to login
              </button>
            </div>
          ) : busy && !enrollData ? (
            <p className="muted small">Loading MFA setup…</p>
          ) : enrollData ? (
            <form onSubmit={handleEnrollConfirm} style={{ width: "100%" }}>
              <p style={{ fontSize: "0.82rem", color: "var(--text-muted)", margin: "0 0 0.5rem" }}>
                1. Scan this QR code in Google Authenticator, Microsoft Authenticator, or Bitwarden:
              </p>
              <div style={{ background: "#fff", padding: "0.75rem", borderRadius: "8px", display: "inline-block", marginBottom: "0.75rem" }}>
                <img
                  src={`https://api.qrserver.com/v1/create-qr-code/?size=180x180&data=${encodeURIComponent(enrollData.uri)}`}
                  alt="Authenticator QR Code"
                  width={180} height={180}
                />
              </div>
              <p style={{ fontSize: "0.78rem", color: "var(--text-muted)", marginBottom: "0.4rem" }}>
                Or enter this key manually: <code style={{ background: "var(--surface-strong)", padding: "2px 6px", borderRadius: "4px", fontSize: "0.76rem" }}>{enrollData.secret}</code>
              </p>
              <p style={{ fontSize: "0.82rem", color: "var(--text-muted)", margin: "0.75rem 0 0.3rem" }}>
                2. Save your recovery codes. They are shown only once:
              </p>
              <div style={{ background: "var(--surface-strong)", borderRadius: "6px", padding: "0.5rem 0.75rem", fontSize: "0.74rem", fontFamily: "monospace", lineHeight: 1.8, marginBottom: "0.75rem", maxHeight: "120px", overflowY: "auto", border: "1px solid var(--border)" }}>
                {enrollData.recoveryCodes.map((c) => <div key={c}>{c}</div>)}
              </div>
              <p style={{ fontSize: "0.82rem", color: "var(--text-muted)", margin: "0 0 0.3rem" }}>
                3. Enter the 6-digit code from your authenticator:
              </p>
              <input
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                value={enrollCode}
                onChange={(e) => setEnrollCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
                placeholder="000 000"
                autoFocus
                required
                className="login-mfa-otp-input font-mono"
                disabled={busy}
              />
              <button
                type="submit"
                className="primary-btn"
                disabled={busy || enrollCode.length !== 6}
                style={{ width: "100%", marginTop: "0.5rem" }}
              >
                {busy ? "Enabling…" : "Confirm and enable"}
              </button>
              <button type="button" className="btn btn-ghost" onClick={() => { setStep("credentials"); setLocalError(""); setEnrollData(null); }} style={{ marginTop: "0.6rem", fontSize: "0.82rem", color: "var(--text-muted)" }}>
                ← Back to login
              </button>
            </form>
          ) : null}
        </div>
      ) : step === "credentials" ? (
        <form className="login-card" onSubmit={handleSubmit}>
          <div className="brand-lockup large" style={{ flexDirection: "column", alignItems: "center", textAlign: "center", gap: "0.6rem" }}>
            <img src="/logo.webp" alt="DigitalMarkaz360" className="login-logo-img" />
            <div>
              <h1 className="login-title">DigitalMarkaz360</h1>
              <p className="muted login-tagline" style={{ margin: "4px 0 2px", fontWeight: 500 }}>
                Poora Karobar, Ek Markaz
              </p>
              <p className="urdu-tagline" style={{ margin: 0, fontSize: "0.88rem", opacity: 0.8, direction: "rtl" }}>
                پورا کاروبار، ایک مرکز
              </p>
            </div>
          </div>

          {activeError ? (
            <div
              className={`alert ${isDeactivatedAlert ? "alert-inactive" : "error"}`}
              style={
                isDeactivatedAlert
                  ? {
                      borderLeft: "4px solid var(--danger)",
                      background: "var(--danger-bg)",
                      padding: "0.85rem 1rem",
                      borderRadius: "8px",
                      margin: "0.8rem 0"
                    }
                  : undefined
              }
            >
              {isDeactivatedAlert ? (
                <div>
                  <div>
                    <strong style={{ display: "block", marginBottom: "0.2rem" }}>
                      Account notice
                    </strong>
                    <span style={{ fontSize: "0.88rem", lineHeight: 1.4 }}>{activeError}</span>
                  </div>
                </div>
              ) : (
                activeError
              )}
            </div>
          ) : null}

          <label>
            {t("auth.email", "Email")}
            <input
              type="email"
              value={email}
              autoComplete="username"
              onChange={(event) => setEmail(event.target.value)}
              required
            />
          </label>
          <label>
            {t("auth.password", "Password")}
            <input
              type="password"
              value={password}
              autoComplete="current-password"
              onChange={(event) => setPassword(event.target.value)}
              required
            />
          </label>
          <button className="primary-btn" disabled={busy}>
            {busy ? t("auth.loggingIn", "Signing in...") : t("auth.loginBtn", "Login")}
          </button>
        </form>
      ) : (
        /* ========================================================
           STEP 2: TWO-FACTOR AUTHENTICATION (MFA) CHALLENGE
           ======================================================== */
        <form className="login-card login-mfa-step" onSubmit={handleMfaVerifySubmit}>
          <div className="login-mfa-icon-badge">
            <ShieldCheck size={20} />
          </div>

          <h2 className="login-title">Two-factor authentication</h2>
          <p className="muted small" style={{ margin: "0 0 1rem" }}>
            Account: <strong>{email}</strong>
          </p>

          {activeError ? (
            <div className="alert error" style={{ width: "100%", marginBottom: "1rem" }}>
              {activeError}
            </div>
          ) : null}

          {!useRecoveryCode ? (
            <>
              <p style={{ fontSize: "0.88rem", color: "var(--text-muted)", margin: 0 }}>
                Enter the 6-digit code generated by your authenticator app (Google Authenticator, Microsoft Authenticator, or Bitwarden):
              </p>

              <input
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={8}
                value={mfaCode}
                onChange={(e) => setMfaCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
                placeholder="000 000"
                autoFocus
                required
                className="login-mfa-otp-input font-mono"
                disabled={busy}
              />


              <button
                type="submit"
                className="primary-btn"
                disabled={busy || mfaCode.trim().length !== 6}
                style={{ width: "100%", marginTop: "0.5rem" }}
              >
                {busy ? "Verifying…" : "Verify and sign in"}
              </button>

              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => {
                  setUseRecoveryCode(true);
                  setLocalError("");
                }}
                style={{ marginTop: "0.8rem", fontSize: "0.82rem", color: "var(--text-muted)" }}
              >
                Use a recovery code instead
              </button>
            </>
          ) : (
            <>
              <p style={{ fontSize: "0.88rem", color: "var(--text-muted)", margin: 0 }}>
                Enter one of your recovery codes, for example <code>ABCD-1234-EFGH</code>:
              </p>

              <input
                type="text"
                value={recoveryCode}
                onChange={(e) => setRecoveryCode(e.target.value.toUpperCase())}
                placeholder="XXXX-XXXX-XXXX"
                autoFocus
                required
                className="login-mfa-recovery-input font-mono"
                disabled={busy}
              />

              <button
                type="submit"
                className="primary-btn"
                disabled={busy || !recoveryCode.trim()}
                style={{ width: "100%", marginTop: "0.5rem" }}
              >
                {busy ? "Verifying…" : "Sign in with recovery code"}
              </button>

              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => {
                  setUseRecoveryCode(false);
                  setLocalError("");
                }}
                style={{ marginTop: "0.8rem", fontSize: "0.82rem", color: "var(--text-muted)" }}
              >
                ← Back to authenticator code
              </button>
            </>
          )}

          <div style={{ marginTop: "1.25rem", borderTop: "1px solid var(--border)", width: "100%", paddingTop: "0.8rem" }}>
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => {
                setStep("credentials");
                setLocalError("");
              }}
              style={{ fontSize: "0.82rem", color: "var(--text-muted)" }}
            >
              ← Back to email and password
            </button>
          </div>
        </form>
      )}
      </div>
    </div>
  );
}
