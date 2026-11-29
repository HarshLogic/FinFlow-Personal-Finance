const router = require("express").Router();
const { Liability, toDecimal128, decimalToNumber } = require("../models");
const ledgerService = require("../services/financialLedgerService");

// GET /api/liabilities
router.get("/", async (req, res) => {
  try {
    const userId = req.auth.userId;
    const liabilities = await Liability.find({ userId, isDeleted: { $ne: true } })
      .sort({ createdAt: -1 })
      .populate("linkedAccountId", "name type");
    const totalOutstanding = liabilities
      .filter((l) => l.status !== "PAID_OFF" && l.status !== "CLOSED")
      .reduce((sum, l) => sum + decimalToNumber(l.outstandingPrincipal), 0);
    res.json({ success: true, liabilities, totalOutstanding });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// POST /api/liabilities - Record loan (either proceeds deposited into bank OR historical loan)
router.post("/", async (req, res) => {
  try {
    const userId = req.auth.userId;
    const {
      name,
      type = "PERSONAL_LOAN",
      lenderName = "",
      principalAmount,
      outstandingPrincipal,
      interestRate = 0,
      monthlyEMI = 0,
      linkedAccountId,
      accountId,
      creditToAccount = false,
      startDate,
      dueDate,
      notes = "",
      idempotencyKey = "",
      confirmBaseline = false,
    } = req.body;

    const targetAccountId = accountId || linkedAccountId;
    const pAmt = Number(principalAmount !== undefined ? principalAmount : outstandingPrincipal);
    if (!name || !Number.isFinite(pAmt) || pAmt <= 0) {
      return res.status(400).json({ error: "Loan name and positive principal amount are required." });
    }

    if (creditToAccount && targetAccountId) {
      const txnResult = await ledgerService.createTransaction(userId, {
        transactionType: "LOAN_RECEIVED",
        date: startDate || new Date(),
        amount: pAmt,
        accountId: targetAccountId,
        syncWithAccount: true,
        confirmBaseline,
        label: name,
        notes,
        idempotencyKey: idempotencyKey || req.headers["idempotency-key"] || "",
        loanDetails: {
          name,
          type,
          lenderName,
          interestRate: Number(interestRate) || 0,
          monthlyEMI: Number(monthlyEMI) || 0,
        },
      });
      const created = await Liability.findOne({ _id: txnResult.ledgerTransaction?.liabilityId, userId });
      return res.status(201).json({ success: true, liability: created, ledgerTransaction: txnResult.ledgerTransaction });
    }

    const outVal = outstandingPrincipal !== undefined ? Number(outstandingPrincipal) : pAmt;
    if (!Number.isFinite(outVal) || outVal < 0) {
      return res.status(400).json({ error: "Invalid outstanding principal amount" });
    }

    const liability = await Liability.create({
      userId,
      name: name.trim(),
      type,
      lenderName: lenderName.trim(),
      principalAmount: toDecimal128(pAmt),
      outstandingPrincipal: toDecimal128(outVal),
      interestRate: Number(interestRate) || 0,
      monthlyEMI: toDecimal128(Number(monthlyEMI) || 0),
      linkedAccountId: targetAccountId || null,
      startDate: startDate ? new Date(startDate) : new Date(),
      dueDate: dueDate ? new Date(dueDate) : null,
      status: outVal <= 0 ? "PAID_OFF" : "ACTIVE",
      notes,
    });

    res.status(201).json({ success: true, liability });
  } catch (e) {
    res.status(e.status || 400).json({ error: e.message, code: e.code });
  }
});

// POST /api/liabilities/:id/repay - Record loan repayment separating principal & interest
router.post("/:id/repay", async (req, res) => {
  try {
    const userId = req.auth.userId;
    const {
      accountId,
      principalAmount,
      interestAmount = 0,
      amount,
      date,
      notes = "",
      syncWithAccount = true,
      confirmBaseline = false,
      idempotencyKey = "",
    } = req.body;

    const result = await ledgerService.createTransaction(userId, {
      transactionType: "LOAN_REPAYMENT",
      date: date || new Date(),
      amount,
      principalAmount,
      interestAmount,
      accountId: accountId || null,
      syncWithAccount: Boolean(accountId && syncWithAccount),
      confirmBaseline,
      liabilityId: req.params.id,
      notes,
      idempotencyKey: idempotencyKey || req.headers["idempotency-key"] || "",
    });

    const updatedLiability = await Liability.findOne({ _id: req.params.id, userId });
    res.json({
      success: true,
      liability: updatedLiability,
      ledgerTransaction: result.ledgerTransaction,
      expense: result.expense,
    });
  } catch (e) {
    res.status(e.status || 400).json({ error: e.message, code: e.code });
  }
});

// PUT /api/liabilities/:id
router.put("/:id", async (req, res) => {
  try {
    const userId = req.auth.userId;
    const { name, type, lenderName, interestRate, monthlyEMI, notes, status } = req.body;
    const update = {};
    if (name !== undefined) update.name = name.trim();
    if (type !== undefined) update.type = type;
    if (lenderName !== undefined) update.lenderName = lenderName.trim();
    if (interestRate !== undefined) update.interestRate = Number(interestRate) || 0;
    if (monthlyEMI !== undefined) update.monthlyEMI = toDecimal128(Number(monthlyEMI) || 0);
    if (notes !== undefined) update.notes = notes;
    if (status !== undefined) update.status = status;

    const lib = await Liability.findOneAndUpdate(
      { _id: req.params.id, userId, isDeleted: { $ne: true } },
      { $set: update },
      { new: true, runValidators: true }
    );
    if (!lib) return res.status(404).json({ error: "Liability not found" });
    res.json({ success: true, liability: lib });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

// DELETE /api/liabilities/:id (Soft delete)
router.delete("/:id", async (req, res) => {
  try {
    const userId = req.auth.userId;
    const lib = await Liability.findOneAndUpdate(
      { _id: req.params.id, userId, isDeleted: { $ne: true } },
      { $set: { isDeleted: true, deletedAt: new Date() } },
      { new: true }
    );
    if (!lib) return res.status(404).json({ error: "Liability not found" });
    res.json({ success: true, message: "Liability archived successfully", liability: lib });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

module.exports = router;
