const mongoose = require("mongoose");
const defaultModels = require("../models");
const { runInTransaction: defaultRunInTransaction } = require("./dbTransaction");
const { calculateNetWorth } = require("./netWorthService");

class LedgerError extends Error {
  constructor(message, status = 400, code = "LEDGER_ERROR", details = null) {
    super(message);
    this.name = "LedgerError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

function getHelpers(models) {
  const {
    toPaise,
    fromPaise,
    addMoney,
    subMoney,
    toDecimal128,
    decimalToNumber,
  } = models;
  return { toPaise, fromPaise, addMoney, subMoney, toDecimal128, decimalToNumber };
}

async function createWithSession(Model, doc, session) {
  if (session) {
    const arr = await Model.create([doc], { session });
    return arr[0];
  }
  return Model.create(doc);
}

function normalizePositiveAmount(val, fieldName = "Amount", models = defaultModels) {
  const { toPaise, fromPaise } = getHelpers(models);
  const num = Number(val);
  if (val === "" || val === null || val === undefined || !Number.isFinite(num) || num <= 0) {
    throw new LedgerError(`${fieldName} must be a positive number`, 400, "INVALID_AMOUNT");
  }
  const paise = toPaise(num);
  if (paise <= 0) {
    throw new LedgerError(`${fieldName} must be greater than 0.00`, 400, "INVALID_AMOUNT");
  }
  return fromPaise(paise);
}

function normalizeNonNegativeAmount(val, fieldName = "Amount", models = defaultModels) {
  if (val === "" || val === null || val === undefined) return 0;
  const { toPaise, fromPaise } = getHelpers(models);
  const num = Number(val);
  if (!Number.isFinite(num) || num < 0) {
    throw new LedgerError(`${fieldName} must be a non-negative number`, 400, "INVALID_AMOUNT");
  }
  return fromPaise(toPaise(num));
}

function parseValidDate(val) {
  if (!val) return new Date();
  const d = new Date(val);
  if (isNaN(d.getTime())) {
    throw new LedgerError("Invalid transaction date", 400, "INVALID_DATE");
  }
  return d;
}

/**
 * Marks monthly reports as outdated when underlying transactions change.
 */
async function markReportOutdated(models, userId, date, session) {
  if (!models.MonthlyFinancialReport || !date) return;
  const d = new Date(date);
  if (isNaN(d.getTime())) return;
  const opts = session ? { session } : {};
  await models.MonthlyFinancialReport.updateMany(
    { userId, year: d.getFullYear(), month: d.getMonth() + 1 },
    { $set: { isOutdated: true } },
    opts
  );
}

/**
 * Syncs legacy Liquid document to match sum of active liquid Account documents.
 */
async function syncLegacyLiquid(userId, session = null, models = defaultModels) {
  const { decimalToNumber, toPaise, fromPaise } = getHelpers(models);
  const qOpts = session ? { session } : undefined;
  const accounts = await models.Account.find({ userId, isActive: true }, null, qOpts);
  if (!accounts || accounts.length === 0) return null;

  let liquidPaise = 0;
  for (const acc of accounts) {
    if (acc.isLiquid !== false) {
      liquidPaise += toPaise(decimalToNumber(acc.currentBalance));
    }
  }
  return models.Liquid.findOneAndUpdate(
    { userId },
    { $set: { balance: fromPaise(liquidPaise), lastUpdated: new Date() } },
    { upsert: true, new: true, ...(session ? { session } : {}) }
  );
}

/**
 * Appends an immutable audit trail record.
 */
async function recordAudit(models, { userId, entityType, entityId, action, beforeState = null, afterState = null, effects = null }, session) {
  if (!models.AuditTrail) return null;
  return createWithSession(
    models.AuditTrail,
    {
      userId,
      entityType,
      entityId,
      action,
      beforeState,
      afterState,
      effects,
      actorUserId: userId,
      timestamp: new Date(),
    },
    session
  );
}

/**
 * Atomically applies a signed delta to an Account balance using conditional update
 * to guarantee zero lost updates and prevent insufficient-funds overdraft races.
 */
async function applyAccountDelta(models, userId, accountId, signedDelta, options = {}) {
  const { session = null, requireBaseline = true, confirmBaseline = false, allowNegativeOverride = false } = options;
  const { toPaise, fromPaise, subMoney, toDecimal128, decimalToNumber } = getHelpers(models);

  const deltaPaise = toPaise(signedDelta);
  const delta = fromPaise(deltaPaise);

  const qOpts = session ? { session } : undefined;
  const existing = await models.Account.findOne({ _id: accountId, userId, isActive: true }, null, qOpts);
  if (!existing) {
    throw new LedgerError("Selected bank/cash account was not found or is inactive.", 404, "ACCOUNT_NOT_FOUND");
  }

  // Enforce explicit reconciliation baseline for existing accounts before synchronization
  if (requireBaseline && existing.syncEnabled === false) {
    if (confirmBaseline) {
      const curBal = decimalToNumber(existing.currentBalance);
      const now = new Date();
      await models.Account.findOneAndUpdate(
        { _id: accountId, userId, isActive: true },
        {
          $set: {
            openingBalance: existing.openingBalance ?? toDecimal128(curBal),
            baselineBalance: toDecimal128(curBal),
            baselineDate: now,
            syncEnabled: true,
            lastReconciledAt: now,
          },
        },
        { ...(session ? { session } : {}) }
      );
      if (models.BalanceAdjustment) {
        await createWithSession(
          models.BalanceAdjustment,
          {
            userId,
            accountId: existing._id,
            previousBalance: toDecimal128(curBal),
            newBalance: toDecimal128(curBal),
            adjustmentAmount: toDecimal128(0),
            adjustmentType: "RECONCILIATION_BASELINE",
            reason: "Explicit reconciliation baseline established before ledger sync",
            date: now,
          },
          session
        );
      }
    } else {
      throw new LedgerError(
        `Account "${existing.name}" requires an opening/reconciliation baseline confirmation before automatic balance synchronization.`,
        409,
        "BASELINE_REQUIRED",
        { accountId: existing._id, accountName: existing.name, currentBalance: decimalToNumber(existing.currentBalance) }
      );
    }
  }

  if (deltaPaise === 0) {
    const cur = decimalToNumber(existing.currentBalance);
    return { account: existing, delta: 0, previousBalance: cur, newBalance: cur };
  }

  const filter = {
    _id: accountId,
    userId,
    isActive: true,
  };

  if (delta < 0 && !existing.allowOverdraft && !allowNegativeOverride) {
    filter.currentBalance = { $gte: toDecimal128(Math.abs(delta)) };
  }

  const updated = await models.Account.findOneAndUpdate(
    filter,
    { $inc: { currentBalance: toDecimal128(delta), version: 1 } },
    { new: true, ...(session ? { session } : {}) }
  );

  if (!updated) {
    const latest = await models.Account.findOne({ _id: accountId, userId, isActive: true }, null, qOpts);
    const available = latest ? decimalToNumber(latest.currentBalance) : 0;
    throw new LedgerError(
      `Insufficient funds in "${existing.name}". Available balance: ₹${available.toLocaleString("en-IN")}, Required: ₹${Math.abs(delta).toLocaleString("en-IN")}.`,
      400,
      "INSUFFICIENT_FUNDS",
      { accountId: existing._id, available, required: Math.abs(delta) }
    );
  }

  const newBalance = decimalToNumber(updated.currentBalance);
  const previousBalance = subMoney(newBalance, delta);

  return { account: updated, delta, previousBalance, newBalance };
}

/**
 * Creates a FinancialLedgerService instance with default or injected dependencies.
 */
function createFinancialLedgerService(deps = {}) {
  const models = deps.models || defaultModels;
  const runInTransaction = deps.runInTransaction || defaultRunInTransaction;
  const helpers = getHelpers(models);
  const { toPaise, fromPaise, addMoney, subMoney, toDecimal128, decimalToNumber } = helpers;

  /**
   * Computes deterministic balance preview BEFORE transaction submission.
   */
  async function previewTransactionEffect(userId, payload = {}) {
    const {
      transactionType = "EXPENSE",
      amount = 0,
      principalAmount,
      interestAmount,
      accountId = null,
      toAccountId = null,
      syncWithAccount,
    } = payload;

    const type = String(transactionType).toUpperCase();
    const shouldSync = syncWithAccount !== undefined ? Boolean(syncWithAccount) : Boolean(accountId);

    let effectiveAmount = Number(amount) || 0;
    if (type === "LOAN_REPAYMENT" && (principalAmount !== undefined || interestAmount !== undefined)) {
      const p = Math.max(0, Number(principalAmount) || 0);
      const i = Math.max(0, Number(interestAmount) || 0);
      if (effectiveAmount <= 0 || (principalAmount !== undefined && interestAmount !== undefined)) {
        effectiveAmount = addMoney(p, i);
      }
    }
    effectiveAmount = fromPaise(toPaise(Math.max(0, effectiveAmount)));

    const result = {
      transactionType: type,
      amount: effectiveAmount,
      syncWithAccount: shouldSync,
      primaryAccount: null,
      destinationAccount: null,
      warnings: [],
    };

    if (!accountId && !toAccountId) return result;

    const getDeltaForPrimary = () => {
      if (!shouldSync) return 0;
      switch (type) {
        case "INCOME":
        case "INVESTMENT_SALE":
        case "LOAN_RECEIVED":
        case "DEBT_REPAYMENT_RECEIVED":
          return effectiveAmount;
        case "EXPENSE":
        case "TRANSFER":
        case "INVESTMENT_BUY":
        case "LOAN_REPAYMENT":
          return -effectiveAmount;
        default:
          return 0;
      }
    };

    if (accountId) {
      const acc = await models.Account.findOne({ _id: accountId, userId, isActive: true });
      if (acc) {
        const prev = decimalToNumber(acc.currentBalance);
        const delta = getDeltaForPrimary();
        const next = addMoney(prev, delta);
        result.primaryAccount = {
          accountId: acc._id,
          name: acc.name,
          previousBalance: prev,
          delta,
          expectedNewBalance: next,
          syncEnabled: acc.syncEnabled !== false,
          insufficientFunds: delta < 0 && !acc.allowOverdraft && next < 0,
        };
        if (acc.syncEnabled === false && shouldSync) {
          result.warnings.push(`Account "${acc.name}" requires opening/reconciliation baseline confirmation.`);
        }
        if (result.primaryAccount.insufficientFunds) {
          result.warnings.push(`Insufficient funds in "${acc.name}" (short by ₹${Math.abs(next).toLocaleString("en-IN")}).`);
        }
      }
    }

    if (type === "TRANSFER" && toAccountId) {
      const dest = await models.Account.findOne({ _id: toAccountId, userId, isActive: true });
      if (dest) {
        const prev = decimalToNumber(dest.currentBalance);
        const delta = shouldSync ? effectiveAmount : 0;
        const next = addMoney(prev, delta);
        result.destinationAccount = {
          accountId: dest._id,
          name: dest.name,
          previousBalance: prev,
          delta,
          expectedNewBalance: next,
          syncEnabled: dest.syncEnabled !== false,
        };
        if (dest.syncEnabled === false && shouldSync) {
          result.warnings.push(`Destination account "${dest.name}" requires baseline confirmation.`);
        }
      }
    }

    return result;
  }

  /**
   * Reverses an array of appliedEffects atomically inside a transaction.
   */
  async function reverseAppliedEffects(userId, effects = [], session) {
    const reversalLog = [];
    // Reverse in LIFO order
    for (let i = effects.length - 1; i >= 0; i--) {
      const eff = effects[i];
      const origDelta = decimalToNumber(eff.delta);
      const revDelta = -origDelta;

      if (eff.targetCollection === "Account") {
        const res = await applyAccountDelta(models, userId, eff.targetId, revDelta, {
          session,
          requireBaseline: false,
          allowNegativeOverride: false,
        });
        reversalLog.push({
          targetCollection: "Account",
          targetId: eff.targetId,
          field: "currentBalance",
          delta: toDecimal128(revDelta),
          previousValue: toDecimal128(res.previousBalance),
          newValue: toDecimal128(res.newBalance),
        });
      } else if (eff.targetCollection === "Liability") {
        const updateObj = { $inc: { [eff.field]: toDecimal128(revDelta) } };
        const updatedLib = await models.Liability.findOneAndUpdate(
          { _id: eff.targetId, userId, isDeleted: { $ne: true } },
          updateObj,
          { new: true, ...(session ? { session } : {}) }
        );
        if (updatedLib && eff.field === "outstandingPrincipal") {
          const outNum = decimalToNumber(updatedLib.outstandingPrincipal);
          if (outNum < -0.01) {
            throw new LedgerError("Reversal would create negative loan principal.", 400, "INVALID_REVERSAL");
          }
          if (outNum > 0 && updatedLib.status === "PAID_OFF") {
            updatedLib.status = "ACTIVE";
            await updatedLib.save({ ...(session ? { session } : {}) });
          } else if (outNum <= 0 && decimalToNumber(updatedLib.principalAmount) <= 0) {
            updatedLib.isDeleted = true;
            updatedLib.deletedAt = new Date();
            await updatedLib.save({ ...(session ? { session } : {}) });
          }
        }
        reversalLog.push({
          targetCollection: "Liability",
          targetId: eff.targetId,
          field: eff.field,
          delta: toDecimal128(revDelta),
        });
      } else if (eff.targetCollection === "SplitExpense") {
        const sp = await models.SplitExpense.findOne({ _id: eff.targetId, userId }, null, session ? { session } : undefined);
        if (sp) {
          const curSettled = decimalToNumber(sp.settledAmount);
          const nextSettled = Math.max(0, addMoney(curSettled, revDelta));
          const total = decimalToNumber(sp.amount);
          sp.settledAmount = toDecimal128(nextSettled);
          sp.status = nextSettled >= total - 0.001 ? "SETTLED" : nextSettled > 0 ? "PARTIAL" : "PENDING";
          if (eff.settlementLedgerId) {
            sp.settlements = (sp.settlements || []).filter(
              (s) => String(s.ledgerTransactionId) !== String(eff.settlementLedgerId)
            );
          } else if (sp.settlements && sp.settlements.length > 0 && revDelta < 0) {
            sp.settlements.pop();
          }
          await sp.save({ ...(session ? { session } : {}) });
        }
        reversalLog.push({
          targetCollection: "SplitExpense",
          targetId: eff.targetId,
          field: "settledAmount",
          delta: toDecimal128(revDelta),
        });
      } else if (eff.targetCollection === "Stock") {
        if (eff.field === "CREATED") {
          await models.Stock.findOneAndUpdate(
            { _id: eff.targetId, userId },
            { $set: { isDeleted: true, deletedAt: new Date() } },
            { ...(session ? { session } : {}) }
          );
        } else {
          await models.Stock.findOneAndUpdate(
            { _id: eff.targetId, userId },
            { $inc: { [eff.field]: revDelta }, $set: { isDeleted: false, deletedAt: null } },
            { ...(session ? { session } : {}) }
          );
        }
        reversalLog.push({
          targetCollection: "Stock",
          targetId: eff.targetId,
          field: eff.field,
          delta: toDecimal128(revDelta),
        });
      } else if (eff.targetCollection === "MutualFund") {
        if (eff.field === "CREATED") {
          await models.MutualFund.findOneAndUpdate(
            { _id: eff.targetId, userId },
            { $set: { isDeleted: true, deletedAt: new Date() } },
            { ...(session ? { session } : {}) }
          );
        } else {
          await models.MutualFund.findOneAndUpdate(
            { _id: eff.targetId, userId },
            { $inc: { [eff.field]: revDelta }, $set: { isDeleted: false, deletedAt: null } },
            { ...(session ? { session } : {}) }
          );
        }
        reversalLog.push({
          targetCollection: "MutualFund",
          targetId: eff.targetId,
          field: eff.field,
          delta: toDecimal128(revDelta),
        });
      } else if (eff.targetCollection === "FixedDeposit") {
        if (eff.field === "CREATED") {
          await models.FixedDeposit.findOneAndUpdate(
            { _id: eff.targetId, userId },
            { $set: { isDeleted: true, deletedAt: new Date() } },
            { ...(session ? { session } : {}) }
          );
        } else if (eff.field === "REDEEMED") {
          await models.FixedDeposit.findOneAndUpdate(
            { _id: eff.targetId, userId },
            { $set: { isRedeemed: false, redeemedAmount: 0, redeemedAt: null } },
            { ...(session ? { session } : {}) }
          );
        }
        reversalLog.push({
          targetCollection: "FixedDeposit",
          targetId: eff.targetId,
          field: eff.field,
          delta: toDecimal128(revDelta),
        });
      } else if (eff.targetCollection === "OtherAsset") {
        if (eff.field === "CREATED") {
          await models.OtherAsset.findOneAndUpdate(
            { _id: eff.targetId, userId },
            { $set: { isDeleted: true, deletedAt: new Date() } },
            { ...(session ? { session } : {}) }
          );
        } else {
          const asset = await models.OtherAsset.findOne({ _id: eff.targetId, userId }, null, session ? { session } : undefined);
          if (asset) {
            const nextVal = addMoney(decimalToNumber(asset[eff.field]), revDelta);
            asset[eff.field] = toDecimal128(Math.max(0, nextVal));
            asset.isDeleted = false;
            asset.deletedAt = null;
            await asset.save({ ...(session ? { session } : {}) });
          }
        }
        reversalLog.push({
          targetCollection: "OtherAsset",
          targetId: eff.targetId,
          field: eff.field,
          delta: toDecimal128(revDelta),
        });
      }
    }
    return reversalLog;
  }

  /**
   * Core Unified Transaction Creation Engine inside an ACID Transaction.
   */
  async function createTransaction(userId, payload = {}) {
    if (!userId) throw new LedgerError("Unauthorized user context", 401, "UNAUTHORIZED");

    const {
      transactionType = "EXPENSE",
      date,
      amount,
      accountId = null,
      toAccountId = null,
      syncWithAccount,
      confirmBaseline = false,
      category = "Other",
      expenseType = "need",
      incomeType = "OTHER",
      label,
      notes = "",
      source = "MANUAL",
      idempotencyKey = "",
      externalReference = "",
      merchant = "",
      paymentMethod = "OTHER",
      obligationId = null,
      splitExpenseId = null,
      liabilityId = null,
      holdingType = null,
      holdingId = null,
      holdingDetails = {},
      loanDetails = {},
      principalAmount,
      interestAmount,
      force = false,
      saveMapping = false,
    } = payload;

    const type = String(transactionType).toUpperCase();
    const validTypes = [
      "INCOME",
      "EXPENSE",
      "TRANSFER",
      "INVESTMENT_BUY",
      "INVESTMENT_SALE",
      "LOAN_RECEIVED",
      "LOAN_REPAYMENT",
      "DEBT_REPAYMENT_RECEIVED",
    ];
    if (!validTypes.includes(type)) {
      throw new LedgerError(`Unsupported transactionType: ${type}`, 400, "INVALID_TYPE");
    }

    const txnDate = parseValidDate(date);
    const cleanIdempKey = typeof idempotencyKey === "string" ? idempotencyKey.trim() : "";

    // 1. Idempotency check BEFORE starting mutations
    if (cleanIdempKey) {
      const existingByKey = await models.LedgerTransaction.findOne({
        userId,
        idempotencyKey: cleanIdempKey,
      });
      if (existingByKey) {
        return {
          success: true,
          idempotentReplay: true,
          duplicate: true,
          ledgerTransaction: existingByKey,
        };
      }
    }

    // 2. Duplicate externalReference guard
    if (!force && externalReference && typeof externalReference === "string" && externalReference.trim()) {
      const existingRef = await models.Expense.findOne({
        userId,
        externalReference: externalReference.trim(),
        isDeleted: { $ne: true },
      });
      if (existingRef) {
        throw new LedgerError("Duplicate transaction detected for external reference", 409, "DUPLICATE_REFERENCE", {
          duplicate: existingRef,
        });
      }
    }

    // 3. Validate Amounts & Default Sync Flags
    let txnAmount = 0;
    let loanPrincipal = 0;
    let loanInterest = 0;

    if (type === "LOAN_REPAYMENT") {
      loanPrincipal = normalizeNonNegativeAmount(principalAmount, "Principal amount", models);
      loanInterest = normalizeNonNegativeAmount(interestAmount, "Interest amount", models);
      if (loanPrincipal === 0 && loanInterest === 0) {
        txnAmount = normalizePositiveAmount(amount, "Total repayment amount", models);
        loanPrincipal = txnAmount;
      } else {
        txnAmount = addMoney(loanPrincipal, loanInterest);
        if (txnAmount <= 0) {
          throw new LedgerError("Total loan repayment must be greater than zero", 400, "INVALID_AMOUNT");
        }
      }
    } else {
      txnAmount = normalizePositiveAmount(amount, "Transaction amount", models);
    }

    // Default: enabled by default when accountId provided for new INCOME/EXPENSE or structural transfers
    const shouldSync =
      syncWithAccount !== undefined
        ? Boolean(syncWithAccount)
        : Boolean(accountId || (type === "TRANSFER" && toAccountId));

    if (type === "TRANSFER") {
      if (!accountId || !toAccountId) {
        throw new LedgerError("Both source account and destination account are required for a transfer.", 400, "MISSING_ACCOUNTS");
      }
      if (String(accountId) === String(toAccountId)) {
        throw new LedgerError("Source and destination accounts must be different for a transfer.", 400, "SAME_ACCOUNT_TRANSFER");
      }
    }

    const txnResult = await runInTransaction(async (session) => {
      // Double-check idempotency inside transaction
      if (cleanIdempKey) {
        const insideDup = await models.LedgerTransaction.findOne(
          { userId, idempotencyKey: cleanIdempKey },
          null,
          session ? { session } : undefined
        );
        if (insideDup) {
          return {
            success: true,
            idempotentReplay: true,
            duplicate: true,
            ledgerTransaction: insideDup,
          };
        }
      }

      const appliedEffects = [];
      let accountBefore = null;
      let accountAfter = null;
      let toAccountBefore = null;
      let toAccountAfter = null;
      let balanceSynced = false;

      let createdExpense = null;
      let createdIncome = null;
      let resolvedHoldingId = holdingId || null;
      let resolvedHoldingType = holdingType || null;
      let resolvedLiabilityId = liabilityId || null;
      let resolvedSplitId = splitExpenseId || null;

      // Helper to apply account change cleanly
      const mutateAccount = async (targetAccountId, signedDelta) => {
        if (!targetAccountId || !shouldSync) return null;
        const mut = await applyAccountDelta(models, userId, targetAccountId, signedDelta, {
          session,
          requireBaseline: true,
          confirmBaseline,
        });
        appliedEffects.push({
          targetCollection: "Account",
          targetId: mut.account._id,
          field: "currentBalance",
          delta: toDecimal128(mut.delta),
          previousValue: toDecimal128(mut.previousBalance),
          newValue: toDecimal128(mut.newBalance),
        });
        balanceSynced = true;
        return mut;
      };

      const ledgerId = new mongoose.Types.ObjectId();

      // ── Handle Specific Transaction Types ─────────────────────────────────────
      if (type === "EXPENSE") {
        if (accountId && shouldSync) {
          const mut = await mutateAccount(accountId, -txnAmount);
          accountBefore = toDecimal128(mut.previousBalance);
          accountAfter = toDecimal128(mut.newBalance);
        }

        createdExpense = await createWithSession(
          models.Expense,
          {
            userId,
            date: txnDate,
            category: category || "Other",
            label: (label || merchant || "Expense").trim(),
            amount: txnAmount,
            type: expenseType === "want" ? "want" : "need",
            notes: notes || "",
            accountId: accountId || null,
            obligationId: obligationId || null,
            splitExpenseId: splitExpenseId || null,
            ledgerTransactionId: ledgerId,
            source: source || "MANUAL",
            externalReference: externalReference ? String(externalReference).trim() : "",
            merchant: merchant ? String(merchant).trim() : "",
            paymentMethod: paymentMethod || "OTHER",
            syncWithAccount: shouldSync,
            balanceSynced,
            syncedAmount: toDecimal128(balanceSynced ? -txnAmount : 0),
            idempotencyKey: cleanIdempKey || undefined,
            isDeleted: false,
          },
          session
        );
      } else if (type === "INCOME") {
        if (accountId && shouldSync) {
          const mut = await mutateAccount(accountId, txnAmount);
          accountBefore = toDecimal128(mut.previousBalance);
          accountAfter = toDecimal128(mut.newBalance);
        }

        createdIncome = await createWithSession(
          models.Income,
          {
            userId,
            date: txnDate,
            source: (label || "Income").trim(),
            amount: txnAmount,
            incomeType: incomeType || "OTHER",
            accountId: accountId || null,
            ledgerTransactionId: ledgerId,
            notes: notes || "",
            syncWithAccount: shouldSync,
            balanceSynced,
            syncedAmount: toDecimal128(balanceSynced ? txnAmount : 0),
            idempotencyKey: cleanIdempKey || undefined,
            isDeleted: false,
          },
          session
        );
      } else if (type === "TRANSFER") {
        if (!shouldSync) {
          throw new LedgerError("Internal transfers must synchronize source and destination account balances.", 400, "TRANSFER_REQUIRES_SYNC");
        }
        const fromMut = await mutateAccount(accountId, -txnAmount);
        const toMut = await mutateAccount(toAccountId, txnAmount);
        accountBefore = toDecimal128(fromMut.previousBalance);
        accountAfter = toDecimal128(fromMut.newBalance);
        toAccountBefore = toDecimal128(toMut.previousBalance);
        toAccountAfter = toDecimal128(toMut.newBalance);
      } else if (type === "INVESTMENT_BUY") {
        if (accountId && shouldSync) {
          const mut = await mutateAccount(accountId, -txnAmount);
          accountBefore = toDecimal128(mut.previousBalance);
          accountAfter = toDecimal128(mut.newBalance);
        }

        const hType = (holdingType || holdingDetails.holdingType || "STOCK").toUpperCase();
        resolvedHoldingType = hType;

        if (hType === "STOCK") {
          const qty = normalizePositiveAmount(holdingDetails.qty || 1, "Stock quantity", models);
          const avgPrice = holdingDetails.avgPrice ? Number(holdingDetails.avgPrice) : fromPaise(Math.round((txnAmount / qty) * 100));
          if (holdingId) {
            const stock = await models.Stock.findOne({ _id: holdingId, userId, isDeleted: { $ne: true } }, null, session ? { session } : undefined);
            if (!stock) throw new LedgerError("Stock holding not found", 404, "HOLDING_NOT_FOUND");
            const oldTotalCost = stock.qty * stock.avgPrice;
            const newQty = stock.qty + qty;
            const newAvg = fromPaise(toPaise((oldTotalCost + txnAmount) / newQty));
            await models.Stock.findOneAndUpdate(
              { _id: stock._id, userId },
              { $inc: { qty }, $set: { avgPrice: newAvg, cmp: stock.cmp || newAvg } },
              { ...(session ? { session } : {}) }
            );
            resolvedHoldingId = stock._id;
            appliedEffects.push({ targetCollection: "Stock", targetId: stock._id, field: "qty", delta: toDecimal128(qty) });
          } else {
            const ticker = String(holdingDetails.ticker || label || "ASSET").toUpperCase().trim();
            const stock = await createWithSession(
              models.Stock,
              {
                userId,
                ticker,
                companyName: holdingDetails.companyName || "",
                qty,
                avgPrice,
                cmp: Number(holdingDetails.cmp || avgPrice),
                sector: holdingDetails.sector || "Others",
                exchange: holdingDetails.exchange || "NSE",
                buyDate: txnDate,
                linkedAccountId: accountId || null,
              },
              session
            );
            resolvedHoldingId = stock._id;
            appliedEffects.push({ targetCollection: "Stock", targetId: stock._id, field: "CREATED", delta: toDecimal128(qty) });
          }
        } else if (hType === "MUTUAL_FUND") {
          const units = normalizePositiveAmount(holdingDetails.units || 100, "Units", models);
          const navAtBuy = holdingDetails.navAtBuy ? Number(holdingDetails.navAtBuy) : txnAmount / units;
          if (holdingId) {
            const mf = await models.MutualFund.findOne({ _id: holdingId, userId, isDeleted: { $ne: true } }, null, session ? { session } : undefined);
            if (!mf) throw new LedgerError("Mutual Fund holding not found", 404, "HOLDING_NOT_FOUND");
            await models.MutualFund.findOneAndUpdate(
              { _id: mf._id, userId },
              { $inc: { units, invested: txnAmount } },
              { ...(session ? { session } : {}) }
            );
            resolvedHoldingId = mf._id;
            appliedEffects.push({ targetCollection: "MutualFund", targetId: mf._id, field: "units", delta: toDecimal128(units) });
            appliedEffects.push({ targetCollection: "MutualFund", targetId: mf._id, field: "invested", delta: toDecimal128(txnAmount) });
          } else {
            const mf = await createWithSession(
              models.MutualFund,
              {
                userId,
                name: (holdingDetails.name || label || "Mutual Fund").trim(),
                amcName: holdingDetails.amcName || "",
                type: holdingDetails.mfType || "Equity",
                invested: txnAmount,
                units,
                navAtBuy,
                currentNav: Number(holdingDetails.currentNav || navAtBuy),
                startDate: txnDate,
                sipAmount: Number(holdingDetails.sipAmount || 0),
                linkedAccountId: accountId || null,
              },
              session
            );
            resolvedHoldingId = mf._id;
            appliedEffects.push({ targetCollection: "MutualFund", targetId: mf._id, field: "CREATED", delta: toDecimal128(txnAmount) });
          }
        } else if (hType === "FIXED_DEPOSIT") {
          const fd = await createWithSession(
            models.FixedDeposit,
            {
              userId,
              bank: (holdingDetails.bank || label || "Bank FD").trim(),
              principal: txnAmount,
              rate: Number(holdingDetails.rate || 7),
              tenure: Number(holdingDetails.tenure || 12),
              startDate: txnDate,
              linkedAccountId: accountId || null,
              notes: notes || "",
            },
            session
          );
          resolvedHoldingId = fd._id;
          appliedEffects.push({ targetCollection: "FixedDeposit", targetId: fd._id, field: "CREATED", delta: toDecimal128(txnAmount) });
        } else if (hType === "OTHER_ASSET") {
          if (holdingId) {
            const asset = await models.OtherAsset.findOne({ _id: holdingId, userId, isDeleted: { $ne: true } }, null, session ? { session } : undefined);
            if (!asset) throw new LedgerError("Asset not found", 404, "HOLDING_NOT_FOUND");
            await models.OtherAsset.findOneAndUpdate(
              { _id: asset._id, userId },
              {
                $inc: { investedValue: toDecimal128(txnAmount), currentValue: toDecimal128(txnAmount) },
                $set: { valuationDate: txnDate },
              },
              { ...(session ? { session } : {}) }
            );
            resolvedHoldingId = asset._id;
            appliedEffects.push({ targetCollection: "OtherAsset", targetId: asset._id, field: "investedValue", delta: toDecimal128(txnAmount) });
            appliedEffects.push({ targetCollection: "OtherAsset", targetId: asset._id, field: "currentValue", delta: toDecimal128(txnAmount) });
          } else {
            const asset = await createWithSession(
              models.OtherAsset,
              {
                userId,
                name: (holdingDetails.name || label || "Asset").trim(),
                category: holdingDetails.assetCategory || "GOLD",
                investedValue: toDecimal128(txnAmount),
                currentValue: toDecimal128(holdingDetails.currentValue || txnAmount),
                linkedAccountId: accountId || null,
                valuationDate: txnDate,
                notes: notes || "",
              },
              session
            );
            resolvedHoldingId = asset._id;
            appliedEffects.push({ targetCollection: "OtherAsset", targetId: asset._id, field: "CREATED", delta: toDecimal128(txnAmount) });
          }
        }
      } else if (type === "INVESTMENT_SALE") {
        const hType = (holdingType || holdingDetails.holdingType || "STOCK").toUpperCase();
        resolvedHoldingType = hType;

        if (!holdingId) {
          throw new LedgerError("Holding ID is required when selling an investment.", 400, "MISSING_HOLDING");
        }

        if (hType === "STOCK") {
          const stock = await models.Stock.findOne({ _id: holdingId, userId, isDeleted: { $ne: true } }, null, session ? { session } : undefined);
          if (!stock) throw new LedgerError("Stock holding not found", 404, "HOLDING_NOT_FOUND");
          const sellQty = holdingDetails.qty !== undefined ? Number(holdingDetails.qty) : stock.qty;
          if (!Number.isFinite(sellQty) || sellQty <= 0 || sellQty > stock.qty + 1e-6) {
            throw new LedgerError(`Sell quantity (${sellQty}) exceeds owned quantity (${stock.qty}).`, 400, "INVALID_SELL_QTY");
          }
          const remainingQty = Math.max(0, stock.qty - sellQty);
          const updatedStock = await models.Stock.findOneAndUpdate(
            { _id: stock._id, userId, isDeleted: { $ne: true }, qty: { $gte: sellQty - 1e-6 } },
            {
              $inc: { qty: -sellQty },
              ...(remainingQty <= 1e-6 ? { $set: { isDeleted: true, deletedAt: new Date() } } : {}),
            },
            { new: true, ...(session ? { session } : {}) }
          );
          if (!updatedStock) {
            throw new LedgerError("Insufficient stock quantity for sale.", 400, "INSUFFICIENT_HOLDING");
          }
          appliedEffects.push({ targetCollection: "Stock", targetId: stock._id, field: "qty", delta: toDecimal128(-sellQty) });
        } else if (hType === "MUTUAL_FUND") {
          const mf = await models.MutualFund.findOne({ _id: holdingId, userId, isDeleted: { $ne: true } }, null, session ? { session } : undefined);
          if (!mf) throw new LedgerError("Mutual fund holding not found", 404, "HOLDING_NOT_FOUND");
          const totalUnits = Number(mf.units || 0);
          let sellUnits = holdingDetails.units !== undefined ? Number(holdingDetails.units) : totalUnits;
          if (holdingDetails.units === undefined && totalUnits > 0 && mf.currentValue > 0 && txnAmount < mf.currentValue) {
            sellUnits = (txnAmount / mf.currentValue) * totalUnits;
          }
          if (!Number.isFinite(sellUnits) || sellUnits <= 0 || sellUnits > totalUnits + 1e-6) {
            throw new LedgerError(`Units to redeem (${sellUnits}) exceed held units (${totalUnits}).`, 400, "INVALID_SELL_UNITS");
          }
          const costProportion = totalUnits > 0 ? Math.min(1, sellUnits / totalUnits) : 1;
          const costReduction = fromPaise(toPaise(mf.invested * costProportion));
          const remainingUnits = Math.max(0, totalUnits - sellUnits);
          await models.MutualFund.findOneAndUpdate(
            { _id: mf._id, userId },
            {
              $inc: { units: -sellUnits, invested: -costReduction },
              ...(remainingUnits <= 1e-6 ? { $set: { isDeleted: true, deletedAt: new Date() } } : {}),
            },
            { ...(session ? { session } : {}) }
          );
          appliedEffects.push({ targetCollection: "MutualFund", targetId: mf._id, field: "units", delta: toDecimal128(-sellUnits) });
          appliedEffects.push({ targetCollection: "MutualFund", targetId: mf._id, field: "invested", delta: toDecimal128(-costReduction) });
        } else if (hType === "FIXED_DEPOSIT") {
          const fd = await models.FixedDeposit.findOne({ _id: holdingId, userId, isDeleted: { $ne: true }, isRedeemed: { $ne: true } }, null, session ? { session } : undefined);
          if (!fd) throw new LedgerError("Active Fixed Deposit not found", 404, "HOLDING_NOT_FOUND");
          await models.FixedDeposit.findOneAndUpdate(
            { _id: fd._id, userId, isRedeemed: { $ne: true } },
            { $set: { isRedeemed: true, redeemedAmount: txnAmount, redeemedAt: txnDate } },
            { ...(session ? { session } : {}) }
          );
          appliedEffects.push({ targetCollection: "FixedDeposit", targetId: fd._id, field: "REDEEMED", delta: toDecimal128(-txnAmount) });
        } else if (hType === "OTHER_ASSET") {
          const asset = await models.OtherAsset.findOne({ _id: holdingId, userId, isDeleted: { $ne: true } }, null, session ? { session } : undefined);
          if (!asset) throw new LedgerError("Asset not found", 404, "HOLDING_NOT_FOUND");
          const curVal = decimalToNumber(asset.currentValue);
          const reduceVal = Math.min(curVal, Number(holdingDetails.reduceValue || txnAmount));
          if (reduceVal <= 0) throw new LedgerError("Invalid reduction value", 400, "INVALID_AMOUNT");
          const nextVal = subMoney(curVal, reduceVal);
          await models.OtherAsset.findOneAndUpdate(
            { _id: asset._id, userId },
            {
              $set: {
                currentValue: toDecimal128(Math.max(0, nextVal)),
                ...(nextVal <= 0.01 ? { isDeleted: true, deletedAt: new Date() } : {}),
              },
            },
            { ...(session ? { session } : {}) }
          );
          appliedEffects.push({ targetCollection: "OtherAsset", targetId: asset._id, field: "currentValue", delta: toDecimal128(-reduceVal) });
        }

        if (accountId && shouldSync) {
          const mut = await mutateAccount(accountId, txnAmount);
          accountBefore = toDecimal128(mut.previousBalance);
          accountAfter = toDecimal128(mut.newBalance);
        }
      } else if (type === "LOAN_RECEIVED") {
        if (liabilityId) {
          const updatedLib = await models.Liability.findOneAndUpdate(
            { _id: liabilityId, userId, isDeleted: { $ne: true } },
            {
              $inc: {
                principalAmount: toDecimal128(txnAmount),
                outstandingPrincipal: toDecimal128(txnAmount),
              },
              $set: { status: "ACTIVE" },
            },
            { new: true, ...(session ? { session } : {}) }
          );
          if (!updatedLib) throw new LedgerError("Liability not found", 404, "LIABILITY_NOT_FOUND");
          resolvedLiabilityId = updatedLib._id;
          appliedEffects.push({
            targetCollection: "Liability",
            targetId: updatedLib._id,
            field: "outstandingPrincipal",
            delta: toDecimal128(txnAmount),
          });
        } else {
          const newLib = await createWithSession(
            models.Liability,
            {
              userId,
              name: (loanDetails.name || label || "Loan Proceeds").trim(),
              type: loanDetails.type || "PERSONAL_LOAN",
              lenderName: loanDetails.lenderName || "",
              principalAmount: toDecimal128(txnAmount),
              outstandingPrincipal: toDecimal128(txnAmount),
              interestRate: Number(loanDetails.interestRate || 0),
              monthlyEMI: toDecimal128(loanDetails.monthlyEMI || 0),
              linkedAccountId: accountId || null,
              startDate: txnDate,
              status: "ACTIVE",
              notes: notes || "",
            },
            session
          );
          resolvedLiabilityId = newLib._id;
          appliedEffects.push({
            targetCollection: "Liability",
            targetId: newLib._id,
            field: "outstandingPrincipal",
            delta: toDecimal128(txnAmount),
          });
        }

        if (accountId && shouldSync) {
          const mut = await mutateAccount(accountId, txnAmount);
          accountBefore = toDecimal128(mut.previousBalance);
          accountAfter = toDecimal128(mut.newBalance);
        }
      } else if (type === "LOAN_REPAYMENT") {
        if (!liabilityId) {
          throw new LedgerError("Liability ID is required for loan repayment.", 400, "MISSING_LIABILITY");
        }
        const lib = await models.Liability.findOne(
          { _id: liabilityId, userId, isDeleted: { $ne: true } },
          null,
          session ? { session } : undefined
        );
        if (!lib) throw new LedgerError("Loan/Liability not found", 404, "LIABILITY_NOT_FOUND");

        const currentOut = decimalToNumber(lib.outstandingPrincipal);
        if (loanPrincipal > currentOut + 0.01) {
          throw new LedgerError(
            `Principal repayment (₹${loanPrincipal}) exceeds remaining outstanding loan principal (₹${currentOut}).`,
            400,
            "REPAYMENT_EXCEEDS_PRINCIPAL"
          );
        }

        const effectivePrincipal = Math.min(currentOut, loanPrincipal);
        const totalOutflow = addMoney(effectivePrincipal, loanInterest);

        if (accountId && shouldSync) {
          const mut = await mutateAccount(accountId, -totalOutflow);
          accountBefore = toDecimal128(mut.previousBalance);
          accountAfter = toDecimal128(mut.newBalance);
        }

        const nextOut = Math.max(0, subMoney(currentOut, effectivePrincipal));
        const nextStatus = nextOut <= 0.01 ? "PAID_OFF" : "ACTIVE";
        await models.Liability.findOneAndUpdate(
          {
            _id: lib._id,
            userId,
            outstandingPrincipal: { $gte: toDecimal128(Math.max(0, effectivePrincipal - 0.01)) },
          },
          {
            $inc: {
              outstandingPrincipal: toDecimal128(-effectivePrincipal),
              totalInterestPaid: toDecimal128(loanInterest),
            },
            $set: { status: nextStatus },
          },
          { new: true, ...(session ? { session } : {}) }
        );

        if (effectivePrincipal > 0) {
          appliedEffects.push({
            targetCollection: "Liability",
            targetId: lib._id,
            field: "outstandingPrincipal",
            delta: toDecimal128(-effectivePrincipal),
          });
        }
        if (loanInterest > 0) {
          appliedEffects.push({
            targetCollection: "Liability",
            targetId: lib._id,
            field: "totalInterestPaid",
            delta: toDecimal128(loanInterest),
          });
          // Track borrowing interest cost as Expense WITHOUT double-debiting bank balance
          createdExpense = await createWithSession(
            models.Expense,
            {
              userId,
              date: txnDate,
              category: "Other",
              label: label ? `${label} (Interest)` : `${lib.name} Interest`,
              amount: loanInterest,
              type: "need",
              notes: notes || `Loan interest portion (Principal repaid: ₹${effectivePrincipal})`,
              accountId: accountId || null,
              ledgerTransactionId: ledgerId,
              source: "LOAN_INTEREST",
              syncWithAccount: false,
              balanceSynced: false,
              syncedAmount: toDecimal128(0),
              isDeleted: false,
            },
            session
          );
        }
        txnAmount = totalOutflow;
      } else if (type === "DEBT_REPAYMENT_RECEIVED") {
        if (!splitExpenseId) {
          throw new LedgerError("Split / receivable ID is required for debt repayment.", 400, "MISSING_SPLIT");
        }
        const sp = await models.SplitExpense.findOne(
          { _id: splitExpenseId, userId, isDeleted: { $ne: true } },
          null,
          session ? { session } : undefined
        );
        if (!sp) throw new LedgerError("Peer debt record not found", 404, "SPLIT_NOT_FOUND");

        const totalDebt = decimalToNumber(sp.amount);
        const alreadySettled = decimalToNumber(sp.settledAmount);
        const remainingToSettle = Math.max(0, subMoney(totalDebt, alreadySettled));

        if (remainingToSettle <= 0) {
          throw new LedgerError("This debt is already fully settled", 400, "ALREADY_SETTLED");
        }
        if (txnAmount > remainingToSettle + 0.01) {
          throw new LedgerError(
            `Settlement amount (₹${txnAmount}) exceeds remaining owed (₹${remainingToSettle})`,
            400,
            "OVER_SETTLEMENT"
          );
        }

        const effectiveSettle = Math.min(remainingToSettle, txnAmount);
        const newSettledAmount = addMoney(alreadySettled, effectiveSettle);
        const newStatus = newSettledAmount >= totalDebt - 0.001 ? "SETTLED" : "PARTIAL";

        // Conditional atomic update preventing concurrent over-settlement
        const maxAllowedCurrentSettled = subMoney(totalDebt + 0.01, effectiveSettle);
        const updatedSplit = await models.SplitExpense.findOneAndUpdate(
          {
            _id: sp._id,
            userId,
            isDeleted: { $ne: true },
            settledAmount: { $lte: toDecimal128(maxAllowedCurrentSettled) },
          },
          {
            $inc: { settledAmount: toDecimal128(effectiveSettle) },
            $set: { status: newStatus },
            $push: {
              settlements: {
                amount: toDecimal128(effectiveSettle),
                settledAt: txnDate,
                accountId: accountId || null,
                ledgerTransactionId: ledgerId,
                notes: (notes || "Repayment received").trim(),
              },
            },
          },
          { new: true, ...(session ? { session } : {}) }
        );

        if (!updatedSplit) {
          throw new LedgerError("Concurrent debt settlement detected or remaining amount exceeded.", 409, "CONCURRENT_SETTLEMENT");
        }

        appliedEffects.push({
          targetCollection: "SplitExpense",
          targetId: sp._id,
          field: "settledAmount",
          delta: toDecimal128(effectiveSettle),
          settlementLedgerId: ledgerId,
        });

        if (accountId && shouldSync) {
          const mut = await mutateAccount(accountId, effectiveSettle);
          accountBefore = toDecimal128(mut.previousBalance);
          accountAfter = toDecimal128(mut.newBalance);
        }
        txnAmount = effectiveSettle;
      }

      // ── Persist Unified LedgerTransaction Entry ───────────────────────────────
      const defaultLabel = {
        INCOME: "Income",
        EXPENSE: merchant || "Expense",
        TRANSFER: "Account Transfer",
        INVESTMENT_BUY: "Investment Purchase",
        INVESTMENT_SALE: "Investment Sale",
        LOAN_RECEIVED: "Loan Received",
        LOAN_REPAYMENT: "Loan Repayment",
        DEBT_REPAYMENT_RECEIVED: "Peer Debt Repayment",
      }[type];

      const ledgerTxn = await createWithSession(
        models.LedgerTransaction,
        {
          _id: ledgerId,
          userId,
          transactionType: type,
          date: txnDate,
          amount: toDecimal128(txnAmount),
          principalAmount: toDecimal128(loanPrincipal),
          interestAmount: toDecimal128(loanInterest),
          accountId: accountId || null,
          toAccountId: toAccountId || null,
          syncWithAccount: shouldSync,
          balanceSynced,
          accountBalanceBefore: accountBefore,
          accountBalanceAfter: accountAfter,
          toAccountBalanceBefore: toAccountBefore,
          toAccountBalanceAfter: toAccountAfter,
          category: category || (type === "INCOME" ? "Savings" : "Other"),
          expenseType: type === "EXPENSE" ? (expenseType === "want" ? "want" : "need") : null,
          label: (label || defaultLabel).trim(),
          notes: notes || "",
          source: source || "MANUAL",
          idempotencyKey: cleanIdempKey || undefined,
          externalReference: externalReference ? String(externalReference).trim() : "",
          expenseId: createdExpense ? createdExpense._id : null,
          incomeId: createdIncome ? createdIncome._id : null,
          obligationId: obligationId || null,
          splitExpenseId: resolvedSplitId,
          liabilityId: resolvedLiabilityId,
          holdingType: resolvedHoldingType,
          holdingId: resolvedHoldingId,
          appliedEffects,
          isDeleted: false,
          version: 1,
        },
        session
      );

      // Save learned merchant category mapping if requested
      if (saveMapping && merchant && merchant.trim().length > 1 && models.MerchantMapping) {
        await models.MerchantMapping.findOneAndUpdate(
          { userId, merchant: merchant.trim().toLowerCase() },
          { category },
          { upsert: true, new: true, ...(session ? { session } : {}) }
        );
      }

      // Sync legacy Liquid balance inside same transaction
      if (balanceSynced) {
        await syncLegacyLiquid(userId, session, models);
      }

      await recordAudit(
        models,
        {
          userId,
          entityType: "LEDGER_TRANSACTION",
          entityId: ledgerTxn._id,
          action: "CREATE",
          afterState: {
            transactionType: type,
            amount: txnAmount,
            accountId,
            toAccountId,
            balanceSynced,
          },
          effects: appliedEffects,
        },
        session
      );

      await markReportOutdated(models, userId, txnDate, session);

      return {
        success: true,
        idempotentReplay: false,
        duplicate: false,
        ledgerTransaction: ledgerTxn,
        expense: createdExpense,
        income: createdIncome,
      };
    });

    return txnResult;
  }

  /**
   * Edits a transaction atomically: reverses original financial effects, then applies updated effects.
   */
  async function editTransaction(userId, idOrLinkedId, updates = {}) {
    if (!userId) throw new LedgerError("Unauthorized", 401, "UNAUTHORIZED");

    return runInTransaction(async (session) => {
      const qOpts = session ? { session } : undefined;
      let ledgerTxn = await models.LedgerTransaction.findOne(
        {
          userId,
          $or: [
            { _id: idOrLinkedId },
            { expenseId: idOrLinkedId },
            { incomeId: idOrLinkedId },
          ],
          isDeleted: { $ne: true },
        },
        null,
        qOpts
      );

      if (!ledgerTxn) {
        // Fallback: Check if editing a legacy pre-ledger Expense or Income doc
        const legacyExp = await models.Expense.findOne({ _id: idOrLinkedId, userId, isDeleted: { $ne: true } }, null, qOpts);
        const legacyInc = !legacyExp ? await models.Income.findOne({ _id: idOrLinkedId, userId, isDeleted: { $ne: true } }, null, qOpts) : null;

        if (!legacyExp && !legacyInc) {
          throw new LedgerError("Transaction not found or already deleted", 404, "NOT_FOUND");
        }

        // Handle legacy unlinked transaction cleanly without touching historical bank balances unless explicitly requested
        const doc = legacyExp || legacyInc;
        const isExp = Boolean(legacyExp);
        const nextAmount = updates.amount !== undefined
          ? normalizePositiveAmount(updates.amount, "Amount", models)
          : Number(doc.amount);
        const nextAccountId = updates.accountId !== undefined ? (updates.accountId || null) : doc.accountId;
        const requestedSync = updates.syncWithAccount !== undefined ? Boolean(updates.syncWithAccount) : false;

        if (isExp) {
          if (updates.label !== undefined) doc.label = String(updates.label).trim();
          if (updates.category !== undefined) doc.category = updates.category;
          if (updates.type !== undefined || updates.expenseType !== undefined) {
            doc.type = updates.expenseType || updates.type;
          }
          if (updates.date !== undefined) doc.date = parseValidDate(updates.date);
          if (updates.notes !== undefined) doc.notes = updates.notes;
          doc.amount = nextAmount;
          doc.accountId = nextAccountId;
          doc.syncWithAccount = requestedSync;

          if (requestedSync && nextAccountId) {
            const mut = await applyAccountDelta(models, userId, nextAccountId, -nextAmount, {
              session,
              requireBaseline: true,
              confirmBaseline: Boolean(updates.confirmBaseline),
            });
            doc.balanceSynced = true;
            doc.syncedAmount = toDecimal128(-nextAmount);
            await syncLegacyLiquid(userId, session, models);
            await recordAudit(
              models,
              {
                userId,
                entityType: "EXPENSE",
                entityId: doc._id,
                action: "EDIT",
                afterState: { amount: nextAmount, accountId: nextAccountId, delta: mut.delta },
              },
              session
            );
          }
          await doc.save({ ...(session ? { session } : {}) });
          await markReportOutdated(models, userId, doc.date, session);
          return { success: true, expense: doc, ledgerTransaction: null };
        } else {
          if (updates.label !== undefined || updates.source !== undefined) {
            doc.source = String(updates.label || updates.source).trim();
          }
          if (updates.date !== undefined) doc.date = parseValidDate(updates.date);
          if (updates.notes !== undefined) doc.notes = updates.notes;
          doc.amount = nextAmount;
          doc.accountId = nextAccountId;
          doc.syncWithAccount = requestedSync;

          if (requestedSync && nextAccountId) {
            const mut = await applyAccountDelta(models, userId, nextAccountId, nextAmount, {
              session,
              requireBaseline: true,
              confirmBaseline: Boolean(updates.confirmBaseline),
            });
            doc.balanceSynced = true;
            doc.syncedAmount = toDecimal128(nextAmount);
            await syncLegacyLiquid(userId, session, models);
            await recordAudit(
              models,
              {
                userId,
                entityType: "INCOME",
                entityId: doc._id,
                action: "EDIT",
                afterState: { amount: nextAmount, accountId: nextAccountId, delta: mut.delta },
              },
              session
            );
          }
          await doc.save({ ...(session ? { session } : {}) });
          await markReportOutdated(models, userId, doc.date, session);
          return { success: true, income: doc, ledgerTransaction: null };
        }
      }

      const immutableTypes = ["BALANCE_ADJUSTMENT", "OPENING_BALANCE", "RECONCILIATION_BASELINE"];
      if (immutableTypes.includes(ledgerTxn.transactionType)) {
        throw new LedgerError(
          "Balance adjustment and baseline records are immutable audit entries. Record a new balance correction instead.",
          400,
          "IMMUTABLE_AUDIT_RECORD"
        );
      }

      const beforeState = {
        transactionType: ledgerTxn.transactionType,
        amount: decimalToNumber(ledgerTxn.amount),
        accountId: ledgerTxn.accountId,
        toAccountId: ledgerTxn.toAccountId,
        syncWithAccount: ledgerTxn.syncWithAccount,
        balanceSynced: ledgerTxn.balanceSynced,
        date: ledgerTxn.date,
      };

      // Step 1: Reverse ALL original applied effects
      const originalEffects = Array.isArray(ledgerTxn.appliedEffects) ? ledgerTxn.appliedEffects : [];
      if (originalEffects.length > 0) {
        await reverseAppliedEffects(userId, originalEffects, session);
      }

      // Determine new transaction parameters
      const nextType = (updates.transactionType || ledgerTxn.transactionType).toUpperCase();
      const allowStructural = ["EXPENSE", "INCOME", "TRANSFER"].includes(ledgerTxn.transactionType);

      if (!allowStructural && updates.transactionType && nextType !== ledgerTxn.transactionType) {
        throw new LedgerError("Changing transaction type for investment/loan/split entries requires delete and re-record.", 400, "UNSUPPORTED_TYPE_CHANGE");
      }

      const nextAmount = updates.amount !== undefined
        ? normalizePositiveAmount(updates.amount, "Amount", models)
        : decimalToNumber(ledgerTxn.amount);
      const nextDate = updates.date !== undefined ? parseValidDate(updates.date) : ledgerTxn.date;
      const nextLabel = updates.label !== undefined ? String(updates.label).trim() : (updates.source ? String(updates.source).trim() : ledgerTxn.label);
      const nextNotes = updates.notes !== undefined ? String(updates.notes) : ledgerTxn.notes;
      const nextCategory = updates.category !== undefined ? updates.category : ledgerTxn.category;
      const nextExpenseType = updates.expenseType !== undefined
        ? updates.expenseType
        : (updates.type === "need" || updates.type === "want" ? updates.type : ledgerTxn.expenseType);
      const nextAccountId = updates.accountId !== undefined ? (updates.accountId || null) : ledgerTxn.accountId;
      const nextToAccountId = updates.toAccountId !== undefined ? (updates.toAccountId || null) : ledgerTxn.toAccountId;
      const nextSync = updates.syncWithAccount !== undefined
        ? Boolean(updates.syncWithAccount)
        : (nextAccountId ? ledgerTxn.syncWithAccount : false);

      if (nextType === "TRANSFER" && (!nextAccountId || !nextToAccountId || String(nextAccountId) === String(nextToAccountId))) {
        throw new LedgerError("Valid distinct source and destination accounts are required for transfers.", 400, "INVALID_TRANSFER");
      }

      // Step 2: Apply updated financial effects
      const newEffects = [];
      let accountBefore = null;
      let accountAfter = null;
      let toAccountBefore = null;
      let toAccountAfter = null;
      let nextBalanceSynced = false;

      if (nextSync && nextAccountId) {
        if (nextType === "EXPENSE") {
          const mut = await applyAccountDelta(models, userId, nextAccountId, -nextAmount, {
            session,
            requireBaseline: true,
            confirmBaseline: Boolean(updates.confirmBaseline),
          });
          newEffects.push({
            targetCollection: "Account",
            targetId: mut.account._id,
            field: "currentBalance",
            delta: toDecimal128(mut.delta),
            previousValue: toDecimal128(mut.previousBalance),
            newValue: toDecimal128(mut.newBalance),
          });
          accountBefore = toDecimal128(mut.previousBalance);
          accountAfter = toDecimal128(mut.newBalance);
          nextBalanceSynced = true;
        } else if (nextType === "INCOME") {
          const mut = await applyAccountDelta(models, userId, nextAccountId, nextAmount, {
            session,
            requireBaseline: true,
            confirmBaseline: Boolean(updates.confirmBaseline),
          });
          newEffects.push({
            targetCollection: "Account",
            targetId: mut.account._id,
            field: "currentBalance",
            delta: toDecimal128(mut.delta),
            previousValue: toDecimal128(mut.previousBalance),
            newValue: toDecimal128(mut.newBalance),
          });
          accountBefore = toDecimal128(mut.previousBalance);
          accountAfter = toDecimal128(mut.newBalance);
          nextBalanceSynced = true;
        } else if (nextType === "TRANSFER") {
          const mutFrom = await applyAccountDelta(models, userId, nextAccountId, -nextAmount, {
            session,
            requireBaseline: true,
            confirmBaseline: Boolean(updates.confirmBaseline),
          });
          const mutTo = await applyAccountDelta(models, userId, nextToAccountId, nextAmount, {
            session,
            requireBaseline: true,
            confirmBaseline: Boolean(updates.confirmBaseline),
          });
          newEffects.push(
            {
              targetCollection: "Account",
              targetId: mutFrom.account._id,
              field: "currentBalance",
              delta: toDecimal128(mutFrom.delta),
              previousValue: toDecimal128(mutFrom.previousBalance),
              newValue: toDecimal128(mutFrom.newBalance),
            },
            {
              targetCollection: "Account",
              targetId: mutTo.account._id,
              field: "currentBalance",
              delta: toDecimal128(mutTo.delta),
              previousValue: toDecimal128(mutTo.previousBalance),
              newValue: toDecimal128(mutTo.newBalance),
            }
          );
          accountBefore = toDecimal128(mutFrom.previousBalance);
          accountAfter = toDecimal128(mutFrom.newBalance);
          toAccountBefore = toDecimal128(mutTo.previousBalance);
          toAccountAfter = toDecimal128(mutTo.newBalance);
          nextBalanceSynced = true;
        }
      }

      // Step 3: Keep Expense / Income companion collection synchronized if type changed or updated
      let linkedExpense = null;
      let linkedIncome = null;

      if (nextType === "EXPENSE") {
        if (ledgerTxn.incomeId) {
          await models.Income.findOneAndUpdate(
            { _id: ledgerTxn.incomeId, userId },
            { $set: { isDeleted: true, deletedAt: new Date() } },
            { ...(session ? { session } : {}) }
          );
          ledgerTxn.incomeId = null;
        }
        if (ledgerTxn.expenseId) {
          linkedExpense = await models.Expense.findOneAndUpdate(
            { _id: ledgerTxn.expenseId, userId },
            {
              $set: {
                date: nextDate,
                category: nextCategory || "Other",
                label: nextLabel,
                amount: nextAmount,
                type: nextExpenseType === "want" ? "want" : "need",
                notes: nextNotes,
                accountId: nextAccountId,
                syncWithAccount: nextSync,
                balanceSynced: nextBalanceSynced,
                syncedAmount: toDecimal128(nextBalanceSynced ? -nextAmount : 0),
                isDeleted: false,
                deletedAt: null,
              },
            },
            { new: true, ...(session ? { session } : {}) }
          );
        } else {
          linkedExpense = await createWithSession(
            models.Expense,
            {
              userId,
              date: nextDate,
              category: nextCategory || "Other",
              label: nextLabel,
              amount: nextAmount,
              type: nextExpenseType === "want" ? "want" : "need",
              notes: nextNotes,
              accountId: nextAccountId,
              ledgerTransactionId: ledgerTxn._id,
              syncWithAccount: nextSync,
              balanceSynced: nextBalanceSynced,
              syncedAmount: toDecimal128(nextBalanceSynced ? -nextAmount : 0),
              isDeleted: false,
            },
            session
          );
          ledgerTxn.expenseId = linkedExpense._id;
        }
      } else if (nextType === "INCOME") {
        if (ledgerTxn.expenseId) {
          await models.Expense.findOneAndUpdate(
            { _id: ledgerTxn.expenseId, userId },
            { $set: { isDeleted: true, deletedAt: new Date() } },
            { ...(session ? { session } : {}) }
          );
          ledgerTxn.expenseId = null;
        }
        if (ledgerTxn.incomeId) {
          linkedIncome = await models.Income.findOneAndUpdate(
            { _id: ledgerTxn.incomeId, userId },
            {
              $set: {
                date: nextDate,
                source: nextLabel,
                amount: nextAmount,
                notes: nextNotes,
                accountId: nextAccountId,
                syncWithAccount: nextSync,
                balanceSynced: nextBalanceSynced,
                syncedAmount: toDecimal128(nextBalanceSynced ? nextAmount : 0),
                isDeleted: false,
                deletedAt: null,
              },
            },
            { new: true, ...(session ? { session } : {}) }
          );
        } else {
          linkedIncome = await createWithSession(
            models.Income,
            {
              userId,
              date: nextDate,
              source: nextLabel,
              amount: nextAmount,
              notes: nextNotes,
              accountId: nextAccountId,
              ledgerTransactionId: ledgerTxn._id,
              syncWithAccount: nextSync,
              balanceSynced: nextBalanceSynced,
              syncedAmount: toDecimal128(nextBalanceSynced ? nextAmount : 0),
              isDeleted: false,
            },
            session
          );
          ledgerTxn.incomeId = linkedIncome._id;
        }
      } else if (nextType === "TRANSFER") {
        if (ledgerTxn.expenseId) {
          await models.Expense.findOneAndUpdate(
            { _id: ledgerTxn.expenseId, userId },
            { $set: { isDeleted: true, deletedAt: new Date() } },
            { ...(session ? { session } : {}) }
          );
          ledgerTxn.expenseId = null;
        }
        if (ledgerTxn.incomeId) {
          await models.Income.findOneAndUpdate(
            { _id: ledgerTxn.incomeId, userId },
            { $set: { isDeleted: true, deletedAt: new Date() } },
            { ...(session ? { session } : {}) }
          );
          ledgerTxn.incomeId = null;
        }
      }

      // Step 4: Update LedgerTransaction doc
      ledgerTxn.transactionType = nextType;
      ledgerTxn.amount = toDecimal128(nextAmount);
      ledgerTxn.date = nextDate;
      ledgerTxn.label = nextLabel;
      ledgerTxn.notes = nextNotes;
      ledgerTxn.category = nextCategory;
      ledgerTxn.expenseType = nextType === "EXPENSE" ? (nextExpenseType === "want" ? "want" : "need") : null;
      ledgerTxn.accountId = nextAccountId;
      ledgerTxn.toAccountId = nextType === "TRANSFER" ? nextToAccountId : null;
      ledgerTxn.syncWithAccount = nextSync;
      ledgerTxn.balanceSynced = nextBalanceSynced;
      ledgerTxn.accountBalanceBefore = accountBefore;
      ledgerTxn.accountBalanceAfter = accountAfter;
      ledgerTxn.toAccountBalanceBefore = toAccountBefore;
      ledgerTxn.toAccountBalanceAfter = toAccountAfter;
      ledgerTxn.appliedEffects = newEffects;
      ledgerTxn.version = (ledgerTxn.version || 1) + 1;

      await ledgerTxn.save({ ...(session ? { session } : {}) });

      await syncLegacyLiquid(userId, session, models);

      await recordAudit(
        models,
        {
          userId,
          entityType: "LEDGER_TRANSACTION",
          entityId: ledgerTxn._id,
          action: "EDIT",
          beforeState,
          afterState: {
            transactionType: nextType,
            amount: nextAmount,
            accountId: nextAccountId,
            toAccountId: nextToAccountId,
            syncWithAccount: nextSync,
            balanceSynced: nextBalanceSynced,
            date: nextDate,
          },
          effects: newEffects,
        },
        session
      );

      await markReportOutdated(models, userId, beforeState.date, session);
      await markReportOutdated(models, userId, nextDate, session);

      return {
        success: true,
        ledgerTransaction: ledgerTxn,
        expense: linkedExpense,
        income: linkedIncome,
      };
    });
  }

  /**
   * Soft-deletes a transaction and reverses its original financial effects EXACTLY ONCE.
   */
  async function deleteTransaction(userId, idOrLinkedId) {
    if (!userId) throw new LedgerError("Unauthorized", 401, "UNAUTHORIZED");

    return runInTransaction(async (session) => {
      const qOpts = session ? { session } : undefined;
      const ledgerTxn = await models.LedgerTransaction.findOne(
        {
          userId,
          $or: [
            { _id: idOrLinkedId },
            { expenseId: idOrLinkedId },
            { incomeId: idOrLinkedId },
          ],
        },
        null,
        qOpts
      );

      if (!ledgerTxn) {
        // Check legacy pre-ledger Expense / Income
        const legacyExp = await models.Expense.findOne({ _id: idOrLinkedId, userId, isDeleted: { $ne: true } }, null, qOpts);
        if (legacyExp) {
          legacyExp.isDeleted = true;
          legacyExp.deletedAt = new Date();
          await legacyExp.save({ ...(session ? { session } : {}) });
          await recordAudit(
            models,
            {
              userId,
              entityType: "EXPENSE",
              entityId: legacyExp._id,
              action: "SOFT_DELETE",
              beforeState: { amount: legacyExp.amount, balanceSynced: false },
            },
            session
          );
          await markReportOutdated(models, userId, legacyExp.date, session);
          return { success: true, message: "Deleted", reversedEffects: [] };
        }

        const legacyInc = await models.Income.findOne({ _id: idOrLinkedId, userId, isDeleted: { $ne: true } }, null, qOpts);
        if (legacyInc) {
          legacyInc.isDeleted = true;
          legacyInc.deletedAt = new Date();
          await legacyInc.save({ ...(session ? { session } : {}) });
          await recordAudit(
            models,
            {
              userId,
              entityType: "INCOME",
              entityId: legacyInc._id,
              action: "SOFT_DELETE",
              beforeState: { amount: legacyInc.amount, balanceSynced: false },
            },
            session
          );
          await markReportOutdated(models, userId, legacyInc.date, session);
          return { success: true, message: "Deleted", reversedEffects: [] };
        }

        throw new LedgerError("Transaction not found", 404, "NOT_FOUND");
      }

      // Guard: Never reverse twice or delete immutable reconciliation audit entries
      if (ledgerTxn.isDeleted) {
        throw new LedgerError("Transaction is already deleted and reversed", 409, "ALREADY_DELETED");
      }
      if (["BALANCE_ADJUSTMENT", "OPENING_BALANCE", "RECONCILIATION_BASELINE"].includes(ledgerTxn.transactionType)) {
        throw new LedgerError(
          "Balance adjustment and baseline records are immutable audit entries and cannot be deleted.",
          400,
          "IMMUTABLE_AUDIT_RECORD"
        );
      }

      // Atomically claim soft-delete before reversing to protect against double-delete race
      const claimed = await models.LedgerTransaction.findOneAndUpdate(
        { _id: ledgerTxn._id, userId, isDeleted: { $ne: true } },
        { $set: { isDeleted: true, deletedAt: new Date() } },
        { new: true, ...(session ? { session } : {}) }
      );
      if (!claimed) {
        throw new LedgerError("Transaction was already deleted concurrently", 409, "ALREADY_DELETED");
      }

      const appliedEffects = Array.isArray(ledgerTxn.appliedEffects) ? ledgerTxn.appliedEffects : [];
      const reversalEffects = appliedEffects.length > 0
        ? await reverseAppliedEffects(userId, appliedEffects, session)
        : [];

      claimed.reversedAt = new Date();
      claimed.reversalEffects = reversalEffects;
      await claimed.save({ ...(session ? { session } : {}) });

      if (ledgerTxn.expenseId) {
        await models.Expense.findOneAndUpdate(
          { _id: ledgerTxn.expenseId, userId },
          { $set: { isDeleted: true, deletedAt: new Date() } },
          { ...(session ? { session } : {}) }
        );
      }
      if (ledgerTxn.incomeId) {
        await models.Income.findOneAndUpdate(
          { _id: ledgerTxn.incomeId, userId },
          { $set: { isDeleted: true, deletedAt: new Date() } },
          { ...(session ? { session } : {}) }
        );
      }

      if (reversalEffects.some((e) => e.targetCollection === "Account")) {
        await syncLegacyLiquid(userId, session, models);
      }

      await recordAudit(
        models,
        {
          userId,
          entityType: "LEDGER_TRANSACTION",
          entityId: ledgerTxn._id,
          action: "REVERSAL",
          beforeState: {
            transactionType: ledgerTxn.transactionType,
            amount: decimalToNumber(ledgerTxn.amount),
          },
          effects: reversalEffects,
        },
        session
      );

      await markReportOutdated(models, userId, ledgerTxn.date, session);

      return {
        success: true,
        message: "Deleted and reversed cleanly",
        ledgerTransaction: claimed,
        reversedEffects: reversalEffects,
      };
    });
  }

  /**
   * Manual Account Balance Correction creating an auditable BalanceAdjustment record
   * without misclassifying adjustments as income or expenses.
   * Formula: Adjustment = New Actual Balance - Current Recorded Balance
   */
  async function adjustAccountBalance(userId, accountId, { newActualBalance, reason = "Manual balance reconciliation", date, idempotencyKey = "" }) {
    if (!userId) throw new LedgerError("Unauthorized", 401, "UNAUTHORIZED");
    const targetNum = Number(newActualBalance);
    if (newActualBalance === "" || newActualBalance === null || newActualBalance === undefined || !Number.isFinite(targetNum)) {
      throw new LedgerError("Valid target actual balance is required", 400, "INVALID_BALANCE");
    }
    const cleanActual = fromPaise(toPaise(targetNum));
    const adjDate = parseValidDate(date);
    const cleanKey = typeof idempotencyKey === "string" ? idempotencyKey.trim() : "";

    if (cleanKey) {
      const existing = await models.LedgerTransaction.findOne({ userId, idempotencyKey: cleanKey });
      if (existing) {
        return { success: true, idempotentReplay: true, ledgerTransaction: existing };
      }
    }

    return runInTransaction(async (session) => {
      const qOpts = session ? { session } : undefined;
      const account = await models.Account.findOne({ _id: accountId, userId, isActive: true }, null, qOpts);
      if (!account) {
        throw new LedgerError("Account not found or inactive", 404, "ACCOUNT_NOT_FOUND");
      }

      const previousBalance = decimalToNumber(account.currentBalance);
      const adjustmentAmount = subMoney(cleanActual, previousBalance);
      const ledgerId = new mongoose.Types.ObjectId();

      const updatedAccount = await models.Account.findOneAndUpdate(
        { _id: accountId, userId, isActive: true },
        {
          $inc: { currentBalance: toDecimal128(adjustmentAmount), version: 1 },
          $set: {
            syncEnabled: true,
            lastReconciledAt: adjDate,
            ...(account.openingBalance === null || account.openingBalance === undefined ? { openingBalance: toDecimal128(cleanActual) } : {}),
            ...(account.baselineBalance === null || account.baselineBalance === undefined ? { baselineBalance: toDecimal128(cleanActual), baselineDate: adjDate } : {}),
          },
        },
        { new: true, ...(session ? { session } : {}) }
      );

      const adjustment = await createWithSession(
        models.BalanceAdjustment,
        {
          userId,
          accountId: account._id,
          ledgerTransactionId: ledgerId,
          previousBalance: toDecimal128(previousBalance),
          newBalance: toDecimal128(cleanActual),
          adjustmentAmount: toDecimal128(adjustmentAmount),
          adjustmentType: "MANUAL_CORRECTION",
          reason: String(reason || "Manual balance reconciliation").trim(),
          date: adjDate,
        },
        session
      );

      const ledgerTxn = await createWithSession(
        models.LedgerTransaction,
        {
          _id: ledgerId,
          userId,
          transactionType: "BALANCE_ADJUSTMENT",
          date: adjDate,
          amount: toDecimal128(Math.abs(adjustmentAmount)),
          accountId: account._id,
          syncWithAccount: true,
          balanceSynced: true,
          accountBalanceBefore: toDecimal128(previousBalance),
          accountBalanceAfter: toDecimal128(cleanActual),
          category: "Other",
          label: `Balance Adjustment (${account.name})`,
          notes: `${reason} (${adjustmentAmount >= 0 ? "+" : ""}₹${adjustmentAmount})`,
          source: "SYSTEM_RECONCILE",
          idempotencyKey: cleanKey || undefined,
          balanceAdjustmentId: adjustment._id,
          appliedEffects: [
            {
              targetCollection: "Account",
              targetId: account._id,
              field: "currentBalance",
              delta: toDecimal128(adjustmentAmount),
              previousValue: toDecimal128(previousBalance),
              newValue: toDecimal128(cleanActual),
            },
          ],
          isDeleted: false,
        },
        session
      );

      await syncLegacyLiquid(userId, session, models);

      await recordAudit(
        models,
        {
          userId,
          entityType: "ACCOUNT",
          entityId: account._id,
          action: "BALANCE_ADJUST",
          beforeState: { currentBalance: previousBalance },
          afterState: { currentBalance: cleanActual, adjustmentAmount },
          effects: { adjustmentId: adjustment._id, ledgerTransactionId: ledgerId },
        },
        session
      );

      return {
        success: true,
        account: updatedAccount,
        adjustment,
        ledgerTransaction: ledgerTxn,
        previousBalance,
        newBalance: cleanActual,
        adjustmentAmount,
      };
    });
  }

  /**
   * Explicitly establishes a reconciliation baseline for existing legacy accounts
   * without replaying old historical transactions.
   */
  async function establishAccountBaseline(userId, accountId, { actualBalance, notes = "Initial reconciliation baseline" } = {}) {
    if (!userId) throw new LedgerError("Unauthorized", 401, "UNAUTHORIZED");

    return runInTransaction(async (session) => {
      const qOpts = session ? { session } : undefined;
      const account = await models.Account.findOne({ _id: accountId, userId, isActive: true }, null, qOpts);
      if (!account) {
        throw new LedgerError("Account not found", 404, "ACCOUNT_NOT_FOUND");
      }

      const previousBalance = decimalToNumber(account.currentBalance);
      const targetBalance = actualBalance !== undefined && actualBalance !== null && actualBalance !== ""
        ? fromPaise(toPaise(Number(actualBalance)))
        : previousBalance;
      if (!Number.isFinite(targetBalance)) {
        throw new LedgerError("Invalid baseline balance", 400, "INVALID_BALANCE");
      }

      const delta = subMoney(targetBalance, previousBalance);
      const now = new Date();
      const ledgerId = new mongoose.Types.ObjectId();

      const updated = await models.Account.findOneAndUpdate(
        { _id: accountId, userId, isActive: true },
        {
          $inc: { currentBalance: toDecimal128(delta), version: 1 },
          $set: {
            openingBalance: account.openingBalance ?? toDecimal128(targetBalance),
            baselineBalance: toDecimal128(targetBalance),
            baselineDate: now,
            syncEnabled: true,
            lastReconciledAt: now,
          },
        },
        { new: true, ...(session ? { session } : {}) }
      );

      const adjustment = await createWithSession(
        models.BalanceAdjustment,
        {
          userId,
          accountId: account._id,
          ledgerTransactionId: ledgerId,
          previousBalance: toDecimal128(previousBalance),
          newBalance: toDecimal128(targetBalance),
          adjustmentAmount: toDecimal128(delta),
          adjustmentType: "RECONCILIATION_BASELINE",
          reason: notes,
          date: now,
        },
        session
      );

      const ledgerTxn = await createWithSession(
        models.LedgerTransaction,
        {
          _id: ledgerId,
          userId,
          transactionType: "RECONCILIATION_BASELINE",
          date: now,
          amount: toDecimal128(Math.abs(delta)),
          accountId: account._id,
          syncWithAccount: true,
          balanceSynced: delta !== 0,
          accountBalanceBefore: toDecimal128(previousBalance),
          accountBalanceAfter: toDecimal128(targetBalance),
          category: "Other",
          label: `Reconciliation Baseline (${account.name})`,
          notes,
          source: "SYSTEM_RECONCILE",
          balanceAdjustmentId: adjustment._id,
          appliedEffects: delta !== 0
            ? [{
                targetCollection: "Account",
                targetId: account._id,
                field: "currentBalance",
                delta: toDecimal128(delta),
                previousValue: toDecimal128(previousBalance),
                newValue: toDecimal128(targetBalance),
              }]
            : [],
          isDeleted: false,
        },
        session
      );

      await syncLegacyLiquid(userId, session, models);

      await recordAudit(
        models,
        {
          userId,
          entityType: "ACCOUNT",
          entityId: account._id,
          action: "BASELINE_INIT",
          beforeState: { currentBalance: previousBalance, syncEnabled: account.syncEnabled },
          afterState: { currentBalance: targetBalance, baselineBalance: targetBalance, syncEnabled: true },
        },
        session
      );

      return {
        success: true,
        account: updated,
        adjustment,
        ledgerTransaction: ledgerTxn,
      };
    });
  }

  /**
   * Records a recurring obligation payment inside an atomic transaction.
   */
  async function payObligation(userId, obligationId, { accountId, amount, date = new Date(), notes, syncWithAccount, confirmBaseline = false, idempotencyKey = "" } = {}) {
    if (!userId) throw new LedgerError("Unauthorized", 401, "UNAUTHORIZED");

    const obligation = await models.RecurringObligation.findOne({ _id: obligationId, userId, isActive: true });
    if (!obligation) {
      throw new LedgerError("Obligation not found", 404, "OBLIGATION_NOT_FOUND");
    }

    const chosenAccountId = accountId !== undefined ? accountId : obligation.accountId;
    const payAmount = amount !== undefined
      ? normalizePositiveAmount(amount, "Payment amount", models)
      : decimalToNumber(obligation.amount);

    if (payAmount <= 0) {
      throw new LedgerError("Invalid payment amount", 400, "INVALID_AMOUNT");
    }

    const txnDate = parseValidDate(date);
    const shouldSync = syncWithAccount !== undefined ? Boolean(syncWithAccount) : Boolean(chosenAccountId);

    const txnRes = await createTransaction(userId, {
      transactionType: "EXPENSE",
      date: txnDate,
      amount: payAmount,
      accountId: chosenAccountId || null,
      syncWithAccount: shouldSync,
      confirmBaseline,
      category: obligation.category || "Utilities",
      expenseType: "need",
      label: `Bill: ${obligation.title}`,
      notes: notes || `Paid recurring obligation: ${obligation.title}`,
      obligationId: obligation._id,
      source: "OBLIGATION_PAY",
      idempotencyKey,
    });

    const nextDue = new Date(txnDate);
    nextDue.setMonth(nextDue.getMonth() + 1);
    const maxDays = new Date(nextDue.getFullYear(), nextDue.getMonth() + 1, 0).getDate();
    nextDue.setDate(Math.min(obligation.dueDay || 1, maxDays));

    obligation.lastPaidDate = txnDate;
    obligation.lastPaidTransactionId = txnRes.expense?._id || null;
    obligation.nextDueDate = nextDue;
    await obligation.save();

    return {
      success: true,
      message: "Obligation payment recorded successfully",
      obligation,
      expense: txnRes.expense,
      ledgerTransaction: txnRes.ledgerTransaction,
    };
  }

  /**
   * Lists ledger transactions (with optional accountId / type / includeDeleted filters).
   */
  async function getLedgerTransactions(userId, options = {}) {
    const { accountId, transactionType, from, to, includeDeleted = false, limit = 100, page = 1 } = options;
    const filter = { userId };
    if (!includeDeleted) filter.isDeleted = { $ne: true };
    if (accountId) {
      filter.$or = [{ accountId }, { toAccountId: accountId }];
    }
    if (transactionType && transactionType !== "ALL") {
      filter.transactionType = transactionType;
    }
    if (from || to) {
      filter.date = {};
      if (from) filter.date.$gte = new Date(from);
      if (to) filter.date.$lte = new Date(to);
    }

    const skip = Math.max(0, (Number(page) - 1) * Number(limit));
    const [transactions, total] = await Promise.all([
      models.LedgerTransaction.find(filter)
        .sort({ date: -1, createdAt: -1 })
        .skip(skip)
        .limit(Number(limit))
        .populate("accountId", "name type currentBalance")
        .populate("toAccountId", "name type currentBalance"),
      models.LedgerTransaction.countDocuments(filter),
    ]);

    return { transactions, total, page: Number(page) };
  }

  async function getFullFinancialSnapshot(userId) {
    const netWorthData = await calculateNetWorth(userId, new Date(), { models });
    return netWorthData;
  }

  return {
    LedgerError,
    previewTransactionEffect,
    createTransaction,
    editTransaction,
    deleteTransaction,
    adjustAccountBalance,
    establishAccountBaseline,
    payObligation,
    getLedgerTransactions,
    getFullFinancialSnapshot,
    syncLegacyLiquid,
  };
}

const defaultInstance = createFinancialLedgerService();

module.exports = {
  ...defaultInstance,
  createFinancialLedgerService,
  LedgerError,
  applyAccountDelta,
  syncLegacyLiquid,
};
