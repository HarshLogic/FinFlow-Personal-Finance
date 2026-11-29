const defaultModels = require("../models");
const { calculateNetWorth } = require("../services/netWorthService");

/**
 * Idempotent, Non-Destructive Ledger Baseline Migration (Phase 8 Safety).
 *
 * Guarantees:
 *  - Preserves ALL existing account currentBalances untouched.
 *  - NEVER replays historical Expense/Income records against current balances.
 *  - Establishes an explicit openingBalance / baselineBalance / syncEnabled=true
 *    baseline for legacy accounts that predate the centralized ledger system.
 *  - Marks pre-existing unlinked transactions with explicit isDeleted=false defaults
 *    and leaves balanceSynced=false so they are never falsely reversed.
 */
async function runBaselineMigration(options = {}) {
  const models = options.models || defaultModels;
  const {
    Account,
    Expense,
    Income,
    BalanceAdjustment,
    LedgerTransaction,
    toDecimal128,
    decimalToNumber,
  } = models;

  const stats = {
    accountsScanned: 0,
    accountsBaselined: 0,
    accountsAlreadyBaselined: 0,
    expensesNormalized: 0,
    incomesNormalized: 0,
  };

  // 1. Establish explicit baseline on existing accounts without changing currentBalance
  const accounts = await Account.find({});
  stats.accountsScanned = accounts.length;

  for (const acc of accounts) {
    if (acc.baselineDate && acc.syncEnabled === true) {
      stats.accountsAlreadyBaselined += 1;
      continue;
    }

    const recordedBal = decimalToNumber(acc.currentBalance);
    const baselineAt = acc.baselineDate || acc.createdAt || new Date();

    acc.openingBalance = acc.openingBalance ?? toDecimal128(recordedBal);
    acc.baselineBalance = acc.baselineBalance ?? toDecimal128(recordedBal);
    acc.baselineDate = baselineAt;
    acc.syncEnabled = true;
    acc.lastReconciledAt = acc.lastReconciledAt || baselineAt;
    await acc.save();

    if (BalanceAdjustment) {
      const existingAdj = await BalanceAdjustment.findOne({
        userId: acc.userId,
        accountId: acc._id,
        adjustmentType: "RECONCILIATION_BASELINE",
      });
      if (!existingAdj) {
        const adj = await BalanceAdjustment.create({
          userId: acc.userId,
          accountId: acc._id,
          previousBalance: toDecimal128(recordedBal),
          newBalance: toDecimal128(recordedBal),
          adjustmentAmount: toDecimal128(0),
          adjustmentType: "RECONCILIATION_BASELINE",
          reason: "Automated non-destructive migration baseline snapshot",
          date: baselineAt,
        });
        if (LedgerTransaction) {
          await LedgerTransaction.create({
            userId: acc.userId,
            transactionType: "RECONCILIATION_BASELINE",
            date: baselineAt,
            amount: toDecimal128(0),
            accountId: acc._id,
            syncWithAccount: true,
            balanceSynced: false,
            accountBalanceBefore: toDecimal128(recordedBal),
            accountBalanceAfter: toDecimal128(recordedBal),
            category: "Other",
            label: `Reconciliation Baseline (${acc.name})`,
            notes: "Migration snapshot preserving existing account balance",
            source: "SYSTEM_RECONCILE",
            balanceAdjustmentId: adj._id,
            appliedEffects: [],
            isDeleted: false,
          });
        }
      }
    }

    stats.accountsBaselined += 1;
  }

  // 2. Ensure historical unlinked Expense & Income records have non-destructive defaults
  // NEVER alter amounts or account balances
  const expRes = await Expense.updateMany(
    { isDeleted: { $exists: false } },
    { $set: { isDeleted: false, balanceSynced: false } }
  );
  stats.expensesNormalized = expRes?.modifiedCount || 0;

  const incRes = await Income.updateMany(
    { isDeleted: { $exists: false } },
    { $set: { isDeleted: false, balanceSynced: false } }
  );
  stats.incomesNormalized = incRes?.modifiedCount || 0;

  return stats;
}

if (require.main === module) {
  const mongoose = require("mongoose");
  const dotenv = require("dotenv");
  dotenv.config();
  const MONGO_URI = process.env.MONGO_URI || "mongodb://127.0.0.1:27017/finflow";

  mongoose
    .connect(MONGO_URI, { dbName: "finflow", serverSelectionTimeoutMS: 8000 })
    .then(async () => {
      console.log("Running idempotent ledger baseline migration...");
      const stats = await runBaselineMigration();
      console.log("Migration complete:", JSON.stringify(stats, null, 2));
      await mongoose.disconnect();
      process.exit(0);
    })
    .catch((err) => {
      console.error("Migration failed:", err);
      process.exit(1);
    });
}

module.exports = {
  runBaselineMigration,
  calculateNetWorth,
};
