import { useState } from "react";
import { fmt, SectionTitle, round2, generateIdempotencyKey } from "../shared";
import {
  createAccount,
  updateAccount,
  establishAccountBaseline,
  getAccountHistory,
  deleteAccount,
} from "../api";
import {
  Landmark,
  Plus,
  Trash2,
  Wallet,
  CreditCard,
  Banknote,
  Pencil,
  History,
  X,
} from "lucide-react";

export default function AccountsWidget({ C, currency, accounts = [], onRefresh }) {
  const [showAdd, setShowAdd] = useState(false);
  const [editTarget, setEditTarget] = useState(null);
  const [historyTarget, setHistoryTarget] = useState(null);
  const [historyData, setHistoryData] = useState({ transactions: [], adjustments: [] });
  const [historyLoading, setHistoryLoading] = useState(false);

  const [form, setForm] = useState({
    name: "",
    type: "CHECKING",
    openingBalance: "",
    isLiquid: true,
    notes: "",
  });

  const [editForm, setEditForm] = useState({
    name: "",
    type: "CHECKING",
    newActualBalance: "",
    adjustmentReason: "Bank statement reconciliation",
    isLiquid: true,
    notes: "",
  });

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [attemptKey, setAttemptKey] = useState(generateIdempotencyKey);

  const handleAdd = async (e) => {
    e.preventDefault();
    if (!form.name.trim() || form.openingBalance === "") {
      setError("Please fill account name and opening balance");
      return;
    }
    setLoading(true);
    setError("");

    try {
      await createAccount({
        name: form.name.trim(),
        type: form.type,
        openingBalance: Number(form.openingBalance),
        currentBalance: Number(form.openingBalance),
        isLiquid: form.isLiquid,
        notes: form.notes,
      });
      setShowAdd(false);
      setForm({ name: "", type: "CHECKING", openingBalance: "", isLiquid: true, notes: "" });
      if (onRefresh) onRefresh();
    } catch (err) {
      setError(err.response?.data?.error || "Failed to add account");
    } finally {
      setLoading(false);
    }
  };

  const openEditModal = (acc) => {
    setEditTarget(acc);
    setEditForm({
      name: acc.name || "",
      type: acc.type || "CHECKING",
      newActualBalance: String(acc.currentBalance ?? 0),
      adjustmentReason: "Manual balance reconciliation",
      isLiquid: acc.isLiquid !== false,
      notes: acc.notes || "",
    });
    setAttemptKey(generateIdempotencyKey());
    setError("");
  };

  const handleEditSave = async (e) => {
    e.preventDefault();
    if (!editTarget) return;
    if (!editForm.name.trim()) {
      setError("Account name is required");
      return;
    }

    const newActual = Number(editForm.newActualBalance);
    if (!Number.isFinite(newActual)) {
      setError("Valid balance is required");
      return;
    }

    setLoading(true);
    setError("");

    try {
      await updateAccount(editTarget._id, {
        name: editForm.name.trim(),
        type: editForm.type,
        isLiquid: editForm.isLiquid,
        notes: editForm.notes,
        newActualBalance: newActual,
        adjustmentReason: editForm.adjustmentReason || "Manual balance correction",
        idempotencyKey: attemptKey,
      });
      setEditTarget(null);
      if (onRefresh) onRefresh();
    } catch (err) {
      setError(err.response?.data?.error || "Failed to update account");
    } finally {
      setLoading(false);
    }
  };

  const handleEstablishBaseline = async (acc) => {
    setLoading(true);
    try {
      await establishAccountBaseline(acc._id, {
        actualBalance: acc.currentBalance,
        notes: "User confirmed existing balance as reconciliation baseline",
      });
      if (onRefresh) onRefresh();
    } catch (err) {
      alert(err.response?.data?.error || "Failed to confirm baseline");
    } finally {
      setLoading(false);
    }
  };

  const openHistoryModal = async (acc) => {
    setHistoryTarget(acc);
    setHistoryLoading(true);
    try {
      const res = await getAccountHistory(acc._id, { limit: 50 });
      setHistoryData({
        transactions: res.data?.transactions || [],
        adjustments: res.data?.adjustments || [],
      });
    } catch (err) {
      console.error("Failed to fetch account history:", err);
      setHistoryData({ transactions: [], adjustments: [] });
    } finally {
      setHistoryLoading(false);
    }
  };

  const handleDelete = async (id) => {
    if (!window.confirm("Archive this account? Existing financial records and audit history will be preserved.")) return;
    try {
      await deleteAccount(id);
      if (onRefresh) onRefresh();
    } catch (err) {
      alert("Failed to archive account: " + (err.response?.data?.error || err.message));
    }
  };

  const getAccountIcon = (type) => {
    switch (type) {
      case "CHECKING":
        return <Landmark size={18} color={C.blue} />;
      case "SAVINGS":
        return <Landmark size={18} color={C.green} />;
      case "WALLET":
        return <Wallet size={18} color={C.gold} />;
      case "CASH":
        return <Banknote size={18} color={C.purple} />;
      default:
        return <CreditCard size={18} color={C.muted} />;
    }
  };

  const editRecordedBal = editTarget ? Number(editTarget.currentBalance || 0) : 0;
  const editActualBal = editForm.newActualBalance !== "" ? Number(editForm.newActualBalance) : editRecordedBal;
  const editAdjustment = Number.isFinite(editActualBal) ? round2(editActualBal - editRecordedBal) : 0;

  return (
    <div
      style={{
        background: C.card,
        border: `1px solid ${C.border}`,
        borderRadius: 14,
        padding: 20,
        flex: 1,
        minWidth: 280,
        display: "flex",
        flexDirection: "column",
        gap: 14,
      }}
    >
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <SectionTitle C={C}>Connected Accounts & Liquid Cash</SectionTitle>
        <button
          onClick={() => {
            setShowAdd(true);
            setError("");
          }}
          style={{
            display: "flex",
            alignItems: "center",
            gap: 4,
            padding: "5px 10px",
            borderRadius: 8,
            border: `1px solid ${C.gold}44`,
            background: C.gold + "15",
            color: C.gold,
            cursor: "pointer",
            fontSize: 12,
            fontWeight: 600,
          }}
        >
          <Plus size={14} /> Add Account
        </button>
      </div>

      <div style={{ display: "flex", flexDirection: "column", gap: 8, maxHeight: 260, overflowY: "auto" }}>
        {accounts.length === 0 ? (
          <div style={{ color: C.muted, fontSize: 13, textAlign: "center", padding: "16px 0" }}>
            No accounts configured yet. Add your bank accounts, cash, or wallets to enable automatic balance synchronization.
          </div>
        ) : (
          accounts.map((acc) => (
            <div
              key={acc._id}
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                padding: "10px 14px",
                borderRadius: 10,
                background: C.surface,
                border: `1px solid ${C.border}`,
                gap: 8,
                flexWrap: "wrap",
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0 }}>
                {getAccountIcon(acc.type)}
                <div>
                  <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                    <span style={{ fontSize: 13, fontWeight: 700, color: C.text }}>{acc.name}</span>
                    {acc.syncEnabled === false && (
                      <button
                        type="button"
                        onClick={() => handleEstablishBaseline(acc)}
                        title="Confirm starting balance baseline before transaction auto-sync"
                        style={{
                          fontSize: 10,
                          fontWeight: 700,
                          padding: "2px 6px",
                          borderRadius: 6,
                          border: `1px solid ${C.warning || "#FBBF24"}66`,
                          background: `${C.warning || "#FBBF24"}18`,
                          color: C.warning || "#FBBF24",
                          cursor: "pointer",
                        }}
                      >
                        Confirm Baseline
                      </button>
                    )}
                  </div>
                  <div style={{ fontSize: 11, color: C.muted }}>
                    {acc.type}
                    {acc.isLiquid ? " · Liquid" : " · Locked"}
                    {acc.openingBalance !== undefined && acc.openingBalance !== null
                      ? ` · Opened ${fmt(acc.openingBalance, currency)}`
                      : ""}
                  </div>
                </div>
              </div>

              <div style={{ display: "flex", alignItems: "center", gap: 8, flexShrink: 0 }}>
                <div
                  style={{
                    fontSize: 14,
                    fontWeight: 800,
                    color: C.text,
                    fontFamily: "monospace",
                    fontVariantNumeric: "tabular-nums",
                  }}
                >
                  {fmt(acc.currentBalance, currency)}
                </div>

                <button
                  type="button"
                  onClick={() => openHistoryModal(acc)}
                  style={{ background: "transparent", border: "none", color: C.muted, cursor: "pointer", padding: 4 }}
                  title="View account ledger history & adjustments"
                >
                  <History size={14} />
                </button>

                <button
                  type="button"
                  onClick={() => openEditModal(acc)}
                  style={{ background: "transparent", border: "none", color: C.blue || C.gold, cursor: "pointer", padding: 4 }}
                  title="Edit account or adjust balance"
                >
                  <Pencil size={13} />
                </button>

                <button
                  type="button"
                  onClick={() => handleDelete(acc._id)}
                  style={{ background: "transparent", border: "none", color: C.muted, cursor: "pointer", padding: 4 }}
                  title="Archive account"
                >
                  <Trash2 size={13} />
                </button>
              </div>
            </div>
          ))
        )}
      </div>

      {/* Add Account Modal */}
      {showAdd && (
        <div
          style={{
            position: "fixed",
            inset: 0,
            background: "rgba(0,0,0,0.7)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            zIndex: 9999,
            padding: 16,
          }}
        >
          <div
            style={{
              background: C.surface,
              border: `1px solid ${C.border}`,
              borderRadius: 16,
              width: "100%",
              maxWidth: 400,
              padding: 24,
            }}
          >
            <div style={{ fontSize: 16, fontWeight: 700, color: C.text, marginBottom: 14 }}>
              Add Bank / Cash Account
            </div>

            {error && (
              <div style={{ background: C.red + "22", color: C.red, padding: "8px 12px", borderRadius: 8, fontSize: 12, marginBottom: 10 }}>
                {error}
              </div>
            )}

            <form onSubmit={handleAdd} style={{ display: "flex", flexDirection: "column", gap: 12 }}>
              <div>
                <label style={{ fontSize: 12, color: C.muted, display: "block", marginBottom: 4 }}>
                  Account Name (e.g. HDFC Salary, Cash Wallet)
                </label>
                <input
                  type="text"
                  placeholder="HDFC Bank"
                  value={form.name}
                  onChange={(e) => setForm({ ...form, name: e.target.value })}
                  style={{ width: "100%", padding: "8px 10px", borderRadius: 8, border: `1px solid ${C.border}`, background: C.card, color: C.text }}
                  required
                />
              </div>

              <div>
                <label style={{ fontSize: 12, color: C.muted, display: "block", marginBottom: 4 }}>
                  Account Type
                </label>
                <select
                  value={form.type}
                  onChange={(e) => setForm({ ...form, type: e.target.value })}
                  style={{ width: "100%", padding: "8px 10px", borderRadius: 8, border: `1px solid ${C.border}`, background: C.card, color: C.text }}
                >
                  <option value="CHECKING">Checking / Salary Account</option>
                  <option value="SAVINGS">Savings Account</option>
                  <option value="WALLET">Digital Wallet (PayTM, PhonePe)</option>
                  <option value="CASH">Physical Cash</option>
                </select>
              </div>

              <div>
                <label style={{ fontSize: 12, color: C.muted, display: "block", marginBottom: 4 }}>
                  Opening Balance ({currency})
                </label>
                <input
                  type="number"
                  step="0.01"
                  placeholder="25000"
                  value={form.openingBalance}
                  onChange={(e) => setForm({ ...form, openingBalance: e.target.value })}
                  style={{ width: "100%", padding: "8px 10px", borderRadius: 8, border: `1px solid ${C.border}`, background: C.card, color: C.text }}
                  required
                />
              </div>

              <div style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 4 }}>
                <input
                  type="checkbox"
                  id="isLiquid"
                  checked={form.isLiquid}
                  onChange={(e) => setForm({ ...form, isLiquid: e.target.checked })}
                />
                <label htmlFor="isLiquid" style={{ fontSize: 12, color: C.text, cursor: "pointer" }}>
                  Include in Liquid Cash (Safe-to-Spend calculations)
                </label>
              </div>

              <div style={{ display: "flex", gap: 10, marginTop: 10 }}>
                <button
                  type="button"
                  onClick={() => setShowAdd(false)}
                  style={{ flex: 1, padding: 9, borderRadius: 8, border: `1px solid ${C.border}`, background: "transparent", color: C.muted, cursor: "pointer" }}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={loading}
                  style={{ flex: 1, padding: 9, borderRadius: 8, border: "none", background: C.accent || C.gold, color: "#FFFFFF", fontWeight: 700, cursor: "pointer" }}
                >
                  {loading ? "Adding..." : "Add Account"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Edit & Balance Adjustment Modal */}
      {editTarget && (
        <div
          style={{
            position: "fixed",
            inset: 0,
            background: "rgba(0,0,0,0.7)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            zIndex: 9999,
            padding: 16,
          }}
        >
          <div
            style={{
              background: C.surface,
              border: `1px solid ${C.border}`,
              borderRadius: 16,
              width: "100%",
              maxWidth: 420,
              padding: 24,
            }}
          >
            <div style={{ fontSize: 16, fontWeight: 700, color: C.text, marginBottom: 4 }}>
              Edit Account & Reconcile Balance
            </div>
            <div style={{ fontSize: 12, color: C.muted, marginBottom: 14 }}>
              Any balance change creates an auditable Balance Adjustment record (not counted as income/expense).
            </div>

            {error && (
              <div style={{ background: C.red + "22", color: C.red, padding: "8px 12px", borderRadius: 8, fontSize: 12, marginBottom: 10 }}>
                {error}
              </div>
            )}

            <form onSubmit={handleEditSave} style={{ display: "flex", flexDirection: "column", gap: 12 }}>
              <div>
                <label style={{ fontSize: 12, color: C.muted, display: "block", marginBottom: 4 }}>Account Name</label>
                <input
                  type="text"
                  value={editForm.name}
                  onChange={(e) => setEditForm({ ...editForm, name: e.target.value })}
                  style={{ width: "100%", padding: "8px 10px", borderRadius: 8, border: `1px solid ${C.border}`, background: C.card, color: C.text }}
                  required
                />
              </div>

              <div>
                <label style={{ fontSize: 12, color: C.muted, display: "block", marginBottom: 4 }}>Account Type</label>
                <select
                  value={editForm.type}
                  onChange={(e) => setEditForm({ ...editForm, type: e.target.value })}
                  style={{ width: "100%", padding: "8px 10px", borderRadius: 8, border: `1px solid ${C.border}`, background: C.card, color: C.text }}
                >
                  <option value="CHECKING">Checking / Salary</option>
                  <option value="SAVINGS">Savings Account</option>
                  <option value="WALLET">Digital Wallet</option>
                  <option value="CASH">Physical Cash</option>
                </select>
              </div>

              <div>
                <label style={{ fontSize: 12, color: C.muted, display: "block", marginBottom: 4 }}>
                  Actual Current Balance ({currency})
                </label>
                <input
                  type="number"
                  step="0.01"
                  value={editForm.newActualBalance}
                  onChange={(e) => setEditForm({ ...editForm, newActualBalance: e.target.value })}
                  style={{ width: "100%", padding: "8px 10px", borderRadius: 8, border: `1px solid ${C.border}`, background: C.card, color: C.text, fontWeight: 700 }}
                  required
                />
              </div>

              {editAdjustment !== 0 && (
                <div
                  style={{
                    background: C.card,
                    border: `1px solid ${C.border}`,
                    borderRadius: 10,
                    padding: "10px 12px",
                    fontSize: 12,
                  }}
                >
                  <div style={{ display: "flex", justifyContent: "space-between", color: C.muted }}>
                    <span>Recorded Balance:</span>
                    <span>{fmt(editRecordedBal, currency)}</span>
                  </div>
                  <div style={{ display: "flex", justifyContent: "space-between", fontWeight: 700, color: editAdjustment >= 0 ? C.green : C.red, marginTop: 4 }}>
                    <span>Balance Adjustment:</span>
                    <span>{editAdjustment >= 0 ? "+" : ""}{fmt(editAdjustment, currency)}</span>
                  </div>
                  <input
                    type="text"
                    placeholder="Reason for adjustment (e.g. bank statement sync)"
                    value={editForm.adjustmentReason}
                    onChange={(e) => setEditForm({ ...editForm, adjustmentReason: e.target.value })}
                    style={{ width: "100%", marginTop: 8, padding: "6px 8px", borderRadius: 6, border: `1px solid ${C.border}`, background: C.surface, color: C.text, fontSize: 12 }}
                  />
                </div>
              )}

              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <input
                  type="checkbox"
                  id="editIsLiquid"
                  checked={editForm.isLiquid}
                  onChange={(e) => setEditForm({ ...editForm, isLiquid: e.target.checked })}
                />
                <label htmlFor="editIsLiquid" style={{ fontSize: 12, color: C.text, cursor: "pointer" }}>
                  Include in Liquid Cash
                </label>
              </div>

              <div style={{ display: "flex", gap: 10, marginTop: 6 }}>
                <button
                  type="button"
                  onClick={() => setEditTarget(null)}
                  style={{ flex: 1, padding: 9, borderRadius: 8, border: `1px solid ${C.border}`, background: "transparent", color: C.muted, cursor: "pointer" }}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={loading}
                  style={{ flex: 1, padding: 9, borderRadius: 8, border: "none", background: C.accent || C.gold, color: "#FFFFFF", fontWeight: 700, cursor: "pointer" }}
                >
                  {loading ? "Saving..." : editAdjustment !== 0 ? "Save & Record Adjustment" : "Save Changes"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Account Transaction & Adjustment History Modal */}
      {historyTarget && (
        <div
          style={{
            position: "fixed",
            inset: 0,
            background: "rgba(0,0,0,0.75)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            zIndex: 9999,
            padding: 16,
          }}
        >
          <div
            style={{
              background: C.surface,
              border: `1px solid ${C.border}`,
              borderRadius: 16,
              width: "100%",
              maxWidth: 560,
              maxHeight: "85vh",
              display: "flex",
              flexDirection: "column",
              padding: 24,
            }}
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 14 }}>
              <div>
                <div style={{ fontSize: 16, fontWeight: 700, color: C.text }}>
                  {historyTarget.name} — Account Ledger
                </div>
                <div style={{ fontSize: 12, color: C.muted }}>
                  Current: <strong>{fmt(historyTarget.currentBalance, currency)}</strong>
                  {historyTarget.openingBalance !== undefined && historyTarget.openingBalance !== null
                    ? ` · Opening: ${fmt(historyTarget.openingBalance, currency)}`
                    : ""}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setHistoryTarget(null)}
                style={{ background: "transparent", border: "none", color: C.muted, cursor: "pointer" }}
              >
                <X size={18} />
              </button>
            </div>

            <div style={{ overflowY: "auto", flex: 1, display: "flex", flexDirection: "column", gap: 8 }}>
              {historyLoading ? (
                <div style={{ color: C.muted, fontSize: 13, padding: 24, textAlign: "center" }}>Loading account ledger...</div>
              ) : historyData.transactions.length === 0 ? (
                <div style={{ color: C.muted, fontSize: 13, padding: 24, textAlign: "center" }}>
                  No synchronized ledger movements recorded for this account yet.
                </div>
              ) : (
                historyData.transactions.map((t) => {
                  const isDestTransfer = t.transactionType === "TRANSFER" && String(t.toAccountId?._id || t.toAccountId) === String(historyTarget._id);
                  const isCredit = isDestTransfer || ["INCOME", "INVESTMENT_SALE", "LOAN_RECEIVED", "DEBT_REPAYMENT_RECEIVED", "OPENING_BALANCE"].includes(t.transactionType);
                  const before = isDestTransfer ? t.toAccountBalanceBefore : t.accountBalanceBefore;
                  const after = isDestTransfer ? t.toAccountBalanceAfter : t.accountBalanceAfter;
                  const amtDisplay = t.transactionType === "BALANCE_ADJUSTMENT" && before !== null && after !== null
                    ? after - before
                    : isCredit ? t.amount : -t.amount;

                  return (
                    <div
                      key={t._id}
                      style={{
                        background: C.card,
                        border: `1px solid ${C.border}`,
                        borderRadius: 10,
                        padding: "10px 12px",
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "center",
                        gap: 8,
                      }}
                    >
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontSize: 13, fontWeight: 600, color: C.text }}>
                          {t.label}
                          {t.isDeleted && <span style={{ color: C.red, marginLeft: 6, fontSize: 11 }}>(Reversed)</span>}
                        </div>
                        <div style={{ fontSize: 11, color: C.muted }}>
                          {t.transactionType} · {new Date(t.date).toLocaleDateString("en-IN")}
                          {before !== null && after !== null ? ` · Bal: ${fmt(before, currency)} → ${fmt(after, currency)}` : ""}
                        </div>
                      </div>
                      <div
                        style={{
                          fontSize: 13,
                          fontWeight: 700,
                          fontFamily: "monospace",
                          color: amtDisplay >= 0 ? C.green : C.red,
                          whiteSpace: "nowrap",
                        }}
                      >
                        {amtDisplay >= 0 ? "+" : ""}{fmt(amtDisplay, currency)}
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
