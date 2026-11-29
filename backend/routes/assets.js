const router = require("express").Router();
const { OtherAsset, toDecimal128 } = require("../models");
const ledgerService = require("../services/financialLedgerService");

// GET /api/assets
router.get("/", async (req, res) => {
  try {
    const userId = req.auth.userId;
    const assets = await OtherAsset.find({ userId, isDeleted: { $ne: true } }).sort({ createdAt: -1 });
    res.json({ success: true, assets });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// POST /api/assets - Create asset (optional bank debit via INVESTMENT_BUY)
router.post("/", async (req, res) => {
  try {
    const userId = req.auth.userId;
    const {
      name,
      category = "GOLD",
      investedValue,
      currentValue,
      accountId,
      debitAccount = false,
      valuationDate,
      notes = "",
      confirmBaseline = false,
      idempotencyKey = "",
    } = req.body;

    const curNum = Number(currentValue !== undefined ? currentValue : investedValue);
    const invNum = Number(investedValue !== undefined ? investedValue : currentValue);
    if (!name || !Number.isFinite(curNum) || curNum < 0) {
      return res.status(400).json({ error: "Asset name and valid value are required." });
    }

    if (debitAccount && accountId && invNum > 0) {
      const txnResult = await ledgerService.createTransaction(userId, {
        transactionType: "INVESTMENT_BUY",
        date: valuationDate || new Date(),
        amount: invNum,
        accountId,
        syncWithAccount: true,
        confirmBaseline,
        holdingType: "OTHER_ASSET",
        label: name,
        notes,
        idempotencyKey: idempotencyKey || req.headers["idempotency-key"] || "",
        holdingDetails: {
          name,
          assetCategory: category,
          currentValue: curNum,
        },
      });
      const created = await OtherAsset.findOne({ _id: txnResult.ledgerTransaction?.holdingId, userId });
      return res.status(201).json({ success: true, asset: created, ledgerTransaction: txnResult.ledgerTransaction });
    }

    const asset = await OtherAsset.create({
      userId,
      name: name.trim(),
      category,
      investedValue: toDecimal128(Number.isFinite(invNum) ? invNum : curNum),
      currentValue: toDecimal128(curNum),
      linkedAccountId: accountId || null,
      valuationDate: valuationDate ? new Date(valuationDate) : new Date(),
      notes,
    });
    res.status(201).json({ success: true, asset });
  } catch (e) {
    res.status(e.status || 400).json({ error: e.message, code: e.code });
  }
});

// PUT /api/assets/:id - Update asset valuation/metadata
router.put("/:id", async (req, res) => {
  try {
    const userId = req.auth.userId;
    const { name, category, investedValue, currentValue, notes } = req.body;
    const update = {};
    if (name !== undefined) update.name = name.trim();
    if (category !== undefined) update.category = category;
    if (investedValue !== undefined) update.investedValue = toDecimal128(Number(investedValue) || 0);
    if (currentValue !== undefined) {
      update.currentValue = toDecimal128(Math.max(0, Number(currentValue) || 0));
      update.valuationDate = new Date();
    }
    if (notes !== undefined) update.notes = notes;

    const asset = await OtherAsset.findOneAndUpdate(
      { _id: req.params.id, userId, isDeleted: { $ne: true } },
      { $set: update },
      { new: true, runValidators: true }
    );
    if (!asset) return res.status(404).json({ error: "Asset not found" });
    res.json({ success: true, asset });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

// POST /api/assets/:id/sell - Sell asset and optionally credit bank account
router.post("/:id/sell", async (req, res) => {
  try {
    const userId = req.auth.userId;
    const {
      amount,
      reduceValue,
      accountId,
      syncWithAccount = true,
      date,
      notes = "",
      confirmBaseline = false,
      idempotencyKey = "",
    } = req.body;

    const result = await ledgerService.createTransaction(userId, {
      transactionType: "INVESTMENT_SALE",
      date: date || new Date(),
      amount,
      accountId: accountId || null,
      syncWithAccount: Boolean(accountId && syncWithAccount),
      confirmBaseline,
      holdingType: "OTHER_ASSET",
      holdingId: req.params.id,
      holdingDetails: { reduceValue },
      notes,
      idempotencyKey: idempotencyKey || req.headers["idempotency-key"] || "",
    });
    res.json({ success: true, ...result });
  } catch (e) {
    res.status(e.status || 400).json({ error: e.message, code: e.code });
  }
});

// DELETE /api/assets/:id - Soft delete
router.delete("/:id", async (req, res) => {
  try {
    const userId = req.auth.userId;
    const asset = await OtherAsset.findOneAndUpdate(
      { _id: req.params.id, userId, isDeleted: { $ne: true } },
      { $set: { isDeleted: true, deletedAt: new Date() } },
      { new: true }
    );
    if (!asset) return res.status(404).json({ error: "Asset not found" });
    res.json({ success: true, message: "Asset removed successfully", asset });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

module.exports = router;
