const router = require("express").Router();
const mongoose = require("mongoose");
const {
  Account,
  Liquid,
  LedgerTransaction,
  BalanceAdjustment,
  AuditTrail,
  toDecimal128,
  decimalToNumber,
  toPaise,
  fromPaise,
} = require("../models");
const { runInTransaction } = require("../services/dbTransaction");
const ledgerService = require("../services/financialLedgerService");

// Helper to sync legacy Liquid balance from active liquid accounts
async function syncLegacyLiquid(userId, session = null) {
  return ledgerService.syncLegacyLiquid(userId, session);
}

// GET /api/accounts
router.get("/", async (req, res) => {
  try {
    const userId = req.auth.userId;
    const accounts = await Account.find({ userId, isActive: true }).sort({ createdAt: 1 });
    res.json(accounts);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// GET /api/accounts/:id/history - Account-specific transaction & adjustment history
router.get("/:id/history", async (req, res) => {
  try {
    const userId = req.auth.userId;
    const account = await Account.findOne({ _id: req.params.id, userId });
    if (!account) {
      return res.status(404).json({ error: "Account not found" });
    }

    const [{ transactions, total }, adjustments] = await Promise.all([
      ledgerService.getLedgerTransactions(userId, {
        accountId: req.params.id,
        includeDeleted: req.query.includeDeleted === "true",
        limit: req.query.limit ? Number(req.query.limit) : 100,
        page: req.query.page ? Number(req.query.page) : 1,
      }),
      BalanceAdjustment.find({ userId, accountId: req.params.id }).sort({ date: -1, createdAt: -1 }).limit(50),
    ]);

    res.json({ success: true, account, transactions, total, adjustments });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// POST /api/accounts
router.post("/", async (req, res) => {
  try {
    const userId = req.auth.userId;
    const {
      name,
      type,
      currentBalance,
      openingBalance,
      currency = "INR",
      isLiquid = true,
      allowOverdraft = false,
      notes = "",
    } = req.body;

    if (!name || !type) {
      return res.status(400).json({ error: "Name and type are required" });
    }

    const validTypes = ["CHECKING", "SAVINGS", "WALLET", "CASH"];
    if (!validTypes.includes(type)) {
      return res.status(400).json({ error: `Invalid account type. Must be one of: ${validTypes.join(", ")}` });
    }

    const rawBal = openingBalance !== undefined ? openingBalance : (currentBalance !== undefined ? currentBalance : 0);
    const balanceNum = Number(rawBal);
    if (!Number.isFinite(balanceNum)) {
      return res.status(400).json({ error: "Balance must be a valid number" });
    }
    const cleanBalance = fromPaise(toPaise(balanceNum));
    if (cleanBalance < 0 && !allowOverdraft) {
      return res.status(400).json({ error: "Opening balance cannot be negative unless overdraft is enabled" });
    }

    const account = await runInTransaction(async (session) => {
      const now = new Date();
      const accId = new mongoose.Types.ObjectId();
      const ledgerId = new mongoose.Types.ObjectId();

      const accData = {
        _id: accId,
        userId,
        name: name.trim(),
        type,
        currentBalance: toDecimal128(cleanBalance),
        openingBalance: toDecimal128(cleanBalance),
        baselineBalance: toDecimal128(cleanBalance),
        baselineDate: now,
        syncEnabled: true,
        allowOverdraft: Boolean(allowOverdraft),
        currency,
        isLiquid: Boolean(isLiquid),
        isActive: true,
        notes: String(notes || "").trim(),
        lastReconciledAt: now,
        version: 1,
      };

      const created = session ? (await Account.create([accData], { session }))[0] : await Account.create(accData);

      const adjData = {
        userId,
        accountId: accId,
        ledgerTransactionId: ledgerId,
        previousBalance: toDecimal128(0),
        newBalance: toDecimal128(cleanBalance),
        adjustmentAmount: toDecimal128(cleanBalance),
        adjustmentType: "OPENING_BALANCE",
        reason: "Account opening balance",
        date: now,
      };
      const adj = session ? (await BalanceAdjustment.create([adjData], { session }))[0] : await BalanceAdjustment.create(adjData);

      const ledgerData = {
        _id: ledgerId,
        userId,
        transactionType: "OPENING_BALANCE",
        date: now,
        amount: toDecimal128(Math.abs(cleanBalance)),
        accountId: accId,
        syncWithAccount: true,
        balanceSynced: true,
        accountBalanceBefore: toDecimal128(0),
        accountBalanceAfter: toDecimal128(cleanBalance),
        category: "Other",
        label: `Opening Balance (${name.trim()})`,
        notes: "Initial account creation balance",
        source: "SYSTEM_RECONCILE",
        balanceAdjustmentId: adj._id,
        appliedEffects: cleanBalance !== 0
          ? [{
              targetCollection: "Account",
              targetId: accId,
              field: "currentBalance",
              delta: toDecimal128(cleanBalance),
              previousValue: toDecimal128(0),
              newValue: toDecimal128(cleanBalance),
            }]
          : [],
        isDeleted: false,
      };
      if (session) {
        await LedgerTransaction.create([ledgerData], { session });
        await AuditTrail.create([{
          userId,
          entityType: "ACCOUNT",
          entityId: accId,
          action: "CREATE",
          afterState: { name: name.trim(), type, openingBalance: cleanBalance, currentBalance: cleanBalance },
          actorUserId: userId,
          timestamp: now,
        }], { session });
      } else {
        await LedgerTransaction.create(ledgerData);
        await AuditTrail.create({
          userId,
          entityType: "ACCOUNT",
          entityId: accId,
          action: "CREATE",
          afterState: { name: name.trim(), type, openingBalance: cleanBalance, currentBalance: cleanBalance },
          actorUserId: userId,
          timestamp: now,
        });
      }

      await syncLegacyLiquid(userId, session);
      return created;
    });

    res.status(201).json(account);
  } catch (e) {
    if (e.code === 11000) {
      return res.status(400).json({ error: "An account with this name already exists" });
    }
    res.status(e.status || 400).json({ error: e.message });
  }
});

// PUT /api/accounts/:id - Edit metadata OR create auditable BalanceAdjustment if balance changed
router.put("/:id", async (req, res) => {
  try {
    const userId = req.auth.userId;
    const {
      name,
      type,
      currentBalance,
      newActualBalance,
      adjustmentReason,
      isLiquid,
      allowOverdraft,
      notes,
      idempotencyKey,
    } = req.body;

    const existing = await Account.findOne({ _id: req.params.id, userId, isActive: true });
    if (!existing) return res.status(404).json({ error: "Account not found" });

    const updateData = {};
    if (name !== undefined) updateData.name = name.trim();
    if (type !== undefined) {
      const validTypes = ["CHECKING", "SAVINGS", "WALLET", "CASH"];
      if (!validTypes.includes(type)) {
        return res.status(400).json({ error: "Invalid account type" });
      }
      updateData.type = type;
    }
    if (isLiquid !== undefined) updateData.isLiquid = Boolean(isLiquid);
    if (allowOverdraft !== undefined) updateData.allowOverdraft = Boolean(allowOverdraft);
    if (notes !== undefined) updateData.notes = String(notes);

    let account = existing;
    if (Object.keys(updateData).length > 0) {
      account = await Account.findOneAndUpdate(
        { _id: req.params.id, userId, isActive: true },
        { $set: updateData },
        { new: true, runValidators: true }
      );
    }

    const targetBalanceInput = newActualBalance !== undefined ? newActualBalance : currentBalance;
    if (targetBalanceInput !== undefined && targetBalanceInput !== null && targetBalanceInput !== "") {
      const targetNum = fromPaise(toPaise(Number(targetBalanceInput)));
      const recordedNum = decimalToNumber(account.currentBalance);
      if (toPaise(targetNum) !== toPaise(recordedNum)) {
        const adjResult = await ledgerService.adjustAccountBalance(userId, req.params.id, {
          newActualBalance: targetNum,
          reason: adjustmentReason || "Manual balance correction via account edit",
          idempotencyKey: idempotencyKey || req.headers["idempotency-key"] || "",
        });
        account = adjResult.account;
      }
    }

    await syncLegacyLiquid(userId);
    res.json(account);
  } catch (e) {
    res.status(e.status || 400).json({ error: e.message, code: e.code });
  }
});

// POST /api/accounts/:id/adjust-balance - Dedicated auditable Balance Adjustment endpoint
router.post("/:id/adjust-balance", async (req, res) => {
  try {
    const userId = req.auth.userId;
    const { newActualBalance, reason, date, idempotencyKey } = req.body;
    const result = await ledgerService.adjustAccountBalance(userId, req.params.id, {
      newActualBalance,
      reason,
      date,
      idempotencyKey: idempotencyKey || req.headers["idempotency-key"] || "",
    });
    res.json(result);
  } catch (e) {
    res.status(e.status || 400).json({ error: e.message, code: e.code });
  }
});

// POST /api/accounts/:id/establish-baseline - Establish baseline for existing account
router.post("/:id/establish-baseline", async (req, res) => {
  try {
    const userId = req.auth.userId;
    const { actualBalance, notes } = req.body;
    const result = await ledgerService.establishAccountBaseline(userId, req.params.id, {
      actualBalance,
      notes,
    });
    res.json(result);
  } catch (e) {
    res.status(e.status || 400).json({ error: e.message, code: e.code });
  }
});

// DELETE /api/accounts/:id - Soft delete only (preserves financial audit history)
router.delete("/:id", async (req, res) => {
  try {
    const userId = req.auth.userId;
    const account = await Account.findOneAndUpdate(
      { _id: req.params.id, userId, isActive: true },
      { $set: { isActive: false } },
      { new: true }
    );
    if (!account) return res.status(404).json({ error: "Account not found" });

    await AuditTrail.create({
      userId,
      entityType: "ACCOUNT",
      entityId: account._id,
      action: "SOFT_DELETE",
      beforeState: { name: account.name, currentBalance: decimalToNumber(account.currentBalance) },
      actorUserId: userId,
      timestamp: new Date(),
    });

    await syncLegacyLiquid(userId);
    res.json({ message: "Account archived successfully", account });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

module.exports = { accountRouter: router, syncLegacyLiquid };
