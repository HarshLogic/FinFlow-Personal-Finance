const router = require("express").Router();
const { Expense } = require("../models");
const { calculateNetWorth } = require("../services/netWorthService");
const { getDashboardBootstrapData } = require("../services/dashboardBootstrapService");

// GET /api/summary/bootstrap - Single deduplicated Dashboard initialization payload
router.get("/bootstrap", async (req, res) => {
  try {
    const userId = req.auth.userId;
    const bootstrap = await getDashboardBootstrapData(userId);
    res.json({ success: true, ...bootstrap });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

router.get("/", async (req, res) => {
  try {
    const USER = req.auth.userId;

    const now = new Date();
    const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);
    const startOfNextMonth = new Date(now.getFullYear(), now.getMonth() + 1, 1);

    const [nw, monthlyExp] = await Promise.all([
      calculateNetWorth(USER, now),
      Expense.find({
        userId: USER,
        isDeleted: { $ne: true },
        date: { $gte: startOfMonth, $lt: startOfNextMonth },
      }),
    ]);

    const needSpend = monthlyExp
      .filter((e) => e.type === "need" && e.category !== "Savings")
      .reduce((sum, e) => sum + Number(e.amount || 0), 0);

    const wantSpend = monthlyExp
      .filter((e) => e.type === "want" && e.category !== "Savings")
      .reduce((sum, e) => sum + Number(e.amount || 0), 0);

    const totalAssets = nw.totalAssets || 0;
    const calcPct = (val) => (totalAssets > 0 ? ((val / totalAssets) * 100).toFixed(1) : "0.0");

    res.json({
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
    });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// GET /api/summary/projection?monthly=&rate=&years=
router.get("/projection", (req, res) => {
  try {
    const monthly = Number(req.query.monthly) || 10000;
    const rate = Number(req.query.rate) || 12;
    const years = Number(req.query.years) || 20;

    const r = rate / 100 / 12;
    const data = [];

    for (let y = 0; y <= years; y++) {
      const n = y * 12;
      const corpus = r === 0 ? monthly * n : (monthly * (Math.pow(1 + r, n) - 1)) / r;
      const invested = monthly * n;
      data.push({
        year: y,
        corpus: Math.round(corpus),
        invested: Math.round(invested),
        wealthGain: Math.round(corpus - invested),
      });
    }

    const final = data[years];
    res.json({
      params: { monthly, rate, years },
      projection: data,
      summary: {
        finalCorpus: final.corpus,
        totalInvested: final.invested,
        wealthCreated: final.wealthGain,
        multiplier: final.invested ? (final.corpus / final.invested).toFixed(2) : "0.00",
      },
    });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

module.exports = router;
