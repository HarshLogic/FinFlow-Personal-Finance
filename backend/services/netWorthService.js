const {
  Account,
  Liquid,
  Stock,
  MutualFund,
  FixedDeposit,
  OtherAsset,
  SplitExpense,
  Liability,
  decimalToNumber,
  toPaise,
  fromPaise,
} = require("../models");

/**
 * Computes accrued current value of a Fixed Deposit as of `asOfDate`.
 * Never counts future unearned interest beyond `asOfDate`.
 */
function calculateFDCurrentValue(fd, asOfDate = new Date()) {
  if (!fd || fd.isRedeemed || fd.isDeleted) return 0;
  const principal = Number(fd.principal || 0);
  if (principal <= 0) return 0;

  const rate = Number(fd.rate || 0);
  const tenureMonths = Number(fd.tenure || 0);
  const start = fd.startDate ? new Date(fd.startDate) : asOfDate;
  const ref = new Date(asOfDate);

  if (isNaN(start.getTime()) || ref <= start) {
    return fromPaise(toPaise(principal));
  }

  const maturityDate = new Date(start);
  maturityDate.setMonth(maturityDate.getMonth() + tenureMonths);

  const n = tenureMonths / 12;
  const compoundsPerYear = 4;
  const maturityAmount = Math.round(
    principal * Math.pow(1 + rate / (100 * compoundsPerYear), compoundsPerYear * n)
  );

  if (ref >= maturityDate) {
    return fromPaise(toPaise(maturityAmount));
  }

  const elapsedYears = Math.max(0, (ref.getTime() - start.getTime()) / (1000 * 60 * 60 * 24 * 365.25));
  const accrued = Math.round(
    principal * Math.pow(1 + rate / (100 * compoundsPerYear), compoundsPerYear * elapsedYears)
  );
  return fromPaise(toPaise(Math.min(maturityAmount, Math.max(principal, accrued))));
}

function calculateFDMaturityValue(fd) {
  if (!fd || fd.isRedeemed || fd.isDeleted) return 0;
  const principal = Number(fd.principal || 0);
  if (principal <= 0) return 0;
  const n = (Number(fd.tenure || 0)) / 12;
  const rate = Number(fd.rate || 0);
  return Math.round(principal * Math.pow(1 + rate / (100 * 4), 4 * n));
}

/**
 * Pure deterministic Net Worth computation engine.
 * Formula:
 *   Total Assets = Bank Balances + Cash Balances + Current Investment Values + Other Assets + Outstanding Receivables
 *   Net Worth = Total Assets - Outstanding Liabilities
 *
 * Double-counting safeguards:
 *  - Legacy Liquid collection is used ONLY when zero active Account records exist.
 *  - Fixed Deposits use current accrued value to date, NOT unearned future maturity interest.
 *  - Only active non-deleted holdings, receivables, and liabilities are counted.
 *  - Historical Income and Expense sums are NEVER re-added or subtracted on top of account balances.
 */
function computeNetWorthFromRecords({
  accounts = [],
  legacyLiquid = null,
  stocks = [],
  mutualFunds = [],
  fixedDeposits = [],
  otherAssets = [],
  splits = [],
  liabilities = [],
  asOfDate = new Date(),
} = {}) {
  // 1. Bank Balances & Cash / Wallets
  const activeAccounts = accounts.filter((a) => a && a.isActive !== false);

  let bankBalancesPaise = 0;
  let cashBalancesPaise = 0;
  let liquidBalancePaise = 0;
  let nonLiquidAccountsPaise = 0;

  if (activeAccounts.length > 0) {
    for (const acc of activeAccounts) {
      const balPaise = toPaise(decimalToNumber(acc.currentBalance));
      if (acc.type === "CASH" || acc.type === "WALLET") {
        cashBalancesPaise += balPaise;
      } else {
        bankBalancesPaise += balPaise;
      }
      if (acc.isLiquid !== false) {
        liquidBalancePaise += balPaise;
      } else {
        nonLiquidAccountsPaise += balPaise;
      }
    }
  } else if (legacyLiquid && Number(legacyLiquid.balance || 0) !== 0) {
    // Only read legacy Liquid balance if the user has NO Account documents
    const legacyPaise = toPaise(Number(legacyLiquid.balance || 0));
    cashBalancesPaise = legacyPaise;
    liquidBalancePaise = legacyPaise;
  }

  // 2. Current Investment Values
  const activeStocks = stocks.filter((s) => s && !s.isDeleted);
  let stockValuePaise = 0;
  let stockCostPaise = 0;
  for (const st of activeStocks) {
    const qty = Number(st.qty || 0);
    const avg = Number(st.avgPrice || 0);
    const cmp = Number(st.cmp || 0) > 0 ? Number(st.cmp) : avg;
    stockValuePaise += toPaise(qty * cmp);
    stockCostPaise += toPaise(qty * avg);
  }

  const activeMFs = mutualFunds.filter((m) => m && !m.isDeleted);
  let mfValuePaise = 0;
  let mfCostPaise = 0;
  for (const mf of activeMFs) {
    const invested = Number(mf.invested || 0);
    const units = Number(mf.units || 0);
    const nav = Number(mf.currentNav || 0) > 0 ? Number(mf.currentNav) : Number(mf.navAtBuy || 0);
    const val = units > 0 && nav > 0 ? units * nav : invested;
    mfValuePaise += toPaise(val);
    mfCostPaise += toPaise(invested);
  }

  const activeFDs = fixedDeposits.filter((fd) => fd && !fd.isDeleted && !fd.isRedeemed);
  let fdCurrentPaise = 0;
  let fdMaturityPaise = 0;
  let fdPrincipalPaise = 0;
  for (const fd of activeFDs) {
    fdCurrentPaise += toPaise(calculateFDCurrentValue(fd, asOfDate));
    fdMaturityPaise += toPaise(calculateFDMaturityValue(fd));
    fdPrincipalPaise += toPaise(Number(fd.principal || 0));
  }

  const investmentsCurrentPaise = stockValuePaise + mfValuePaise + fdCurrentPaise;
  const investmentsCostPaise = stockCostPaise + mfCostPaise + fdPrincipalPaise;

  // 3. Other Assets (Gold, Real Estate, PPF, Bonds, Crypto, etc.)
  const activeOtherAssets = otherAssets.filter((a) => a && !a.isDeleted);
  let otherAssetsPaise = 0;
  let otherAssetsCostPaise = 0;
  for (const asset of activeOtherAssets) {
    otherAssetsPaise += toPaise(decimalToNumber(asset.currentValue));
    otherAssetsCostPaise += toPaise(decimalToNumber(asset.investedValue));
  }

  // 4. Outstanding Receivables (Peer Splits - only unsettled remaining share)
  const activeSplits = splits.filter((sp) => sp && !sp.isDeleted && sp.status !== "SETTLED");
  let receivablesPaise = 0;
  for (const sp of activeSplits) {
    const origPaise = toPaise(decimalToNumber(sp.amount));
    const settledPaise = toPaise(decimalToNumber(sp.settledAmount));
    const rem = Math.max(0, origPaise - settledPaise);
    receivablesPaise += rem;
  }

  // 5. Total Assets
  const totalCashAndBankPaise = bankBalancesPaise + cashBalancesPaise;
  const totalAssetsPaise =
    totalCashAndBankPaise +
    investmentsCurrentPaise +
    otherAssetsPaise +
    receivablesPaise;

  // 6. Outstanding Liabilities (Loans, Credit Cards, Borrowing)
  const activeLiabilities = liabilities.filter(
    (l) => l && !l.isDeleted && l.status !== "PAID_OFF" && l.status !== "CLOSED"
  );
  let liabilitiesPaise = 0;
  let totalMonthlyLoanEMIPaise = 0;
  for (const lib of activeLiabilities) {
    const outPaise = Math.max(0, toPaise(decimalToNumber(lib.outstandingPrincipal)));
    liabilitiesPaise += outPaise;
    totalMonthlyLoanEMIPaise += Math.max(0, toPaise(decimalToNumber(lib.monthlyEMI)));
  }

  // 7. Net Worth = Total Assets - Outstanding Liabilities
  const netWorthPaise = totalAssetsPaise - liabilitiesPaise;

  const totalInvestmentCostPaise = investmentsCostPaise + otherAssetsCostPaise;
  const totalPLPaise =
    (stockValuePaise - stockCostPaise) +
    (mfValuePaise - mfCostPaise) +
    (fdCurrentPaise - fdPrincipalPaise) +
    (otherAssetsPaise - otherAssetsCostPaise);

  return {
    bankBalances: fromPaise(bankBalancesPaise),
    cashBalances: fromPaise(cashBalancesPaise),
    totalCashAndBank: fromPaise(totalCashAndBankPaise),
    liquidBalance: fromPaise(liquidBalancePaise),
    nonLiquidAccounts: fromPaise(nonLiquidAccountsPaise),
    stocks: {
      currentValue: fromPaise(stockValuePaise),
      investedCost: fromPaise(stockCostPaise),
      pl: fromPaise(stockValuePaise - stockCostPaise),
      count: activeStocks.length,
    },
    mutualFunds: {
      currentValue: fromPaise(mfValuePaise),
      investedCost: fromPaise(mfCostPaise),
      pl: fromPaise(mfValuePaise - mfCostPaise),
      count: activeMFs.length,
    },
    fixedDeposits: {
      currentValue: fromPaise(fdCurrentPaise),
      maturityValue: fromPaise(fdMaturityPaise),
      principal: fromPaise(fdPrincipalPaise),
      accruedInterest: fromPaise(fdCurrentPaise - fdPrincipalPaise),
      projectedInterest: fromPaise(fdMaturityPaise - fdPrincipalPaise),
      count: activeFDs.length,
    },
    otherAssets: {
      currentValue: fromPaise(otherAssetsPaise),
      investedCost: fromPaise(otherAssetsCostPaise),
      pl: fromPaise(otherAssetsPaise - otherAssetsCostPaise),
      count: activeOtherAssets.length,
    },
    currentInvestmentValues: fromPaise(investmentsCurrentPaise),
    outstandingReceivables: fromPaise(receivablesPaise),
    totalAssets: fromPaise(totalAssetsPaise),
    outstandingLiabilities: fromPaise(liabilitiesPaise),
    totalMonthlyLoanEMIs: fromPaise(totalMonthlyLoanEMIPaise),
    liabilitiesCount: activeLiabilities.length,
    netWorth: fromPaise(netWorthPaise),
    totalInvestmentCost: fromPaise(totalInvestmentCostPaise),
    totalInvestmentPL: fromPaise(totalPLPaise),
    accountsCount: activeAccounts.length,
    usingLegacyLiquid: activeAccounts.length === 0 && Boolean(legacyLiquid),
  };
}

/**
 * Fetches all balance-sheet records for `userId` and returns synchronized Net Worth breakdown.
 */
async function calculateNetWorth(userId, asOfDate = new Date(), options = {}) {
  const session = options.session || null;
  const models = options.models || {
    Account,
    Liquid,
    Stock,
    MutualFund,
    FixedDeposit,
    OtherAsset,
    SplitExpense,
    Liability,
  };

  const qOpts = session ? { session } : undefined;

  const [
    accounts,
    legacyLiquid,
    stocks,
    mutualFunds,
    fixedDeposits,
    otherAssets,
    splits,
    liabilities,
  ] = await Promise.all([
    models.Account.find({ userId, isActive: true }, null, qOpts),
    models.Liquid.findOne({ userId }, null, qOpts),
    models.Stock.find({ userId, isDeleted: { $ne: true } }, null, qOpts),
    models.MutualFund.find({ userId, isDeleted: { $ne: true } }, null, qOpts),
    models.FixedDeposit.find({ userId, isDeleted: { $ne: true }, isRedeemed: { $ne: true } }, null, qOpts),
    models.OtherAsset.find({ userId, isDeleted: { $ne: true } }, null, qOpts),
    models.SplitExpense.find({ userId, isDeleted: { $ne: true }, status: { $ne: "SETTLED" } }, null, qOpts),
    models.Liability.find({ userId, isDeleted: { $ne: true }, status: { $nin: ["PAID_OFF", "CLOSED"] } }, null, qOpts),
  ]);

  return computeNetWorthFromRecords({
    accounts,
    legacyLiquid,
    stocks,
    mutualFunds,
    fixedDeposits,
    otherAssets,
    splits,
    liabilities,
    asOfDate,
  });
}

module.exports = {
  calculateFDCurrentValue,
  calculateFDMaturityValue,
  computeNetWorthFromRecords,
  calculateNetWorth,
};
