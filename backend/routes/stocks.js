const router = require("express").Router();
const { Stock } = require("../models");
const ledgerService = require("../services/financialLedgerService");
const { isDemoContext } = require("../services/dbContext");
const dotenv = require("dotenv");
dotenv.config();

const toPositiveNumber = (value) => {
  const num = Number(value);
  return Number.isFinite(num) && num > 0 ? num : null;
};

router.get("/", async (req, res) => {
  try {
    const USER = req.auth.userId;
    const stocks = await Stock.find({ userId: USER, isDeleted: { $ne: true } }).sort({ ticker: 1 });
    res.json(stocks);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

router.post("/", async (req, res) => {
  try {
    const USER = req.auth.userId;
    const stockData = { ...req.body };
    const keyword = stockData.ticker;
    const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

    if (!isDemoContext() && process.env.ALPHA_VANTAGE_API_KEY && keyword) {
      try {
        const tickerResponse = await fetch(
          `https://www.alphavantage.co/query?function=SYMBOL_SEARCH&keywords=${keyword}&apikey=${process.env.ALPHA_VANTAGE_API_KEY}`
        );
        const tickerData = await tickerResponse.json();

        if (tickerData["bestMatches"]?.length) {
          const tickerResult = tickerData["bestMatches"].filter(
            (m) => m["4. region"]?.includes("India") && m["2. name"]?.toLowerCase().includes(keyword.toLowerCase())
          );
          if (tickerResult.length) {
            stockData.ticker = tickerResult[0]["1. symbol"].toUpperCase();
            stockData.companyName = tickerResult[0]["2. name"];
          }
        }

        await sleep(1000);

        const cmpResponse = await fetch(
          `https://www.alphavantage.co/query?function=GLOBAL_QUOTE&symbol=${stockData.ticker}&apikey=${process.env.ALPHA_VANTAGE_API_KEY}`
        );
        const cmpData = await cmpResponse.json();
        const fetchedCmp = toPositiveNumber(cmpData["Global Quote"]?.["05. price"]);
        if (fetchedCmp !== null) {
          stockData.cmp = fetchedCmp;
        }
      } catch (apiErr) {
        console.warn("AlphaVantage stock lookup notice:", apiErr.message);
      }
    }

    if (!stockData.cmp) {
      stockData.cmp = toPositiveNumber(stockData.avgPrice) || Number(stockData.avgPrice) || 0;
    }

    if (!stockData.ticker || !stockData.qty || !stockData.avgPrice) {
      return res.status(400).json({ error: "Ticker, quantity, and avgPrice are required" });
    }

    // If user wants to debit a bank account for this investment purchase, execute via ledger transaction
    if (stockData.syncWithAccount && stockData.accountId) {
      const totalCost = Number(stockData.qty) * Number(stockData.avgPrice);
      const txnResult = await ledgerService.createTransaction(USER, {
        transactionType: "INVESTMENT_BUY",
        date: stockData.buyDate || new Date(),
        amount: totalCost,
        accountId: stockData.accountId,
        syncWithAccount: true,
        confirmBaseline: Boolean(stockData.confirmBaseline),
        holdingType: "STOCK",
        label: `Buy Stock: ${String(stockData.ticker).toUpperCase()}`,
        notes: stockData.notes || "",
        idempotencyKey: stockData.idempotencyKey || req.headers["idempotency-key"] || "",
        holdingDetails: {
          ticker: stockData.ticker,
          companyName: stockData.companyName,
          qty: Number(stockData.qty),
          avgPrice: Number(stockData.avgPrice),
          cmp: Number(stockData.cmp),
          sector: stockData.sector || "Others",
          exchange: stockData.exchange || "NSE",
        },
      });
      const created = await Stock.findOne({ _id: txnResult.ledgerTransaction?.holdingId, userId: USER });
      return res.status(201).json(created);
    }

    const stock = await Stock.create({
      ...stockData,
      userId: USER,
      linkedAccountId: stockData.accountId || null,
      isDeleted: false,
    });
    res.status(201).json(stock);
  } catch (e) {
    res.status(e.status || 400).json({ error: e.message, code: e.code });
  }
});

// POST /api/stocks/:id/sell - Sell stock shares and credit bank account
router.post("/:id/sell", async (req, res) => {
  try {
    const USER = req.auth.userId;
    const {
      qty,
      sellPrice,
      amount,
      accountId = null,
      syncWithAccount = true,
      date = new Date(),
      notes = "",
      confirmBaseline = false,
      idempotencyKey = "",
    } = req.body;

    const stock = await Stock.findOne({ _id: req.params.id, userId: USER, isDeleted: { $ne: true } });
    if (!stock) return res.status(404).json({ error: "Stock holding not found" });

    const sellQty = qty !== undefined ? Number(qty) : stock.qty;
    const price = sellPrice !== undefined ? Number(sellPrice) : Number(stock.cmp || stock.avgPrice);
    const proceeds = amount !== undefined ? Number(amount) : sellQty * price;

    const result = await ledgerService.createTransaction(USER, {
      transactionType: "INVESTMENT_SALE",
      date,
      amount: proceeds,
      accountId: accountId || null,
      syncWithAccount: Boolean(accountId && syncWithAccount),
      confirmBaseline,
      holdingType: "STOCK",
      holdingId: stock._id,
      holdingDetails: { qty: sellQty, sellPrice: price },
      label: `Sell Stock: ${stock.ticker}`,
      notes,
      idempotencyKey: idempotencyKey || req.headers["idempotency-key"] || "",
    });

    const updatedStock = await Stock.findOne({ _id: stock._id, userId: USER });
    res.json({ success: true, stock: updatedStock, ledgerTransaction: result.ledgerTransaction });
  } catch (e) {
    res.status(e.status || 400).json({ error: e.message, code: e.code });
  }
});

router.put("/:id", async (req, res) => {
  try {
    const USER = req.auth.userId;
    const updateData = { ...req.body };

    if (updateData.cmp !== undefined) {
      const cmpValue = toPositiveNumber(updateData.cmp);
      if (cmpValue === null) {
        return res.status(400).json({ error: "CMP must be a positive number" });
      }
      updateData.cmp = cmpValue;
    }

    const stock = await Stock.findOneAndUpdate(
      { _id: req.params.id, userId: USER, isDeleted: { $ne: true } },
      updateData,
      { new: true, runValidators: true }
    );
    if (!stock) return res.status(404).json({ error: "Not found" });
    res.json(stock);
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

router.patch("/:id/cmp", async (req, res) => {
  try {
    const USER = req.auth.userId;
    const cmpValue = toPositiveNumber(req.body.cmp);
    if (cmpValue === null) {
      return res.status(400).json({ error: "CMP must be a positive number" });
    }

    const stock = await Stock.findOneAndUpdate(
      { _id: req.params.id, userId: USER, isDeleted: { $ne: true } },
      { cmp: cmpValue },
      { new: true, runValidators: true }
    );
    if (!stock) return res.status(404).json({ error: "Not found" });
    res.json(stock);
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

// Soft delete preserving audit history
router.delete("/:id", async (req, res) => {
  try {
    const USER = req.auth.userId;
    const stock = await Stock.findOneAndUpdate(
      { _id: req.params.id, userId: USER, isDeleted: { $ne: true } },
      { $set: { isDeleted: true, deletedAt: new Date() } },
      { new: true }
    );
    if (!stock) return res.status(404).json({ error: "Not found" });
    res.json({ message: "Deleted", stock });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

router.get("/pl", async (req, res) => {
  try {
    const USER = req.auth.userId;
    const stocks = await Stock.find({ userId: USER, isDeleted: { $ne: true } });
    const pl = stocks.map((s) => ({
      ticker: s.ticker,
      qty: s.qty,
      avgPrice: s.avgPrice,
      cmp: s.cmp,
      investedValue: s.investedValue,
      currentValue: s.currentValue,
      pl: s.pl,
      plPct: s.plPct,
    }));
    const totalInvested = pl.reduce((a, b) => a + b.investedValue, 0);
    const totalCurrent = pl.reduce((a, b) => a + b.currentValue, 0);
    res.json({ holdings: pl, totalInvested, totalCurrent, totalPL: totalCurrent - totalInvested });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

module.exports = router;
