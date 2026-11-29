const router = require("express").Router();
const ledgerService = require("../services/financialLedgerService");
const { AuditTrail } = require("../models");

function handleLedgerError(res, err) {
  const status = err.status || (err.name === "ValidationError" ? 400 : 500);
  return res.status(status).json({
    success: false,
    error: err.message,
    code: err.code || "LEDGER_ERROR",
    ...(err.details ? { details: err.details } : {}),
  });
}

// GET /api/ledger/transactions - Unified chronological financial ledger
router.get("/transactions", async (req, res) => {
  try {
    const userId = req.auth.userId;
    const { accountId, transactionType, from, to, includeDeleted, limit, page } = req.query;
    const result = await ledgerService.getLedgerTransactions(userId, {
      accountId,
      transactionType,
      from,
      to,
      includeDeleted: includeDeleted === "true",
      limit: limit ? Number(limit) : 100,
      page: page ? Number(page) : 1,
    });
    res.json({ success: true, ...result });
  } catch (err) {
    handleLedgerError(res, err);
  }
});

// POST /api/ledger/preview - Preview account balance effect BEFORE submitting
router.post("/preview", async (req, res) => {
  try {
    const userId = req.auth.userId;
    const preview = await ledgerService.previewTransactionEffect(userId, req.body);
    res.json({ success: true, preview });
  } catch (err) {
    handleLedgerError(res, err);
  }
});

// POST /api/ledger/transactions - Create synchronized financial transaction
router.post("/transactions", async (req, res) => {
  try {
    const userId = req.auth.userId;
    const idempotencyKey = req.body.idempotencyKey || req.headers["idempotency-key"] || "";
    const result = await ledgerService.createTransaction(userId, {
      ...req.body,
      idempotencyKey,
    });
    const status = result.idempotentReplay ? 200 : 201;
    res.status(status).json(result);
  } catch (err) {
    handleLedgerError(res, err);
  }
});

// PUT /api/ledger/transactions/:id - Edit transaction atomically (reverse + reapply)
router.put("/transactions/:id", async (req, res) => {
  try {
    const userId = req.auth.userId;
    const result = await ledgerService.editTransaction(userId, req.params.id, req.body);
    res.json(result);
  } catch (err) {
    handleLedgerError(res, err);
  }
});

// DELETE /api/ledger/transactions/:id - Soft-delete transaction and reverse effect once
router.delete("/transactions/:id", async (req, res) => {
  try {
    const userId = req.auth.userId;
    const result = await ledgerService.deleteTransaction(userId, req.params.id);
    res.json(result);
  } catch (err) {
    handleLedgerError(res, err);
  }
});

// GET /api/ledger/net-worth - Real-time synchronized Net Worth Engine
router.get("/net-worth", async (req, res) => {
  try {
    const userId = req.auth.userId;
    const snapshot = await ledgerService.getFullFinancialSnapshot(userId);
    res.json({ success: true, data: snapshot });
  } catch (err) {
    handleLedgerError(res, err);
  }
});

// GET /api/ledger/audit - Immutable financial audit log
router.get("/audit", async (req, res) => {
  try {
    const userId = req.auth.userId;
    const limit = Math.min(100, Number(req.query.limit) || 50);
    const logs = await AuditTrail.find({ userId }).sort({ timestamp: -1 }).limit(limit);
    res.json({ success: true, logs });
  } catch (err) {
    handleLedgerError(res, err);
  }
});

module.exports = router;
