const defaultModels = require("../models");
const { computeNetWorthFromRecords } = require("./netWorthService");
const { computeSafeToSpendFromRecords, getCycleDates } = require("./budgetEngine");
const { getOrCreateFoundation } = require("./foundationService");

const { decimalToNumber, transformDecimal128 } = defaultModels;

function normalizeLeanDoc(doc) {
  if (!doc) return doc;
  const normalized = transformDecimal128(null, { ...doc });
  if (normalized._id && !normalized.id) {
    normalized.id = String(normalized._id);
  }
  return normalized;
}

function maybeLean(query) {
  if (query && typeof query.lean === "function") {
    return query.lean();
  }
  return query;
}

function computeSplitsSummaryFromRecords(splits = []) {
  let totalPending = 0;
  let totalSettled = 0;
  let pendingCount = 0;
  const debtorMap = {};

  for (const split of splits) {
    if (!split || split.isDeleted) continue;
    const amt = decimalToNumber(split.amount);
    const settled = decimalToNumber(split.settledAmount);
    const remaining = Math.max(0, amt - settled);

    totalSettled += settled;
    if (remaining > 0) {
      totalPending += remaining;
      pendingCount += 1;
      const bName = String(split.borrowerName || "").trim();
      if (bName) {
        debtorMap[bName] = (debtorMap[bName] || 0) + remaining;
      }
    }
  }

  const topDebtors = Object.entries(debtorMap)
    .map(([name, amount]) => ({
      name,
      amount: Math.round(amount * 100) / 100,
    }))
    .sort((a, b) => b.amount - a.amount);

  return {
    totalPending: Math.round(totalPending * 100) / 100,
    totalSettled: Math.round(totalSettled * 100) / 100,
    pendingCount,
    topDebtors,
  };
}

/**
 * Fetches and computes the complete initial Dashboard state in ONE deduplicated parallel DB wave
 * using existing pure calculation engines (computeNetWorthFromRecords & computeSafeToSpendFromRecords).
 * Zero duplicate queries across summary, accounts, splits, safe-to-spend, analytics, reports, simulations, and foundation.
 */
async function getDashboardBootstrapData(userId, options = {}) {
  const models = options.models || defaultModels;
  const now = options.now ? new Date(options.now) : new Date();
  const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);
  const startOfNextMonth = new Date(now.getFullYear(), now.getMonth() + 1, 1);

  const [
    rawAccounts,
    legacyLiquid,
    stocks,
    mutualFunds,
    fixedDeposits,
    otherAssets,
    rawSplits,
    liabilities,
    monthlyExpenses,
    analytics,
    budgetCycle,
    obligations,
    reportsHistory,
    simulationsHistory,
    foundationDoc,
  ] = await Promise.all([
    maybeLean(models.Account.find({ userId, isActive: true }).sort({ createdAt: 1 })),
    maybeLean(models.Liquid.findOne({ userId })),
    maybeLean(models.Stock.find({ userId, isDeleted: { $ne: true } })),
    maybeLean(models.MutualFund.find({ userId, isDeleted: { $ne: true } })),
    maybeLean(models.FixedDeposit.find({ userId, isDeleted: { $ne: true }, isRedeemed: { $ne: true } })),
    maybeLean(models.OtherAsset.find({ userId, isDeleted: { $ne: true } })),
    maybeLean(
      models.SplitExpense.find({ userId, isDeleted: { $ne: true } })
        .sort({ createdAt: -1 })
        .populate("originalTransactionId", "label amount date category")
    ),
    maybeLean(models.Liability.find({ userId, isDeleted: { $ne: true }, status: { $nin: ["PAID_OFF", "CLOSED"] } })),
    maybeLean(
      models.Expense.find({
        userId,
        isDeleted: { $ne: true },
        date: { $gte: startOfMonth, $lt: startOfNextMonth },
      }).select("amount type category date obligationId isDeleted")
    ),
    models.Expense.aggregate([
      { $match: { userId, isDeleted: { $ne: true } } },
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
    ]),
    maybeLean(models.BudgetCycle.findOne({ userId })),
    maybeLean(models.RecurringObligation.find({ userId, isActive: true })),
    maybeLean(
      models.MonthlyFinancialReport.find({ userId })
        .sort({ year: -1, month: -1 })
        .limit(12)
        .select("year month reportingPeriod isProvisional healthScore financialSummary generatedAt")
    ),
    maybeLean(
      models.PurchaseSimulation.find({ userId })
        .sort({ createdAt: -1 })
        .limit(10)
    ),
    options.models && options.models !== defaultModels
      ? maybeLean(models.FinancialFoundation.findOne({ userId }))
      : getOrCreateFoundation(userId),
  ]);

  // If custom cycleStartDay !== 1 spans previous month boundaries, query cycle window once; otherwise reuse monthlyExpenses
  const cycleStartDay = budgetCycle?.cycleStartDay || 1;
  let cycleExpenses = monthlyExpenses;
  if (cycleStartDay !== 1) {
    const { cycleStart, cycleEnd } = getCycleDates(cycleStartDay, now);
    cycleExpenses = await maybeLean(
      models.Expense.find({
        userId,
        isDeleted: { $ne: true },
        date: { $gte: cycleStart, $lte: cycleEnd },
      }).select("amount category obligationId date isDeleted")
    );
  }

  const nw = computeNetWorthFromRecords({
    accounts: rawAccounts || [],
    legacyLiquid,
    stocks: stocks || [],
    mutualFunds: mutualFunds || [],
    fixedDeposits: fixedDeposits || [],
    otherAssets: otherAssets || [],
    splits: rawSplits || [],
    liabilities: liabilities || [],
    asOfDate: now,
  });

  const needSpend = (monthlyExpenses || [])
    .filter((e) => e.type === "need" && e.category !== "Savings")
    .reduce((sum, e) => sum + Number(e.amount || 0), 0);

  const wantSpend = (monthlyExpenses || [])
    .filter((e) => e.type === "want" && e.category !== "Savings")
    .reduce((sum, e) => sum + Number(e.amount || 0), 0);

  const totalAssets = nw.totalAssets || 0;
  const calcPct = (val) => (totalAssets > 0 ? ((val / totalAssets) * 100).toFixed(1) : "0.0");

  const summary = {
    summary: {
      totalWealth: nw.netWorth,
      netWorth: nw.netWorth,
      totalAssets: nw.totalAssets,
      outstandingLiabilities: nw.outstandingLiabilities,
      totalInvested: nw.totalInvestmentCost,
      totalPL: nw.totalInvestmentPL,
      bankBalances: nw.bankBalances,
      cashBalances: nw.cashBalances,
      liquidBalance: nw.liquidBalance,
      nonLiquidAccounts: nw.nonLiquidAccounts,
      otherAssets: nw.otherAssets.currentValue,
      receivables: nw.outstandingReceivables,
      allocation: {
        liquid: { value: nw.totalCashAndBank, pct: calcPct(nw.totalCashAndBank) },
        stocks: { value: nw.stocks.currentValue, pct: calcPct(nw.stocks.currentValue) },
        mutualFunds: { value: nw.mutualFunds.currentValue, pct: calcPct(nw.mutualFunds.currentValue) },
        fixedDeposits: { value: nw.fixedDeposits.currentValue, pct: calcPct(nw.fixedDeposits.currentValue) },
        otherAssets: { value: nw.otherAssets.currentValue, pct: calcPct(nw.otherAssets.currentValue) },
        receivables: { value: nw.outstandingReceivables, pct: calcPct(nw.outstandingReceivables) },
      },
    },
    netWorthBreakdown: nw,
    stocks: {
      value: nw.stocks.currentValue,
      cost: nw.stocks.investedCost,
      pl: nw.stocks.pl,
      plPct: nw.stocks.investedCost ? ((nw.stocks.pl / nw.stocks.investedCost) * 100).toFixed(2) : "0.00",
    },
    mf: {
      value: nw.mutualFunds.currentValue,
      cost: nw.mutualFunds.investedCost,
      pl: nw.mutualFunds.pl,
      plPct: nw.mutualFunds.investedCost ? ((nw.mutualFunds.pl / nw.mutualFunds.investedCost) * 100).toFixed(2) : "0.00",
    },
    fds: {
      currentValue: nw.fixedDeposits.currentValue,
      maturity: nw.fixedDeposits.maturityValue,
      principal: nw.fixedDeposits.principal,
      interest: nw.fixedDeposits.accruedInterest,
      projectedInterest: nw.fixedDeposits.projectedInterest,
    },
    otherAssets: nw.otherAssets,
    receivables: nw.outstandingReceivables,
    liabilities: {
      totalOutstanding: nw.outstandingLiabilities,
      monthlyEMIs: nw.totalMonthlyLoanEMIs,
      count: nw.liabilitiesCount,
    },
    expenses: { needSpend, wantSpend, total: needSpend + wantSpend },
  };

  const safeRes = computeSafeToSpendFromRecords({
    budgetCycle,
    accounts: rawAccounts || [],
    legacyLiquid,
    obligations: obligations || [],
    cycleExpenses: cycleExpenses || [],
    referenceDate: now,
  });

  const normalizedAccounts = (rawAccounts || []).map(normalizeLeanDoc);
  const normalizedSplits = (rawSplits || []).map(normalizeLeanDoc);
  const splitsSummary = computeSplitsSummaryFromRecords(normalizedSplits);
  const normalizedReports = (reportsHistory || []).map(normalizeLeanDoc);
  const normalizedSimulations = (simulationsHistory || []).map(normalizeLeanDoc);

  return {
    summary,
    analytics: analytics || [],
    safeToSpend: safeRes?.data || null,
    accounts: normalizedAccounts,
    splits: normalizedSplits,
    splitsSummary,
    latestReport: normalizedReports[0] || null,
    latestSimulation: normalizedSimulations[0] || null,
    foundation: foundationDoc || null,
  };
}

module.exports = {
  getDashboardBootstrapData,
  computeSplitsSummaryFromRecords,
  normalizeLeanDoc,
};
