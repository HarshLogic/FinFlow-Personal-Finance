const { Router } = require("express");
const { MutualFund, FixedDeposit, Liquid, Account } = require("../models");
const ledgerService = require("../services/financialLedgerService");

// ── Mutual Funds ──────────────────────────────────────────────────────────────
const mfRouter = Router();

mfRouter.get("/", async (req, res) => {
  try {
    const USER = req.auth.userId;
    res.json(await MutualFund.find({ userId: USER, isDeleted: { $ne: true } }));
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

mfRouter.post("/", async (req, res) => {
  try {
    const USER = req.auth.userId;
    const body = req.body || {};

    if (body.syncWithAccount && body.accountId) {
      const txnResult = await ledgerService.createTransaction(USER, {
        transactionType: "INVESTMENT_BUY",
        date: body.startDate || new Date(),
        amount: Number(body.invested),
        accountId: body.accountId,
        syncWithAccount: true,
        confirmBaseline: Boolean(body.confirmBaseline),
        holdingType: "MUTUAL_FUND",
        label: `Buy MF: ${body.name}`,
        idempotencyKey: body.idempotencyKey || req.headers["idempotency-key"] || "",
        holdingDetails: {
          name: body.name,
          amcName: body.amcName,
          mfType: body.type,
          units: Number(body.units || 100),
          navAtBuy: Number(body.navAtBuy || Number(body.invested) / Number(body.units || 100)),
          currentNav: Number(body.currentNav || body.navAtBuy || Number(body.invested) / Number(body.units || 100)),
          sipAmount: Number(body.sipAmount || 0),
        },
      });
      const created = await MutualFund.findOne({ _id: txnResult.ledgerTransaction?.holdingId, userId: USER });
      return res.status(201).json(created);
    }

    res.status(201).json(
      await MutualFund.create({
        ...body,
        userId: USER,
        linkedAccountId: body.accountId || null,
        isDeleted: false,
      })
    );
  } catch (e) {
    res.status(e.status || 400).json({ error: e.message, code: e.code });
  }
});

mfRouter.post("/:id/sell", async (req, res) => {
  try {
    const USER = req.auth.userId;
    const { units, amount, accountId = null, syncWithAccount = true, date = new Date(), notes = "", confirmBaseline = false, idempotencyKey = "" } = req.body;
    const mf = await MutualFund.findOne({ _id: req.params.id, userId: USER, isDeleted: { $ne: true } });
    if (!mf) return res.status(404).json({ error: "Mutual fund not found" });

    const sellAmount = amount !== undefined ? Number(amount) : mf.currentValue;
    const result = await ledgerService.createTransaction(USER, {
      transactionType: "INVESTMENT_SALE",
      date,
      amount: sellAmount,
      accountId: accountId || null,
      syncWithAccount: Boolean(accountId && syncWithAccount),
      confirmBaseline,
      holdingType: "MUTUAL_FUND",
      holdingId: mf._id,
      holdingDetails: { units },
      label: `Redeem MF: ${mf.name}`,
      notes,
      idempotencyKey: idempotencyKey || req.headers["idempotency-key"] || "",
    });
    const updatedMf = await MutualFund.findOne({ _id: mf._id, userId: USER });
    res.json({ success: true, mutualFund: updatedMf, ledgerTransaction: result.ledgerTransaction });
  } catch (e) {
    res.status(e.status || 400).json({ error: e.message, code: e.code });
  }
});

mfRouter.put("/:id", async (req, res) => {
  try {
    const USER = req.auth.userId;
    const mf = await MutualFund.findOneAndUpdate(
      { _id: req.params.id, userId: USER, isDeleted: { $ne: true } },
      req.body,
      { new: true }
    );
    if (!mf) return res.status(404).json({ error: "Not found" });
    res.json(mf);
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

mfRouter.delete("/:id", async (req, res) => {
  try {
    const USER = req.auth.userId;
    const mf = await MutualFund.findOneAndUpdate(
      { _id: req.params.id, userId: USER, isDeleted: { $ne: true } },
      { $set: { isDeleted: true, deletedAt: new Date() } },
      { new: true }
    );
    if (!mf) return res.status(404).json({ error: "Not found" });
    res.json({ message: "Deleted", mf });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

mfRouter.get("/pl", async (req, res) => {
  try {
    const USER = req.auth.userId;
    const funds = await MutualFund.find({ userId: USER, isDeleted: { $ne: true } });
    const summary = funds.map((f) => ({
      name: f.name,
      type: f.type,
      invested: f.invested,
      currentValue: f.currentValue,
      pl: f.pl,
      plPct: f.plPct,
    }));
    const totalInvested = summary.reduce((a, b) => a + b.invested, 0);
    const totalCurrent = summary.reduce((a, b) => a + b.currentValue, 0);
    res.json({ funds: summary, totalInvested, totalCurrent, totalPL: totalCurrent - totalInvested });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ── Fixed Deposits ────────────────────────────────────────────────────────────
const fdRouter = Router();

fdRouter.get("/", async (req, res) => {
  try {
    const USER = req.auth.userId;
    res.json(await FixedDeposit.find({ userId: USER, isDeleted: { $ne: true }, isRedeemed: { $ne: true } }));
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

fdRouter.post("/", async (req, res) => {
  try {
    const USER = req.auth.userId;
    const body = req.body || {};

    if (body.syncWithAccount && body.accountId) {
      const txnResult = await ledgerService.createTransaction(USER, {
        transactionType: "INVESTMENT_BUY",
        date: body.startDate || new Date(),
        amount: Number(body.principal),
        accountId: body.accountId,
        syncWithAccount: true,
        confirmBaseline: Boolean(body.confirmBaseline),
        holdingType: "FIXED_DEPOSIT",
        label: `Book FD: ${body.bank}`,
        notes: body.notes || "",
        idempotencyKey: body.idempotencyKey || req.headers["idempotency-key"] || "",
        holdingDetails: {
          bank: body.bank,
          rate: Number(body.rate),
          tenure: Number(body.tenure),
        },
      });
      const created = await FixedDeposit.findOne({ _id: txnResult.ledgerTransaction?.holdingId, userId: USER });
      return res.status(201).json(created);
    }

    res.status(201).json(
      await FixedDeposit.create({
        ...body,
        userId: USER,
        linkedAccountId: body.accountId || null,
        isDeleted: false,
      })
    );
  } catch (e) {
    res.status(e.status || 400).json({ error: e.message, code: e.code });
  }
});

fdRouter.post("/:id/redeem", async (req, res) => {
  try {
    const USER = req.auth.userId;
    const { amount, accountId = null, syncWithAccount = true, date = new Date(), notes = "", confirmBaseline = false, idempotencyKey = "" } = req.body;
    const fd = await FixedDeposit.findOne({ _id: req.params.id, userId: USER, isDeleted: { $ne: true }, isRedeemed: { $ne: true } });
    if (!fd) return res.status(404).json({ error: "Active Fixed Deposit not found" });

    const redeemAmount = amount !== undefined ? Number(amount) : fd.currentValue || fd.principal;
    const result = await ledgerService.createTransaction(USER, {
      transactionType: "INVESTMENT_SALE",
      date,
      amount: redeemAmount,
      accountId: accountId || null,
      syncWithAccount: Boolean(accountId && syncWithAccount),
      confirmBaseline,
      holdingType: "FIXED_DEPOSIT",
      holdingId: fd._id,
      label: `FD Matured / Redeemed: ${fd.bank}`,
      notes,
      idempotencyKey: idempotencyKey || req.headers["idempotency-key"] || "",
    });
    const updatedFd = await FixedDeposit.findOne({ _id: fd._id, userId: USER });
    res.json({ success: true, fixedDeposit: updatedFd, ledgerTransaction: result.ledgerTransaction });
  } catch (e) {
    res.status(e.status || 400).json({ error: e.message, code: e.code });
  }
});

fdRouter.put("/:id", async (req, res) => {
  try {
    const USER = req.auth.userId;
    const fd = await FixedDeposit.findOneAndUpdate(
      { _id: req.params.id, userId: USER, isDeleted: { $ne: true } },
      req.body,
      { new: true }
    );
    if (!fd) return res.status(404).json({ error: "Not found" });
    res.json(fd);
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

fdRouter.delete("/:id", async (req, res) => {
  try {
    const USER = req.auth.userId;
    const fd = await FixedDeposit.findOneAndUpdate(
      { _id: req.params.id, userId: USER, isDeleted: { $ne: true } },
      { $set: { isDeleted: true, deletedAt: new Date() } },
      { new: true }
    );
    if (!fd) return res.status(404).json({ error: "Not found" });
    res.json({ message: "Deleted", fd });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ── Liquid Cash (Synchronized with Bank Accounts) ─────────────────────────────
const liquidRouter = Router();

liquidRouter.get("/", async (req, res) => {
  try {
    const USER = req.auth.userId;
    const accounts = await Account.find({ userId: USER, isActive: true, isLiquid: true });
    if (accounts.length > 0) {
      const nw = await ledgerService.getFullFinancialSnapshot(USER);
      return res.json({ balance: nw.liquidBalance, syncedFromAccounts: true, accountsCount: accounts.length });
    }
    const liq = (await Liquid.findOne({ userId: USER })) || { balance: 0 };
    res.json(liq);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

liquidRouter.put("/", async (req, res) => {
  try {
    const USER = req.auth.userId;
    const accounts = await Account.find({ userId: USER, isActive: true });
    if (accounts.length > 0) {
      if (req.body.accountId) {
        const adj = await ledgerService.adjustAccountBalance(USER, req.body.accountId, {
          newActualBalance: req.body.balance,
          reason: req.body.reason || "Cash balance reconciliation",
        });
        return res.json({ balance: adj.newBalance, adjustment: adj.adjustment });
      }
      return res.status(400).json({
        error: "Connected bank/cash accounts exist. Adjust an individual account's balance so an auditable BalanceAdjustment record is preserved.",
        code: "USE_ACCOUNT_ADJUSTMENT",
      });
    }

    const liq = await Liquid.findOneAndUpdate(
      { userId: USER },
      { balance: Number(req.body.balance) || 0, lastUpdated: Date.now() },
      { new: true, upsert: true, runValidators: true }
    );
    res.json(liq);
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

module.exports = { mfRouter, fdRouter, liquidRouter };
