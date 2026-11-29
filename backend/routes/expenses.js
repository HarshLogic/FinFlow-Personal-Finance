const router = require("express").Router();
const { Expense, MerchantMapping } = require("../models");
const { parseTransactionSMS } = require("../utils/transactionParser");
const ledgerService = require("../services/financialLedgerService");

// GET /api/expenses
router.get("/", async (req, res) => {
  try {
    const USER = req.auth.userId;
    const { type, category, from, to, accountId, page = 1, limit = 100 } = req.query;

    const filter = { userId: USER, isDeleted: { $ne: true } };
    if (type) filter.type = type;
    if (category) filter.category = category;
    if (accountId) filter.accountId = accountId;
    if (from || to) {
      filter.date = {};
      if (from) filter.date.$gte = new Date(from);
      if (to) filter.date.$lte = new Date(to);
    }
    const expenses = await Expense.find(filter)
      .sort({ date: -1, createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(Number(limit))
      .populate("accountId", "name type currentBalance");
    const total = await Expense.countDocuments(filter);
    res.json({ expenses, total, page: Number(page) });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// POST /api/expenses
router.post("/", async (req, res) => {
  try {
    const USER = req.auth.userId;
    const {
      date,
      category,
      label,
      amount,
      type = "need",
      notes = "",
      accountId = null,
      syncWithAccount,
      confirmBaseline = false,
      obligationId = null,
      splitExpenseId = null,
      source = "MANUAL",
      externalReference,
      merchant,
      paymentMethod,
      idempotencyKey,
      force = false,
    } = req.body;

    const result = await ledgerService.createTransaction(USER, {
      transactionType: "EXPENSE",
      date,
      amount,
      accountId: accountId || null,
      syncWithAccount: syncWithAccount !== undefined ? Boolean(syncWithAccount) : Boolean(accountId),
      confirmBaseline,
      category: category || "Other",
      expenseType: type === "want" ? "want" : "need",
      label: label || merchant || "Expense",
      notes,
      obligationId,
      splitExpenseId,
      source,
      externalReference,
      merchant,
      paymentMethod,
      idempotencyKey: idempotencyKey || req.headers["idempotency-key"] || "",
      force,
    });

    const status = result.idempotentReplay ? 200 : 201;
    res.status(status).json(result.expense || result.ledgerTransaction);
  } catch (e) {
    res.status(e.status || 400).json({ error: e.message, code: e.code, details: e.details });
  }
});

// POST /api/expenses/parse-sms
router.post("/parse-sms", async (req, res) => {
  try {
    const USER = req.auth.userId;
    const { text } = req.body;

    if (!text || typeof text !== "string") {
      return res.status(400).json({ error: "Text is required" });
    }

    const mappings = await MerchantMapping.find({ userId: USER });
    const userMappings = {};
    mappings.forEach((m) => {
      userMappings[m.merchant.toLowerCase()] = m.category;
    });

    const parsed = parseTransactionSMS(text, userMappings);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error });
    }

    let isDuplicate = false;
    let duplicateReason = null;

    if (parsed.data.externalReference) {
      const existing = await Expense.findOne({
        userId: USER,
        externalReference: parsed.data.externalReference,
        isDeleted: { $ne: true },
      });
      if (existing) {
        isDuplicate = true;
        duplicateReason = `A transaction with reference ${parsed.data.externalReference} already exists (${existing.label} - ₹${existing.amount}).`;
      }
    }

    if (!isDuplicate && parsed.data.amount && parsed.data.date) {
      const parsedDate = new Date(parsed.data.date);
      const startOfDay = new Date(parsedDate.getFullYear(), parsedDate.getMonth(), parsedDate.getDate(), 0, 0, 0);
      const endOfDay = new Date(parsedDate.getFullYear(), parsedDate.getMonth(), parsedDate.getDate(), 23, 59, 59);

      const existingSameDay = await Expense.findOne({
        userId: USER,
        amount: parsed.data.amount,
        date: { $gte: startOfDay, $lte: endOfDay },
        merchant: parsed.data.merchant,
        isDeleted: { $ne: true },
      });

      if (existingSameDay) {
        isDuplicate = true;
        duplicateReason = `A similar transaction of ₹${parsed.data.amount} to "${parsed.data.merchant}" already exists on ${parsed.data.date}.`;
      }
    }

    res.json({
      success: true,
      data: {
        ...parsed.data,
        isDuplicate,
        duplicateReason,
      },
    });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// POST /api/expenses/quick-add
router.post("/quick-add", async (req, res) => {
  try {
    const USER = req.auth.userId;
    const {
      amount,
      label,
      merchant,
      category = "Food",
      type = "need",
      date = new Date(),
      paymentMethod = "UPI",
      accountId,
      syncWithAccount,
      confirmBaseline = false,
      source = "SMS_PASTE",
      externalReference,
      notes = "",
      saveMapping = true,
      force = false,
      idempotencyKey = "",
    } = req.body;

    const result = await ledgerService.createTransaction(USER, {
      transactionType: "EXPENSE",
      date,
      amount,
      accountId: accountId || null,
      syncWithAccount: syncWithAccount !== undefined ? Boolean(syncWithAccount) : Boolean(accountId),
      confirmBaseline,
      category,
      expenseType: type === "want" ? "want" : "need",
      label: label || merchant || "Quick Transaction",
      notes,
      source,
      externalReference,
      merchant,
      paymentMethod,
      saveMapping,
      force,
      idempotencyKey: idempotencyKey || req.headers["idempotency-key"] || "",
    });

    res.status(result.idempotentReplay ? 200 : 201).json({
      success: true,
      message: "Transaction recorded successfully",
      transaction: result.expense || result.ledgerTransaction,
      ledgerTransaction: result.ledgerTransaction,
      idempotentReplay: result.idempotentReplay,
    });
  } catch (e) {
    res.status(e.status || 400).json({ error: e.message, code: e.code, details: e.details });
  }
});

// PUT /api/expenses/:id - Edit atomically (reverse original effect + apply new effect)
router.put("/:id", async (req, res) => {
  try {
    const USER = req.auth.userId;
    const result = await ledgerService.editTransaction(USER, req.params.id, req.body);
    res.json(result.expense || result.ledgerTransaction);
  } catch (e) {
    res.status(e.status || 400).json({ error: e.message, code: e.code, details: e.details });
  }
});

// DELETE /api/expenses/:id - Soft delete + exact balance reversal once
router.delete("/:id", async (req, res) => {
  try {
    const USER = req.auth.userId;
    const result = await ledgerService.deleteTransaction(USER, req.params.id);
    res.json({ message: "Deleted", ...result });
  } catch (e) {
    res.status(e.status || 500).json({ error: e.message, code: e.code });
  }
});

// GET /api/expenses/analytics
router.get("/analytics", async (req, res) => {
  try {
    const USER = req.auth.userId;
    const agg = await Expense.aggregate([
      { $match: { userId: USER, isDeleted: { $ne: true } } },
      {
        $group: {
          _id: {
            year: { $year: "$date" },
            month: { $month: "$date" },
            type: "$type",
          },
          total: { $sum: "$amount" },
          count: { $sum: 1 },
        },
      },
      { $sort: { "_id.year": 1, "_id.month": 1 } },
    ]);
    res.json(agg);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// GET /api/expenses/export
router.get("/export", async (req, res) => {
  try {
    const USER = req.auth.userId;
    const expenses = await Expense.find({ userId: USER, isDeleted: { $ne: true } }).sort({ date: -1 });

    const headers = "Date,Title,Amount,Type,Category,Merchant,PaymentMethod,BalanceSynced\n";
    const rows = expenses
      .map((e) => {
        const date = new Date(e.date).toISOString().split("T")[0];
        const title = `"${(e.label || "").replace(/"/g, '""')}"`;
        const amount = e.amount;
        const type = e.type;
        const category = e.category || "Other";
        const merchant = `"${(e.merchant || "").replace(/"/g, '""')}"`;
        const paymentMethod = e.paymentMethod || "OTHER";
        const synced = e.balanceSynced ? "YES" : "NO";
        return `${date},${title},${amount},${type},${category},${merchant},${paymentMethod},${synced}`;
      })
      .join("\n");

    const csvContent = headers + rows;

    res.setHeader("Content-Type", "text/csv");
    res.setHeader("Content-Disposition", "attachment; filename=expenses.csv");
    res.status(200).send(csvContent);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

module.exports = router;
