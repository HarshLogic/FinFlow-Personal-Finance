import { useState, useEffect, useCallback } from "react";
import {
  getStocks,
  createStock,
  deleteStock,
  updateCMP,
  sellStock,
  getMF,
  createMF,
  deleteMF,
  sellMF,
  getFDs,
  createFD,
  deleteFD,
  redeemFD,
  getAssets,
  createAsset,
  updateAsset,
  deleteAsset,
  getLiabilities,
  createLiability,
  repayLiability,
  deleteLiability,
  getAccounts,
  getLiquid,
  updateLiquid,
} from "../api";
import { fmt, MetricCard, SectionTitle, Pill, Spinner, ErrorBox, round2, generateIdempotencyKey } from "../shared";
import AccountsWidget from "../components/AccountsWidget";

// ── Helpers ───────────────────────────────────────────────────────────────────
function fdCalc(fd) {
  const n = fd.tenure / 12;
  const compoundsPerYear = 4;
  const mat = Math.round(
    fd.principal * Math.pow(1 + fd.rate / (100 * compoundsPerYear), compoundsPerYear * n)
  );
  return { mat, int: mat - fd.principal };
}

function BankSyncControl({ C, accounts, syncAccount, setSyncAccount, accountId, setAccountId, amount, label = "Debit Bank Account", isCredit = false }) {
  if (!accounts || accounts.length === 0) return null;
  const selected = accounts.find((a) => a._id === accountId);
  const prev = selected ? Number(selected.currentBalance || 0) : 0;
  const amt = Number(amount) || 0;
  const delta = syncAccount ? (isCredit ? amt : -amt) : 0;
  const next = round2(prev + delta);

  return (
    <div style={{ width: "100%", background: C.surface, border: `1px solid ${C.border}`, borderRadius: 10, padding: "10px 12px", fontSize: 12 }}>
      <div style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "center", justifyContent: "space-between" }}>
        <label style={{ display: "flex", alignItems: "center", gap: 8, color: C.text, cursor: "pointer", fontWeight: 600 }}>
          <input
            type="checkbox"
            checked={syncAccount}
            onChange={(e) => setSyncAccount(e.target.checked)}
          />
          <span>{label}</span>
        </label>

        {syncAccount && (
          <select
            value={accountId}
            onChange={(e) => setAccountId(e.target.value)}
            style={{ padding: "6px 10px", borderRadius: 8, border: `1px solid ${C.border}`, background: C.card, color: C.text, fontSize: 12 }}
          >
            {accounts.map((acc) => (
              <option key={acc._id} value={acc._id}>
                {acc.name} (₹{Number(acc.currentBalance || 0).toLocaleString("en-IN")})
              </option>
            ))}
          </select>
        )}
      </div>

      {syncAccount && selected && amt > 0 && (
        <div style={{ display: "flex", justifyContent: "space-between", fontSize: 11, color: C.muted, marginTop: 6 }}>
          <span>Previous ({selected.name}): {fmt(prev)}</span>
          <span style={{ fontWeight: 700, color: next < 0 && !isCredit ? C.red : C.green }}>
            Expected New: {fmt(next)}
          </span>
        </div>
      )}
    </div>
  );
}

function AddRow({ fields, onAdd, saving, C, accounts = [], enableBankSync = false }) {
  const [vals, setVals] = useState(() => Object.fromEntries(fields.map((f) => [f.key, f.default ?? ""])));
  const [syncAccount, setSyncAccount] = useState(false);
  const [accountId, setAccountId] = useState(() => accounts[0]?._id || "");

  useEffect(() => {
    if (!accountId && accounts.length > 0) setAccountId(accounts[0]._id);
  }, [accounts, accountId]);

  const set = (k, v) => setVals((p) => ({ ...p, [k]: v }));

  const estCost = Number(vals.invested || vals.principal || (Number(vals.qty || 0) * Number(vals.avgPrice || 0)) || vals.investedValue || 0);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10, marginBottom: 16 }}>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "flex-end" }}>
        {fields.map((f) =>
          f.options ? (
            <select
              key={f.key}
              value={vals[f.key]}
              onChange={(e) => set(f.key, e.target.value)}
              style={{ flex: "1 1 120px", minWidth: 100, padding: "8px 10px", background: C.surface, border: `1px solid ${C.border}`, borderRadius: 8, color: C.text, fontSize: 12 }}
            >
              {f.options.map((o) => (
                <option key={o}>{o}</option>
              ))}
            </select>
          ) : (
            <input
              key={f.key}
              type={f.type || "text"}
              placeholder={f.placeholder}
              value={vals[f.key]}
              onChange={(e) => set(f.key, e.target.value)}
              style={{ flex: "1 1 120px", minWidth: 100, padding: "8px 10px", background: C.surface, border: `1px solid ${C.border}`, borderRadius: 8, color: C.text, fontSize: 12, outline: "none" }}
            />
          )
        )}
        <button
          onClick={() => {
            onAdd({ ...vals, syncWithAccount: syncAccount, accountId: syncAccount ? accountId : null });
            setVals(Object.fromEntries(fields.map((f) => [f.key, f.default ?? ""])));
          }}
          disabled={saving}
          style={{ padding: "8px 18px", background: saving ? (C.accent || C.gold) + "88" : C.accent || C.gold, color: "#FFFFFF", border: "none", borderRadius: 8, fontWeight: 600, fontSize: 12, cursor: saving ? "not-allowed" : "pointer" }}
        >
          {saving ? "…" : "+ Add"}
        </button>
      </div>

      {enableBankSync && (
        <BankSyncControl
          C={C}
          accounts={accounts}
          syncAccount={syncAccount}
          setSyncAccount={setSyncAccount}
          accountId={accountId}
          setAccountId={setAccountId}
          amount={estCost}
          label="Debit bank account for this new investment purchase (uncheck for existing holdings)"
        />
      )}
    </div>
  );
}

// ── Stocks Tab ────────────────────────────────────────────────────────────────
function StocksTab({ C, accounts, onAccountsRefresh }) {
  const [stocks, setStocks] = useState([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);
  const [cmpEdit, setCmpEdit] = useState({});
  const [sellTarget, setSellTarget] = useState(null);
  const [sellForm, setSellForm] = useState({ qty: "", sellPrice: "", accountId: "", syncWithAccount: true });

  const load = async () => {
    setLoading(true);
    try {
      const { data } = await getStocks();
      setStocks(data);
    } catch (e) {
      setError(e.response?.data?.error || "Failed to load stocks");
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    load();
  }, []);

  const add = async (vals) => {
    if (!vals.ticker || !vals.qty || !vals.avgPrice) return;
    setSaving(true);
    setError(null);
    try {
      const { data } = await createStock({
        ticker: vals.ticker.toUpperCase(),
        qty: Number(vals.qty),
        avgPrice: Number(vals.avgPrice),
        cmp: Number(vals.avgPrice),
        sector: vals.sector || "Others",
        syncWithAccount: Boolean(vals.syncWithAccount),
        accountId: vals.accountId,
        idempotencyKey: generateIdempotencyKey(),
      });
      setStocks((p) => [...p, data]);
      if (vals.syncWithAccount && onAccountsRefresh) onAccountsRefresh();
    } catch (e) {
      setError(e.response?.data?.error || "Failed to add stock");
    } finally {
      setSaving(false);
    }
  };

  const openSell = (st) => {
    setSellTarget(st);
    const defaultAcc = accounts[0]?._id || "";
    setSellForm({
      qty: String(st.qty),
      sellPrice: String(st.cmp || st.avgPrice),
      accountId: defaultAcc,
      syncWithAccount: Boolean(defaultAcc),
    });
  };

  const handleSell = async (e) => {
    e.preventDefault();
    if (!sellTarget) return;
    setSaving(true);
    setError(null);
    try {
      await sellStock(sellTarget._id, {
        qty: Number(sellForm.qty),
        sellPrice: Number(sellForm.sellPrice),
        accountId: sellForm.accountId || null,
        syncWithAccount: Boolean(sellForm.accountId && sellForm.syncWithAccount),
        idempotencyKey: generateIdempotencyKey(),
      });
      setSellTarget(null);
      await load();
      if (onAccountsRefresh) onAccountsRefresh();
    } catch (err) {
      setError(err.response?.data?.error || "Failed to sell stock");
    } finally {
      setSaving(false);
    }
  };

  const del = async (id) => {
    try {
      await deleteStock(id);
      setStocks((p) => p.filter((s) => s._id !== id));
    } catch (e) {
      setError(e.response?.data?.error || "Delete failed");
    }
  };

  const saveCMP = async (id, cmp) => {
    const cmpValue = Number(cmp);
    if (!Number.isFinite(cmpValue) || cmpValue <= 0) {
      setError("CMP must be a positive number");
      return;
    }
    try {
      const { data } = await updateCMP(id, cmpValue);
      setStocks((p) => p.map((s) => (s._id === id ? data : s)));
      setCmpEdit((p) => {
        const n = { ...p };
        delete n[id];
        return n;
      });
    } catch (e) {
      setError("CMP update failed");
    }
  };

  const stockVal = stocks.reduce((s, st) => s + st.qty * (st.cmp || st.avgPrice || 0), 0);
  const stockCost = stocks.reduce((s, st) => s + st.qty * st.avgPrice, 0);
  const stockPL = stockVal - stockCost;

  if (loading) return <Spinner C={C} />;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      {error && <ErrorBox C={C} message={error} onRetry={load} />}
      <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
        <MetricCard C={C} icon="📈" label="Stock Value" value={fmt(stockVal)} />
        <MetricCard C={C} icon="💵" label="Invested" value={fmt(stockCost)} />
        <MetricCard
          C={C}
          icon="🎯"
          label="Total P&L"
          value={fmt(stockPL)}
          subColor={stockPL >= 0 ? C.green : C.red}
          sub={`${stockPL >= 0 ? "+" : ""}${stockCost ? ((stockPL / stockCost) * 100).toFixed(2) : 0}%`}
        />
      </div>

      <div style={{ background: C.card, border: `1px solid ${C.border}`, borderRadius: 14, padding: 20 }}>
        <SectionTitle C={C}>Add Stock</SectionTitle>
        <AddRow
          C={C}
          saving={saving}
          onAdd={add}
          accounts={accounts}
          enableBankSync
          fields={[
            { key: "ticker", placeholder: "TICKER", width: 90 },
            { key: "qty", placeholder: "Qty", type: "number", width: 70 },
            { key: "avgPrice", placeholder: "Avg ₹", type: "number", width: 100 },
            { key: "sector", placeholder: "Sector", width: 110 },
          ]}
        />
        <div style={{ overflowX: "auto" }}>
          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
            <thead>
              <tr style={{ color: C.muted }}>
                {["Ticker", "Sector", "Qty", "Avg ₹", "CMP ₹", "Value", "P&L", "P&L %", "Actions"].map((h) => (
                  <th key={h} style={{ padding: "7px 10px", textAlign: "left", fontWeight: 600, fontSize: 11, textTransform: "uppercase", letterSpacing: "0.04em", borderBottom: `1px solid ${C.border}` }}>
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {stocks.length === 0 ? (
                <tr>
                  <td colSpan={9} style={{ padding: 24, textAlign: "center", color: C.muted, fontSize: 13 }}>
                    No stocks yet
                  </td>
                </tr>
              ) : (
                stocks.map((st) => {
                  const cmp = st.cmp || st.avgPrice || 0;
                  const cv = st.qty * cmp;
                  const pl = cv - st.qty * st.avgPrice;
                  const plP = st.avgPrice ? ((pl / (st.qty * st.avgPrice)) * 100).toFixed(2) : "0.00";
                  return (
                    <tr key={st._id} style={{ borderBottom: `1px solid ${C.border}22` }}>
                      <td style={{ padding: "11px 10px", color: C.gold, fontWeight: 700 }}>{st.ticker}</td>
                      <td style={{ padding: "11px 10px" }}>
                        <Pill C={C} color={C.blue}>
                          {st.sector}
                        </Pill>
                      </td>
                      <td style={{ padding: "11px 10px", color: C.text }}>{st.qty}</td>
                      <td style={{ padding: "11px 10px", fontFamily: "monospace" }}>₹{st.avgPrice?.toLocaleString()}</td>
                      <td style={{ padding: "6px 10px" }}>
                        {cmpEdit[st._id] !== undefined ? (
                          <div style={{ display: "flex", gap: 4 }}>
                            <input
                              type="number"
                              value={cmpEdit[st._id]}
                              onChange={(e) => setCmpEdit((p) => ({ ...p, [st._id]: e.target.value }))}
                              min="0.01"
                              step="0.01"
                              style={{ width: 80, padding: "4px 8px", background: C.surface, border: `1px solid ${C.gold}`, borderRadius: 6, color: C.text, fontSize: 12 }}
                            />
                            <button
                              onClick={() => saveCMP(st._id, cmpEdit[st._id])}
                              style={{ background: C.accent || C.gold, color: "#FFFFFF", border: "none", borderRadius: 6, padding: "4px 8px", cursor: "pointer", fontSize: 11, fontWeight: 700 }}
                            >
                              ✓
                            </button>
                          </div>
                        ) : (
                          <span
                            style={{ fontFamily: "monospace", cursor: "pointer", color: C.text }}
                            onClick={() => setCmpEdit((p) => ({ ...p, [st._id]: st.cmp || "" }))}
                          >
                            ₹{cmp.toLocaleString()} <span style={{ fontSize: 10, color: C.muted }}>✎</span>
                          </span>
                        )}
                      </td>
                      <td style={{ padding: "11px 10px", fontFamily: "monospace", fontWeight: 600 }}>{fmt(cv)}</td>
                      <td style={{ padding: "11px 10px", color: pl >= 0 ? C.green : C.red, fontFamily: "monospace" }}>
                        {pl >= 0 ? "+" : ""}
                        {fmt(pl)}
                      </td>
                      <td style={{ padding: "11px 10px", color: pl >= 0 ? C.green : C.red, fontFamily: "monospace" }}>
                        {pl >= 0 ? "+" : ""}
                        {plP}%
                      </td>
                      <td style={{ padding: "11px 10px", display: "flex", gap: 8, alignItems: "center" }}>
                        <button
                          onClick={() => openSell(st)}
                          style={{ background: C.green + "22", border: `1px solid ${C.green}44`, color: C.green, borderRadius: 6, padding: "4px 8px", cursor: "pointer", fontSize: 11, fontWeight: 700 }}
                        >
                          Sell
                        </button>
                        <button onClick={() => del(st._id)} style={{ background: "none", border: "none", color: C.muted, cursor: "pointer", fontSize: 14 }}>
                          ✕
                        </button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Sell Stock Modal */}
      {sellTarget && (
        <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.7)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 9999, padding: 16 }}>
          <div style={{ background: C.surface, border: `1px solid ${C.border}`, borderRadius: 16, width: "100%", maxWidth: 400, padding: 24 }}>
            <div style={{ fontSize: 16, fontWeight: 700, color: C.text, marginBottom: 12 }}>Sell {sellTarget.ticker}</div>
            <form onSubmit={handleSell} style={{ display: "flex", flexDirection: "column", gap: 12 }}>
              <input
                type="number"
                step="any"
                max={sellTarget.qty}
                placeholder="Quantity to sell"
                value={sellForm.qty}
                onChange={(e) => setSellForm({ ...sellForm, qty: e.target.value })}
                style={{ padding: "8px 10px", borderRadius: 8, border: `1px solid ${C.border}`, background: C.card, color: C.text }}
                required
              />
              <input
                type="number"
                step="0.01"
                placeholder="Sell price per share (₹)"
                value={sellForm.sellPrice}
                onChange={(e) => setSellForm({ ...sellForm, sellPrice: e.target.value })}
                style={{ padding: "8px 10px", borderRadius: 8, border: `1px solid ${C.border}`, background: C.card, color: C.text }}
                required
              />
              <BankSyncControl
                C={C}
                accounts={accounts}
                syncAccount={sellForm.syncWithAccount}
                setSyncAccount={(v) => setSellForm({ ...sellForm, syncWithAccount: v })}
                accountId={sellForm.accountId}
                setAccountId={(v) => setSellForm({ ...sellForm, accountId: v })}
                amount={(Number(sellForm.qty) || 0) * (Number(sellForm.sellPrice) || 0)}
                label="Credit sale proceeds to bank account"
                isCredit
              />
              <div style={{ display: "flex", gap: 10 }}>
                <button type="button" onClick={() => setSellTarget(null)} style={{ flex: 1, padding: 9, borderRadius: 8, border: `1px solid ${C.border}`, background: "transparent", color: C.muted }}>
                  Cancel
                </button>
                <button type="submit" disabled={saving} style={{ flex: 1, padding: 9, borderRadius: 8, border: "none", background: C.green, color: "#FFFFFF", fontWeight: 700 }}>
                  {saving ? "Processing..." : "Confirm Sale"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

// ── Mutual Funds Tab ──────────────────────────────────────────────────────────
function MFTab({ C, accounts, onAccountsRefresh }) {
  const [funds, setFunds] = useState([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);
  const [sellTarget, setSellTarget] = useState(null);
  const [sellForm, setSellForm] = useState({ units: "", amount: "", accountId: "", syncWithAccount: true });

  const load = async () => {
    setLoading(true);
    try {
      const { data } = await getMF();
      setFunds(data);
    } catch (e) {
      setError(e.response?.data?.error || "Failed to load MFs");
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    load();
  }, []);

  const add = async (vals) => {
    if (!vals.name || !vals.invested) return;
    setSaving(true);
    setError(null);
    try {
      const invested = Number(vals.invested);
      const units = Number(vals.units) || 100;
      const navBuy = Number(vals.navBuy) || invested / units;
      const { data } = await createMF({
        name: vals.name,
        type: vals.type,
        invested,
        units,
        navAtBuy: navBuy,
        currentNav: navBuy,
        syncWithAccount: Boolean(vals.syncWithAccount),
        accountId: vals.accountId,
        idempotencyKey: generateIdempotencyKey(),
      });
      setFunds((p) => [...p, data]);
      if (vals.syncWithAccount && onAccountsRefresh) onAccountsRefresh();
    } catch (e) {
      setError(e.response?.data?.error || "Failed to add MF");
    } finally {
      setSaving(false);
    }
  };

  const openSell = (m) => {
    setSellTarget(m);
    const defaultAcc = accounts[0]?._id || "";
    const curVal = (m.units || 0) * (m.currentNav || m.navAtBuy || 0) || m.invested;
    setSellForm({
      units: String(m.units || 0),
      amount: String(Math.round(curVal)),
      accountId: defaultAcc,
      syncWithAccount: Boolean(defaultAcc),
    });
  };

  const handleSell = async (e) => {
    e.preventDefault();
    if (!sellTarget) return;
    setSaving(true);
    try {
      await sellMF(sellTarget._id, {
        units: sellForm.units ? Number(sellForm.units) : undefined,
        amount: Number(sellForm.amount),
        accountId: sellForm.accountId || null,
        syncWithAccount: Boolean(sellForm.accountId && sellForm.syncWithAccount),
        idempotencyKey: generateIdempotencyKey(),
      });
      setSellTarget(null);
      await load();
      if (onAccountsRefresh) onAccountsRefresh();
    } catch (err) {
      setError(err.response?.data?.error || "Failed to redeem MF");
    } finally {
      setSaving(false);
    }
  };

  const del = async (id) => {
    try {
      await deleteMF(id);
      setFunds((p) => p.filter((f) => f._id !== id));
    } catch (e) {
      setError("Delete failed");
    }
  };

  const mfVal = funds.reduce((s, m) => s + ((m.units || 0) * (m.currentNav || m.navAtBuy || 0) || m.invested), 0);
  const mfCost = funds.reduce((s, m) => s + m.invested, 0);
  const mfPL = mfVal - mfCost;

  if (loading) return <Spinner C={C} />;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      {error && <ErrorBox C={C} message={error} onRetry={load} />}
      <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
        <MetricCard C={C} icon="🔵" label="MF Value" value={fmt(mfVal)} />
        <MetricCard C={C} icon="💵" label="Invested" value={fmt(mfCost)} />
        <MetricCard
          C={C}
          icon="📈"
          label="Returns"
          value={fmt(mfPL)}
          subColor={mfPL >= 0 ? C.green : C.red}
          sub={`${mfPL >= 0 ? "+" : ""}${mfCost ? ((mfPL / mfCost) * 100).toFixed(2) : 0}%`}
        />
      </div>

      <div style={{ background: C.card, border: `1px solid ${C.border}`, borderRadius: 14, padding: 20 }}>
        <SectionTitle C={C}>Add Mutual Fund</SectionTitle>
        <AddRow
          C={C}
          saving={saving}
          onAdd={add}
          accounts={accounts}
          enableBankSync
          fields={[
            { key: "name", placeholder: "Fund Name", width: 180 },
            { key: "type", options: ["Equity", "Debt", "Hybrid", "Index", "ELSS"], default: "Equity" },
            { key: "invested", placeholder: "Invested ₹", type: "number", width: 110 },
            { key: "units", placeholder: "Units", type: "number", width: 80 },
            { key: "navBuy", placeholder: "NAV at buy", type: "number", width: 100 },
          ]}
        />
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          {funds.length === 0 ? (
            <div style={{ color: C.muted, fontSize: 13, textAlign: "center", padding: 24 }}>No mutual funds yet</div>
          ) : (
            funds.map((m) => {
              const cv = (m.units || 0) * (m.currentNav || m.navAtBuy || 0) || m.invested;
              const pl = cv - m.invested;
              const plP = m.invested ? ((pl / m.invested) * 100).toFixed(2) : "0.00";
              return (
                <div key={m._id} style={{ background: C.surface, borderRadius: 12, padding: 16, display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: 12 }}>
                  <div>
                    <div style={{ fontSize: 14, fontWeight: 700, color: C.text }}>{m.name}</div>
                    <Pill C={C} color={m.type === "Equity" ? C.purple : C.blue}>
                      {m.type}
                    </Pill>
                  </div>
                  <div style={{ display: "flex", gap: 16, alignItems: "center", flexWrap: "wrap" }}>
                    {[
                      ["Invested", fmt(m.invested), C.muted],
                      ["Current", fmt(cv), C.text],
                      ["Return", `${pl >= 0 ? "+" : ""}${plP}%`, pl >= 0 ? C.green : C.red],
                    ].map(([l, v, c]) => (
                      <div key={l} style={{ textAlign: "right" }}>
                        <div style={{ fontSize: 11, color: C.muted }}>{l}</div>
                        <div style={{ fontSize: 14, fontWeight: 700, color: c, fontFamily: "monospace" }}>{v}</div>
                      </div>
                    ))}
                    <button
                      onClick={() => openSell(m)}
                      style={{ background: C.green + "22", border: `1px solid ${C.green}44`, color: C.green, borderRadius: 6, padding: "4px 8px", cursor: "pointer", fontSize: 11, fontWeight: 700 }}
                    >
                      Redeem
                    </button>
                    <button onClick={() => del(m._id)} style={{ background: "none", border: "none", color: C.muted, cursor: "pointer", fontSize: 14 }}>
                      ✕
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>

      {sellTarget && (
        <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.7)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 9999, padding: 16 }}>
          <div style={{ background: C.surface, border: `1px solid ${C.border}`, borderRadius: 16, width: "100%", maxWidth: 400, padding: 24 }}>
            <div style={{ fontSize: 16, fontWeight: 700, color: C.text, marginBottom: 12 }}>Redeem {sellTarget.name}</div>
            <form onSubmit={handleSell} style={{ display: "flex", flexDirection: "column", gap: 12 }}>
              <input
                type="number"
                step="any"
                placeholder="Units to redeem"
                value={sellForm.units}
                onChange={(e) => setSellForm({ ...sellForm, units: e.target.value })}
                style={{ padding: "8px 10px", borderRadius: 8, border: `1px solid ${C.border}`, background: C.card, color: C.text }}
              />
              <input
                type="number"
                step="0.01"
                placeholder="Redemption proceeds (₹)"
                value={sellForm.amount}
                onChange={(e) => setSellForm({ ...sellForm, amount: e.target.value })}
                style={{ padding: "8px 10px", borderRadius: 8, border: `1px solid ${C.border}`, background: C.card, color: C.text }}
                required
              />
              <BankSyncControl
                C={C}
                accounts={accounts}
                syncAccount={sellForm.syncWithAccount}
                setSyncAccount={(v) => setSellForm({ ...sellForm, syncWithAccount: v })}
                accountId={sellForm.accountId}
                setAccountId={(v) => setSellForm({ ...sellForm, accountId: v })}
                amount={sellForm.amount}
                label="Credit proceeds to bank account"
                isCredit
              />
              <div style={{ display: "flex", gap: 10 }}>
                <button type="button" onClick={() => setSellTarget(null)} style={{ flex: 1, padding: 9, borderRadius: 8, border: `1px solid ${C.border}`, background: "transparent", color: C.muted }}>
                  Cancel
                </button>
                <button type="submit" disabled={saving} style={{ flex: 1, padding: 9, borderRadius: 8, border: "none", background: C.green, color: "#FFFFFF", fontWeight: 700 }}>
                  {saving ? "Processing..." : "Confirm Redemption"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

// ── FD Tab ────────────────────────────────────────────────────────────────────
function FDTab({ C, accounts, onAccountsRefresh }) {
  const [fds, setFDs] = useState([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);
  const [redeemTarget, setRedeemTarget] = useState(null);
  const [redeemForm, setRedeemForm] = useState({ amount: "", accountId: "", syncWithAccount: true });

  const load = async () => {
    setLoading(true);
    try {
      const { data } = await getFDs();
      setFDs(data);
    } catch (e) {
      setError(e.response?.data?.error || "Failed to load FDs");
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    load();
  }, []);

  const add = async (vals) => {
    if (!vals.bank || !vals.principal || !vals.rate || !vals.startDate) return;
    setSaving(true);
    setError(null);
    try {
      const { data } = await createFD({
        bank: vals.bank,
        principal: Number(vals.principal),
        rate: Number(vals.rate),
        tenure: Number(vals.tenure) || 12,
        startDate: vals.startDate,
        syncWithAccount: Boolean(vals.syncWithAccount),
        accountId: vals.accountId,
        idempotencyKey: generateIdempotencyKey(),
      });
      setFDs((p) => [...p, data]);
      if (vals.syncWithAccount && onAccountsRefresh) onAccountsRefresh();
    } catch (e) {
      setError(e.response?.data?.error || "Failed to add FD");
    } finally {
      setSaving(false);
    }
  };

  const openRedeem = (fd) => {
    setRedeemTarget(fd);
    const defaultAcc = accounts[0]?._id || "";
    setRedeemForm({
      amount: String(fd.currentValue || fd.principal),
      accountId: defaultAcc,
      syncWithAccount: Boolean(defaultAcc),
    });
  };

  const handleRedeem = async (e) => {
    e.preventDefault();
    if (!redeemTarget) return;
    setSaving(true);
    try {
      await redeemFD(redeemTarget._id, {
        amount: Number(redeemForm.amount),
        accountId: redeemForm.accountId || null,
        syncWithAccount: Boolean(redeemForm.accountId && redeemForm.syncWithAccount),
        idempotencyKey: generateIdempotencyKey(),
      });
      setRedeemTarget(null);
      await load();
      if (onAccountsRefresh) onAccountsRefresh();
    } catch (err) {
      setError(err.response?.data?.error || "Failed to redeem FD");
    } finally {
      setSaving(false);
    }
  };

  const del = async (id) => {
    try {
      await deleteFD(id);
      setFDs((p) => p.filter((f) => f._id !== id));
    } catch (e) {
      setError("Delete failed");
    }
  };

  const fdCurrent = fds.reduce((s, f) => s + (f.currentValue ?? f.principal), 0);
  const fdMV = fds.reduce((s, f) => s + fdCalc(f).mat, 0);

  if (loading) return <Spinner C={C} />;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      {error && <ErrorBox C={C} message={error} onRetry={load} />}
      <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
        <MetricCard C={C} icon="🏦" label="Current FD Value" value={fmt(fdCurrent)} sub="Accrued principal + interest to date" />
        <MetricCard C={C} icon="🏛️" label="Projected Maturity" value={fmt(fdMV)} subColor={C.gold} sub="Future value at maturity" />
        <MetricCard C={C} icon="📄" label="Active FDs" value={fds.length} />
      </div>

      <div style={{ background: C.card, border: `1px solid ${C.border}`, borderRadius: 14, padding: 20 }}>
        <SectionTitle C={C}>Add Fixed Deposit</SectionTitle>
        <AddRow
          C={C}
          saving={saving}
          onAdd={add}
          accounts={accounts}
          enableBankSync
          fields={[
            { key: "bank", placeholder: "Bank Name", width: 120 },
            { key: "principal", placeholder: "Principal ₹", type: "number", width: 120 },
            { key: "rate", placeholder: "Rate % p.a.", type: "number", width: 100 },
            { key: "tenure", placeholder: "Months", type: "number", width: 80 },
            { key: "startDate", placeholder: "Start Date", type: "date", width: 145 },
          ]}
        />
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          {fds.length === 0 ? (
            <div style={{ color: C.muted, fontSize: 13, textAlign: "center", padding: 24 }}>No fixed deposits yet</div>
          ) : (
            fds.map((fd) => {
              const { mat, int } = fdCalc(fd);
              const start = new Date(fd.startDate);
              const end = new Date(start);
              end.setMonth(end.getMonth() + fd.tenure);
              const progress = Math.min(((Date.now() - start) / (end - start)) * 100, 100);
              return (
                <div key={fd._id} style={{ background: C.surface, borderRadius: 12, padding: 16 }}>
                  <div style={{ display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: 12 }}>
                    <div>
                      <div style={{ fontSize: 14, fontWeight: 700, color: C.text }}>{fd.bank} FD</div>
                      <div style={{ fontSize: 11, color: C.muted, marginTop: 3 }}>
                        {fd.tenure} months · {fd.rate}% p.a. · Started {new Date(fd.startDate).toLocaleDateString("en-IN")}
                      </div>
                    </div>
                    <div style={{ display: "flex", gap: 16, alignItems: "center", flexWrap: "wrap" }}>
                      {[
                        ["Principal", fmt(fd.principal), C.text],
                        ["Maturity", fmt(mat), C.green],
                        ["Interest", `+${fmt(int)}`, C.gold],
                      ].map(([l, v, c]) => (
                        <div key={l} style={{ textAlign: "right" }}>
                          <div style={{ fontSize: 11, color: C.muted }}>{l}</div>
                          <div style={{ fontSize: 14, fontWeight: 700, color: c, fontFamily: "monospace" }}>{v}</div>
                        </div>
                      ))}
                      <button
                        onClick={() => openRedeem(fd)}
                        style={{ background: C.green + "22", border: `1px solid ${C.green}44`, color: C.green, borderRadius: 6, padding: "4px 8px", cursor: "pointer", fontSize: 11, fontWeight: 700 }}
                      >
                        Redeem
                      </button>
                      <button onClick={() => del(fd._id)} style={{ background: "none", border: "none", color: C.muted, cursor: "pointer", fontSize: 14 }}>
                        ✕
                      </button>
                    </div>
                  </div>
                  <div style={{ marginTop: 12 }}>
                    <div style={{ display: "flex", justifyContent: "space-between", fontSize: 10, color: C.muted, marginBottom: 4 }}>
                      <span>{new Date(fd.startDate).toLocaleDateString("en-IN")}</span>
                      <span>{Math.max(0, progress).toFixed(0)}% complete</span>
                      <span>{end.toLocaleDateString("en-IN")}</span>
                    </div>
                    <div style={{ height: 7, background: C.border, borderRadius: 4, overflow: "hidden" }}>
                      <div style={{ height: "100%", width: `${Math.max(0, progress)}%`, background: C.gold, borderRadius: 4 }} />
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>

      {redeemTarget && (
        <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.7)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 9999, padding: 16 }}>
          <div style={{ background: C.surface, border: `1px solid ${C.border}`, borderRadius: 16, width: "100%", maxWidth: 400, padding: 24 }}>
            <div style={{ fontSize: 16, fontWeight: 700, color: C.text, marginBottom: 12 }}>Redeem {redeemTarget.bank} FD</div>
            <form onSubmit={handleRedeem} style={{ display: "flex", flexDirection: "column", gap: 12 }}>
              <input
                type="number"
                step="0.01"
                placeholder="Maturity / Redemption Proceeds (₹)"
                value={redeemForm.amount}
                onChange={(e) => setRedeemForm({ ...redeemForm, amount: e.target.value })}
                style={{ padding: "8px 10px", borderRadius: 8, border: `1px solid ${C.border}`, background: C.card, color: C.text }}
                required
              />
              <BankSyncControl
                C={C}
                accounts={accounts}
                syncAccount={redeemForm.syncWithAccount}
                setSyncAccount={(v) => setRedeemForm({ ...redeemForm, syncWithAccount: v })}
                accountId={redeemForm.accountId}
                setAccountId={(v) => setRedeemForm({ ...redeemForm, accountId: v })}
                amount={redeemForm.amount}
                label="Deposit FD proceeds into bank account"
                isCredit
              />
              <div style={{ display: "flex", gap: 10 }}>
                <button type="button" onClick={() => setRedeemTarget(null)} style={{ flex: 1, padding: 9, borderRadius: 8, border: `1px solid ${C.border}`, background: "transparent", color: C.muted }}>
                  Cancel
                </button>
                <button type="submit" disabled={saving} style={{ flex: 1, padding: 9, borderRadius: 8, border: "none", background: C.green, color: "#FFFFFF", fontWeight: 700 }}>
                  {saving ? "Processing..." : "Confirm Redemption"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

// ── Other Assets Tab (Gold, Real Estate, PPF, Bonds, Crypto) ──────────────────
function OtherAssetsTab({ C, accounts, onAccountsRefresh }) {
  const [assets, setAssets] = useState([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);
  const [form, setForm] = useState({ name: "", category: "GOLD", investedValue: "", currentValue: "", debitAccount: false, accountId: "" });

  const load = async () => {
    setLoading(true);
    try {
      const { data } = await getAssets();
      setAssets(data?.assets || []);
    } catch (e) {
      setError(e.response?.data?.error || "Failed to load assets");
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    load();
  }, []);

  useEffect(() => {
    if (!form.accountId && accounts.length > 0) setForm((p) => ({ ...p, accountId: accounts[0]._id }));
  }, [accounts, form.accountId]);

  const handleAdd = async (e) => {
    e.preventDefault();
    if (!form.name || !form.currentValue) return;
    setSaving(true);
    setError(null);
    try {
      await createAsset({
        name: form.name,
        category: form.category,
        investedValue: Number(form.investedValue || form.currentValue),
        currentValue: Number(form.currentValue),
        debitAccount: Boolean(form.debitAccount && form.accountId),
        accountId: form.accountId,
        idempotencyKey: generateIdempotencyKey(),
      });
      setForm({ name: "", category: "GOLD", investedValue: "", currentValue: "", debitAccount: false, accountId: accounts[0]?._id || "" });
      await load();
      if (form.debitAccount && onAccountsRefresh) onAccountsRefresh();
    } catch (err) {
      setError(err.response?.data?.error || "Failed to add asset");
    } finally {
      setSaving(false);
    }
  };

  const handleRevalue = async (asset) => {
    const valStr = window.prompt(`Update current valuation for ${asset.name}:`, String(asset.currentValue));
    if (valStr === null) return;
    const valNum = Number(valStr);
    if (!Number.isFinite(valNum) || valNum < 0) return;
    try {
      await updateAsset(asset._id, { currentValue: valNum });
      await load();
      if (onAccountsRefresh) onAccountsRefresh();
    } catch (err) {
      setError("Failed to update valuation");
    }
  };

  const handleDelete = async (id) => {
    try {
      await deleteAsset(id);
      await load();
      if (onAccountsRefresh) onAccountsRefresh();
    } catch (err) {
      setError("Archive failed");
    }
  };

  const totalVal = assets.reduce((s, a) => s + Number(a.currentValue || 0), 0);

  if (loading) return <Spinner C={C} />;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      {error && <ErrorBox C={C} message={error} onRetry={load} />}
      <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
        <MetricCard C={C} icon="🪙" label="Total Other Assets" value={fmt(totalVal)} sub="Gold, Real Estate, PPF, Bonds & More" />
        <MetricCard C={C} icon="📦" label="Tracked Assets" value={assets.length} />
      </div>

      <div style={{ background: C.card, border: `1px solid ${C.border}`, borderRadius: 14, padding: 20 }}>
        <SectionTitle C={C}>Add Asset</SectionTitle>
        <form onSubmit={handleAdd} style={{ display: "flex", flexDirection: "column", gap: 10, marginBottom: 16 }}>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <input
              type="text"
              placeholder="Asset Name (e.g. Sovereign Gold, PPF)"
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
              style={{ flex: "1 1 160px", padding: "8px 10px", background: C.surface, border: `1px solid ${C.border}`, borderRadius: 8, color: C.text, fontSize: 12 }}
              required
            />
            <select
              value={form.category}
              onChange={(e) => setForm({ ...form, category: e.target.value })}
              style={{ flex: "1 1 120px", padding: "8px 10px", background: C.surface, border: `1px solid ${C.border}`, borderRadius: 8, color: C.text, fontSize: 12 }}
            >
              <option value="GOLD">Gold</option>
              <option value="PPF_EPF">PPF / EPF</option>
              <option value="REAL_ESTATE">Real Estate</option>
              <option value="BONDS">Bonds</option>
              <option value="CRYPTO">Crypto</option>
              <option value="VEHICLE">Vehicle</option>
              <option value="OTHER">Other</option>
            </select>
            <input
              type="number"
              placeholder="Invested Cost ₹"
              value={form.investedValue}
              onChange={(e) => setForm({ ...form, investedValue: e.target.value })}
              style={{ flex: "1 1 120px", padding: "8px 10px", background: C.surface, border: `1px solid ${C.border}`, borderRadius: 8, color: C.text, fontSize: 12 }}
            />
            <input
              type="number"
              placeholder="Current Value ₹ *"
              value={form.currentValue}
              onChange={(e) => setForm({ ...form, currentValue: e.target.value })}
              style={{ flex: "1 1 120px", padding: "8px 10px", background: C.surface, border: `1px solid ${C.border}`, borderRadius: 8, color: C.text, fontSize: 12 }}
              required
            />
            <button type="submit" disabled={saving} style={{ padding: "8px 18px", background: C.accent || C.gold, color: "#FFFFFF", border: "none", borderRadius: 8, fontWeight: 600, fontSize: 12, cursor: "pointer" }}>
              {saving ? "…" : "+ Add Asset"}
            </button>
          </div>
          <BankSyncControl
            C={C}
            accounts={accounts}
            syncAccount={form.debitAccount}
            setSyncAccount={(v) => setForm({ ...form, debitAccount: v })}
            accountId={form.accountId}
            setAccountId={(v) => setForm({ ...form, accountId: v })}
            amount={form.investedValue || form.currentValue}
            label="Debit bank account for this asset purchase (uncheck for pre-existing assets)"
          />
        </form>

        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          {assets.length === 0 ? (
            <div style={{ color: C.muted, fontSize: 13, textAlign: "center", padding: 20 }}>No other assets tracked yet</div>
          ) : (
            assets.map((a) => (
              <div key={a._id} style={{ background: C.surface, borderRadius: 12, padding: 14, display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 10 }}>
                <div>
                  <div style={{ fontSize: 14, fontWeight: 700, color: C.text }}>{a.name}</div>
                  <Pill C={C} color={C.purple}>{a.category}</Pill>
                </div>
                <div style={{ display: "flex", gap: 12, alignItems: "center" }}>
                  <div style={{ textAlign: "right" }}>
                    <div style={{ fontSize: 11, color: C.muted }}>Current Value</div>
                    <div style={{ fontSize: 14, fontWeight: 700, fontFamily: "monospace", color: C.text }}>{fmt(a.currentValue)}</div>
                  </div>
                  <button
                    onClick={() => handleRevalue(a)}
                    style={{ padding: "4px 8px", borderRadius: 6, border: `1px solid ${C.border}`, background: C.card, color: C.text, fontSize: 11, cursor: "pointer" }}
                  >
                    Revalue
                  </button>
                  <button onClick={() => handleDelete(a._id)} style={{ background: "none", border: "none", color: C.muted, cursor: "pointer" }}>
                    ✕
                  </button>
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}

// ── Liabilities & Loans Tab ───────────────────────────────────────────────────
function LiabilitiesTab({ C, accounts, onAccountsRefresh }) {
  const [liabilities, setLiabilities] = useState([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);
  const [form, setForm] = useState({ name: "", type: "PERSONAL_LOAN", principalAmount: "", interestRate: "", monthlyEMI: "", creditToAccount: false, accountId: "" });
  const [repayTarget, setRepayTarget] = useState(null);
  const [repayForm, setRepayForm] = useState({ principalAmount: "", interestAmount: "0", accountId: "", syncWithAccount: true });

  const load = async () => {
    setLoading(true);
    try {
      const { data } = await getLiabilities();
      setLiabilities(data?.liabilities || []);
    } catch (e) {
      setError(e.response?.data?.error || "Failed to load liabilities");
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    load();
  }, []);

  useEffect(() => {
    if (!form.accountId && accounts.length > 0) setForm((p) => ({ ...p, accountId: accounts[0]._id }));
  }, [accounts, form.accountId]);

  const handleAdd = async (e) => {
    e.preventDefault();
    if (!form.name || !form.principalAmount) return;
    setSaving(true);
    setError(null);
    try {
      await createLiability({
        name: form.name,
        type: form.type,
        principalAmount: Number(form.principalAmount),
        interestRate: Number(form.interestRate || 0),
        monthlyEMI: Number(form.monthlyEMI || 0),
        creditToAccount: Boolean(form.creditToAccount && form.accountId),
        accountId: form.accountId,
        idempotencyKey: generateIdempotencyKey(),
      });
      setForm({ name: "", type: "PERSONAL_LOAN", principalAmount: "", interestRate: "", monthlyEMI: "", creditToAccount: false, accountId: accounts[0]?._id || "" });
      await load();
      if (form.creditToAccount && onAccountsRefresh) onAccountsRefresh();
    } catch (err) {
      setError(err.response?.data?.error || "Failed to add loan/liability");
    } finally {
      setSaving(false);
    }
  };

  const openRepay = (lib) => {
    setRepayTarget(lib);
    const defaultAcc = accounts[0]?._id || "";
    setRepayForm({
      principalAmount: String(lib.monthlyEMI > 0 ? Math.min(lib.outstandingPrincipal, lib.monthlyEMI) : lib.outstandingPrincipal),
      interestAmount: "0",
      accountId: defaultAcc,
      syncWithAccount: Boolean(defaultAcc),
    });
  };

  const handleRepay = async (e) => {
    e.preventDefault();
    if (!repayTarget) return;
    setSaving(true);
    setError(null);
    try {
      await repayLiability(repayTarget._id, {
        principalAmount: Number(repayForm.principalAmount || 0),
        interestAmount: Number(repayForm.interestAmount || 0),
        accountId: repayForm.accountId || null,
        syncWithAccount: Boolean(repayForm.accountId && repayForm.syncWithAccount),
        idempotencyKey: generateIdempotencyKey(),
      });
      setRepayTarget(null);
      await load();
      if (onAccountsRefresh) onAccountsRefresh();
    } catch (err) {
      setError(err.response?.data?.error || "Failed to record repayment");
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (id) => {
    try {
      await deleteLiability(id);
      await load();
      if (onAccountsRefresh) onAccountsRefresh();
    } catch (err) {
      setError("Archive failed");
    }
  };

  const totalOut = liabilities
    .filter((l) => l.status !== "PAID_OFF" && l.status !== "CLOSED")
    .reduce((s, l) => s + Number(l.outstandingPrincipal || 0), 0);

  if (loading) return <Spinner C={C} />;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      {error && <ErrorBox C={C} message={error} onRetry={load} />}
      <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
        <MetricCard C={C} icon="💳" label="Outstanding Liabilities" value={fmt(totalOut)} subColor={totalOut > 0 ? C.red : C.green} sub="Subtracted from Total Assets in Net Worth" />
        <MetricCard C={C} icon="📋" label="Active Loans" value={liabilities.filter((l) => l.status === "ACTIVE").length} />
      </div>

      <div style={{ background: C.card, border: `1px solid ${C.border}`, borderRadius: 14, padding: 20 }}>
        <SectionTitle C={C}>Add Loan / Liability</SectionTitle>
        <form onSubmit={handleAdd} style={{ display: "flex", flexDirection: "column", gap: 10, marginBottom: 16 }}>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <input
              type="text"
              placeholder="Loan Name (e.g. Car Loan)"
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
              style={{ flex: "1 1 150px", padding: "8px 10px", background: C.surface, border: `1px solid ${C.border}`, borderRadius: 8, color: C.text, fontSize: 12 }}
              required
            />
            <select
              value={form.type}
              onChange={(e) => setForm({ ...form, type: e.target.value })}
              style={{ flex: "1 1 130px", padding: "8px 10px", background: C.surface, border: `1px solid ${C.border}`, borderRadius: 8, color: C.text, fontSize: 12 }}
            >
              <option value="PERSONAL_LOAN">Personal Loan</option>
              <option value="HOME_LOAN">Home Loan</option>
              <option value="CAR_LOAN">Car Loan</option>
              <option value="EDUCATION_LOAN">Education Loan</option>
              <option value="CREDIT_CARD_DEBT">Credit Card Debt</option>
              <option value="INFORMAL_LOAN">Loan from Friend/Family</option>
            </select>
            <input
              type="number"
              placeholder="Principal ₹ *"
              value={form.principalAmount}
              onChange={(e) => setForm({ ...form, principalAmount: e.target.value })}
              style={{ flex: "1 1 120px", padding: "8px 10px", background: C.surface, border: `1px solid ${C.border}`, borderRadius: 8, color: C.text, fontSize: 12 }}
              required
            />
            <input
              type="number"
              step="0.1"
              placeholder="Rate % p.a."
              value={form.interestRate}
              onChange={(e) => setForm({ ...form, interestRate: e.target.value })}
              style={{ flex: "1 1 90px", padding: "8px 10px", background: C.surface, border: `1px solid ${C.border}`, borderRadius: 8, color: C.text, fontSize: 12 }}
            />
            <input
              type="number"
              placeholder="Monthly EMI ₹"
              value={form.monthlyEMI}
              onChange={(e) => setForm({ ...form, monthlyEMI: e.target.value })}
              style={{ flex: "1 1 110px", padding: "8px 10px", background: C.surface, border: `1px solid ${C.border}`, borderRadius: 8, color: C.text, fontSize: 12 }}
            />
            <button type="submit" disabled={saving} style={{ padding: "8px 18px", background: C.accent || C.gold, color: "#FFFFFF", border: "none", borderRadius: 8, fontWeight: 600, fontSize: 12, cursor: "pointer" }}>
              {saving ? "…" : "+ Add Loan"}
            </button>
          </div>
          <BankSyncControl
            C={C}
            accounts={accounts}
            syncAccount={form.creditToAccount}
            setSyncAccount={(v) => setForm({ ...form, creditToAccount: v })}
            accountId={form.accountId}
            setAccountId={(v) => setForm({ ...form, accountId: v })}
            amount={form.principalAmount}
            label="Deposit new loan proceeds into bank account (does NOT count as income)"
            isCredit
          />
        </form>

        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          {liabilities.length === 0 ? (
            <div style={{ color: C.muted, fontSize: 13, textAlign: "center", padding: 20 }}>Zero active loans or liabilities!</div>
          ) : (
            liabilities.map((lib) => (
              <div key={lib._id} style={{ background: C.surface, borderRadius: 12, padding: 14, display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 10 }}>
                <div>
                  <div style={{ fontSize: 14, fontWeight: 700, color: C.text }}>{lib.name}</div>
                  <div style={{ display: "flex", gap: 6, marginTop: 4 }}>
                    <Pill C={C} color={lib.status === "PAID_OFF" ? C.green : C.red}>{lib.status}</Pill>
                    <span style={{ fontSize: 11, color: C.muted }}>
                      Orig: {fmt(lib.principalAmount)} · Interest Paid: {fmt(lib.totalInterestPaid || 0)}
                    </span>
                  </div>
                </div>
                <div style={{ display: "flex", gap: 12, alignItems: "center" }}>
                  <div style={{ textAlign: "right" }}>
                    <div style={{ fontSize: 11, color: C.muted }}>Outstanding Principal</div>
                    <div style={{ fontSize: 14, fontWeight: 700, fontFamily: "monospace", color: lib.outstandingPrincipal > 0 ? C.red : C.green }}>
                      {fmt(lib.outstandingPrincipal)}
                    </div>
                  </div>
                  {lib.status !== "PAID_OFF" && lib.outstandingPrincipal > 0 && (
                    <button
                      onClick={() => openRepay(lib)}
                      style={{ background: C.green + "22", border: `1px solid ${C.green}44`, color: C.green, borderRadius: 6, padding: "4px 10px", cursor: "pointer", fontSize: 11, fontWeight: 700 }}
                    >
                      Repay
                    </button>
                  )}
                  <button onClick={() => handleDelete(lib._id)} style={{ background: "none", border: "none", color: C.muted, cursor: "pointer" }}>
                    ✕
                  </button>
                </div>
              </div>
            ))
          )}
        </div>
      </div>

      {repayTarget && (
        <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.7)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 9999, padding: 16 }}>
          <div style={{ background: C.surface, border: `1px solid ${C.border}`, borderRadius: 16, width: "100%", maxWidth: 420, padding: 24 }}>
            <div style={{ fontSize: 16, fontWeight: 700, color: C.text, marginBottom: 4 }}>Repay {repayTarget.name}</div>
            <div style={{ fontSize: 12, color: C.muted, marginBottom: 14 }}>
              Outstanding Principal: <strong>{fmt(repayTarget.outstandingPrincipal)}</strong>
            </div>
            <form onSubmit={handleRepay} style={{ display: "flex", flexDirection: "column", gap: 12 }}>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
                <div>
                  <label style={{ fontSize: 11, color: C.muted, display: "block", marginBottom: 4 }}>Principal Portion (₹)</label>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    value={repayForm.principalAmount}
                    onChange={(e) => setRepayForm({ ...repayForm, principalAmount: e.target.value })}
                    style={{ width: "100%", padding: "8px 10px", borderRadius: 8, border: `1px solid ${C.border}`, background: C.card, color: C.text }}
                    required
                  />
                </div>
                <div>
                  <label style={{ fontSize: 11, color: C.muted, display: "block", marginBottom: 4 }}>Interest Portion (₹)</label>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    value={repayForm.interestAmount}
                    onChange={(e) => setRepayForm({ ...repayForm, interestAmount: e.target.value })}
                    style={{ width: "100%", padding: "8px 10px", borderRadius: 8, border: `1px solid ${C.border}`, background: C.card, color: C.text }}
                  />
                </div>
              </div>

              <BankSyncControl
                C={C}
                accounts={accounts}
                syncAccount={repayForm.syncWithAccount}
                setSyncAccount={(v) => setRepayForm({ ...repayForm, syncWithAccount: v })}
                accountId={repayForm.accountId}
                setAccountId={(v) => setRepayForm({ ...repayForm, accountId: v })}
                amount={(Number(repayForm.principalAmount) || 0) + (Number(repayForm.interestAmount) || 0)}
                label="Debit bank account for total repayment (Principal + Interest)"
              />

              <div style={{ display: "flex", gap: 10 }}>
                <button type="button" onClick={() => setRepayTarget(null)} style={{ flex: 1, padding: 9, borderRadius: 8, border: `1px solid ${C.border}`, background: "transparent", color: C.muted }}>
                  Cancel
                </button>
                <button type="submit" disabled={saving} style={{ flex: 1, padding: 9, borderRadius: 8, border: "none", background: C.green, color: "#FFFFFF", fontWeight: 700 }}>
                  {saving ? "Processing..." : "Confirm Repayment"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

// ── Synchronized Bank & Cash Tab ──────────────────────────────────────────────
function LiquidTab({ C, accounts, onAccountsRefresh, currency }) {
  const [balance, setBalance] = useState(0);
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);

  useEffect(() => {
    getLiquid()
      .then(({ data }) => setBalance(data.balance || 0))
      .catch((e) => setError(e.response?.data?.error || "Failed to load"))
      .finally(() => setLoading(false));
  }, [accounts]);

  if (loading) return <Spinner C={C} />;

  if (accounts && accounts.length > 0) {
    return (
      <AccountsWidget C={C} currency={currency} accounts={accounts} onRefresh={onAccountsRefresh} />
    );
  }

  const save = async () => {
    const v = Number(input);
    if (isNaN(v)) return;
    setSaving(true);
    setError(null);
    try {
      const { data } = await updateLiquid(v);
      setBalance(data.balance);
      setInput("");
    } catch (e) {
      setError(e.response?.data?.error || "Update failed");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div style={{ background: C.card, border: `1px solid ${C.border}`, borderRadius: 14, padding: 28, maxWidth: 480 }}>
      {error && <ErrorBox C={C} message={error} />}
      <SectionTitle C={C}>Liquid Cash Balance</SectionTitle>
      <div style={{ fontSize: 42, fontWeight: 800, color: C.text, fontFamily: "monospace", letterSpacing: "-1.5px", marginBottom: 6 }}>
        {fmt(balance)}
      </div>
      <div style={{ fontSize: 12, color: C.muted, marginBottom: 24 }}>Available for immediate use</div>
      <div style={{ display: "flex", gap: 10 }}>
        <input
          type="number"
          placeholder="Enter new balance ₹"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && save()}
          style={{ flex: 1, padding: "10px 14px", background: C.surface, border: `1px solid ${C.border}`, borderRadius: 9, color: C.text, fontSize: 14, outline: "none" }}
        />
        <button
          onClick={save}
          disabled={saving}
          style={{ padding: "10px 22px", background: saving ? (C.accent || C.gold) + "88" : C.accent || C.gold, color: "#FFFFFF", border: "none", borderRadius: 8, fontWeight: 600, cursor: saving ? "not-allowed" : "pointer" }}
        >
          {saving ? "…" : "Update"}
        </button>
      </div>
    </div>
  );
}

// ── Portfolio Shell ───────────────────────────────────────────────────────────
const TABS = [
  ["stocks", "Stocks"],
  ["mf", "Mutual Funds"],
  ["fds", "Fixed Deposits"],
  ["other", "Other Assets"],
  ["liabilities", "Loans & Liabilities"],
  ["liquid", "Accounts & Cash"],
];

export default function Portfolio({ C, currency = "INR" }) {
  const [tab, setTab] = useState("stocks");
  const [accounts, setAccounts] = useState([]);

  const refreshAccounts = useCallback(async () => {
    try {
      const res = await getAccounts();
      setAccounts(res.data || []);
    } catch (e) {
      console.error("Failed to load accounts in portfolio:", e);
    }
  }, []);

  useEffect(() => {
    refreshAccounts();
  }, [refreshAccounts]);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
      <div style={{ display: "flex", gap: 4, background: C.card, border: `1px solid ${C.border}`, borderRadius: 12, padding: 4, width: "fit-content", flexWrap: "wrap" }}>
        {TABS.map(([k, l]) => (
          <button
            key={k}
            onClick={() => setTab(k)}
            style={{
              padding: "8px 14px",
              borderRadius: 8,
              border: "none",
              fontWeight: 600,
              fontSize: 13,
              cursor: "pointer",
              transition: "all 0.2s",
              background: tab === k ? C.accent || C.gold : "transparent",
              color: tab === k ? "#FFFFFF" : C.muted,
            }}
          >
            {l}
          </button>
        ))}
      </div>
      {tab === "stocks" && <StocksTab C={C} accounts={accounts} onAccountsRefresh={refreshAccounts} />}
      {tab === "mf" && <MFTab C={C} accounts={accounts} onAccountsRefresh={refreshAccounts} />}
      {tab === "fds" && <FDTab C={C} accounts={accounts} onAccountsRefresh={refreshAccounts} />}
      {tab === "other" && <OtherAssetsTab C={C} accounts={accounts} onAccountsRefresh={refreshAccounts} />}
      {tab === "liabilities" && <LiabilitiesTab C={C} accounts={accounts} onAccountsRefresh={refreshAccounts} />}
      {tab === "liquid" && <LiquidTab C={C} accounts={accounts} onAccountsRefresh={refreshAccounts} currency={currency} />}
    </div>
  );
}
