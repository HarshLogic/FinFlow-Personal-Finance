const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");

const baseModels = require("../models");
const { createFinancialLedgerService, LedgerError, applyAccountDelta } = require("../services/financialLedgerService");
const {
  calculateFDCurrentValue,
  computeNetWorthFromRecords,
  calculateNetWorth,
} = require("../services/netWorthService");
const { runBaselineMigration } = require("../migrations/001_ledger_baseline");

const {
  toPaise,
  fromPaise,
  addMoney,
  subMoney,
  toDecimal128,
  decimalToNumber,
} = baseModels;

function deepCloneBson(val) {
  if (val === null || val === undefined) return val;
  if (val instanceof Date) return new Date(val.getTime());
  if (val._bsontype === "ObjectId" || val instanceof mongoose.Types.ObjectId) {
    return new mongoose.Types.ObjectId(val.toString());
  }
  if (val._bsontype === "Decimal128" || val instanceof mongoose.Types.Decimal128) {
    return mongoose.Types.Decimal128.fromString(val.toString());
  }
  if (Array.isArray(val)) return val.map(deepCloneBson);
  if (typeof val === "object") {
    const out = {};
    for (const [k, v] of Object.entries(val)) {
      if (typeof v !== "function") out[k] = deepCloneBson(v);
    }
    return out;
  }
  return val;
}

function normalizeComparable(v) {
  if (v === null || v === undefined) return v;
  if (v instanceof Date) return v.getTime();
  if (v._bsontype === "ObjectId" || v instanceof mongoose.Types.ObjectId) return v.toString();
  if (v._bsontype === "Decimal128" || v instanceof mongoose.Types.Decimal128) return decimalToNumber(v);
  return v;
}

function getByPath(obj, path) {
  return path.split(".").reduce((acc, part) => (acc == null ? undefined : acc[part]), obj);
}

function setByPath(obj, path, value) {
  const parts = path.split(".");
  let cur = obj;
  for (let i = 0; i < parts.length - 1; i += 1) {
    if (!cur[parts[i]] || typeof cur[parts[i]] !== "object") cur[parts[i]] = {};
    cur = cur[parts[i]];
  }
  cur[parts[parts.length - 1]] = value;
}

function matchesFilter(doc, filter = {}) {
  for (const [key, cond] of Object.entries(filter)) {
    if (key === "$or") {
      if (!Array.isArray(cond) || !cond.some((sub) => matchesFilter(doc, sub))) return false;
      continue;
    }
    const rawVal = getByPath(doc, key);
    const val = normalizeComparable(rawVal);

    if (
      cond !== null &&
      typeof cond === "object" &&
      !Array.isArray(cond) &&
      !(cond instanceof Date) &&
      !cond._bsontype
    ) {
      for (const [op, opRaw] of Object.entries(cond)) {
        const opVal = normalizeComparable(opRaw);
        if (op === "$ne" && val === opVal) return false;
        if (op === "$gte" && !(Number(val) >= Number(opVal))) return false;
        if (op === "$lte" && !(Number(val) <= Number(opVal))) return false;
        if (op === "$gt" && !(Number(val) > Number(opVal))) return false;
        if (op === "$lt" && !(Number(val) < Number(opVal))) return false;
        if (op === "$in" && !(Array.isArray(opRaw) && opRaw.map(normalizeComparable).includes(val))) return false;
        if (op === "$nin" && Array.isArray(opRaw) && opRaw.map(normalizeComparable).includes(val)) return false;
        if (op === "$exists") {
          const exists = rawVal !== undefined;
          if (Boolean(opRaw) !== exists) return false;
        }
      }
    } else {
      const target = normalizeComparable(cond);
      if (val !== target) return false;
    }
  }
  return true;
}

function applyUpdateDoc(target, update) {
  if (update.$inc) {
    for (const [field, rawDelta] of Object.entries(update.$inc)) {
      const existing = getByPath(target, field);
      const isDec =
        (existing && existing._bsontype === "Decimal128") ||
        (rawDelta && rawDelta._bsontype === "Decimal128");
      const curNum = decimalToNumber(existing);
      const deltaNum = decimalToNumber(rawDelta);
      if (isDec) {
        setByPath(target, field, toDecimal128(addMoney(curNum, deltaNum)));
      } else {
        setByPath(target, field, curNum + deltaNum);
      }
    }
  }
  if (update.$set) {
    for (const [field, val] of Object.entries(update.$set)) {
      setByPath(target, field, deepCloneBson(val));
    }
  }
  if (update.$push) {
    for (const [field, val] of Object.entries(update.$push)) {
      const arr = Array.isArray(getByPath(target, field)) ? getByPath(target, field) : [];
      arr.push(deepCloneBson(val));
      setByPath(target, field, arr);
    }
  }
}

/**
 * Stateful Transactional In-Memory Store modeling real Mongoose Collections,
 * Decimal128 storage, atomic conditional findOneAndUpdate, and ACID rollback.
 */
function createTransactionalStore(options = {}) {
  const { yieldBeforeUpdateMs = 0, serializeTransactions = true } = options;

  const collections = {
    Account: [],
    Liquid: [],
    Expense: [],
    Income: [],
    Stock: [],
    MutualFund: [],
    FixedDeposit: [],
    OtherAsset: [],
    SplitExpense: [],
    Liability: [],
    LedgerTransaction: [],
    BalanceAdjustment: [],
    AuditTrail: [],
    RecurringObligation: [],
    MonthlyFinancialReport: [],
    MerchantMapping: [],
  };

  const defaultsByCollection = {
    Account: () => ({ isActive: true, isLiquid: true, syncEnabled: true, allowOverdraft: false, version: 0, createdAt: new Date() }),
    Expense: () => ({ isDeleted: false, syncWithAccount: false, balanceSynced: false, syncedAmount: toDecimal128(0), createdAt: new Date() }),
    Income: () => ({ isDeleted: false, syncWithAccount: false, balanceSynced: false, syncedAmount: toDecimal128(0), createdAt: new Date() }),
    Stock: () => ({ isDeleted: false, qty: 0, avgPrice: 0, cmp: 0, createdAt: new Date() }),
    MutualFund: () => ({ isDeleted: false, units: 0, invested: 0, navAtBuy: 0, currentNav: 0, createdAt: new Date() }),
    FixedDeposit: () => ({ isDeleted: false, isRedeemed: false, createdAt: new Date() }),
    OtherAsset: () => ({ isDeleted: false, investedValue: toDecimal128(0), currentValue: toDecimal128(0), createdAt: new Date() }),
    SplitExpense: () => ({ isDeleted: false, status: "PENDING", settledAmount: toDecimal128(0), settlements: [], createdAt: new Date() }),
    Liability: () => ({ isDeleted: false, status: "ACTIVE", totalInterestPaid: toDecimal128(0), monthlyEMI: toDecimal128(0), createdAt: new Date() }),
    LedgerTransaction: () => ({ isDeleted: false, appliedEffects: [], createdAt: new Date() }),
    BalanceAdjustment: () => ({ createdAt: new Date() }),
    AuditTrail: () => ({ createdAt: new Date() }),
    RecurringObligation: () => ({ isActive: true, dueDay: 1, createdAt: new Date() }),
    Liquid: () => ({ balance: 0, lastUpdated: new Date() }),
    MonthlyFinancialReport: () => ({ isOutdated: false }),
    MerchantMapping: () => ({}),
  };

  function wrapDoc(name, raw) {
    if (!raw) return null;
    const storeArr = collections[name];
    raw.save = async function save() {
      const idx = storeArr.findIndex((d) => String(d._id) === String(raw._id));
      const clean = deepCloneBson(raw);
      if (idx >= 0) storeArr[idx] = clean;
      else storeArr.push(clean);
      return wrapDoc(name, storeArr[idx >= 0 ? idx : storeArr.length - 1]);
    };
    return raw;
  }

  function makeQuery(name, filter = {}) {
    const state = {
      sortSpec: null,
      skipCount: 0,
      limitCount: null,
      populates: [],
    };
    const execute = async () => {
      let rows = collections[name].filter((d) => matchesFilter(d, filter)).map(deepCloneBson);
      if (state.sortSpec) {
        const entries = Object.entries(state.sortSpec);
        rows.sort((a, b) => {
          for (const [k, dir] of entries) {
            const av = normalizeComparable(getByPath(a, k)) || 0;
            const bv = normalizeComparable(getByPath(b, k)) || 0;
            if (av !== bv) return (av > bv ? 1 : -1) * dir;
          }
          return 0;
        });
      }
      if (state.skipCount > 0) rows = rows.slice(state.skipCount);
      if (state.limitCount !== null) rows = rows.slice(0, state.limitCount);
      for (const popField of state.populates) {
        for (const r of rows) {
          if (r[popField]) {
            const acc = collections.Account.find((a) => String(a._id) === String(r[popField]));
            if (acc) r[popField] = deepCloneBson(acc);
          }
        }
      }
      return rows.map((r) => wrapDoc(name, r));
    };

    const q = {
      sort(spec) {
        state.sortSpec = spec;
        return q;
      },
      skip(n) {
        state.skipCount = n;
        return q;
      },
      limit(n) {
        state.limitCount = n;
        return q;
      },
      populate(field) {
        state.populates.push(field);
        return q;
      },
      session() {
        return q;
      },
      select() {
        return q;
      },
      lean() {
        return q;
      },
      then(resolve, reject) {
        return execute().then(resolve, reject);
      },
    };
    return q;
  }

  function makeModel(name) {
    return {
      async create(docOrArr) {
        const isArr = Array.isArray(docOrArr);
        const list = isArr ? docOrArr : [docOrArr];
        const created = [];
        for (const item of list) {
          const base = defaultsByCollection[name] ? defaultsByCollection[name]() : {};
          const merged = {
            _id: item._id || new mongoose.Types.ObjectId(),
            ...base,
            ...deepCloneBson(item),
          };
          collections[name].push(merged);
          created.push(wrapDoc(name, deepCloneBson(merged)));
        }
        return isArr ? created : created[0];
      },
      find(filter = {}) {
        return makeQuery(name, filter);
      },
      async findOne(filter = {}) {
        if (yieldBeforeUpdateMs > 0) {
          await new Promise((r) => setTimeout(r, yieldBeforeUpdateMs));
        }
        const hit = collections[name].find((d) => matchesFilter(d, filter));
        return hit ? wrapDoc(name, deepCloneBson(hit)) : null;
      },
      async findOneAndUpdate(filter = {}, update = {}, opts = {}) {
        if (yieldBeforeUpdateMs > 0) {
          await new Promise((r) => setTimeout(r, yieldBeforeUpdateMs));
        }
        const idx = collections[name].findIndex((d) => matchesFilter(d, filter));
        if (idx === -1) {
          if (opts.upsert) {
            const created = {
              _id: new mongoose.Types.ObjectId(),
              ...(defaultsByCollection[name] ? defaultsByCollection[name]() : {}),
              ...deepCloneBson(filter),
            };
            applyUpdateDoc(created, update);
            collections[name].push(created);
            return wrapDoc(name, deepCloneBson(created));
          }
          return null;
        }
        const before = deepCloneBson(collections[name][idx]);
        applyUpdateDoc(collections[name][idx], update);
        const after = deepCloneBson(collections[name][idx]);
        return wrapDoc(name, opts.new ? after : before);
      },
      async updateMany(filter = {}, update = {}) {
        let modifiedCount = 0;
        for (const doc of collections[name]) {
          if (matchesFilter(doc, filter)) {
            applyUpdateDoc(doc, update);
            modifiedCount += 1;
          }
        }
        return { modifiedCount };
      },
      async countDocuments(filter = {}) {
        return collections[name].filter((d) => matchesFilter(d, filter)).length;
      },
    };
  }

  const models = {
    toPaise,
    fromPaise,
    addMoney,
    subMoney,
    toDecimal128,
    decimalToNumber,
  };
  for (const name of Object.keys(collections)) {
    models[name] = makeModel(name);
  }

  let txChain = Promise.resolve();
  async function runInTransaction(work) {
    const execTx = async () => {
      const snapshot = {};
      for (const [k, arr] of Object.entries(collections)) {
        snapshot[k] = arr.map(deepCloneBson);
      }
      const fakeSession = { id: new mongoose.Types.ObjectId().toString() };
      try {
        return await work(fakeSession);
      } catch (err) {
        // Atomic rollback of every collection on error
        for (const [k, savedArr] of Object.entries(snapshot)) {
          collections[k].length = 0;
          collections[k].push(...savedArr);
        }
        throw err;
      }
    };

    if (!serializeTransactions) {
      return execTx();
    }
    const resultPromise = txChain.then(execTx);
    txChain = resultPromise.catch(() => {});
    return resultPromise;
  }

  const ledger = createFinancialLedgerService({ models, runInTransaction });
  return { collections, models, ledger, runInTransaction };
}

describe("Centralized Financial Ledger, Bank Synchronization & Net Worth Engine", () => {
  const userId = "user_finflow_test_1";

  it("Scenario 1: Income recording with sync enabled increases bank balance cleanly", async () => {
    const { collections, models, ledger } = createTransactionalStore();
    const hdfc = await models.Account.create({
      userId,
      name: "HDFC Salary",
      type: "CHECKING",
      openingBalance: toDecimal128(25000),
      currentBalance: toDecimal128(25000),
      baselineBalance: toDecimal128(25000),
      baselineDate: new Date(),
      syncEnabled: true,
    });

    const incRes = await ledger.createTransaction(userId, {
      transactionType: "INCOME",
      amount: 75000,
      accountId: hdfc._id,
      syncWithAccount: true,
      label: "Monthly Salary",
      incomeType: "SALARY",
    });
    assert.equal(incRes.success, true);
    assert.equal(decimalToNumber(collections.Account[0].currentBalance), 100000);
    assert.equal(collections.Income.length, 1);
    assert.equal(collections.Income[0].balanceSynced, true);

    const nw = await calculateNetWorth(userId, new Date(), { models });
    assert.equal(nw.netWorth, 100000);
  });

  it("Scenario 2: Expense recording with sync enabled reduces bank balance and updates Net Worth accurately", async () => {
    const { collections, models, ledger } = createTransactionalStore();
    const hdfc = await models.Account.create({
      userId,
      name: "HDFC Salary",
      type: "CHECKING",
      openingBalance: toDecimal128(100000),
      currentBalance: toDecimal128(100000),
      baselineBalance: toDecimal128(100000),
      baselineDate: new Date(),
      syncEnabled: true,
    });

    const expRes = await ledger.createTransaction(userId, {
      transactionType: "EXPENSE",
      amount: 12500.55,
      accountId: hdfc._id,
      syncWithAccount: true,
      category: "Housing",
      expenseType: "need",
      label: "Rent Payment",
    });
    assert.equal(expRes.success, true);
    assert.equal(decimalToNumber(collections.Account[0].currentBalance), 87499.45);
    assert.equal(collections.Expense.length, 1);

    const nw = await calculateNetWorth(userId, new Date(), { models });
    assert.equal(nw.bankBalances, 87499.45);
    assert.equal(nw.totalAssets, 87499.45);
    assert.equal(nw.netWorth, 87499.45);
  });

  it("Scenario 3: Un-synced historical expense preserves bank balance and never double-counts Net Worth", async () => {
    const { collections, models, ledger } = createTransactionalStore();
    const sbi = await models.Account.create({
      userId,
      name: "SBI Savings",
      type: "SAVINGS",
      openingBalance: toDecimal128(50000),
      currentBalance: toDecimal128(50000),
      baselineDate: new Date(),
      syncEnabled: true,
    });

    await ledger.createTransaction(userId, {
      transactionType: "EXPENSE",
      amount: 4500,
      accountId: sbi._id,
      syncWithAccount: false,
      category: "Travel",
      label: "Old Flight Booking",
    });

    assert.equal(decimalToNumber(collections.Account[0].currentBalance), 50000);
    assert.equal(collections.Expense[0].syncWithAccount, false);
    assert.equal(collections.Expense[0].balanceSynced, false);

    const nw = await calculateNetWorth(userId, new Date(), { models });
    assert.equal(nw.netWorth, 50000);
  });

  it("Scenario 4: Edit transaction updates amount, toggles sync, and recalculates bank balance atomically without double application", async () => {
    const { collections, models, ledger } = createTransactionalStore();
    const acc = await models.Account.create({
      userId,
      name: "ICICI Checking",
      type: "CHECKING",
      openingBalance: toDecimal128(50000),
      currentBalance: toDecimal128(50000),
      baselineDate: new Date(),
      syncEnabled: true,
    });

    const created = await ledger.createTransaction(userId, {
      transactionType: "EXPENSE",
      amount: 10000,
      accountId: acc._id,
      syncWithAccount: true,
      category: "Shopping",
      label: "Monitor",
    });
    assert.equal(decimalToNumber(collections.Account[0].currentBalance), 40000);

    // Edit amount 10000 -> 6500: reversal (+10000) + new (-6500) = 43500
    await ledger.editTransaction(userId, created.ledgerTransaction._id, {
      amount: 6500,
      label: "Monitor Discounted",
    });
    assert.equal(decimalToNumber(collections.Account[0].currentBalance), 43500);
    assert.equal(collections.Expense[0].amount, 6500);
    assert.equal(collections.Expense[0].label, "Monitor Discounted");

    // Toggle syncWithAccount -> false: should refund 6500 back to 50000
    await ledger.editTransaction(userId, created.ledgerTransaction._id, {
      syncWithAccount: false,
    });
    assert.equal(decimalToNumber(collections.Account[0].currentBalance), 50000);
  });

  it("Scenario 5: Soft-delete reverses synced effect exactly once and blocks duplicate deletes", async () => {
    const { collections, models, ledger } = createTransactionalStore();
    const acc = await models.Account.create({
      userId,
      name: "Axis Bank",
      type: "CHECKING",
      openingBalance: toDecimal128(20000),
      currentBalance: toDecimal128(20000),
      baselineDate: new Date(),
      syncEnabled: true,
    });

    const created = await ledger.createTransaction(userId, {
      transactionType: "EXPENSE",
      amount: 3200,
      accountId: acc._id,
      syncWithAccount: true,
      category: "Dining",
      label: "Dinner",
    });
    assert.equal(decimalToNumber(collections.Account[0].currentBalance), 16800);

    const delRes = await ledger.deleteTransaction(userId, created.ledgerTransaction._id);
    assert.equal(delRes.success, true);
    assert.equal(decimalToNumber(collections.Account[0].currentBalance), 20000);
    assert.equal(collections.LedgerTransaction[0].isDeleted, true);
    assert.equal(collections.Expense[0].isDeleted, true);

    await assert.rejects(
      () => ledger.deleteTransaction(userId, created.ledgerTransaction._id),
      (err) => err instanceof LedgerError && err.code === "ALREADY_DELETED"
    );
    assert.equal(decimalToNumber(collections.Account[0].currentBalance), 20000);
  });

  it("Scenario 6: Changing linked bank account during edit credits Bank A and debits Bank B", async () => {
    const { collections, models, ledger } = createTransactionalStore();
    const bankA = await models.Account.create({
      userId,
      name: "Bank A",
      type: "CHECKING",
      currentBalance: toDecimal128(15000),
      openingBalance: toDecimal128(15000),
      baselineDate: new Date(),
      syncEnabled: true,
    });
    const bankB = await models.Account.create({
      userId,
      name: "Bank B",
      type: "SAVINGS",
      currentBalance: toDecimal128(30000),
      openingBalance: toDecimal128(30000),
      baselineDate: new Date(),
      syncEnabled: true,
    });

    const created = await ledger.createTransaction(userId, {
      transactionType: "EXPENSE",
      amount: 4000,
      accountId: bankA._id,
      syncWithAccount: true,
      category: "Groceries",
      label: "Supermarket",
    });
    assert.equal(decimalToNumber(collections.Account[0].currentBalance), 11000);
    assert.equal(decimalToNumber(collections.Account[1].currentBalance), 30000);

    await ledger.editTransaction(userId, created.ledgerTransaction._id, {
      accountId: bankB._id,
      amount: 5000,
    });

    assert.equal(decimalToNumber(collections.Account[0].currentBalance), 15000);
    assert.equal(decimalToNumber(collections.Account[1].currentBalance), 25000);
  });

  it("Scenario 7: Internal transfer shifts balance between accounts with zero Net Worth change and zero income/expense records", async () => {
    const { collections, models, ledger } = createTransactionalStore();
    const checking = await models.Account.create({
      userId,
      name: "Checking",
      type: "CHECKING",
      currentBalance: toDecimal128(40000),
      openingBalance: toDecimal128(40000),
      baselineDate: new Date(),
      syncEnabled: true,
    });
    const cashWallet = await models.Account.create({
      userId,
      name: "Cash Wallet",
      type: "CASH",
      currentBalance: toDecimal128(2000),
      openingBalance: toDecimal128(2000),
      baselineDate: new Date(),
      syncEnabled: true,
    });

    await ledger.createTransaction(userId, {
      transactionType: "TRANSFER",
      amount: 10000,
      accountId: checking._id,
      toAccountId: cashWallet._id,
      syncWithAccount: true,
      label: "ATM Withdrawal",
    });

    assert.equal(decimalToNumber(collections.Account[0].currentBalance), 30000);
    assert.equal(decimalToNumber(collections.Account[1].currentBalance), 12000);
    assert.equal(collections.Expense.length, 0);
    assert.equal(collections.Income.length, 0);

    const nw = await calculateNetWorth(userId, new Date(), { models });
    assert.equal(nw.bankBalances, 30000);
    assert.equal(nw.cashBalances, 12000);
    assert.equal(nw.netWorth, 42000);
  });

  it("Scenario 8: Investment purchase & sale keeps bank balance and holdings synchronized without double counting", async () => {
    const { collections, models, ledger } = createTransactionalStore();
    const bank = await models.Account.create({
      userId,
      name: "HDFC",
      type: "CHECKING",
      currentBalance: toDecimal128(100000),
      openingBalance: toDecimal128(100000),
      baselineDate: new Date(),
      syncEnabled: true,
    });

    // Buy 10 shares of TCS @ 1500 = 15,000 -> Bank drops to 85k, Net Worth remains 100k
    const buyStockRes = await ledger.createTransaction(userId, {
      transactionType: "INVESTMENT_BUY",
      amount: 15000,
      accountId: bank._id,
      syncWithAccount: true,
      holdingType: "STOCK",
      holdingDetails: { ticker: "TCS", qty: 10, avgPrice: 1500, cmp: 1500 },
    });
    const stockId = buyStockRes.ledgerTransaction.holdingId;
    assert.equal(decimalToNumber(collections.Account[0].currentBalance), 85000);
    assert.equal(collections.Stock[0].qty, 10);

    let nw = await calculateNetWorth(userId, new Date(), { models });
    assert.equal(nw.totalAssets, 100000);
    assert.equal(nw.netWorth, 100000);

    // Price appreciates from 1500 to 1800 -> Stock value 18000, Net Worth = 103000
    collections.Stock[0].cmp = 1800;
    nw = await calculateNetWorth(userId, new Date(), { models });
    assert.equal(nw.stocks.currentValue, 18000);
    assert.equal(nw.netWorth, 103000);

    // Buy FD Rs 20,000 -> Net Worth on day 0 must use principal 20,000, NOT unearned maturity value
    await ledger.createTransaction(userId, {
      transactionType: "INVESTMENT_BUY",
      amount: 20000,
      accountId: bank._id,
      syncWithAccount: true,
      holdingType: "FIXED_DEPOSIT",
      holdingDetails: { bank: "SBI FD", rate: 7.5, tenure: 36 },
      date: new Date(),
    });
    assert.equal(decimalToNumber(collections.Account[0].currentBalance), 65000);
    nw = await calculateNetWorth(userId, new Date(), { models });
    assert.equal(nw.fixedDeposits.currentValue, 20000);
    assert.ok(nw.fixedDeposits.maturityValue > 24000);
    assert.equal(nw.netWorth, 103000); // No unearned maturity inflation!

    // Sell all 10 shares of TCS for 18,000 -> Bank +18k = 83,000, Stock soft-deleted, Net Worth still 103,000 (no double count!)
    await ledger.createTransaction(userId, {
      transactionType: "INVESTMENT_SALE",
      amount: 18000,
      accountId: bank._id,
      syncWithAccount: true,
      holdingType: "STOCK",
      holdingId: stockId,
      holdingDetails: { qty: 10 },
    });
    assert.equal(decimalToNumber(collections.Account[0].currentBalance), 83000);
    assert.equal(collections.Stock[0].isDeleted, true);
    nw = await calculateNetWorth(userId, new Date(), { models });
    assert.equal(nw.stocks.currentValue, 0);
    assert.equal(nw.netWorth, 103000);
  });

  it("Scenario 9: Loan received is not income (Net Worth neutral) & Loan repayment splits principal vs interest accurately", async () => {
    const { collections, models, ledger } = createTransactionalStore();
    const bank = await models.Account.create({
      userId,
      name: "Kotak",
      type: "CHECKING",
      currentBalance: toDecimal128(50000),
      openingBalance: toDecimal128(50000),
      baselineDate: new Date(),
      syncEnabled: true,
    });

    // Borrow 100,000 -> Cash 150,000, Liability 100,000, Net Worth unchanged at 50,000!
    const loanRes = await ledger.createTransaction(userId, {
      transactionType: "LOAN_RECEIVED",
      amount: 100000,
      accountId: bank._id,
      syncWithAccount: true,
      loanDetails: { name: "Education Loan", type: "EDUCATION_LOAN", lenderName: "SBI", interestRate: 9 },
    });
    const liabilityId = loanRes.ledgerTransaction.liabilityId;
    assert.equal(decimalToNumber(collections.Account[0].currentBalance), 150000);
    assert.equal(collections.Income.length, 0);

    let nw = await calculateNetWorth(userId, new Date(), { models });
    assert.equal(nw.totalAssets, 150000);
    assert.equal(nw.outstandingLiabilities, 100000);
    assert.equal(nw.netWorth, 50000);

    // Repay Principal 20,000 + Interest 1,500 = Total Bank Outflow 21,500
    await ledger.createTransaction(userId, {
      transactionType: "LOAN_REPAYMENT",
      accountId: bank._id,
      syncWithAccount: true,
      liabilityId,
      principalAmount: 20000,
      interestAmount: 1500,
    });

    assert.equal(decimalToNumber(collections.Account[0].currentBalance), 128500);
    assert.equal(decimalToNumber(collections.Liability[0].outstandingPrincipal), 80000);
    assert.equal(decimalToNumber(collections.Liability[0].totalInterestPaid), 1500);
    // Interest expense is logged with syncWithAccount: false to avoid double debiting cash
    assert.equal(collections.Expense.length, 1);
    assert.equal(collections.Expense[0].amount, 1500);
    assert.equal(collections.Expense[0].syncWithAccount, false);

    // Net Worth drops strictly by the Rs 1,500 interest cost: 50,000 - 1,500 = 48,500
    nw = await calculateNetWorth(userId, new Date(), { models });
    assert.equal(nw.netWorth, 48500);
  });

  it("Scenario 10: Peer debt repayment settles receivable (partial, full, over-settlement blocked, delete reversal)", async () => {
    const { collections, models, ledger } = createTransactionalStore();
    const bank = await models.Account.create({
      userId,
      name: "HDFC",
      type: "CHECKING",
      currentBalance: toDecimal128(10000),
      openingBalance: toDecimal128(10000),
      baselineDate: new Date(),
      syncEnabled: true,
    });
    const split = await models.SplitExpense.create({
      userId,
      friendName: "Rohan",
      description: "Trip Hotel",
      amount: toDecimal128(3000),
      settledAmount: toDecimal128(0),
      status: "PENDING",
    });

    let nw = await calculateNetWorth(userId, new Date(), { models });
    assert.equal(nw.outstandingReceivables, 3000);
    assert.equal(nw.netWorth, 13000);

    // Partial settlement Rs 1,000
    const s1 = await ledger.createTransaction(userId, {
      transactionType: "DEBT_REPAYMENT_RECEIVED",
      amount: 1000,
      accountId: bank._id,
      syncWithAccount: true,
      splitExpenseId: split._id,
    });
    assert.equal(decimalToNumber(collections.Account[0].currentBalance), 11000);
    assert.equal(decimalToNumber(collections.SplitExpense[0].settledAmount), 1000);
    assert.equal(collections.SplitExpense[0].status, "PARTIAL");
    assert.equal(collections.Income.length, 0);

    nw = await calculateNetWorth(userId, new Date(), { models });
    assert.equal(nw.outstandingReceivables, 2000);
    assert.equal(nw.netWorth, 13000); // Asset swap: cash +1k, receivable -1k

    // Attempt over-settlement Rs 2,500 -> rejected
    await assert.rejects(
      () =>
        ledger.createTransaction(userId, {
          transactionType: "DEBT_REPAYMENT_RECEIVED",
          amount: 2500,
          accountId: bank._id,
          syncWithAccount: true,
          splitExpenseId: split._id,
        }),
      (err) => err instanceof LedgerError && err.code === "OVER_SETTLEMENT"
    );

    // Delete partial settlement -> bank returns to 10k, split returns to 0 PENDING
    await ledger.deleteTransaction(userId, s1.ledgerTransaction._id);
    assert.equal(decimalToNumber(collections.Account[0].currentBalance), 10000);
    assert.equal(decimalToNumber(collections.SplitExpense[0].settledAmount), 0);
    assert.equal(collections.SplitExpense[0].status, "PENDING");
  });

  it("Scenario 11: Manual balance adjustment creates immutable BalanceAdjustment & never classifies as income/expense", async () => {
    const { collections, models, ledger } = createTransactionalStore();
    const acc = await models.Account.create({
      userId,
      name: "SBI",
      type: "SAVINGS",
      currentBalance: toDecimal128(10000),
      openingBalance: toDecimal128(10000),
      baselineDate: new Date(),
      syncEnabled: true,
    });

    const adjRes = await ledger.adjustAccountBalance(userId, acc._id, {
      newActualBalance: 9450,
      reason: "Reconciled unlogged ATM fees",
    });

    assert.equal(adjRes.success, true);
    assert.equal(adjRes.adjustmentAmount, -550);
    assert.equal(decimalToNumber(collections.Account[0].currentBalance), 9450);
    assert.equal(collections.BalanceAdjustment.length, 1);
    assert.equal(decimalToNumber(collections.BalanceAdjustment[0].adjustmentAmount), -550);
    assert.equal(collections.Expense.length, 0);
    assert.equal(collections.Income.length, 0);

    // Audit records cannot be deleted
    await assert.rejects(
      () => ledger.deleteTransaction(userId, adjRes.ledgerTransaction._id),
      (err) => err instanceof LedgerError && err.code === "IMMUTABLE_AUDIT_RECORD"
    );
  });

  it("Scenario 12: Idempotency key replay & externalReference duplicate protection prevent double deduction", async () => {
    const { collections, models, ledger } = createTransactionalStore();
    const acc = await models.Account.create({
      userId,
      name: "HDFC",
      type: "CHECKING",
      currentBalance: toDecimal128(20000),
      openingBalance: toDecimal128(20000),
      baselineDate: new Date(),
      syncEnabled: true,
    });

    const first = await ledger.createTransaction(userId, {
      transactionType: "EXPENSE",
      amount: 1500,
      accountId: acc._id,
      syncWithAccount: true,
      category: "Food",
      label: "Lunch",
      idempotencyKey: "req-unique-001",
      externalReference: "UPI-REF-9991",
    });
    const replay = await ledger.createTransaction(userId, {
      transactionType: "EXPENSE",
      amount: 1500,
      accountId: acc._id,
      syncWithAccount: true,
      category: "Food",
      label: "Lunch",
      idempotencyKey: "req-unique-001",
    });

    assert.equal(first.idempotentReplay, false);
    assert.equal(replay.idempotentReplay, true);
    assert.equal(decimalToNumber(collections.Account[0].currentBalance), 18500);
    assert.equal(collections.Expense.length, 1);

    await assert.rejects(
      () =>
        ledger.createTransaction(userId, {
          transactionType: "EXPENSE",
          amount: 1500,
          accountId: acc._id,
          syncWithAccount: true,
          category: "Food",
          label: "Lunch Again",
          idempotencyKey: "req-unique-002",
          externalReference: "UPI-REF-9991",
        }),
      (err) => err instanceof LedgerError && err.code === "DUPLICATE_REFERENCE"
    );
    assert.equal(decimalToNumber(collections.Account[0].currentBalance), 18500);
  });

  it("Scenario 13: Simultaneous concurrent transactions preserve balance & atomic conditional $inc rejects overdraft race", async () => {
    // 1. Concurrent valid transactions serialized in ACID queue -> zero lost updates
    const { collections, models, ledger } = createTransactionalStore({ yieldBeforeUpdateMs: 2 });
    const acc = await models.Account.create({
      userId,
      name: "HDFC",
      type: "CHECKING",
      currentBalance: toDecimal128(10000),
      openingBalance: toDecimal128(10000),
      baselineDate: new Date(),
      syncEnabled: true,
    });

    await Promise.all([
      ledger.createTransaction(userId, {
        transactionType: "EXPENSE",
        amount: 3000,
        accountId: acc._id,
        syncWithAccount: true,
        label: "Concurrent 1",
      }),
      ledger.createTransaction(userId, {
        transactionType: "EXPENSE",
        amount: 2000,
        accountId: acc._id,
        syncWithAccount: true,
        label: "Concurrent 2",
      }),
    ]);
    assert.equal(decimalToNumber(collections.Account[0].currentBalance), 5000);

    // 2. Unserialized interleaved race on applyAccountDelta ($gte conditional CAS check):
    // Two simultaneous 4,000 debits against 5,000 balance -> one succeeds, one rejects INSUFFICIENT_FUNDS
    const raced = await Promise.allSettled([
      applyAccountDelta(models, userId, acc._id, -4000, { requireBaseline: false }),
      applyAccountDelta(models, userId, acc._id, -4000, { requireBaseline: false }),
    ]);

    const fulfilled = raced.filter((r) => r.status === "fulfilled");
    const rejected = raced.filter((r) => r.status === "rejected");
    assert.equal(fulfilled.length, 1);
    assert.equal(rejected.length, 1);
    assert.equal(rejected[0].reason.code, "INSUFFICIENT_FUNDS");
    assert.equal(decimalToNumber(collections.Account[0].currentBalance), 1000);
  });

  it("Scenario 14: Failed multi-step transaction rolls back cleanly with zero partial balance corruption", async () => {
    const { collections, models, ledger } = createTransactionalStore();
    const sourceAcc = await models.Account.create({
      userId,
      name: "Source Bank",
      type: "CHECKING",
      currentBalance: toDecimal128(25000),
      openingBalance: toDecimal128(25000),
      baselineDate: new Date(),
      syncEnabled: true,
    });
    const inactiveDest = await models.Account.create({
      userId,
      name: "Closed Bank",
      type: "SAVINGS",
      currentBalance: toDecimal128(1000),
      isActive: false,
      syncEnabled: true,
    });

    // Source debit succeeds inside tx, destination is inactive -> throws 404 -> full rollback
    await assert.rejects(
      () =>
        ledger.createTransaction(userId, {
          transactionType: "TRANSFER",
          amount: 10000,
          accountId: sourceAcc._id,
          toAccountId: inactiveDest._id,
          syncWithAccount: true,
        }),
      (err) => err instanceof LedgerError && err.code === "ACCOUNT_NOT_FOUND"
    );

    assert.equal(decimalToNumber(collections.Account[0].currentBalance), 25000);
    assert.equal(decimalToNumber(collections.Account[1].currentBalance), 1000);
    assert.equal(collections.LedgerTransaction.length, 0);
    assert.equal(collections.AuditTrail.length, 0);
  });

  it("Scenario 15: Baseline migration is idempotent, protects legacy balances & blocks un-baselined sync until confirmed", async () => {
    const { collections, models, ledger } = createTransactionalStore();
    const legacyAcc = await models.Account.create({
      userId,
      name: "Legacy HDFC",
      type: "CHECKING",
      currentBalance: toDecimal128(42000),
      syncEnabled: false,
    });
    // Legacy unlinked transactions pre-existing before centralized ledger
    await models.Expense.create({
      userId,
      amount: 1500,
      category: "Food",
      label: "Legacy Expense",
      date: new Date(),
    });
    await models.Income.create({
      userId,
      amount: 8000,
      source: "Legacy Freelance",
      date: new Date(),
    });

    // Before baseline migration, synced write is blocked with BASELINE_REQUIRED
    await assert.rejects(
      () =>
        ledger.createTransaction(userId, {
          transactionType: "EXPENSE",
          amount: 500,
          accountId: legacyAcc._id,
          syncWithAccount: true,
          label: "Blocked Pre-Baseline",
        }),
      (err) => err instanceof LedgerError && err.code === "BASELINE_REQUIRED"
    );

    // Run baseline migration twice -> 1st baselines 1 account, 2nd is completely idempotent
    const run1 = await runBaselineMigration({ models });
    const run2 = await runBaselineMigration({ models });

    assert.equal(run1.accountsBaselined, 1);
    assert.equal(run2.accountsBaselined, 0);
    assert.equal(run2.accountsAlreadyBaselined, 1);
    // Current balance untouched at 42000 (legacy 8k income / 1.5k expense never replayed!)
    assert.equal(decimalToNumber(collections.Account[0].currentBalance), 42000);
    assert.equal(collections.Account[0].syncEnabled, true);
    assert.equal(collections.Expense[0].balanceSynced, false);
    assert.equal(collections.Income[0].balanceSynced, false);

    // Now synced transactions proceed normally
    await ledger.createTransaction(userId, {
      transactionType: "EXPENSE",
      amount: 2000,
      accountId: legacyAcc._id,
      syncWithAccount: true,
      label: "Post-Baseline Spend",
    });
    assert.equal(decimalToNumber(collections.Account[0].currentBalance), 40000);
  });

  it("Scenario 16: Live balance preview, obligation sync, and Net Worth legacy Liquid double-count guard work end-to-end", async () => {
    const { collections, models, ledger } = createTransactionalStore();
    const hdfc = await models.Account.create({
      userId,
      name: "HDFC",
      type: "CHECKING",
      currentBalance: toDecimal128(30000),
      openingBalance: toDecimal128(30000),
      baselineDate: new Date(),
      syncEnabled: true,
    });
    // Legacy Liquid doc ALSO exists -> must NOT double count alongside Account docs!
    await models.Liquid.create({ userId, balance: 30000 });

    const previewExp = await ledger.previewTransactionEffect(userId, {
      transactionType: "EXPENSE",
      amount: 5000,
      accountId: hdfc._id,
      syncWithAccount: true,
    });
    assert.equal(previewExp.primaryAccount.previousBalance, 30000);
    assert.equal(previewExp.primaryAccount.expectedNewBalance, 25000);
    assert.equal(previewExp.primaryAccount.insufficientFunds, false);

    const previewOverdraft = await ledger.previewTransactionEffect(userId, {
      transactionType: "EXPENSE",
      amount: 35000,
      accountId: hdfc._id,
      syncWithAccount: true,
    });
    assert.equal(previewOverdraft.primaryAccount.insufficientFunds, true);
    assert.ok(previewOverdraft.warnings.length > 0);

    // Recurring Obligation pay sync
    const ob = await models.RecurringObligation.create({
      userId,
      title: "Internet Fiber",
      category: "Utilities",
      amount: toDecimal128(1199),
      accountId: hdfc._id,
      dueDay: 5,
    });
    const payRes = await ledger.payObligation(userId, ob._id, {
      accountId: hdfc._id,
      syncWithAccount: true,
    });
    assert.equal(payRes.success, true);
    assert.equal(decimalToNumber(collections.Account[0].currentBalance), 28801);
    assert.equal(collections.Expense.length, 1);

    // Net Worth ignores stale legacy Liquid=30000 because active Account docs exist
    const nw = await calculateNetWorth(userId, new Date(), { models });
    assert.equal(nw.usingLegacyLiquid, false);
    assert.equal(nw.bankBalances, 28801);
    assert.equal(nw.netWorth, 28801);

    // Pure computeNetWorthFromRecords sanity: when zero accounts exist, legacyLiquid applies cleanly
    const legacyNw = computeNetWorthFromRecords({
      accounts: [],
      legacyLiquid: { balance: 12000 },
      fixedDeposits: [{ principal: 10000, rate: 8, tenure: 24, startDate: new Date("2026-01-01") }],
      asOfDate: new Date("2026-01-01"),
    });
    assert.equal(legacyNw.usingLegacyLiquid, true);
    assert.equal(legacyNw.netWorth, 22000);
    assert.equal(calculateFDCurrentValue({ principal: 10000, rate: 8, tenure: 24, startDate: new Date("2026-01-01") }, new Date("2026-01-01")), 10000);
  });
});
