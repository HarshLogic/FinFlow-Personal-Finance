import { useState, useEffect } from "react";
import { RotateCcw, LogOut, UserPlus, Clock, Compass, AlertTriangle } from "lucide-react";

function formatRemaining(expiresAt) {
  if (!expiresAt) return "60:00";
  const diffSec = Math.max(0, Math.floor((new Date(expiresAt).getTime() - Date.now()) / 1000));
  const mins = Math.floor(diffSec / 60);
  const secs = diffSec % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

export default function DemoBanner({
  C,
  expiresAt,
  isMobile,
  demoLoading,
  onResetDemo,
  onExitDemo,
  onCreateAccount,
  onStartTour,
}) {
  const [confirmReset, setConfirmReset] = useState(false);
  const [remainingText, setRemainingText] = useState(() => formatRemaining(expiresAt));

  useEffect(() => {
    setRemainingText(formatRemaining(expiresAt));
    const timer = setInterval(() => {
      setRemainingText(formatRemaining(expiresAt));
    }, 1000);
    return () => clearInterval(timer);
  }, [expiresAt]);

  const isLowTime = (() => {
    if (!expiresAt) return false;
    return new Date(expiresAt).getTime() - Date.now() < 5 * 60 * 1000;
  })();

  const handleConfirmReset = async () => {
    setConfirmReset(false);
    if (onResetDemo) await onResetDemo();
  };

  return (
    <div
      role="region"
      aria-label="Demo Mode Banner"
      style={{
        background: `linear-gradient(90deg, ${C.accent}18, ${C.surface})`,
        borderBottom: `1px solid ${C.accent}44`,
        padding: isMobile ? "8px 12px" : "8px 24px",
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        flexWrap: "wrap",
        gap: 10,
        zIndex: 25,
        flexShrink: 0,
      }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", minWidth: 0 }}>
        <span
          style={{
            fontSize: 10,
            fontWeight: 800,
            letterSpacing: "0.06em",
            textTransform: "uppercase",
            padding: "3px 8px",
            borderRadius: 999,
            background: C.accent,
            color: "#FFFFFF",
            flexShrink: 0,
          }}
        >
          DEMO MODE
        </span>

        <span style={{ fontSize: 12, fontWeight: 600, color: C.text }}>
          You're exploring FinFlow in Demo Mode. All financial data is fictional.
        </span>

        <span
          title="Remaining demo session lifetime"
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: 4,
            fontSize: 11,
            fontWeight: 700,
            fontVariantNumeric: "tabular-nums",
            color: isLowTime ? C.error : C.muted,
            background: C.card,
            border: `1px solid ${isLowTime ? C.error + "55" : C.border}`,
            padding: "2px 8px",
            borderRadius: 999,
          }}
        >
          <Clock size={11} />
          {remainingText}
        </span>
      </div>

      <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
        {confirmReset ? (
          <div style={{ display: "flex", alignItems: "center", gap: 6, background: C.card, border: `1px solid ${C.warning}66`, borderRadius: 8, padding: "4px 8px" }}>
            <AlertTriangle size={13} color={C.warning} />
            <span style={{ fontSize: 11, fontWeight: 600, color: C.text }}>Restore baseline data?</span>
            <button
              type="button"
              onClick={handleConfirmReset}
              disabled={demoLoading}
              style={{
                padding: "3px 8px",
                borderRadius: 6,
                border: "none",
                background: C.accent,
                color: "#FFFFFF",
                fontSize: 11,
                fontWeight: 700,
                cursor: demoLoading ? "not-allowed" : "pointer",
              }}
            >
              {demoLoading ? "Resetting..." : "Confirm"}
            </button>
            <button
              type="button"
              onClick={() => setConfirmReset(false)}
              style={{
                padding: "3px 7px",
                borderRadius: 6,
                border: `1px solid ${C.border}`,
                background: "transparent",
                color: C.muted,
                fontSize: 11,
                cursor: "pointer",
              }}
            >
              Cancel
            </button>
          </div>
        ) : (
          <>
            {onStartTour && (
              <button
                type="button"
                onClick={onStartTour}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 5,
                  padding: "5px 10px",
                  borderRadius: 7,
                  border: `1px solid ${C.border}`,
                  background: C.card,
                  color: C.text,
                  fontSize: 11,
                  fontWeight: 600,
                  cursor: "pointer",
                }}
              >
                <Compass size={12} color={C.accent} />
                Tour
              </button>
            )}

            <button
              type="button"
              onClick={() => setConfirmReset(true)}
              disabled={demoLoading}
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 5,
                padding: "5px 10px",
                borderRadius: 7,
                border: `1px solid ${C.border}`,
                background: C.card,
                color: C.text,
                fontSize: 11,
                fontWeight: 600,
                cursor: demoLoading ? "not-allowed" : "pointer",
              }}
            >
              <RotateCcw size={12} />
              Reset Demo
            </button>

            <button
              type="button"
              onClick={onCreateAccount}
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 5,
                padding: "5px 11px",
                borderRadius: 7,
                border: "none",
                background: C.accent,
                color: "#FFFFFF",
                fontSize: 11,
                fontWeight: 700,
                cursor: "pointer",
              }}
            >
              <UserPlus size={12} />
              Create Free Account
            </button>

            <button
              type="button"
              onClick={onExitDemo}
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 4,
                padding: "5px 10px",
                borderRadius: 7,
                border: `1px solid ${C.error}44`,
                background: `${C.error}14`,
                color: C.error,
                fontSize: 11,
                fontWeight: 600,
                cursor: "pointer",
              }}
            >
              <LogOut size={12} />
              Exit Demo
            </button>
          </>
        )}
      </div>
    </div>
  );
}
