const mongoose = require("mongoose");
const defaultModels = require("../models");
const { getContextModel } = require("./dbContext");
const { calculateNetWorth } = require("./netWorthService");
const { analyzeAffordability } = require("./affordabilityEngine");
const { generateMonthlyReport } = require("./monthlyReportService");

const { addMoney, subMoney, toPaise, fromPaise, toDecimal128, decimalToNumber } = defaultModels;

const TARGET_BALANCES = {
  hdfc: 90000,
  sbi: 55000,
  cash: 5000,
};

/**
 * Returns a valid Date inside target (year, monthIndex) clamped so it never exceeds `maxDate`.
 */
function makeMonthDate(baseDate, monthOffset, preferredDay) {
  const startOfTargetMonth = new Date(baseDate.getFullYear(), baseDate.getMonth() + monthOffset, 1, 0, 0, 0, 0);
  const daysInMonth = new Date(startOfTargetMonth.getFullYear(), startOfTargetMonth.getMonth() + 1, 0).getDate();
  const clampedDay = Math.min(28, Math.max(1, preferredDay));

  if (monthOffset === 0) {
    // Strictly monotonic placement inside [startOfCurrentMonth, baseDate]
    // Preserves causal order (Salary -> Transfers -> Expenses -> FD) even at 00:01 on Day 1.
    const rawSpan = baseDate.getTime() - startOfTargetMonth.getTime();
    if (rawSpan >= 60_000) {
      const offsetMs = Math.round(((clampedDay - 1) / 28) * (rawSpan - 2000));
      return new Date(startOfTargetMonth.getTime() + 1000 + offsetMs);
    }
    return new Date(baseDate.getTime() - (29 - clampedDay) * 1000);
  }

  const day = Math.min(clampedDay, daysInMonth);
  return new Date(startOfTargetMonth.getFullYear(), startOfTargetMonth.getMonth(), day, 11, 0, 0, 0);
}

/**
 * Builds the deterministic 6-month financial history and computes exact non-negative opening balances
 * so replaying every entry produces the exact target closing balances.
 */
function buildDeterministicSeedPlan(now = new Date()) {
  const txns = [];

  for (let mOffset = -5; mOffset <= -1; mOffset += 1) {
    txns.push({
      key: `sal_${mOffset}`,
      transactionType: "INCOME",
      date: makeMonthDate(now, mOffset, 1),
      amount: 65000,
      accountKey: "hdfc",
      label: "Monthly Salary Credit",
      incomeType: "SALARY",
      notes: "TechCorp Payroll NEFT",
    });
    txns.push({
      key: `free_${mOffset}`,
      transactionType: "INCOME",
      date: makeMonthDate(now, mOffset, 14),
      amount: 10000,
      accountKey: "sbi",
      label: "UI Advisory Freelance",
      incomeType: "FREELANCE",
      notes: "Client invoice settlement",
    });

    if (mOffset === -5) {
      txns.push({
        key: "loan_disbursal",
        transactionType: "LOAN_RECEIVED",
        date: makeMonthDate(now, -5, 3),
        amount: 60000,
        accountKey: "hdfc",
        label: "Education & Upskilling Loan",
        loanDetails: {
          name: "Education & Certification Loan",
          type: "EDUCATION_LOAN",
          lenderName: "HDFC Credila",
          interestRate: 9.0,
          monthlyEMI: 5450,
        },
        notes: "Disbursed for professional certification program",
      });
    }

    txns.push({
      key: `xfer_sbi_${mOffset}`,
      transactionType: "TRANSFER",
      date: makeMonthDate(now, mOffset, 3),
      amount: 10000,
      accountKey: "hdfc",
      toAccountKey: "sbi",
      label: "Monthly Savings Transfer to SBI",
    });
    txns.push({
      key: `xfer_cash_${mOffset}`,
      transactionType: "TRANSFER",
      date: makeMonthDate(now, mOffset, 4),
      amount: 4000,
      accountKey: "hdfc",
      toAccountKey: "cash",
      label: "ATM Cash Withdrawal",
    });

    txns.push(
      { key: `rent_${mOffset}`, transactionType: "EXPENSE", date: makeMonthDate(now, mOffset, 2), amount: 14000, accountKey: "hdfc", category: "Rent", expenseType: "need", label: "House Rent" },
      { key: `groc_${mOffset}`, transactionType: "EXPENSE", date: makeMonthDate(now, mOffset, 6), amount: 3800, accountKey: "hdfc", category: "Food", expenseType: "need", label: "FreshMart Groceries", merchant: "FreshMart", paymentMethod: "UPI" },
      { key: `trans_${mOffset}`, transactionType: "EXPENSE", date: makeMonthDate(now, mOffset, 8), amount: 2200, accountKey: "hdfc", category: "Travel", expenseType: "need", label: "Metro & Cab Commute", merchant: "Metro", paymentMethod: "UPI" },
      { key: `elec_${mOffset}`, transactionType: "EXPENSE", date: makeMonthDate(now, mOffset, 9), amount: 1900, accountKey: "hdfc", category: "Utilities", expenseType: "need", label: "Electricity Bill", merchant: "BESCOM", paymentMethod: "NETBANKING" },
      { key: `net_${mOffset}`, transactionType: "EXPENSE", date: makeMonthDate(now, mOffset, 10), amount: 1000, accountKey: "hdfc", category: "Utilities", expenseType: "need", label: "Fiber Internet", merchant: "ACT Fibernet", paymentMethod: "UPI" },
      { key: `mob_${mOffset}`, transactionType: "EXPENSE", date: makeMonthDate(now, mOffset, 11), amount: 400, accountKey: "hdfc", category: "Utilities", expenseType: "need", label: "Mobile Recharge", merchant: "Jio", paymentMethod: "UPI" },
      { key: `ins_${mOffset}`, transactionType: "EXPENSE", date: makeMonthDate(now, mOffset, 15), amount: 800, accountKey: "hdfc", category: "Health", expenseType: "need", label: "Insurance Premium", merchant: "Care Health", paymentMethod: "NETBANKING" },
      { key: `dine_${mOffset}`, transactionType: "EXPENSE", date: makeMonthDate(now, mOffset, 17), amount: 2500, accountKey: "cash", category: "Dining", expenseType: "want", label: "Food & Dining Out", paymentMethod: "CASH" },
      { key: `med_${mOffset}`, transactionType: "EXPENSE", date: makeMonthDate(now, mOffset, 19), amount: 800, accountKey: "cash", category: "Health", expenseType: "need", label: "Medical & Pharmacy", paymentMethod: "CASH" },
      { key: `ent_${mOffset}`, transactionType: "EXPENSE", date: makeMonthDate(now, mOffset, 22), amount: 700, accountKey: "cash", category: "OTT", expenseType: "want", label: "Entertainment & Cinema", paymentMethod: "CASH" },
      { key: `shop_${mOffset}`, transactionType: "EXPENSE", date: makeMonthDate(now, mOffset, 24), amount: 3400, accountKey: "hdfc", category: "Shopping", expenseType: "want", label: "Apparel & Home Goods", merchant: "Sample Store", paymentMethod: "UPI" },
      { key: `ott_${mOffset}`, transactionType: "EXPENSE", date: makeMonthDate(now, mOffset, 26), amount: 500, accountKey: "hdfc", category: "OTT", expenseType: "want", label: "Streaming Subscriptions", merchant: "StreamPlus", paymentMethod: "UPI" }
    );

    if (mOffset === -1) {
      txns.push({
        key: "mf_nifty",
        transactionType: "INVESTMENT_BUY",
        date: makeMonthDate(now, -1, 12),
        amount: 32000,
        accountKey: "sbi",
        holdingType: "MUTUAL_FUND",
        label: "Buy MF: Nifty 50 Index Direct Growth",
        holdingDetails: {
          name: "Nifty 50 Index Direct Growth",
          amcName: "Sample AMC",
          mfType: "Index",
          units: 200,
          navAtBuy: 160,
          currentNav: 180,
          sipAmount: 5000,
        },
      });
    }
    if (mOffset === -4) {
      txns.push({
        key: "stk_tcs",
        transactionType: "INVESTMENT_BUY",
        date: makeMonthDate(now, -4, 15),
        amount: 32000,
        accountKey: "hdfc",
        holdingType: "STOCK",
        label: "Buy Stock: TCS (Sample)",
        holdingDetails: {
          ticker: "TCS",
          companyName: "TCS Ltd (Sample Price)",
          qty: 10,
          avgPrice: 3200,
          cmp: 3600,
          sector: "IT Services",
          exchange: "NSE",
        },
      });
    }
    if (mOffset === -3) {
      txns.push({
        key: "stk_infy",
        transactionType: "INVESTMENT_BUY",
        date: makeMonthDate(now, -3, 12),
        amount: 21000,
        accountKey: "hdfc",
        holdingType: "STOCK",
        label: "Buy Stock: INFY (Sample)",
        holdingDetails: {
          ticker: "INFY",
          companyName: "Infosys Ltd (Sample Price)",
          qty: 15,
          avgPrice: 1400,
          cmp: 1600,
          sector: "IT Services",
          exchange: "NSE",
        },
      });
      txns.push({
        key: "mf_flexi",
        transactionType: "INVESTMENT_BUY",
        date: makeMonthDate(now, -3, 18),
        amount: 22000,
        accountKey: "sbi",
        holdingType: "MUTUAL_FUND",
        label: "Buy MF: Flexi Cap Equity Fund",
        holdingDetails: {
          name: "Flexi Cap Equity Direct Growth",
          amcName: "Sample AMC",
          mfType: "Equity",
          units: 300,
          navAtBuy: 73.33,
          currentNav: 80,
          sipAmount: 3000,
        },
      });
    }
    if (mOffset === -2) {
      txns.push({
        key: "stk_hdfcbank",
        transactionType: "INVESTMENT_BUY",
        date: makeMonthDate(now, -2, 16),
        amount: 18000,
        accountKey: "hdfc",
        holdingType: "STOCK",
        label: "Buy Stock: HDFCBANK (Sample)",
        holdingDetails: {
          ticker: "HDFCBANK",
          companyName: "HDFC Bank Ltd (Sample Price)",
          qty: 10,
          avgPrice: 1800,
          cmp: 2000,
          sector: "Banking",
          exchange: "NSE",
        },
      });
    }

    if (mOffset >= -4 && mOffset <= -1) {
      txns.push({
        key: `loan_repay_${mOffset}`,
        transactionType: "LOAN_REPAYMENT",
        date: makeMonthDate(now, mOffset, 5),
        principalAmount: 5000,
        interestAmount: 450,
        amount: 5450,
        accountKey: "hdfc",
        usesLoanId: true,
        label: "Education Loan EMI Installment",
      });
    }

    if (mOffset === -2) {
      txns.push({
        key: "split_settle_kabir",
        transactionType: "DEBT_REPAYMENT_RECEIVED",
        date: makeMonthDate(now, -2, 20),
        amount: 2000,
        accountKey: "hdfc",
        splitKey: "kabir",
        label: "Debt Settlement from Kabir Mehta",
      });
    }
    if (mOffset === -1) {
      txns.push({
        key: "split_settle_rahul",
        transactionType: "DEBT_REPAYMENT_RECEIVED",
        date: makeMonthDate(now, -1, 21),
        amount: 1500,
        accountKey: "hdfc",
        splitKey: "rahul",
        label: "Partial Debt Repayment from Rahul Verma",
      });
    }
  }

  txns.push(
    {
      key: "sal_0",
      transactionType: "INCOME",
      date: makeMonthDate(now, 0, 1),
      amount: 65000,
      accountKey: "hdfc",
      label: "Monthly Salary Credit",
      incomeType: "SALARY",
      notes: "TechCorp Payroll NEFT",
    },
    {
      key: "free_0",
      transactionType: "INCOME",
      date: makeMonthDate(now, 0, 10),
      amount: 10000,
      accountKey: "sbi",
      label: "UI Advisory Freelance",
      incomeType: "FREELANCE",
      notes: "Consulting retainer",
    },
    {
      key: "xfer_cash_0",
      transactionType: "TRANSFER",
      date: makeMonthDate(now, 0, 3),
      amount: 4000,
      accountKey: "hdfc",
      toAccountKey: "cash",
      label: "Monthly Wallet & Cash Top-up",
    },
    {
      key: "fd_0",
      transactionType: "INVESTMENT_BUY",
      date: new Date(now.getTime()),
      amount: 40000,
      accountKey: "hdfc",
      holdingType: "FIXED_DEPOSIT",
      label: "Book FD: SBI 1-Year Term Deposit",
      holdingDetails: {
        bank: "SBI 1-Yr Term Deposit",
        rate: 7.25,
        tenure: 12,
      },
    },
    { key: "pay_rent_0", isObligationPay: true, obligationKey: "rent", date: makeMonthDate(now, 0, 2), amount: 14000, accountKey: "hdfc", category: "Rent", expenseType: "need", label: "Bill: House Rent" },
    { key: "pay_elec_0", isObligationPay: true, obligationKey: "electricity", date: makeMonthDate(now, 0, 5), amount: 1800, accountKey: "hdfc", category: "Utilities", expenseType: "need", label: "Bill: Electricity Bill" },
    { key: "pay_net_0", isObligationPay: true, obligationKey: "internet", date: makeMonthDate(now, 0, 6), amount: 1000, accountKey: "hdfc", category: "Utilities", expenseType: "need", label: "Bill: Fiber Broadband" },
    { key: "pay_mob_0", isObligationPay: true, obligationKey: "mobile", date: makeMonthDate(now, 0, 7), amount: 400, accountKey: "hdfc", category: "Utilities", expenseType: "need", label: "Bill: Mobile Recharge" },
    { key: "pay_ott_0", isObligationPay: true, obligationKey: "ott", date: makeMonthDate(now, 0, 8), amount: 500, accountKey: "hdfc", category: "OTT", expenseType: "want", label: "Bill: Streaming Subscription" },

    { key: "groc_0", transactionType: "EXPENSE", date: makeMonthDate(now, 0, 4), amount: 3500, accountKey: "hdfc", category: "Food", expenseType: "need", label: "FreshMart Groceries", merchant: "FreshMart", paymentMethod: "UPI" },
    { key: "trans_0", transactionType: "EXPENSE", date: makeMonthDate(now, 0, 7), amount: 2000, accountKey: "hdfc", category: "Travel", expenseType: "need", label: "Metro & Fuel", merchant: "Metro", paymentMethod: "UPI" },
    { key: "ins_0", transactionType: "EXPENSE", date: makeMonthDate(now, 0, 9), amount: 800, accountKey: "hdfc", category: "Health", expenseType: "need", label: "Health Policy Top-Up", merchant: "Care Health", paymentMethod: "NETBANKING" },
    { key: "med_0", transactionType: "EXPENSE", date: makeMonthDate(now, 0, 11), amount: 1000, accountKey: "cash", category: "Health", expenseType: "need", label: "Pharmacy & Checkup", paymentMethod: "CASH" },
    { key: "dine_0", transactionType: "EXPENSE", date: makeMonthDate(now, 0, 12), amount: 3200, accountKey: "cash", category: "Dining", expenseType: "want", label: "Weekend Cafe & Dining", paymentMethod: "CASH" },
    { key: "ent_0", transactionType: "EXPENSE", date: makeMonthDate(now, 0, 14), amount: 1500, accountKey: "cash", category: "OTT", expenseType: "want", label: "Cinema & Live Event", paymentMethod: "CASH" },
    { key: "shop_0", transactionType: "EXPENSE", date: makeMonthDate(now, 0, 15), amount: 3800, accountKey: "hdfc", category: "Shopping", expenseType: "want", label: "Apparel & Electronics Accessories", merchant: "Sample Mart", paymentMethod: "UPI" },
    { key: "edu_0", transactionType: "EXPENSE", date: makeMonthDate(now, 0, 16), amount: 1500, accountKey: "sbi", category: "Education", expenseType: "want", label: "Technical Books & Course", merchant: "EduPlatform", paymentMethod: "UPI" }
  );

  txns.sort((a, b) => a.date.getTime() - b.date.getTime());

  const netDeltaPaise = { hdfc: 0, sbi: 0, cash: 0 };
  const minCumulativePaise = { hdfc: 0, sbi: 0, cash: 0 };

  for (const t of txns) {
    const amtP = toPaise(t.amount);
    if (t.isObligationPay || t.transactionType === "EXPENSE" || t.transactionType === "INVESTMENT_BUY" || t.transactionType === "LOAN_REPAYMENT") {
      netDeltaPaise[t.accountKey] -= amtP;
    } else if (t.transactionType === "INCOME" || t.transactionType === "LOAN_RECEIVED" || t.transactionType === "DEBT_REPAYMENT_RECEIVED") {
      netDeltaPaise[t.accountKey] += amtP;
    } else if (t.transactionType === "TRANSFER") {
      netDeltaPaise[t.accountKey] -= amtP;
      netDeltaPaise[t.toAccountKey] += amtP;
    }
    for (const k of ["hdfc", "sbi", "cash"]) {
      if (netDeltaPaise[k] < minCumulativePaise[k]) minCumulativePaise[k] = netDeltaPaise[k];
    }
  }

  const openingBalances = {
    hdfc: fromPaise(toPaise(TARGET_BALANCES.hdfc) - netDeltaPaise.hdfc),
    sbi: fromPaise(toPaise(TARGET_BALANCES.sbi) - netDeltaPaise.sbi),
    cash: fromPaise(toPaise(TARGET_BALANCES.cash) - netDeltaPaise.cash),
  };

  return { txns, openingBalances, minCumulativePaise };
}

/**
 * Compiles the full deterministic 6-month ledger plan in memory into bulk collection batches
 * matching FinancialLedgerService exact paise arithmetic and relational links.
 */
function buildCompiledDemoSeedDocs(demoUserId, now = new Date()) {
  const { txns, openingBalances } = buildDeterministicSeedPlan(now);
  const seedStartDate = makeMonthDate(now, -5, 1);

  const runningPaise = {
    hdfc: toPaise(openingBalances.hdfc),
    sbi: toPaise(openingBalances.sbi),
    cash: toPaise(openingBalances.cash),
  };

  const accounts = {
    hdfc: {
      _id: new mongoose.Types.ObjectId(),
      userId: demoUserId,
      name: "HDFC Bank",
      type: "CHECKING",
      openingBalance: toDecimal128(openingBalances.hdfc),
      currentBalance: toDecimal128(openingBalances.hdfc),
      baselineBalance: toDecimal128(openingBalances.hdfc),
      baselineDate: seedStartDate,
      syncEnabled: true,
      allowOverdraft: false,
      currency: "INR",
      isLiquid: true,
      isActive: true,
      notes: "Primary salary checking account (Demo)",
      lastReconciledAt: seedStartDate,
    },
    sbi: {
      _id: new mongoose.Types.ObjectId(),
      userId: demoUserId,
      name: "SBI Bank",
      type: "SAVINGS",
      openingBalance: toDecimal128(openingBalances.sbi),
      currentBalance: toDecimal128(openingBalances.sbi),
      baselineBalance: toDecimal128(openingBalances.sbi),
      baselineDate: seedStartDate,
      syncEnabled: true,
      allowOverdraft: false,
      currency: "INR",
      isLiquid: true,
      isActive: true,
      notes: "High-yield savings & freelance reserve (Demo)",
      lastReconciledAt: seedStartDate,
    },
    cash: {
      _id: new mongoose.Types.ObjectId(),
      userId: demoUserId,
      name: "Cash Wallet",
      type: "CASH",
      openingBalance: toDecimal128(openingBalances.cash),
      currentBalance: toDecimal128(openingBalances.cash),
      baselineBalance: toDecimal128(openingBalances.cash),
      baselineDate: seedStartDate,
      syncEnabled: true,
      allowOverdraft: false,
      currency: "INR",
      isLiquid: true,
      isActive: true,
      notes: "Physical wallet & daily pocket cash (Demo)",
      lastReconciledAt: seedStartDate,
    },
  };

  const ledgerTransactions = [];
  for (const key of ["hdfc", "sbi", "cash"]) {
    const acc = accounts[key];
    const openBal = openingBalances[key];
    ledgerTransactions.push({
      _id: new mongoose.Types.ObjectId(),
      userId: demoUserId,
      transactionType: "OPENING_BALANCE",
      date: seedStartDate,
      amount: toDecimal128(openBal),
      accountId: acc._id,
      syncWithAccount: true,
      balanceSynced: true,
      accountBalanceBefore: toDecimal128(0),
      accountBalanceAfter: toDecimal128(openBal),
      category: "Other",
      label: `Opening Balance (${acc.name})`,
      notes: acc.notes,
      source: "SYSTEM_RECONCILE",
      appliedEffects: [],
      isDeleted: false,
    });
  }

  const splitsMap = {
    priya: {
      _id: new mongoose.Types.ObjectId(),
      userId: demoUserId,
      borrowerName: "Priya Sharma",
      amount: toDecimal128(3500),
      settledAmount: toDecimal128(0),
      status: "PENDING",
      dueDate: new Date(now.getFullYear(), now.getMonth(), Math.min(28, now.getDate() + 7)),
      notes: "Coorg Weekend Homestay Split",
      settlements: [],
      isDeleted: false,
    },
    rahul: {
      _id: new mongoose.Types.ObjectId(),
      userId: demoUserId,
      borrowerName: "Rahul Verma",
      amount: toDecimal128(3000),
      settledAmount: toDecimal128(0),
      status: "PENDING",
      dueDate: new Date(now.getFullYear(), now.getMonth() + 1, 5),
      notes: "Concert Tickets Group Share",
      settlements: [],
      isDeleted: false,
    },
    kabir: {
      _id: new mongoose.Types.ObjectId(),
      userId: demoUserId,
      borrowerName: "Kabir Mehta",
      amount: toDecimal128(2000),
      settledAmount: toDecimal128(0),
      status: "PENDING",
      notes: "Team Lunch Split",
      settlements: [],
      isDeleted: false,
    },
  };

  const prevMonthPaidDate = makeMonthDate(now, -1, 18);
  const mkObligationDoc = (title, amount, dueDay, category) => {
    const nextDue = new Date(now.getFullYear(), now.getMonth(), Math.min(28, dueDay));
    if (nextDue <= now) nextDue.setMonth(nextDue.getMonth() + 1);
    return {
      _id: new mongoose.Types.ObjectId(),
      userId: demoUserId,
      accountId: accounts.hdfc._id,
      liabilityId: null,
      title,
      amount: toDecimal128(amount),
      dueDay,
      category,
      frequency: "MONTHLY",
      isActive: true,
      lastPaidDate: prevMonthPaidDate,
      lastPaidTransactionId: null,
      nextDueDate: nextDue,
    };
  };

  const obsMap = {
    rent: mkObligationDoc("House Rent", 14000, 2, "Rent"),
    electricity: mkObligationDoc("Electricity Bill", 1800, 5, "Utilities"),
    internet: mkObligationDoc("Fiber Broadband", 1000, 6, "Utilities"),
    mobile: mkObligationDoc("Mobile Postpaid Plan", 400, 7, "Utilities"),
    ott: mkObligationDoc("Streaming Subscriptions", 500, 8, "OTT"),
    gym: mkObligationDoc("Gym Membership", 1500, 25, "Health"),
    insurance: mkObligationDoc("Term Life & Health Policy", 1800, 26, "Utilities"),
    loanEmi: mkObligationDoc("Education Loan EMI", 5450, 28, "Other"),
  };

  const incomes = [];
  const expenses = [];
  const stocks = [];
  const mutualFunds = [];
  const fixedDeposits = [];
  const liabilities = [];
  const auditTrails = [];

  let loanDoc = null;

  const mutateMemAccount = (accKey, deltaAmount, appliedEffects) => {
    const prevP = runningPaise[accKey];
    const deltaP = toPaise(deltaAmount);
    const nextP = prevP + deltaP;
    if (nextP < 0) {
      throw new Error(`Demo compile underflow on ${accKey}: prev=${fromPaise(prevP)}, delta=${deltaAmount}`);
    }
    runningPaise[accKey] = nextP;
    const prevBal = fromPaise(prevP);
    const nextBal = fromPaise(nextP);
    appliedEffects.push({
      targetCollection: "Account",
      targetId: accounts[accKey]._id,
      field: "currentBalance",
      delta: toDecimal128(deltaAmount),
      previousValue: toDecimal128(prevBal),
      newValue: toDecimal128(nextBal),
    });
    return { previousBalance: prevBal, newBalance: nextBal };
  };

  const defaultLabels = {
    INCOME: "Income",
    EXPENSE: "Expense",
    TRANSFER: "Account Transfer",
    INVESTMENT_BUY: "Investment Purchase",
    LOAN_RECEIVED: "Loan Received",
    LOAN_REPAYMENT: "Loan Repayment",
    DEBT_REPAYMENT_RECEIVED: "Peer Debt Repayment",
  };

  for (const t of txns) {
    const ledgerId = new mongoose.Types.ObjectId();
    const appliedEffects = [];
    const txnDate = new Date(t.date);
    let txnAmount = fromPaise(toPaise(t.amount));
    const loanPrincipal = fromPaise(toPaise(t.principalAmount || 0));
    const loanInterest = fromPaise(toPaise(t.interestAmount || 0));

    let type = t.transactionType;
    let expenseId = null;
    let incomeId = null;
    let obligationId = null;
    let resolvedSplitId = t.splitKey ? splitsMap[t.splitKey]._id : null;
    let resolvedLiabilityId = t.usesLoanId && loanDoc ? loanDoc._id : null;
    let resolvedHoldingId = null;
    let resolvedHoldingType = t.holdingType || null;
    let accountBefore = null;
    let accountAfter = null;
    let toAccountBefore = null;
    let toAccountAfter = null;
    let category = t.category || "Other";
    let expenseType = t.expenseType || null;
    let label = t.label || "";
    let notes = t.notes || "";
    let source = "IMPORT";

    const acc = accounts[t.accountKey];
    const destAcc = t.toAccountKey ? accounts[t.toAccountKey] : null;

    if (t.isObligationPay) {
      type = "EXPENSE";
      const ob = obsMap[t.obligationKey];
      obligationId = ob._id;
      category = ob.category || "Utilities";
      expenseType = "need";
      label = `Bill: ${ob.title}`;
      notes = `${t.label} (Demo cycle paid)`;
      source = "OBLIGATION_PAY";

      const mut = mutateMemAccount(t.accountKey, -txnAmount, appliedEffects);
      accountBefore = toDecimal128(mut.previousBalance);
      accountAfter = toDecimal128(mut.newBalance);

      expenseId = new mongoose.Types.ObjectId();
      expenses.push({
        _id: expenseId,
        userId: demoUserId,
        date: txnDate,
        category,
        label,
        amount: txnAmount,
        type: "need",
        notes,
        accountId: acc._id,
        obligationId: ob._id,
        splitExpenseId: null,
        ledgerTransactionId: ledgerId,
        source,
        externalReference: "",
        merchant: "",
        paymentMethod: "OTHER",
        syncWithAccount: true,
        balanceSynced: true,
        syncedAmount: toDecimal128(-txnAmount),
        idempotencyKey: `seed_${demoUserId}_${t.key}`,
        isDeleted: false,
      });

      const nextDue = new Date(txnDate);
      nextDue.setMonth(nextDue.getMonth() + 1);
      const maxDays = new Date(nextDue.getFullYear(), nextDue.getMonth() + 1, 0).getDate();
      nextDue.setDate(Math.min(ob.dueDay || 1, maxDays));
      ob.lastPaidDate = txnDate;
      ob.lastPaidTransactionId = expenseId;
      ob.nextDueDate = nextDue;
    } else if (type === "EXPENSE") {
      const mut = mutateMemAccount(t.accountKey, -txnAmount, appliedEffects);
      accountBefore = toDecimal128(mut.previousBalance);
      accountAfter = toDecimal128(mut.newBalance);

      expenseId = new mongoose.Types.ObjectId();
      expenseType = t.expenseType === "want" ? "want" : "need";
      expenses.push({
        _id: expenseId,
        userId: demoUserId,
        date: txnDate,
        category,
        label: (label || t.merchant || "Expense").trim(),
        amount: txnAmount,
        type: expenseType,
        notes,
        accountId: acc._id,
        obligationId: null,
        splitExpenseId: null,
        ledgerTransactionId: ledgerId,
        source,
        externalReference: "",
        merchant: t.merchant ? String(t.merchant).trim() : "",
        paymentMethod: t.paymentMethod || "OTHER",
        syncWithAccount: true,
        balanceSynced: true,
        syncedAmount: toDecimal128(-txnAmount),
        idempotencyKey: `seed_${demoUserId}_${t.key}`,
        isDeleted: false,
      });
    } else if (type === "INCOME") {
      category = "Savings";
      const mut = mutateMemAccount(t.accountKey, txnAmount, appliedEffects);
      accountBefore = toDecimal128(mut.previousBalance);
      accountAfter = toDecimal128(mut.newBalance);

      incomeId = new mongoose.Types.ObjectId();
      incomes.push({
        _id: incomeId,
        userId: demoUserId,
        date: txnDate,
        source: (label || "Income").trim(),
        amount: txnAmount,
        incomeType: t.incomeType || "OTHER",
        accountId: acc._id,
        ledgerTransactionId: ledgerId,
        notes,
        syncWithAccount: true,
        balanceSynced: true,
        syncedAmount: toDecimal128(txnAmount),
        idempotencyKey: `seed_${demoUserId}_${t.key}`,
        isDeleted: false,
      });
    } else if (type === "TRANSFER") {
      const fromMut = mutateMemAccount(t.accountKey, -txnAmount, appliedEffects);
      const toMut = mutateMemAccount(t.toAccountKey, txnAmount, appliedEffects);
      accountBefore = toDecimal128(fromMut.previousBalance);
      accountAfter = toDecimal128(fromMut.newBalance);
      toAccountBefore = toDecimal128(toMut.previousBalance);
      toAccountAfter = toDecimal128(toMut.newBalance);
    } else if (type === "INVESTMENT_BUY") {
      const mut = mutateMemAccount(t.accountKey, -txnAmount, appliedEffects);
      accountBefore = toDecimal128(mut.previousBalance);
      accountAfter = toDecimal128(mut.newBalance);

      const hd = t.holdingDetails || {};
      const hType = (t.holdingType || "STOCK").toUpperCase();
      resolvedHoldingType = hType;

      if (hType === "STOCK") {
        const qty = Number(hd.qty || 1);
        const avgPrice = hd.avgPrice ? Number(hd.avgPrice) : fromPaise(Math.round((txnAmount / qty) * 100));
        const stockDoc = {
          _id: new mongoose.Types.ObjectId(),
          userId: demoUserId,
          ticker: String(hd.ticker || label || "ASSET").toUpperCase().trim(),
          companyName: hd.companyName || "",
          qty,
          avgPrice,
          cmp: Number(hd.cmp || avgPrice),
          sector: hd.sector || "Others",
          exchange: hd.exchange || "NSE",
          buyDate: txnDate,
          linkedAccountId: acc._id,
          isDeleted: false,
        };
        stocks.push(stockDoc);
        resolvedHoldingId = stockDoc._id;
        appliedEffects.push({ targetCollection: "Stock", targetId: stockDoc._id, field: "CREATED", delta: toDecimal128(qty) });
      } else if (hType === "MUTUAL_FUND") {
        const units = Number(hd.units || 100);
        const navAtBuy = hd.navAtBuy ? Number(hd.navAtBuy) : txnAmount / units;
        const mfDoc = {
          _id: new mongoose.Types.ObjectId(),
          userId: demoUserId,
          name: (hd.name || label || "Mutual Fund").trim(),
          amcName: hd.amcName || "",
          type: hd.mfType || "Equity",
          invested: txnAmount,
          units,
          navAtBuy,
          currentNav: Number(hd.currentNav || navAtBuy),
          startDate: txnDate,
          sipAmount: Number(hd.sipAmount || 0),
          linkedAccountId: acc._id,
          isDeleted: false,
        };
        mutualFunds.push(mfDoc);
        resolvedHoldingId = mfDoc._id;
        appliedEffects.push({ targetCollection: "MutualFund", targetId: mfDoc._id, field: "CREATED", delta: toDecimal128(txnAmount) });
      } else if (hType === "FIXED_DEPOSIT") {
        const fdDoc = {
          _id: new mongoose.Types.ObjectId(),
          userId: demoUserId,
          bank: (hd.bank || label || "Bank FD").trim(),
          principal: txnAmount,
          rate: Number(hd.rate || 7),
          tenure: Number(hd.tenure || 12),
          startDate: txnDate,
          linkedAccountId: acc._id,
          notes,
          isRedeemed: false,
          isDeleted: false,
        };
        fixedDeposits.push(fdDoc);
        resolvedHoldingId = fdDoc._id;
        appliedEffects.push({ targetCollection: "FixedDeposit", targetId: fdDoc._id, field: "CREATED", delta: toDecimal128(txnAmount) });
      }
    } else if (type === "LOAN_RECEIVED") {
      const ld = t.loanDetails || {};
      loanDoc = {
        _id: new mongoose.Types.ObjectId(),
        userId: demoUserId,
        name: (ld.name || label || "Loan Proceeds").trim(),
        type: ld.type || "PERSONAL_LOAN",
        lenderName: ld.lenderName || "",
        principalAmount: toDecimal128(txnAmount),
        outstandingPrincipal: toDecimal128(txnAmount),
        interestRate: Number(ld.interestRate || 0),
        monthlyEMI: toDecimal128(ld.monthlyEMI || 0),
        totalInterestPaid: toDecimal128(0),
        linkedAccountId: acc._id,
        startDate: txnDate,
        status: "ACTIVE",
        notes,
        isDeleted: false,
      };
      liabilities.push(loanDoc);
      resolvedLiabilityId = loanDoc._id;
      obsMap.loanEmi.liabilityId = loanDoc._id;
      appliedEffects.push({
        targetCollection: "Liability",
        targetId: loanDoc._id,
        field: "outstandingPrincipal",
        delta: toDecimal128(txnAmount),
      });

      const mut = mutateMemAccount(t.accountKey, txnAmount, appliedEffects);
      accountBefore = toDecimal128(mut.previousBalance);
      accountAfter = toDecimal128(mut.newBalance);
    } else if (type === "LOAN_REPAYMENT") {
      const currentOut = decimalToNumber(loanDoc.outstandingPrincipal);
      const effectivePrincipal = Math.min(currentOut, loanPrincipal);
      const totalOutflow = addMoney(effectivePrincipal, loanInterest);

      const mut = mutateMemAccount(t.accountKey, -totalOutflow, appliedEffects);
      accountBefore = toDecimal128(mut.previousBalance);
      accountAfter = toDecimal128(mut.newBalance);

      const nextOut = Math.max(0, subMoney(currentOut, effectivePrincipal));
      loanDoc.outstandingPrincipal = toDecimal128(nextOut);
      loanDoc.totalInterestPaid = toDecimal128(addMoney(decimalToNumber(loanDoc.totalInterestPaid), loanInterest));
      loanDoc.status = nextOut <= 0.01 ? "PAID_OFF" : "ACTIVE";
      resolvedLiabilityId = loanDoc._id;

      if (effectivePrincipal > 0) {
        appliedEffects.push({
          targetCollection: "Liability",
          targetId: loanDoc._id,
          field: "outstandingPrincipal",
          delta: toDecimal128(-effectivePrincipal),
        });
      }
      if (loanInterest > 0) {
        appliedEffects.push({
          targetCollection: "Liability",
          targetId: loanDoc._id,
          field: "totalInterestPaid",
          delta: toDecimal128(loanInterest),
        });
        expenseId = new mongoose.Types.ObjectId();
        expenses.push({
          _id: expenseId,
          userId: demoUserId,
          date: txnDate,
          category: "Other",
          label: `${label} (Interest)`,
          amount: loanInterest,
          type: "need",
          notes: `Loan interest portion (Principal repaid: ₹${effectivePrincipal})`,
          accountId: acc._id,
          ledgerTransactionId: ledgerId,
          source: "LOAN_INTEREST",
          syncWithAccount: false,
          balanceSynced: false,
          syncedAmount: toDecimal128(0),
          isDeleted: false,
        });
      }
      txnAmount = totalOutflow;
    } else if (type === "DEBT_REPAYMENT_RECEIVED") {
      const sp = splitsMap[t.splitKey];
      const totalDebt = decimalToNumber(sp.amount);
      const alreadySettled = decimalToNumber(sp.settledAmount);
      const remainingToSettle = Math.max(0, subMoney(totalDebt, alreadySettled));
      const effectiveSettle = Math.min(remainingToSettle, txnAmount);
      const newSettled = addMoney(alreadySettled, effectiveSettle);

      sp.settledAmount = toDecimal128(newSettled);
      sp.status = newSettled >= totalDebt - 0.001 ? "SETTLED" : "PARTIAL";
      sp.settlements.push({
        amount: toDecimal128(effectiveSettle),
        settledAt: txnDate,
        accountId: acc._id,
        ledgerTransactionId: ledgerId,
        notes: (notes || "Repayment received").trim(),
      });
      appliedEffects.push({
        targetCollection: "SplitExpense",
        targetId: sp._id,
        field: "settledAmount",
        delta: toDecimal128(effectiveSettle),
        settlementLedgerId: ledgerId,
      });

      const mut = mutateMemAccount(t.accountKey, effectiveSettle, appliedEffects);
      accountBefore = toDecimal128(mut.previousBalance);
      accountAfter = toDecimal128(mut.newBalance);
      txnAmount = effectiveSettle;
    }

    ledgerTransactions.push({
      _id: ledgerId,
      userId: demoUserId,
      transactionType: type,
      date: txnDate,
      amount: toDecimal128(txnAmount),
      principalAmount: toDecimal128(loanPrincipal),
      interestAmount: toDecimal128(loanInterest),
      accountId: acc._id,
      toAccountId: destAcc?._id || null,
      syncWithAccount: true,
      balanceSynced: true,
      accountBalanceBefore: accountBefore,
      accountBalanceAfter: accountAfter,
      toAccountBalanceBefore: toAccountBefore,
      toAccountBalanceAfter: toAccountAfter,
      category,
      expenseType: type === "EXPENSE" ? (expenseType === "want" ? "want" : "need") : null,
      label: (label || defaultLabels[type] || "Transaction").trim(),
      notes,
      source,
      idempotencyKey: `seed_${demoUserId}_${t.key}`,
      externalReference: "",
      expenseId,
      incomeId,
      obligationId,
      splitExpenseId: resolvedSplitId,
      liabilityId: resolvedLiabilityId,
      holdingType: resolvedHoldingType,
      holdingId: resolvedHoldingId,
      appliedEffects,
      isDeleted: false,
      version: 1,
    });

    auditTrails.push({
      userId: demoUserId,
      entityType: "LEDGER_TRANSACTION",
      entityId: ledgerId,
      action: "CREATE",
      afterState: {
        transactionType: type,
        amount: txnAmount,
        accountId: acc._id,
        toAccountId: destAcc?._id || null,
      },
      timestamp: txnDate,
    });
  }

  for (const key of ["hdfc", "sbi", "cash"]) {
    accounts[key].currentBalance = toDecimal128(fromPaise(runningPaise[key]));
  }

  const finalHdfc = fromPaise(runningPaise.hdfc);
  const finalSbi = fromPaise(runningPaise.sbi);
  const finalCash = fromPaise(runningPaise.cash);
  const liquidTotal = addMoney(addMoney(finalHdfc, finalSbi), finalCash);

  if (finalHdfc !== TARGET_BALANCES.hdfc || finalSbi !== TARGET_BALANCES.sbi || finalCash !== TARGET_BALANCES.cash) {
    throw new Error(
      `Compiled demo seed balance mismatch: hdfc=${finalHdfc}, sbi=${finalSbi}, cash=${finalCash}`
    );
  }

  const user = {
    userId: demoUserId,
    email: `${demoUserId}@demo.finflow.local`,
    displayName: "Demo User",
  };

  const budgetCycle = {
    userId: demoUserId,
    cycleStartDay: 1,
    monthlySavingsGoal: toDecimal128(25000),
    minSafetyBuffer: toDecimal128(30000),
    currency: "INR",
  };

  const financialFoundation = {
    userId: demoUserId,
    emergencyFundMonths: 6,
    milestones: {
      emergencyFund: { completed: true, answered: true, completedAt: seedStartDate, updatedAt: seedStartDate },
      healthInsurance: { completed: false, answered: true, completedAt: null, updatedAt: seedStartDate },
    },
    onboarding: { status: "COMPLETED", completedAt: seedStartDate, version: 1 },
  };

  const liquid = {
    userId: demoUserId,
    balance: liquidTotal,
    lastUpdated: now,
  };

  const savingsGoals = [
    {
      userId: demoUserId,
      name: "Emergency Fund",
      targetAmount: toDecimal128(150000),
      currentAmount: toDecimal128(90000),
      monthlyContribution: toDecimal128(5000),
      targetDate: new Date(now.getFullYear() + 1, now.getMonth(), 1),
      category: "Safety Net",
      status: "ACTIVE",
      notes: "6-month liquid reserve held across HDFC & SBI",
    },
    {
      userId: demoUserId,
      name: "New Laptop",
      targetAmount: toDecimal128(140000),
      currentAmount: toDecimal128(55000),
      monthlyContribution: toDecimal128(5000),
      targetDate: new Date(now.getFullYear() + 1, (now.getMonth() + 6) % 12, 1),
      category: "Electronics",
      status: "ACTIVE",
      notes: "Workstation upgrade target",
    },
    {
      userId: demoUserId,
      name: "International Vacation",
      targetAmount: toDecimal128(200000),
      currentAmount: toDecimal128(45000),
      monthlyContribution: toDecimal128(5000),
      targetDate: new Date(now.getFullYear() + 1, (now.getMonth() + 10) % 12, 1),
      category: "Travel",
      status: "ACTIVE",
      notes: "Annual holiday travel fund",
    },
    {
      userId: demoUserId,
      name: "Long-Term Wealth Creation",
      targetAmount: toDecimal128(1000000),
      currentAmount: toDecimal128(180000),
      monthlyContribution: toDecimal128(10000),
      targetDate: new Date(now.getFullYear() + 4, now.getMonth(), 1),
      category: "Wealth",
      status: "ACTIVE",
      notes: "Equity + Mutual Fund + FD compounding target",
    },
  ];

  return {
    openingBalances,
    txnsCount: txns.length,
    collections: {
      User: [user],
      BudgetCycle: [budgetCycle],
      FinancialFoundation: [financialFoundation],
      Account: Object.values(accounts),
      Liquid: [liquid],
      SplitExpense: Object.values(splitsMap),
      RecurringObligation: Object.values(obsMap),
      Liability: liabilities,
      Stock: stocks,
      MutualFund: mutualFunds,
      FixedDeposit: fixedDeposits,
      Income: incomes,
      Expense: expenses,
      LedgerTransaction: ledgerTransactions,
      AuditTrail: auditTrails,
      SavingsGoal: savingsGoals,
    },
  };
}

async function bulkInsertCollection(Model, docs) {
  if (!Model || !docs || docs.length === 0) return [];
  if (typeof Model.insertMany === "function") {
    return Model.insertMany(docs, { ordered: false });
  }
  return Model.create(docs);
}

/**
 * Seeds a completely isolated, self-consistent 6-month synthetic financial profile
 * for `demoUserId` using compiled parallel batch inserts and real FinFlow calculation engines.
 *
 * `options.reportMode`:
 *   - `"full"` (default): builds all 5 past CA reports + 2 affordability simulations before returning
 *   - `"fast"`: builds latest completed month CA report (-1) + 2 simulations in parallel (<300ms)
 *   - `"none"`: skips reports & simulations (for unit tests using custom minimal mock models)
 */
async function seedDemoSessionData(demoUserId, options = {}) {
  const models = options.models || defaultModels;
  const now = options.now ? new Date(options.now) : new Date();
  const isContextBound = models === defaultModels || getContextModel("User") === models.User;
  const reportMode = options.reportMode || (isContextBound ? "full" : "none");

  const compiled = buildCompiledDemoSeedDocs(demoUserId, now);

  // Execute all 16 collection batch inserts in one parallel wave
  const batchEntries = Object.entries(compiled.collections).filter(
    ([modelName, docs]) => docs.length > 0 && models[modelName]
  );
  await Promise.all(
    batchEntries.map(([modelName, docs]) => bulkInsertCollection(models[modelName], docs))
  );

  // Generate sample Purchase Simulations + Monthly CA Reports using real FinFlow engines
  const canRunServices = Boolean(options.reportService?.generateMonthlyReport || isContextBound);
  if (canRunServices && reportMode !== "none") {
    const genReport = options.reportService?.generateMonthlyReport || generateMonthlyReport;
    const simInputs = [
      { productName: "Noise-Cancelling Headphones", amount: 18000, category: "Electronics", priority: "Optional", paymentMethod: "FULL_PAYMENT" },
      { productName: "MacBook Pro 14 M4", amount: 165000, category: "Electronics", priority: "Important", paymentMethod: "EMI", downPayment: 35000, annualInterestRate: 12, tenureMonths: 12, processingFees: 1500 },
    ];

    const simPromise = Promise.all(
      simInputs.map((input) =>
        analyzeAffordability(demoUserId, input).catch((err) => {
          console.warn("Demo simulation seed notice:", err.message);
          return null;
        })
      )
    ).then(async (analyses) => {
      const validSims = analyses.filter(Boolean).map((a) => ({ userId: demoUserId, ...a }));
      if (validSims.length > 0) {
        await bulkInsertCollection(models.PurchaseSimulation, validSims);
      }
    });

    if (reportMode === "fast") {
      // Critical path: only latest completed month (-1) report in parallel with simulations
      const latestDt = new Date(now.getFullYear(), now.getMonth() - 1, 1);
      await Promise.all([
        simPromise,
        genReport(demoUserId, latestDt.getFullYear(), latestDt.getMonth() + 1, true),
      ]);
    } else {
      // Full pre-warm: build all 5 historical months sequentially (-5 -> -1 for month-over-month deltas) alongside simulations
      const reportsPromise = (async () => {
        for (let mOffset = -5; mOffset <= -1; mOffset += 1) {
          const dt = new Date(now.getFullYear(), now.getMonth() + mOffset, 1);
          await genReport(demoUserId, dt.getFullYear(), dt.getMonth() + 1, true);
        }
      })();
      await Promise.all([simPromise, reportsPromise]);
    }
  }

  const netWorth = await calculateNetWorth(demoUserId, now, { models });
  return {
    demoUserId,
    openingBalances: compiled.openingBalances,
    netWorth,
    seededTransactions: compiled.txnsCount,
  };
}

module.exports = {
  TARGET_BALANCES,
  makeMonthDate,
  buildDeterministicSeedPlan,
  buildCompiledDemoSeedDocs,
  seedDemoSessionData,
};
