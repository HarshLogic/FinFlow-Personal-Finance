import { useState, useEffect, useMemo, useCallback } from "react";
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
} from "recharts";
import {
  ArrowLeftRight,
  Pencil,
  Trash2,
  X,
  CheckCircle2,
  AlertTriangle,
  Info,
} from "lucide-react";

import {
  getExpenses,
  getIncome,
  getLedgerTransactions,
  createLedgerTransaction,
  editLedgerTransaction,
  deleteLedgerTransaction,
  exportExpenses,
  getAccounts,
  getStocks,
  getMF,
  getFDs,
  getAssets,
  getLiabilities,
  getSplits,
  getNetWorth,
} from "../api";

import {
  fmt,
  round2,
  generateIdempotencyKey,
  MetricCard,
  SectionTitle,
  Pill,
  Spinner,
  ErrorBox,
  CAT_ICON,
  CATEGORIES,
} from "../shared";

const TXN_TYPES = [
  { value: "EXPENSE", label: "Expense" },
  { value: "INCOME", label: "Income" },
  { value: "TRANSFER", label: "Internal Transfer" },
  { value: "INVESTMENT_BUY", label: "Investment Purchase" },
  { value: "INVESTMENT_SALE", label: "Investment Sale" },
  { value: "LOAN_RECEIVED", label: "Loan Received" },
  { value: "LOAN_REPAYMENT", label: "Loan Repayment" },
  { value: "DEBT_REPAYMENT_RECEIVED", label: "Peer Debt Repayment Received" },
];

const todayStr = () => new Date().toISOString().split("T")[0];

const buildEmptyForm = (defaultAccountId = "") => ({
  txnType: "EXPENSE",
  date: todayStr(),
  category: "Food",
  label: "",
  amount: "",
  expenseType: "need",
  accountId: defaultAccountId,
  toAccountId: "",
  syncWithAccount: Boolean(defaultAccountId),
  confirmBaseline: false,
  notes: "",
  // Contextual fields
  holdingType: "STOCK",
  holdingId: "",
  ticker: "",
  qty: "1",
  rate: "7",
  tenure: "12",
  assetCategory: "GOLD",
  loanType: "PERSONAL_LOAN",
  interestRate: "0",
  liabilityId: "",
  principalAmount: "",
  interestAmount: "",
  splitExpenseId: "",
});

export default function ExpenseTracker({ C, currency }) {
  const [expenses, setExpenses] = useState([]);
  const [income, setIncome] = useState([]);
  const [ledgerTxns, setLedgerTxns] = useState([]);
  const [accounts, setAccounts] = useState([]);
  const [stocks, setStocks] = useState([]);
  const [mfs, setMfs] = useState([]);
  const [fds, setFds] = useState([]);
  const [otherAssets, setOtherAssets] = useState([]);
  const [liabilities, setLiabilities] = useState([]);
  const [splits, setSplits] = useState([]);
  const [netWorthData, setNetWorthData] = useState(null);

  const [form, setForm] = useState(() => buildEmptyForm(""));
  const [attemptKey, setAttemptKey] = useState(generateIdempotencyKey);
  const [filter, setFilter] = useState("all");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);
  const [successMsg, setSuccessMsg] = useState("");

  // Edit Modal State
  const [editTarget, setEditTarget] = useState(null);
  const [editForm, setEditForm] = useState(null);
  const [editSaving, setEditSaving] = useState(false);
  const [editError, setEditError] = useState("");

  // --------------------------------------------------
  // LOAD ALL SYNCHRONIZED FINANCIAL DATA
  // --------------------------------------------------
  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [
        expRes,
        incRes,
        ledgerRes,
        accRes,
        nwRes,
        stRes,
        mfRes,
        fdRes,
        assetRes,
        libRes,
        splitRes,
      ] = await Promise.allSettled([
        getExpenses({ limit: 150 }),
        getIncome({ limit: 150 }),
        getLedgerTransactions({ limit: 200 }),
        getAccounts(),
        getNetWorth(),
        getStocks(),
        getMF(),
        getFDs(),
        getAssets(),
        getLiabilities(),
        getSplits({ status: "ALL" }),
      ]);

      if (expRes.status === "fulfilled") {
        setExpenses(expRes.value.data?.expenses || []);
      }
      if (incRes.status === "fulfilled") {
        const d = incRes.value.data;
        setIncome(d?.income || d?.incomes || (Array.isArray(d) ? d : []));
      }
      if (ledgerRes.status === "fulfilled") {
        setLedgerTxns(ledgerRes.value.data?.transactions || []);
      }
      if (accRes.status === "fulfilled") {
        const rawAcc = accRes.value.data;
        const accList = Array.isArray(rawAcc) ? rawAcc : rawAcc?.accounts || [];
        setAccounts(accList);
        // Default first account for newly recorded income/expenses if not picked yet
        setForm((prev) => {
          if (!prev.accountId && accList.length > 0 && prev.txnType === "EXPENSE" && prev.label === "") {
            return { ...prev, accountId: accList[0]._id, syncWithAccount: true };
          }
          return prev;
        });
      }
      if (nwRes.status === "fulfilled") {
        setNetWorthData(nwRes.value.data?.data || null);
      }
      if (stRes.status === "fulfilled") setStocks(stRes.value.data || []);
      if (mfRes.status === "fulfilled") setMfs(mfRes.value.data || []);
      if (fdRes.status === "fulfilled") setFds(fdRes.value.data || []);
      if (assetRes.status === "fulfilled") setOtherAssets(assetRes.value.data?.assets || []);
      if (libRes.status === "fulfilled") setLiabilities(libRes.value.data?.liabilities || []);
      if (splitRes.status === "fulfilled") setSplits(splitRes.value.data || []);
    } catch (e) {
      setError(e.response?.data?.error || "Failed to load transactions");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  // --------------------------------------------------
  // LIVE BALANCE PREVIEW CALCULATION
  // --------------------------------------------------
  const preview = useMemo(() => {
    const primaryAcc = accounts.find((a) => a._id === form.accountId);
    const destAcc = accounts.find((a) => a._id === form.toAccountId);

    let effAmt = Number(form.amount) || 0;
    if (form.txnType === "LOAN_REPAYMENT" && (form.principalAmount !== "" || form.interestAmount !== "")) {
      effAmt = round2((Number(form.principalAmount) || 0) + (Number(form.interestAmount) || 0));
    }
    const willSync = Boolean(form.syncWithAccount && form.accountId);

    const getDelta = () => {
      if (!willSync) return 0;
      if (["INCOME", "INVESTMENT_SALE", "LOAN_RECEIVED", "DEBT_REPAYMENT_RECEIVED"].includes(form.txnType)) {
        return effAmt;
      }
      if (["EXPENSE", "TRANSFER", "INVESTMENT_BUY", "LOAN_REPAYMENT"].includes(form.txnType)) {
        return -effAmt;
      }
      return 0;
    };

    const delta = getDelta();
    const prevPrimary = primaryAcc ? Number(primaryAcc.currentBalance || 0) : null;
    const nextPrimary = prevPrimary !== null ? round2(prevPrimary + delta) : null;

    const prevDest = destAcc && form.txnType === "TRANSFER" ? Number(destAcc.currentBalance || 0) : null;
    const nextDest = prevDest !== null ? round2(prevDest + (willSync ? effAmt : 0)) : null;

    return {
      effAmt,
      willSync,
      primaryAcc,
      destAcc,
      prevPrimary,
      nextPrimary,
      delta,
      prevDest,
      nextDest,
      insufficientFunds:
        willSync &&
        primaryAcc &&
        !primaryAcc.allowOverdraft &&
        delta < 0 &&
        nextPrimary < 0,
      needsBaseline:
        willSync &&
        ((primaryAcc && primaryAcc.syncEnabled === false) ||
          (form.txnType === "TRANSFER" && destAcc && destAcc.syncEnabled === false)),
    };
  }, [accounts, form]);

  // --------------------------------------------------
  // SUBMIT UNIFIED TRANSACTION
  // --------------------------------------------------
  const handleAdd = async (e) => {
    if (e) e.preventDefault();
    setError(null);
    setSuccessMsg("");

    const amt = preview.effAmt;
    if (!amt || amt <= 0) {
      setError("Please enter a valid positive amount.");
      return;
    }

    if (form.txnType === "TRANSFER") {
      if (!form.accountId || !form.toAccountId) {
        setError("Select both source and destination accounts for transfer.");
        return;
      }
      if (form.accountId === form.toAccountId) {
        setError("Source and destination accounts must be different.");
        return;
      }
    }

    if (form.txnType === "LOAN_REPAYMENT" && !form.liabilityId) {
      setError("Please select the loan you are repaying.");
      return;
    }

    if (form.txnType === "DEBT_REPAYMENT_RECEIVED" && !form.splitExpenseId) {
      setError("Please select the borrower / split receivable being settled.");
      return;
    }

    if (form.txnType === "INVESTMENT_SALE" && !form.holdingId) {
      setError("Please select the investment holding being sold.");
      return;
    }

    setSaving(true);
    try {
      const payload = {
        transactionType: form.txnType,
        date: form.date || todayStr(),
        amount: amt,
        accountId: form.accountId || null,
        toAccountId: form.txnType === "TRANSFER" ? form.toAccountId : null,
        syncWithAccount: Boolean(form.accountId && form.syncWithAccount),
        confirmBaseline: Boolean(form.confirmBaseline),
        category: form.category,
        expenseType: form.expenseType,
        label: form.label || TXN_TYPES.find((t) => t.value === form.txnType)?.label || "Transaction",
        notes: form.notes,
        idempotencyKey: attemptKey,
      };

      if (form.txnType === "INVESTMENT_BUY" || form.txnType === "INVESTMENT_SALE") {
        payload.holdingType = form.holdingType;
        payload.holdingId = form.holdingId || null;
        payload.holdingDetails = {
          ticker: form.ticker || form.label,
          name: form.label,
          qty: Number(form.qty) || 1,
          units: Number(form.qty) || 100,
          rate: Number(form.rate) || 7,
          tenure: Number(form.tenure) || 12,
          bank: form.label || "Bank FD",
          assetCategory: form.assetCategory,
        };
      } else if (form.txnType === "LOAN_RECEIVED") {
        payload.loanDetails = {
          name: form.label || "Loan",
          type: form.loanType,
          interestRate: Number(form.interestRate) || 0,
        };
      } else if (form.txnType === "LOAN_REPAYMENT") {
        payload.liabilityId = form.liabilityId;
        payload.principalAmount = Number(form.principalAmount) || amt;
        payload.interestAmount = Number(form.interestAmount) || 0;
      } else if (form.txnType === "DEBT_REPAYMENT_RECEIVED") {
        payload.splitExpenseId = form.splitExpenseId;
      }

      await createLedgerTransaction(payload);

      setAttemptKey(generateIdempotencyKey());
      setForm(buildEmptyForm(accounts[0]?._id || ""));
      setSuccessMsg("Transaction saved and synchronized cleanly!");
      setTimeout(() => setSuccessMsg(""), 3500);
      await loadAll();
    } catch (err) {
      setError(err.response?.data?.error || "Failed to record transaction");
    } finally {
      setSaving(false);
    }
  };

  // --------------------------------------------------
  // EDIT TRANSACTION MODAL HANDLERS
  // --------------------------------------------------
  const openEditModal = (item) => {
    setEditTarget(item);
    setEditForm({
      transactionType: item.txnKind || "EXPENSE",
      label: item.label || "",
      amount: String(item.amount || ""),
      date: item.date ? new Date(item.date).toISOString().split("T")[0] : todayStr(),
      category: item.category || "Other",
      expenseType: item.expenseType || item.type || "need",
      accountId: item.accountId?._id || item.accountId || "",
      toAccountId: item.toAccountId?._id || item.toAccountId || "",
      syncWithAccount: Boolean(item.balanceSynced || item.syncWithAccount),
      notes: item.notes || "",
      confirmBaseline: true,
    });
    setEditError("");
  };

  const handleSaveEdit = async (e) => {
    e.preventDefault();
    if (!editTarget || !editForm) return;
    if (!editForm.amount || Number(editForm.amount) <= 0) {
      setEditError("Positive amount is required.");
      return;
    }

    setEditSaving(true);
    setEditError("");
    try {
      await editLedgerTransaction(editTarget._id, {
        transactionType: editForm.transactionType,
        label: editForm.label,
        amount: Number(editForm.amount),
        date: editForm.date,
        category: editForm.category,
        expenseType: editForm.expenseType,
        accountId: editForm.accountId || null,
        toAccountId: editForm.transactionType === "TRANSFER" ? editForm.toAccountId || null : null,
        syncWithAccount: Boolean(editForm.accountId && editForm.syncWithAccount),
        notes: editForm.notes,
        confirmBaseline: Boolean(editForm.confirmBaseline),
      });
      setEditTarget(null);
      setEditForm(null);
      setSuccessMsg("Transaction updated & bank balances recalculated!");
      setTimeout(() => setSuccessMsg(""), 3500);
      await loadAll();
    } catch (err) {
      setEditError(err.response?.data?.error || "Failed to update transaction");
    } finally {
      setEditSaving(false);
    }
  };

  // --------------------------------------------------
  // DELETE TRANSACTION (REVERSAL + SOFT DELETE)
  // --------------------------------------------------
  const handleDelete = async (item) => {
    const syncText = item.balanceSynced
      ? "Its linked account/holding balance effect will be reversed automatically."
      : "No account balance was synced to this historical entry.";
    if (!window.confirm(`Archive "${item.label}"? ${syncText}`)) return;

    try {
      await deleteLedgerTransaction(item._id);
      setSuccessMsg("Transaction reversed and archived cleanly.");
      setTimeout(() => setSuccessMsg(""), 3500);
      await loadAll();
    } catch (err) {
      setError(err.response?.data?.error || "Failed to reverse/delete transaction");
    }
  };

  // --------------------------------------------------
  // EXPORT CSV
  // --------------------------------------------------
  const handleExport = async () => {
    if (!expenses || expenses.length === 0) {
      setError("No transactions available to export.");
      return;
    }
    try {
      const response = await exportExpenses();
      const blob =
        response.data instanceof Blob ? response.data : new Blob([response.data], { type: "text/csv" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.setAttribute("download", "finflow-transactions.csv");
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
    } catch (e) {
      setError("Failed to export transactions.");
    }
  };

  // --------------------------------------------------
  // DERIVED METRICS & UNIFIED LEDGER FEED
  // --------------------------------------------------
  const { needSpend, wantSpend, totalOperatingIncome, catData, unifiedFeed } = useMemo(() => {
    const needs = expenses
      .filter((e) => e.type === "need" && e.category !== "Savings")
      .reduce((s, e) => s + Number(e.amount || 0), 0);

    const wants = expenses
      .filter((e) => e.type === "want" && e.category !== "Savings")
      .reduce((s, e) => s + Number(e.amount || 0), 0);

    const incTotal = income.reduce((s, i) => s + Number(i.amount || 0), 0);

    const categories = CATEGORIES.map((c) => ({
      name: c,
      need: expenses.filter((e) => e.category === c && e.type === "need").reduce((s, e) => s + Number(e.amount || 0), 0),
      want: expenses.filter((e) => e.category === c && e.type === "want").reduce((s, e) => s + Number(e.amount || 0), 0),
    })).filter((c) => c.need + c.want > 0);

    // Combine unified LedgerTransactions + any pre-ledger unlinked Expense / Income
    const linkedExpIds = new Set();
    const linkedIncIds = new Set();
    const items = [];

    for (const lt of ledgerTxns) {
      if (lt.expenseId) linkedExpIds.add(String(lt.expenseId));
      if (lt.incomeId) linkedIncIds.add(String(lt.incomeId));

      items.push({
        _id: lt._id,
        txnKind: lt.transactionType,
        label: lt.label,
        amount: Number(lt.amount || 0),
        date: lt.date,
        category: lt.category || "Other",
        expenseType: lt.expenseType,
        accountId: lt.accountId,
        toAccountId: lt.toAccountId,
        balanceSynced: Boolean(lt.balanceSynced),
        syncWithAccount: Boolean(lt.syncWithAccount),
        accountBalanceBefore: lt.accountBalanceBefore,
        accountBalanceAfter: lt.accountBalanceAfter,
        notes: lt.notes,
        editable: ["EXPENSE", "INCOME", "TRANSFER"].includes(lt.transactionType),
        deletable: !["BALANCE_ADJUSTMENT", "OPENING_BALANCE", "RECONCILIATION_BASELINE"].includes(lt.transactionType),
      });
    }

    for (const exp of expenses) {
      if (!linkedExpIds.has(String(exp._id))) {
        items.push({
          _id: exp._id,
          txnKind: "EXPENSE",
          label: exp.label,
          amount: Number(exp.amount || 0),
          date: exp.date,
          category: exp.category || "Other",
          expenseType: exp.type,
          type: exp.type,
          accountId: exp.accountId,
          balanceSynced: Boolean(exp.balanceSynced),
          syncWithAccount: Boolean(exp.syncWithAccount),
          notes: exp.notes,
          editable: true,
          deletable: true,
        });
      }
    }

    for (const inc of income) {
      if (!linkedIncIds.has(String(inc._id))) {
        items.push({
          _id: inc._id,
          txnKind: "INCOME",
          label: inc.source,
          amount: Number(inc.amount || 0),
          date: inc.date,
          category: "Savings",
          accountId: inc.accountId,
          balanceSynced: Boolean(inc.balanceSynced),
          syncWithAccount: Boolean(inc.syncWithAccount),
          notes: inc.notes,
          editable: true,
          deletable: true,
        });
      }
    }

    items.sort((a, b) => new Date(b.date) - new Date(a.date));

    const filtered = items.filter((item) => {
      if (filter === "all") return true;
      if (filter === "need") return item.txnKind === "EXPENSE" && item.expenseType === "need";
      if (filter === "want") return item.txnKind === "EXPENSE" && item.expenseType === "want";
      if (filter === "income") return item.txnKind === "INCOME";
      if (filter === "transfers") return item.txnKind === "TRANSFER";
      if (filter === "wealth") {
        return ["INVESTMENT_BUY", "INVESTMENT_SALE", "LOAN_RECEIVED", "LOAN_REPAYMENT", "DEBT_REPAYMENT_RECEIVED"].includes(
          item.txnKind
        );
      }
      if (filter === "adjustments") {
        return ["BALANCE_ADJUSTMENT", "OPENING_BALANCE", "RECONCILIATION_BASELINE"].includes(item.txnKind);
      }
      return true;
    });

    return {
      needSpend: needs,
      wantSpend: wants,
      totalOperatingIncome: incTotal,
      catData: categories,
      unifiedFeed: filtered,
    };
  }, [expenses, income, ledgerTxns, filter]);

  const saleOptions = useMemo(() => {
    if (form.holdingType === "STOCK") return stocks.map((s) => ({ id: s._id, label: `${s.ticker} (${s.qty} shares @ ₹${s.cmp || s.avgPrice})` }));
    if (form.holdingType === "MUTUAL_FUND") return mfs.map((m) => ({ id: m._id, label: `${m.name} (${m.units} units)` }));
    if (form.holdingType === "FIXED_DEPOSIT") return fds.map((f) => ({ id: f._id, label: `${f.bank} FD (₹${f.principal})` }));
    if (form.holdingType === "OTHER_ASSET") return otherAssets.map((a) => ({ id: a._id, label: `${a.name} (₹${a.currentValue})` }));
    return [];
  }, [form.holdingType, stocks, mfs, fds, otherAssets]);

  const activeLoans = useMemo(
    () => liabilities.filter((l) => l.status !== "PAID_OFF" && l.status !== "CLOSED"),
    [liabilities]
  );
  const pendingSplits = useMemo(
    () => splits.filter((s) => s.status !== "SETTLED"),
    [splits]
  );

  if (loading) return <Spinner C={C} />;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
      {error && <ErrorBox C={C} message={error} onRetry={loadAll} />}

      {successMsg && (
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 8,
            padding: "12px 16px",
            borderRadius: 10,
            background: `${C.green}18`,
            border: `1px solid ${C.green}44`,
            color: C.green,
            fontSize: 13,
            fontWeight: 600,
          }}
        >
          <CheckCircle2 size={16} />
          <span>{successMsg}</span>
        </div>
      )}

      {/* ── SUMMARY METRICS ── */}
      <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
        <MetricCard C={C} icon="✅" label="Total Needs" value={fmt(needSpend, currency)} subColor={C.green} sub="Essential living expenses" />
        <MetricCard C={C} icon="🎯" label="Total Wants" value={fmt(wantSpend, currency)} subColor={C.gold} sub="Discretionary expenses" />
        <MetricCard
          C={C}
          icon="💰"
          label="Operating Income"
          value={fmt(totalOperatingIncome, currency)}
          subColor={C.green}
          sub="Excludes transfers, loans & repayments"
        />
        <MetricCard
          C={C}
          icon="🏦"
          label="Bank & Cash Total"
          value={fmt(netWorthData?.totalCashAndBank || 0, currency)}
          subColor={C.blue}
          sub={`Net Worth: ${fmt(netWorthData?.netWorth || 0, currency)}`}
        />
      </div>

      {/* ── SYNCHRONIZED TRANSACTION ENTRY FORM ── */}
      <div style={{ background: C.card, border: `1px solid ${C.border}`, borderRadius: 14, padding: 20 }}>
        <SectionTitle C={C}>Record Synchronized Transaction</SectionTitle>

        <form onSubmit={handleAdd} style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 170px), 1fr))", gap: 10 }}>
            {/* TRANSACTION TYPE */}
            <div>
              <label style={{ fontSize: 11, color: C.muted, display: "block", marginBottom: 4 }}>Transaction Type</label>
              <select
                value={form.txnType}
                onChange={(e) => {
                  const nextType = e.target.value;
                  setForm((p) => ({
                    ...p,
                    txnType: nextType,
                    syncWithAccount: Boolean(p.accountId),
                  }));
                }}
                style={{
                  width: "100%",
                  padding: "9px 12px",
                  borderRadius: 8,
                  border: `1px solid ${C.border}`,
                  background: C.surface,
                  color: C.text,
                  fontSize: 13,
                  fontWeight: 600,
                }}
              >
                {TXN_TYPES.map((t) => (
                  <option key={t.value} value={t.value}>
                    {t.label}
                  </option>
                ))}
              </select>
            </div>

            {/* SOURCE / PRIMARY ACCOUNT */}
            <div>
              <label style={{ fontSize: 11, color: C.muted, display: "block", marginBottom: 4 }}>
                {form.txnType === "TRANSFER" ? "From Account" : "Bank / Cash Account"}
              </label>
              <select
                value={form.accountId}
                onChange={(e) => {
                  const accId = e.target.value;
                  setForm((p) => ({
                    ...p,
                    accountId: accId,
                    syncWithAccount: Boolean(accId),
                  }));
                }}
                style={{
                  width: "100%",
                  padding: "9px 12px",
                  borderRadius: 8,
                  border: `1px solid ${C.border}`,
                  background: C.surface,
                  color: C.text,
                  fontSize: 13,
                }}
              >
                {form.txnType !== "TRANSFER" && <option value="">No account (Historical / Ledger only)</option>}
                {form.txnType === "TRANSFER" && <option value="">Select Source Account</option>}
                {accounts.map((acc) => (
                  <option key={acc._id} value={acc._id}>
                    {acc.name} ({fmt(acc.currentBalance, currency)})
                  </option>
                ))}
              </select>
            </div>

            {/* DESTINATION ACCOUNT (FOR TRANSFER) */}
            {form.txnType === "TRANSFER" && (
              <div>
                <label style={{ fontSize: 11, color: C.muted, display: "block", marginBottom: 4 }}>To Account</label>
                <select
                  value={form.toAccountId}
                  onChange={(e) => setForm((p) => ({ ...p, toAccountId: e.target.value }))}
                  style={{
                    width: "100%",
                    padding: "9px 12px",
                    borderRadius: 8,
                    border: `1px solid ${C.border}`,
                    background: C.surface,
                    color: C.text,
                    fontSize: 13,
                  }}
                >
                  <option value="">Select Destination Account</option>
                  {accounts
                    .filter((acc) => acc._id !== form.accountId)
                    .map((acc) => (
                      <option key={acc._id} value={acc._id}>
                        {acc.name} ({fmt(acc.currentBalance, currency)})
                      </option>
                    ))}
                </select>
              </div>
            )}

            {/* DATE */}
            <div>
              <label style={{ fontSize: 11, color: C.muted, display: "block", marginBottom: 4 }}>Date</label>
              <input
                type="date"
                value={form.date}
                onChange={(e) => setForm((p) => ({ ...p, date: e.target.value }))}
                style={{
                  width: "100%",
                  padding: "9px 12px",
                  borderRadius: 8,
                  border: `1px solid ${C.border}`,
                  background: C.surface,
                  color: C.text,
                  fontSize: 13,
                }}
              />
            </div>

            {/* DESCRIPTION */}
            <div>
              <label style={{ fontSize: 11, color: C.muted, display: "block", marginBottom: 4 }}>Description / Payee</label>
              <input
                type="text"
                placeholder={form.txnType === "INCOME" ? "Salary, Freelance..." : "Merchant or description"}
                value={form.label}
                onChange={(e) => setForm((p) => ({ ...p, label: e.target.value }))}
                style={{
                  width: "100%",
                  padding: "9px 12px",
                  borderRadius: 8,
                  border: `1px solid ${C.border}`,
                  background: C.surface,
                  color: C.text,
                  fontSize: 13,
                }}
              />
            </div>

            {/* AMOUNT (hidden if Loan Repayment uses Principal + Interest below) */}
            {form.txnType !== "LOAN_REPAYMENT" && (
              <div>
                <label style={{ fontSize: 11, color: C.muted, display: "block", marginBottom: 4 }}>Amount ({currency})</label>
                <input
                  type="number"
                  step="0.01"
                  min="0.01"
                  placeholder="0.00"
                  value={form.amount}
                  onChange={(e) => setForm((p) => ({ ...p, amount: e.target.value }))}
                  style={{
                    width: "100%",
                    padding: "9px 12px",
                    borderRadius: 8,
                    border: `1px solid ${C.border}`,
                    background: C.surface,
                    color: C.text,
                    fontSize: 13,
                    fontWeight: 700,
                  }}
                />
              </div>
            )}
          </div>

          {/* EXPENSE-SPECIFIC CONTROLS */}
          {form.txnType === "EXPENSE" && (
            <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center" }}>
              <select
                value={form.category}
                onChange={(e) => setForm((p) => ({ ...p, category: e.target.value }))}
                style={{
                  padding: "9px 12px",
                  background: C.surface,
                  border: `1px solid ${C.border}`,
                  borderRadius: 8,
                  color: C.text,
                  fontSize: 13,
                }}
              >
                {CATEGORIES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>

              <div style={{ display: "flex", gap: 8 }}>
                {["need", "want"].map((t) => (
                  <button
                    key={t}
                    type="button"
                    onClick={() => setForm((p) => ({ ...p, expenseType: t }))}
                    style={{
                      padding: "8px 16px",
                      borderRadius: 8,
                      border: `1px solid ${form.expenseType === t ? C.gold : C.border}`,
                      background: form.expenseType === t ? C.gold + "22" : C.surface,
                      color: form.expenseType === t ? C.gold : C.muted,
                      cursor: "pointer",
                      fontSize: 13,
                      fontWeight: 600,
                      textTransform: "capitalize",
                    }}
                  >
                    {t}
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* INVESTMENT BUY / SALE CONTEXTUAL FIELDS */}
          {(form.txnType === "INVESTMENT_BUY" || form.txnType === "INVESTMENT_SALE") && (
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 10 }}>
              <select
                value={form.holdingType}
                onChange={(e) => setForm((p) => ({ ...p, holdingType: e.target.value, holdingId: "" }))}
                style={{ padding: "8px 10px", borderRadius: 8, border: `1px solid ${C.border}`, background: C.surface, color: C.text, fontSize: 13 }}
              >
                <option value="STOCK">Stock</option>
                <option value="MUTUAL_FUND">Mutual Fund</option>
                <option value="FIXED_DEPOSIT">Fixed Deposit</option>
                <option value="OTHER_ASSET">Other Asset (Gold, PPF...)</option>
              </select>

              {form.txnType === "INVESTMENT_SALE" ? (
                <select
                  value={form.holdingId}
                  onChange={(e) => setForm((p) => ({ ...p, holdingId: e.target.value }))}
                  style={{ padding: "8px 10px", borderRadius: 8, border: `1px solid ${C.border}`, background: C.surface, color: C.text, fontSize: 13 }}
                >
                  <option value="">Select Holding to Sell</option>
                  {saleOptions.map((h) => (
                    <option key={h.id} value={h.id}>
                      {h.label}
                    </option>
                  ))}
                </select>
              ) : (
                <>
                  {(form.holdingType === "STOCK" || form.holdingType === "MUTUAL_FUND") && (
                    <input
                      type="number"
                      step="any"
                      placeholder={form.holdingType === "STOCK" ? "Quantity" : "Units"}
                      value={form.qty}
                      onChange={(e) => setForm((p) => ({ ...p, qty: e.target.value }))}
                      style={{ padding: "8px 10px", borderRadius: 8, border: `1px solid ${C.border}`, background: C.surface, color: C.text, fontSize: 13 }}
                    />
                  )}
                  {form.holdingType === "FIXED_DEPOSIT" && (
                    <>
                      <input
                        type="number"
                        step="any"
                        placeholder="Rate % p.a."
                        value={form.rate}
                        onChange={(e) => setForm((p) => ({ ...p, rate: e.target.value }))}
                        style={{ padding: "8px 10px", borderRadius: 8, border: `1px solid ${C.border}`, background: C.surface, color: C.text, fontSize: 13 }}
                      />
                      <input
                        type="number"
                        placeholder="Tenure (months)"
                        value={form.tenure}
                        onChange={(e) => setForm((p) => ({ ...p, tenure: e.target.value }))}
                        style={{ padding: "8px 10px", borderRadius: 8, border: `1px solid ${C.border}`, background: C.surface, color: C.text, fontSize: 13 }}
                      />
                    </>
                  )}
                </>
              )}
            </div>
          )}

          {/* LOAN RECEIVED / REPAYMENT / DEBT REPAYMENT CONTEXTUAL FIELDS */}
          {form.txnType === "LOAN_RECEIVED" && (
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(160px, 1fr))", gap: 10 }}>
              <select
                value={form.loanType}
                onChange={(e) => setForm((p) => ({ ...p, loanType: e.target.value }))}
                style={{ padding: "8px 10px", borderRadius: 8, border: `1px solid ${C.border}`, background: C.surface, color: C.text, fontSize: 13 }}
              >
                <option value="PERSONAL_LOAN">Personal Loan</option>
                <option value="HOME_LOAN">Home Loan</option>
                <option value="CAR_LOAN">Car Loan</option>
                <option value="EDUCATION_LOAN">Education Loan</option>
                <option value="INFORMAL_LOAN">Loan from Friend/Family</option>
                <option value="OTHER">Other Liability</option>
              </select>
              <input
                type="number"
                step="0.1"
                placeholder="Interest Rate % p.a."
                value={form.interestRate}
                onChange={(e) => setForm((p) => ({ ...p, interestRate: e.target.value }))}
                style={{ padding: "8px 10px", borderRadius: 8, border: `1px solid ${C.border}`, background: C.surface, color: C.text, fontSize: 13 }}
              />
            </div>
          )}

          {form.txnType === "LOAN_REPAYMENT" && (
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(160px, 1fr))", gap: 10 }}>
              <select
                value={form.liabilityId}
                onChange={(e) => setForm((p) => ({ ...p, liabilityId: e.target.value }))}
                style={{ padding: "8px 10px", borderRadius: 8, border: `1px solid ${C.border}`, background: C.surface, color: C.text, fontSize: 13 }}
              >
                <option value="">Select Loan to Repay</option>
                {activeLoans.map((l) => (
                  <option key={l._id} value={l._id}>
                    {l.name} (Outstanding: {fmt(l.outstandingPrincipal, currency)})
                  </option>
                ))}
              </select>
              <input
                type="number"
                step="0.01"
                min="0"
                placeholder="Principal Portion (₹)"
                value={form.principalAmount}
                onChange={(e) => setForm((p) => ({ ...p, principalAmount: e.target.value }))}
                style={{ padding: "8px 10px", borderRadius: 8, border: `1px solid ${C.border}`, background: C.surface, color: C.text, fontSize: 13 }}
              />
              <input
                type="number"
                step="0.01"
                min="0"
                placeholder="Interest Portion (₹)"
                value={form.interestAmount}
                onChange={(e) => setForm((p) => ({ ...p, interestAmount: e.target.value }))}
                style={{ padding: "8px 10px", borderRadius: 8, border: `1px solid ${C.border}`, background: C.surface, color: C.text, fontSize: 13 }}
              />
            </div>
          )}

          {form.txnType === "DEBT_REPAYMENT_RECEIVED" && (
            <div>
              <select
                value={form.splitExpenseId}
                onChange={(e) => {
                  const sp = pendingSplits.find((x) => x._id === e.target.value);
                  const rem = sp ? Math.max(0, round2((sp.amount || 0) - (sp.settledAmount || 0))) : "";
                  setForm((p) => ({
                    ...p,
                    splitExpenseId: e.target.value,
                    amount: p.amount || String(rem),
                    label: sp ? `Repayment from ${sp.borrowerName}` : p.label,
                  }));
                }}
                style={{ width: "100%", padding: "8px 10px", borderRadius: 8, border: `1px solid ${C.border}`, background: C.surface, color: C.text, fontSize: 13 }}
              >
                <option value="">Select Pending Receivable (Who Owes Me)</option>
                {pendingSplits.map((s) => {
                  const rem = Math.max(0, (s.amount || 0) - (s.settledAmount || 0));
                  return (
                    <option key={s._id} value={s._id}>
                      {s.borrowerName} — Remaining: {fmt(rem, currency)}
                    </option>
                  );
                })}
              </select>
            </div>
          )}

          {/* SYNCHRONIZATION CHECKBOX & LIVE BALANCE PREVIEW */}
          {form.accountId && (
            <div
              style={{
                background: C.surface,
                border: `1px solid ${preview.insufficientFunds ? C.red + "66" : C.border}`,
                borderRadius: 12,
                padding: "12px 16px",
                display: "flex",
                flexDirection: "column",
                gap: 8,
              }}
            >
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
                <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13, fontWeight: 600, color: C.text, cursor: "pointer" }}>
                  <input
                    type="checkbox"
                    checked={form.syncWithAccount}
                    onChange={(e) => setForm((p) => ({ ...p, syncWithAccount: e.target.checked }))}
                  />
                  <span>Automatically update account balance</span>
                </label>

                <span style={{ fontSize: 11, color: C.muted }}>
                  {form.syncWithAccount
                    ? "Real-time balance synchronization enabled"
                    : "Historical / ledger-only (bank balance unchanged)"}
                </span>
              </div>

              {preview.primaryAcc && (
                <div style={{ display: "flex", gap: 20, flexWrap: "wrap", fontSize: 12, borderTop: `1px solid ${C.border}`, paddingTop: 8 }}>
                  <div>
                    <span style={{ color: C.muted }}>{preview.primaryAcc.name} Previous: </span>
                    <strong style={{ fontFamily: "monospace" }}>{fmt(preview.prevPrimary, currency)}</strong>
                  </div>
                  <div>
                    <span style={{ color: C.muted }}>Effect: </span>
                    <strong style={{ color: preview.delta >= 0 ? C.green : C.red, fontFamily: "monospace" }}>
                      {preview.delta >= 0 ? "+" : ""}
                      {fmt(preview.delta, currency)}
                    </strong>
                  </div>
                  <div>
                    <span style={{ color: C.muted }}>Expected New: </span>
                    <strong style={{ color: preview.insufficientFunds ? C.red : C.text, fontFamily: "monospace" }}>
                      {fmt(preview.nextPrimary, currency)}
                    </strong>
                  </div>
                </div>
              )}

              {form.txnType === "TRANSFER" && preview.destAcc && (
                <div style={{ display: "flex", gap: 20, flexWrap: "wrap", fontSize: 12 }}>
                  <div>
                    <span style={{ color: C.muted }}>{preview.destAcc.name} Previous: </span>
                    <strong style={{ fontFamily: "monospace" }}>{fmt(preview.prevDest, currency)}</strong>
                  </div>
                  <div>
                    <span style={{ color: C.muted }}>Expected New: </span>
                    <strong style={{ color: C.green, fontFamily: "monospace" }}>{fmt(preview.nextDest, currency)}</strong>
                  </div>
                </div>
              )}

              {preview.insufficientFunds && (
                <div style={{ display: "flex", alignItems: "center", gap: 6, color: C.red, fontSize: 12, fontWeight: 600 }}>
                  <AlertTriangle size={14} />
                  <span>Insufficient funds in selected account for this debit.</span>
                </div>
              )}

              {preview.needsBaseline && (
                <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12, color: C.warning || "#FBBF24", cursor: "pointer" }}>
                  <input
                    type="checkbox"
                    checked={form.confirmBaseline}
                    onChange={(e) => setForm((p) => ({ ...p, confirmBaseline: e.target.checked }))}
                  />
                  <span>
                    Confirm existing recorded balance as opening/reconciliation baseline before enabling synchronization
                  </span>
                </label>
              )}

              {["TRANSFER", "LOAN_RECEIVED", "DEBT_REPAYMENT_RECEIVED", "INVESTMENT_BUY"].includes(form.txnType) && (
                <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 11, color: C.muted }}>
                  <Info size={13} />
                  <span>This transaction will synchronize balances without being counted as new income or consumption expense.</span>
                </div>
              )}
            </div>
          )}

          <div style={{ display: "flex", justifyContent: "flex-end" }}>
            <button
              type="submit"
              disabled={saving || preview.insufficientFunds}
              style={{
                padding: "10px 24px",
                background: saving || preview.insufficientFunds ? C.border : C.accent || C.gold,
                color: "#FFFFFF",
                border: "none",
                borderRadius: 8,
                fontWeight: 600,
                fontSize: 13,
                cursor: saving || preview.insufficientFunds ? "not-allowed" : "pointer",
              }}
            >
              {saving ? "Syncing..." : "+ Record Transaction"}
            </button>
          </div>
        </form>
      </div>

      {/* ── CHART + UNIFIED TRANSACTION LEDGER ── */}
      <div style={{ display: "flex", gap: 16, flexWrap: "wrap" }}>
        {/* CATEGORY CHART */}
        <div style={{ background: C.card, border: `1px solid ${C.border}`, borderRadius: 14, padding: 20, flex: "1 1 300px" }}>
          <SectionTitle C={C}>Spend by Category</SectionTitle>
          <ResponsiveContainer width="100%" height={240}>
            <BarChart data={catData} margin={{ left: 10 }}>
              <CartesianGrid strokeDasharray="3 3" stroke={C.border} />
              <XAxis dataKey="name" tick={{ fill: C.muted, fontSize: 11 }} axisLine={false} tickLine={false} />
              <YAxis tick={{ fill: C.muted, fontSize: 11 }} axisLine={false} tickLine={false} tickFormatter={(v) => fmt(v, currency)} />
              <Tooltip
                formatter={(value) => fmt(value, currency)}
                contentStyle={{ background: C.surface, border: `1px solid ${C.border}`, borderRadius: 10, color: C.text }}
              />
              <Bar dataKey="need" fill={C.green} radius={[4, 4, 0, 0]} name="Need" />
              <Bar dataKey="want" fill={C.gold} radius={[4, 4, 0, 0]} name="Want" />
            </BarChart>
          </ResponsiveContainer>
        </div>

        {/* UNIFIED LEDGER LIST */}
        <div style={{ background: C.card, border: `1px solid ${C.border}`, borderRadius: 14, padding: 20, flex: "1.4 1 360px" }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8, marginBottom: 14 }}>
            <SectionTitle C={C}>Synchronized Ledger</SectionTitle>
            <button
              onClick={handleExport}
              style={{
                background: "transparent",
                border: `1px solid ${C.border}`,
                padding: "5px 10px",
                borderRadius: 20,
                color: C.muted,
                fontSize: 11,
                cursor: "pointer",
                fontWeight: 600,
              }}
            >
              Export CSV
            </button>
          </div>

          <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 14 }}>
            {[
              ["all", "All"],
              ["need", "Needs"],
              ["want", "Wants"],
              ["income", "Income"],
              ["transfers", "Transfers"],
              ["wealth", "Invest & Debt"],
              ["adjustments", "Adjustments"],
            ].map(([key, label]) => (
              <button
                key={key}
                onClick={() => setFilter(key)}
                style={{
                  padding: "5px 11px",
                  borderRadius: 20,
                  border: `1px solid ${filter === key ? C.gold : C.border}`,
                  background: filter === key ? C.gold + "22" : "transparent",
                  color: filter === key ? C.gold : C.muted,
                  cursor: "pointer",
                  fontSize: 11,
                  fontWeight: 600,
                }}
              >
                {label}
              </button>
            ))}
          </div>

          <div style={{ maxHeight: 360, overflowY: "auto" }}>
            {unifiedFeed.length === 0 ? (
              <div style={{ color: C.muted, fontSize: 13, textAlign: "center", padding: 32 }}>
                No matching transactions in ledger yet.
              </div>
            ) : (
              unifiedFeed.map((item) => {
                const isCredit = ["INCOME", "INVESTMENT_SALE", "LOAN_RECEIVED", "DEBT_REPAYMENT_RECEIVED"].includes(item.txnKind);
                const accName = item.accountId?.name || null;
                const toAccName = item.toAccountId?.name || null;
                return (
                  <div
                    key={`${item.txnKind}-${item._id}`}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      padding: "10px 0",
                      borderBottom: `1px solid ${C.border}`,
                      gap: 10,
                    }}
                  >
                    <div
                      style={{
                        width: 34,
                        height: 34,
                        borderRadius: 10,
                        background: C.surface,
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "center",
                        fontSize: 15,
                        flexShrink: 0,
                      }}
                    >
                      {item.txnKind === "TRANSFER" ? (
                        <ArrowLeftRight size={15} color={C.blue} />
                      ) : (
                        CAT_ICON[item.category] || "💳"
                      )}
                    </div>

                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontSize: 13, fontWeight: 600, color: C.text, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                        {item.label}
                      </div>
                      <div style={{ fontSize: 11, color: C.muted }}>
                        {new Date(item.date).toLocaleDateString("en-IN")}
                        {accName && ` · ${accName}`}
                        {toAccName && ` → ${toAccName}`}
                        {" · "}
                        <span style={{ color: item.balanceSynced ? C.green : C.muted }}>
                          {item.balanceSynced ? "Synced" : "Ledger-only"}
                        </span>
                      </div>
                    </div>

                    <Pill
                      C={C}
                      color={
                        item.txnKind === "EXPENSE"
                          ? item.expenseType === "need"
                            ? C.green
                            : C.gold
                          : item.txnKind === "INCOME"
                          ? C.green
                          : C.blue
                      }
                    >
                      {item.txnKind === "EXPENSE" ? item.expenseType || "expense" : item.txnKind.replace(/_/g, " ")}
                    </Pill>

                    <div
                      style={{
                        fontSize: 13,
                        fontWeight: 700,
                        color: isCredit ? C.green : item.txnKind === "EXPENSE" ? C.text : C.blue,
                        fontFamily: "monospace",
                        minWidth: 76,
                        textAlign: "right",
                      }}
                    >
                      {isCredit ? "+" : item.txnKind === "EXPENSE" ? "-" : ""}
                      {fmt(item.amount, currency)}
                    </div>

                    {item.editable && (
                      <button
                        onClick={() => openEditModal(item)}
                        style={{ background: "none", border: "none", color: C.muted, cursor: "pointer", padding: 4 }}
                        title="Edit transaction (reverses old effect & applies new)"
                      >
                        <Pencil size={13} />
                      </button>
                    )}

                    {item.deletable && (
                      <button
                        onClick={() => handleDelete(item)}
                        style={{ background: "none", border: "none", color: C.muted, cursor: "pointer", padding: 4 }}
                        title="Delete & reverse financial effect"
                      >
                        <Trash2 size={13} />
                      </button>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </div>
      </div>

      {/* ── EDIT TRANSACTION MODAL ── */}
      {editTarget && editForm && (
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
              maxWidth: 440,
              padding: 24,
            }}
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12 }}>
              <div style={{ fontSize: 16, fontWeight: 700, color: C.text }}>Edit Synchronized Transaction</div>
              <button onClick={() => setEditTarget(null)} style={{ background: "none", border: "none", color: C.muted, cursor: "pointer" }}>
                <X size={18} />
              </button>
            </div>
            <div style={{ fontSize: 11, color: C.muted, marginBottom: 14 }}>
              Saving reverses the original bank effect and atomically applies your updated parameters.
            </div>

            {editError && (
              <div style={{ background: C.red + "22", color: C.red, padding: "8px 12px", borderRadius: 8, fontSize: 12, marginBottom: 10 }}>
                {editError}
              </div>
            )}

            <form onSubmit={handleSaveEdit} style={{ display: "flex", flexDirection: "column", gap: 12 }}>
              <div>
                <label style={{ fontSize: 12, color: C.muted, display: "block", marginBottom: 4 }}>Transaction Type</label>
                <select
                  value={editForm.transactionType}
                  onChange={(e) => setEditForm({ ...editForm, transactionType: e.target.value })}
                  style={{ width: "100%", padding: "8px 10px", borderRadius: 8, border: `1px solid ${C.border}`, background: C.card, color: C.text }}
                >
                  <option value="EXPENSE">Expense</option>
                  <option value="INCOME">Income</option>
                  <option value="TRANSFER">Transfer</option>
                </select>
              </div>

              <div>
                <label style={{ fontSize: 12, color: C.muted, display: "block", marginBottom: 4 }}>Description</label>
                <input
                  type="text"
                  value={editForm.label}
                  onChange={(e) => setEditForm({ ...editForm, label: e.target.value })}
                  style={{ width: "100%", padding: "8px 10px", borderRadius: 8, border: `1px solid ${C.border}`, background: C.card, color: C.text }}
                  required
                />
              </div>

              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
                <div>
                  <label style={{ fontSize: 12, color: C.muted, display: "block", marginBottom: 4 }}>Amount ({currency})</label>
                  <input
                    type="number"
                    step="0.01"
                    min="0.01"
                    value={editForm.amount}
                    onChange={(e) => setEditForm({ ...editForm, amount: e.target.value })}
                    style={{ width: "100%", padding: "8px 10px", borderRadius: 8, border: `1px solid ${C.border}`, background: C.card, color: C.text }}
                    required
                  />
                </div>
                <div>
                  <label style={{ fontSize: 12, color: C.muted, display: "block", marginBottom: 4 }}>Date</label>
                  <input
                    type="date"
                    value={editForm.date}
                    onChange={(e) => setEditForm({ ...editForm, date: e.target.value })}
                    style={{ width: "100%", padding: "8px 10px", borderRadius: 8, border: `1px solid ${C.border}`, background: C.card, color: C.text }}
                    required
                  />
                </div>
              </div>

              {editForm.transactionType === "EXPENSE" && (
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
                  <select
                    value={editForm.category}
                    onChange={(e) => setEditForm({ ...editForm, category: e.target.value })}
                    style={{ width: "100%", padding: "8px 10px", borderRadius: 8, border: `1px solid ${C.border}`, background: C.card, color: C.text }}
                  >
                    {CATEGORIES.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                  <select
                    value={editForm.expenseType}
                    onChange={(e) => setEditForm({ ...editForm, expenseType: e.target.value })}
                    style={{ width: "100%", padding: "8px 10px", borderRadius: 8, border: `1px solid ${C.border}`, background: C.card, color: C.text }}
                  >
                    <option value="need">Need</option>
                    <option value="want">Want</option>
                  </select>
                </div>
              )}

              <div>
                <label style={{ fontSize: 12, color: C.muted, display: "block", marginBottom: 4 }}>Linked Bank Account</label>
                <select
                  value={editForm.accountId}
                  onChange={(e) => setEditForm({ ...editForm, accountId: e.target.value, syncWithAccount: Boolean(e.target.value) })}
                  style={{ width: "100%", padding: "8px 10px", borderRadius: 8, border: `1px solid ${C.border}`, background: C.card, color: C.text }}
                >
                  <option value="">No account (Ledger only)</option>
                  {accounts.map((acc) => (
                    <option key={acc._id} value={acc._id}>
                      {acc.name} ({fmt(acc.currentBalance, currency)})
                    </option>
                  ))}
                </select>
              </div>

              {editForm.transactionType === "TRANSFER" && (
                <div>
                  <label style={{ fontSize: 12, color: C.muted, display: "block", marginBottom: 4 }}>Destination Account</label>
                  <select
                    value={editForm.toAccountId}
                    onChange={(e) => setEditForm({ ...editForm, toAccountId: e.target.value })}
                    style={{ width: "100%", padding: "8px 10px", borderRadius: 8, border: `1px solid ${C.border}`, background: C.card, color: C.text }}
                  >
                    <option value="">Select Destination</option>
                    {accounts
                      .filter((a) => a._id !== editForm.accountId)
                      .map((acc) => (
                        <option key={acc._id} value={acc._id}>
                          {acc.name} ({fmt(acc.currentBalance, currency)})
                        </option>
                      ))}
                  </select>
                </div>
              )}

              {editForm.accountId && (
                <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12, color: C.text, cursor: "pointer" }}>
                  <input
                    type="checkbox"
                    checked={editForm.syncWithAccount}
                    onChange={(e) => setEditForm({ ...editForm, syncWithAccount: e.target.checked })}
                  />
                  <span>Sync transaction effect with selected account balance</span>
                </label>
              )}

              <div style={{ display: "flex", gap: 10, marginTop: 8 }}>
                <button
                  type="button"
                  onClick={() => setEditTarget(null)}
                  style={{ flex: 1, padding: 9, borderRadius: 8, border: `1px solid ${C.border}`, background: "transparent", color: C.muted, cursor: "pointer" }}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={editSaving}
                  style={{ flex: 1, padding: 9, borderRadius: 8, border: "none", background: C.accent || C.gold, color: "#FFFFFF", fontWeight: 700, cursor: "pointer" }}
                >
                  {editSaving ? "Saving..." : "Update & Sync"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
