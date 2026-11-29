const router = require("express").Router();
const { Income } = require("../models");
const ledgerService = require("../services/financialLedgerService");

// GET /api/income
router.get("/", async (req, res) => {
  try {
    const USER = req.auth.userId;
    const { from, to } = req.query;

    const filter = { userId: USER, isDeleted: { $ne: true } };
    if (from || to) {
      filter.date = {};
      if (from) filter.date.$gte = new Date(from);
      if (to) filter.date.$lte = new Date(to);
    }

    const income = await Income.find(filter)
      .sort({ date: -1, createdAt: -1 })
      .populate("accountId", "name type currentBalance");
    res.json(income);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// POST /api/income
router.post("/", async (req, res) => {
  try {
    const USER = req.auth.userId;
    const {
      source,
      label,
      amount,
      date,
      accountId = null,
      syncWithAccount,
      confirmBaseline = false,
      incomeType = "OTHER",
      notes = "",
      idempotencyKey = "",
    } = req.body;

    const result = await ledgerService.createTransaction(USER, {
      transactionType: "INCOME",
      date,
      amount,
      accountId: accountId || null,
      syncWithAccount: syncWithAccount !== undefined ? Boolean(syncWithAccount) : Boolean(accountId),
      confirmBaseline,
      incomeType,
      label: source || label || "Income",
      notes,
      idempotencyKey: idempotencyKey || req.headers["idempotency-key"] || "",
    });

    res.status(result.idempotentReplay ? 200 : 201).json(result.income || result.ledgerTransaction);
  } catch (e) {
    res.status(e.status || 400).json({ error: e.message, code: e.code, details: e.details });
  }
});

// PUT /api/income/:id
router.put("/:id", async (req, res) => {
  try {
    const USER = req.auth.userId;
    const result = await ledgerService.editTransaction(USER, req.params.id, {
      ...req.body,
      label: req.body.source !== undefined ? req.body.source : req.body.label,
    });
    res.json(result.income || result.ledgerTransaction);
  } catch (e) {
    res.status(e.status || 400).json({ error: e.message, code: e.code, details: e.details });
  }
});

// DELETE /api/income/:id
router.delete("/:id", async (req, res) => {
  try {
    const USER = req.auth.userId;
    const result = await ledgerService.deleteTransaction(USER, req.params.id);
    res.json({ message: "Deleted", ...result });
  } catch (e) {
    res.status(e.status || 500).json({ error: e.message, code: e.code });
  }
});

module.exports = router;
