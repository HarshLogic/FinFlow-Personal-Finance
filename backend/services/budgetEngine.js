const {
  Account,
  RecurringObligation,
  BudgetCycle,
  Expense,
  Liquid,
  decimalToNumber,
} = require("../models");

/**
 * Calculates cycle date ranges based on cycleStartDay (1-31).
 * Returns { cycleStart, cycleEnd, nextCycleStart, remainingDays, totalDays }
 */
function getCycleDates(startDay = 1, referenceDate = new Date()) {
  const ref = new Date(referenceDate);
  const refYear = ref.getFullYear();
  const refMonth = ref.getMonth(); // 0-11
  const refDay = ref.getDate();

  let cycleStartYear = refYear;
  let cycleStartMonth = refMonth;

  if (refDay < startDay) {
    cycleStartMonth = refMonth - 1;
    if (cycleStartMonth < 0) {
      cycleStartMonth = 11;
      cycleStartYear = refYear - 1;
    }
  }

  const maxDaysInStartMonth = new Date(cycleStartYear, cycleStartMonth + 1, 0).getDate();
  const effectiveStartDay = Math.min(startDay, maxDaysInStartMonth);
  const cycleStart = new Date(cycleStartYear, cycleStartMonth, effectiveStartDay, 0, 0, 0, 0);

  let nextCycleMonth = cycleStartMonth + 1;
  let nextCycleYear = cycleStartYear;
  if (nextCycleMonth > 11) {
    nextCycleMonth = 0;
    nextCycleYear = cycleStartYear + 1;
  }
  const maxDaysInNextMonth = new Date(nextCycleYear, nextCycleMonth + 1, 0).getDate();
  const effectiveNextStartDay = Math.min(startDay, maxDaysInNextMonth);
  const nextCycleStart = new Date(nextCycleYear, nextCycleMonth, effectiveNextStartDay, 0, 0, 0, 0);

  const cycleEnd = new Date(nextCycleStart.getTime() - 1);
  const totalDays = Math.max(1, Math.round((nextCycleStart - cycleStart) / (1000 * 60 * 60 * 24)));

  const todayMidnight = new Date(ref.getFullYear(), ref.getMonth(), ref.getDate(), 0, 0, 0, 0);
  const msRemaining = nextCycleStart.getTime() - todayMidnight.getTime();
  const remainingDays = Math.max(1, Math.ceil(msRemaining / (1000 * 60 * 60 * 24)));

  return {
    cycleStart,
    cycleEnd,
    nextCycleStart,
    totalDays,
    remainingDays,
  };
}

/**
 * Pure deterministic Safe-to-Spend computation from pre-loaded user records.
 * Eliminates redundant queries when called inside dashboard bootstrap orchestration.
 */
function computeSafeToSpendFromRecords({
  budgetCycle = null,
  accounts = [],
  legacyLiquid = null,
  obligations = [],
  cycleExpenses = [],
  referenceDate = new Date(),
} = {}) {
  const cycleDoc = budgetCycle || {
    cycleStartDay: 1,
    monthlySavingsGoal: 0,
    minSafetyBuffer: 0,
    currency: "INR",
  };

  const cycleStartDay = cycleDoc.cycleStartDay || 1;
  const savingsGoal = decimalToNumber(cycleDoc.monthlySavingsGoal);
  const safetyBuffer = decimalToNumber(cycleDoc.minSafetyBuffer);
  const currency = cycleDoc.currency || "INR";

  const { cycleStart, cycleEnd, remainingDays, totalDays } = getCycleDates(cycleStartDay, referenceDate);

  let liquidBalance = 0;
  const liquidAccounts = [];

  if (accounts && accounts.length > 0) {
    for (const acc of accounts) {
      if (acc.isActive === false) continue;
      if (acc.isLiquid) {
        const bal = decimalToNumber(acc.currentBalance);
        liquidBalance += bal;
        liquidAccounts.push({
          id: acc._id,
          name: acc.name,
          type: acc.type,
          balance: bal,
        });
      }
    }
  } else {
    liquidBalance = legacyLiquid ? Number(legacyLiquid.balance || 0) : 0;
    if (liquidBalance > 0) {
      liquidAccounts.push({
        id: "legacy-cash",
        name: "Liquid Cash",
        type: "CASH",
        balance: liquidBalance,
      });
    }
  }

  liquidBalance = Math.round(liquidBalance * 100) / 100;

  const paidByObligationId = {};
  let reservedSavings = 0;

  for (const exp of cycleExpenses || []) {
    if (!exp || exp.isDeleted) continue;
    const d = new Date(exp.date);
    if (d < cycleStart || d > cycleEnd) continue;

    if (exp.obligationId) {
      const obId = exp.obligationId.toString();
      paidByObligationId[obId] = (paidByObligationId[obId] || 0) + Number(exp.amount || 0);
    }
    if (exp.category === "Savings") {
      reservedSavings += Number(exp.amount || 0);
    }
  }

  let totalObligations = 0;
  let paidObligations = 0;
  let remainingObligations = 0;
  const obligationItems = [];

  for (const ob of obligations || []) {
    if (!ob || ob.isActive === false) continue;
    const amount = decimalToNumber(ob.amount);
    totalObligations += amount;

    const paidInCycle = paidByObligationId[ob._id.toString()] || 0;
    const isPaidRecently =
      ob.lastPaidDate &&
      new Date(ob.lastPaidDate) >= cycleStart &&
      new Date(ob.lastPaidDate) <= cycleEnd;
    const effectivePaid = Math.max(paidInCycle, isPaidRecently ? amount : 0);

    paidObligations += effectivePaid;
    const remaining = Math.max(0, amount - effectivePaid);
    remainingObligations += remaining;

    obligationItems.push({
      id: ob._id,
      title: ob.title,
      category: ob.category,
      amount,
      dueDay: ob.dueDay,
      paid: effectivePaid,
      remaining,
      isFullyPaid: remaining === 0,
      nextDueDate: ob.nextDueDate,
    });
  }

  remainingObligations = Math.round(remainingObligations * 100) / 100;
  const remainingSavingsGoal = Math.max(0, Math.round((savingsGoal - reservedSavings) * 100) / 100);

  const rawSafeToSpend =
    Math.round((liquidBalance - remainingObligations - remainingSavingsGoal - safetyBuffer) * 100) / 100;
  const monthSafeToSpend = Math.max(0, rawSafeToSpend);
  const dailySafeToSpend = Math.max(0, Math.round((monthSafeToSpend / remainingDays) * 100) / 100);
  const shortfall = rawSafeToSpend < 0 ? Math.abs(rawSafeToSpend) : 0;

  let status = "ON_TRACK";
  if (rawSafeToSpend < 0) {
    status = "SHORTFALL";
  } else if (rawSafeToSpend === 0 || dailySafeToSpend < 100) {
    status = "TIGHT";
  }

  return {
    success: true,
    data: {
      currency,
      liquidBalance,
      remainingObligations,
      remainingSavingsGoal,
      safetyBuffer,
      rawSafeToSpend,
      monthSafeToSpend,
      remainingDays,
      dailySafeToSpend,
      shortfall,
      status,
      cycle: {
        cycleStartDay,
        cycleStart: cycleStart.toISOString().split("T")[0],
        cycleEnd: cycleEnd.toISOString().split("T")[0],
        totalDays,
        remainingDays,
      },
      breakdown: {
        liquidAccounts,
        obligations: {
          total: totalObligations,
          paid: paidObligations,
          remaining: remainingObligations,
          items: obligationItems,
        },
        savings: {
          goal: savingsGoal,
          reserved: reservedSavings,
          remaining: remainingSavingsGoal,
        },
        safetyBuffer,
      },
    },
  };
}

/**
 * Calculates Safe-to-Spend for a user with parallel indexed queries.
 */
async function calculateSafeToSpend(userId, referenceDate = new Date()) {
  const budgetCycle = await BudgetCycle.findOne({ userId }).lean();
  const cycleStartDay = budgetCycle?.cycleStartDay || 1;
  const { cycleStart, cycleEnd } = getCycleDates(cycleStartDay, referenceDate);

  const [accounts, obligations, cycleExpenses] = await Promise.all([
    Account.find({ userId, isActive: true }).lean(),
    RecurringObligation.find({ userId, isActive: true }).lean(),
    Expense.find({
      userId,
      isDeleted: { $ne: true },
      date: { $gte: cycleStart, $lte: cycleEnd },
    })
      .select("amount category obligationId date isDeleted")
      .lean(),
  ]);

  const legacyLiquid =
    accounts && accounts.length > 0 ? null : await Liquid.findOne({ userId }).lean();

  return computeSafeToSpendFromRecords({
    budgetCycle,
    accounts,
    legacyLiquid,
    obligations,
    cycleExpenses,
    referenceDate,
  });
}

module.exports = {
  calculateSafeToSpend,
  computeSafeToSpendFromRecords,
  getCycleDates,
};
