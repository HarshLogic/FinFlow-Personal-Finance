import { useState } from "react";
import { ArrowRight, ArrowLeft, X, Sparkles, CheckCircle2 } from "lucide-react";

const TOUR_STEPS = [
  {
    title: "Financial Dashboard",
    page: "dashboard",
    summary:
      "Review real-time Net Worth (₹2,95,000), Total Assets (₹3,35,000), Liabilities (₹40,000), cashflow analytics, and recurring commitments computed deterministically from your ledger.",
    highlight: "Look at the Hero Net Worth & Asset Allocation panels.",
  },
  {
    title: "Bank Account Synchronization",
    page: "dashboard",
    summary:
      "Inspect HDFC Bank (₹90,000), SBI Bank (₹55,000), and Cash Wallet (₹5,000). Edit any balance to create an auditable Balance Adjustment without distorting income/expense reports.",
    highlight: "Scroll to Connected Accounts at the bottom of the Overview.",
  },
  {
    title: "Add a Transaction",
    page: "expenses",
    summary:
      "Record Income, Expenses, Internal Transfers, Investments, Loans, or Peer Debt repayments with live Previous -> Expected New balance previews and full Edit/Delete reversals.",
    highlight: "Try recording ₹5,000 Income or ₹1,000 Expense on HDFC Bank.",
  },
  {
    title: "Safe-to-Spend",
    page: "dashboard",
    summary:
      "See your exact daily safe spending budget derived cleanly from liquid bank cash minus unpaid bills, monthly savings commitments, and your protected safety buffer.",
    highlight: "Located at the top-right Hero Bento card on your Overview.",
  },
  {
    title: "Can I Afford It?",
    page: "affordability",
    summary:
      "Sync your live financial profile and simulate any Full Payment or EMI purchase without creating fake ledger transactions. Track and contribute to Savings Goals right below.",
    highlight: "Click 'Sync from My FinFlow Data' to populate Demo User metrics.",
  },
  {
    title: "Investment Portfolio & Loans",
    page: "portfolio",
    summary:
      "Track sample Stocks (₹80,000), Mutual Funds & SIPs (₹60,000), Fixed Deposits (₹40,000 current value vs maturity), Other Assets, and Loans & Liabilities with principal/interest repayments.",
    highlight: "Switch across tabs to buy, sell, redeem FDs, or repay loan EMIs.",
  },
  {
    title: "Monthly CA Report",
    page: "ca-report",
    summary:
      "Audit 6 months of completed financial history generated dynamically from the ledger, including 50/30/20 splits, category trends, recommendations, PDF & CSV exports.",
    highlight: "Select any previous month or export formatted PDF/CSV snapshots.",
  },
  {
    title: "Financial Health Score & Rulebook",
    page: "milestones",
    summary:
      "FinFlow separates your data-driven 100-point Health Score from self-reported Foundation Milestones (Emergency Fund & Health Insurance) plus 28 interactive Rulebook calculators.",
    highlight: "Toggle Health Insurance to observe your Foundation Score rise from 50 to 100.",
  },
];

export default function DemoTour({ C, isOpen, onClose, onNavigate }) {
  const [stepIdx, setStepIdx] = useState(0);

  if (!isOpen) return null;

  const step = TOUR_STEPS[stepIdx];
  const isFirst = stepIdx === 0;
  const isLast = stepIdx === TOUR_STEPS.length - 1;

  const goToStep = (nextIdx) => {
    setStepIdx(nextIdx);
    const target = TOUR_STEPS[nextIdx];
    if (target && onNavigate) {
      onNavigate(target.page);
    }
  };

  return (
    <div
      role="dialog"
      aria-label="FinFlow Interactive Product Tour"
      style={{
        position: "fixed",
        bottom: 24,
        left: 24,
        maxWidth: 400,
        width: "calc(100vw - 48px)",
        background: C.surface,
        border: `1px solid ${C.accent}66`,
        borderRadius: 16,
        padding: 20,
        boxShadow: "0 18px 40px rgba(0,0,0,0.45)",
        zIndex: 60,
        color: C.text,
      }}
    >
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 10 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 11, fontWeight: 700, color: C.accent, textTransform: "uppercase", letterSpacing: "0.05em" }}>
          <Sparkles size={14} />
          Guided Tour · Step {stepIdx + 1} of {TOUR_STEPS.length}
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Skip guided tour"
          style={{ background: "transparent", border: "none", color: C.muted, cursor: "pointer", padding: 2 }}
        >
          <X size={16} />
        </button>
      </div>

      <h3 style={{ margin: "0 0 6px 0", fontSize: 16, fontWeight: 700, color: C.text }}>{step.title}</h3>
      <p style={{ margin: "0 0 10px 0", fontSize: 12.5, lineHeight: 1.55, color: C.muted }}>{step.summary}</p>
      <div
        style={{
          fontSize: 11.5,
          fontWeight: 600,
          color: C.accent,
          background: `${C.accent}14`,
          borderRadius: 8,
          padding: "7px 10px",
          marginBottom: 14,
        }}
      >
        {step.highlight}
      </div>

      {/* Step progress dots */}
      <div style={{ display: "flex", gap: 4, marginBottom: 14 }}>
        {TOUR_STEPS.map((_, idx) => (
          <button
            key={idx}
            type="button"
            aria-label={`Jump to tour step ${idx + 1}`}
            onClick={() => goToStep(idx)}
            style={{
              flex: 1,
              height: 4,
              borderRadius: 2,
              border: "none",
              cursor: "pointer",
              background: idx <= stepIdx ? C.accent : C.border,
            }}
          />
        ))}
      </div>

      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
        <button
          type="button"
          onClick={onClose}
          style={{
            background: "transparent",
            border: "none",
            color: C.muted,
            fontSize: 12,
            cursor: "pointer",
            padding: "6px 8px",
          }}
        >
          Skip Tour
        </button>

        <div style={{ display: "flex", gap: 8 }}>
          {!isFirst && (
            <button
              type="button"
              onClick={() => goToStep(stepIdx - 1)}
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 4,
                padding: "7px 12px",
                borderRadius: 8,
                border: `1px solid ${C.border}`,
                background: C.card,
                color: C.text,
                fontSize: 12,
                fontWeight: 600,
                cursor: "pointer",
              }}
            >
              <ArrowLeft size={13} />
              Back
            </button>
          )}

          <button
            type="button"
            onClick={() => (isLast ? onClose() : goToStep(stepIdx + 1))}
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 5,
              padding: "7px 14px",
              borderRadius: 8,
              border: "none",
              background: C.accent,
              color: "#FFFFFF",
              fontSize: 12,
              fontWeight: 700,
              cursor: "pointer",
            }}
          >
            {isLast ? (
              <>
                <CheckCircle2 size={13} />
                Explore Freely
              </>
            ) : (
              <>
                Next Step
                <ArrowRight size={13} />
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}
