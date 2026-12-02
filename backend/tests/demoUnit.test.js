const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");
const jwt = require("jsonwebtoken");

const baseModels = require("../models");
const { getDemoConfig } = require("../services/demoConfig");
const { createFinancialLedgerService } = require("../services/financialLedgerService");
const { calculateNetWorth } = require("../services/netWorthService");
const { buildDeterministicSeedPlan, seedDemoSessionData } = require("../services/demoSeedService");
const { getDashboardBootstrapData } = require("../services/dashboardBootstrapService");
const { ensureReadyPool, createDemoSession, getPoolStats } = require("../services/demoSessionService");
const { purgeDemoUserData, cleanupExpiredDemoSessions, getMonthKey } = require("../services/demoDbManager");
const { createRateLimiter } = require("../middleware/demoRateLimiter");
const { requireAuth } = require("../middleware/auth");

const {
  toPaise,
  fromPaise,
  addMoney,
  subMoney,
  toDecimal128,
  decimalToNumber,
} = baseModels;

// Minimal standalone transactional in-memory Mongoose store for fast deterministic unit verification
function deepClone(v) {
  if (v === null || v === undefined) return v;
  if (v instanceof Date) return new Date(v.getTime());
  if (v._bsontype === "ObjectId" || v instanceof mongoose.Types.ObjectId) return new mongoose.Types.ObjectId(v.toString());
  if (v._bsontype === "Decimal128" || v instanceof mongoose.Types.Decimal128) return mongoose.Types.Decimal128.fromString(v.toString());
  if (Array.isArray(v)) return v.map(deepClone);
  if (typeof v === "object") {
    const out = {};
    for (const [k, val] of Object.entries(v)) {
      if (typeof val !== "function") out[k] = deepClone(val);
    }
    return out;
  }
  return v;
}

function cmpVal(v) {
  if (v === null || v === undefined) return v;
  if (v instanceof Date) return v.getTime();
  if (v._bsontype === "ObjectId" || v instanceof mongoose.Types.ObjectId) return v.toString();
  if (v._bsontype === "Decimal128" || v instanceof mongoose.Types.Decimal128) return decimalToNumber(v);
  return v;
}

function matches(doc, filter = {}) {
  for (const [k, cond] of Object.entries(filter)) {
    if (k === "$or") {
      if (!Array.isArray(cond) || !cond.some((sub) => matches(doc, sub))) return false;
      continue;
    }
    const raw = doc[k];
    const v = cmpVal(raw);
    if (cond !== null && typeof cond === "object" && !Array.isArray(cond) && !(cond instanceof Date) && !cond._bsontype) {
      for (const [op, opRaw] of Object.entries(cond)) {
        const ov = cmpVal(opRaw);
        if (op === "$ne" && v === ov) return false;
        if (op === "$gte" && !(Number(v) >= Number(ov))) return false;
        if (op === "$lte" && !(Number(v) <= Number(ov))) return false;
        if (op === "$gt" && !(Number(v) > Number(ov))) return false;
        if (op === "$lt" && !(Number(v) < Number(ov))) return false;
        if (op === "$in" && !(Array.isArray(opRaw) && opRaw.map(cmpVal).includes(v))) return false;
        if (op === "$nin" && Array.isArray(opRaw) && opRaw.map(cmpVal).includes(v)) return false;
        if (op === "$exists" && Boolean(opRaw) !== (raw !== undefined)) return false;
      }
    } else if (v !== cmpVal(cond)) {
      return false;
    }
  }
  return true;
}

function createInMemoryDemoStore() {
  const names = [
    "User", "Account", "Liquid", "Expense", "Income", "Stock", "MutualFund", "FixedDeposit",
    "OtherAsset", "Liability", "SplitExpense", "RecurringObligation", "BudgetCycle",
    "MerchantMapping", "SavingsGoal", "PurchaseSimulation", "MonthlyFinancialReport",
    "FinancialFoundation", "LedgerTransaction", "BalanceAdjustment", "AuditTrail",
    "DemoSession", "DemoPoolLock",
  ];
  const db = {};
  for (const n of names) db[n] = [];

  const applyUpdate = (doc, upd) => {
    if (upd.$inc) {
      for (const [f, d] of Object.entries(upd.$inc)) {
        const prev = doc[f];
        const dec = (prev && prev._bsontype === "Decimal128") || (d && d._bsontype === "Decimal128");
        const nextNum = dec ? addMoney(decimalToNumber(prev), decimalToNumber(d)) : decimalToNumber(prev) + decimalToNumber(d);
        doc[f] = dec ? toDecimal128(nextNum) : nextNum;
      }
    }
    if (upd.$set) {
      for (const [f, val] of Object.entries(upd.$set)) doc[f] = deepClone(val);
    }
    if (upd.$push) {
      for (const [f, val] of Object.entries(upd.$push)) {
        if (!Array.isArray(doc[f])) doc[f] = [];
        doc[f].push(deepClone(val));
      }
    }
  };

  const wrap = (name, row) => {
    if (!row) return null;
    row.save = async () => {
      const idx = db[name].findIndex((x) => String(x._id) === String(row._id));
      const clean = deepClone(row);
      if (idx >= 0) db[name][idx] = clean;
      else db[name].push(clean);
      return wrap(name, clean);
    };
    return row;
  };

  const models = { toPaise, fromPaise, addMoney, subMoney, toDecimal128, decimalToNumber };
  for (const name of names) {
    models[name] = {
      async create(docOrArr) {
        const arr = Array.isArray(docOrArr) ? docOrArr : [docOrArr];
        const out = [];
        for (const item of arr) {
          const doc = { _id: item._id || new mongoose.Types.ObjectId(), isDeleted: false, createdAt: new Date(), ...deepClone(item) };
          if (name === "Account") doc.isActive = doc.isActive !== false;
          if (name === "RecurringObligation") doc.isActive = doc.isActive !== false;
          if (name === "SplitExpense") doc.settledAmount = doc.settledAmount ?? toDecimal128(0);
          db[name].push(doc);
          out.push(wrap(name, deepClone(doc)));
        }
        return Array.isArray(docOrArr) ? out : out[0];
      },
      async insertMany(arr = []) {
        return models[name].create(arr);
      },
      find(filter = {}) {
        const st = { sortSpec: null, limitN: null };
        const q = {
          sort(s) { st.sortSpec = s; return q; },
          skip() { return q; },
          limit(n) { st.limitN = n; return q; },
          populate() { return q; },
          select() { return q; },
          lean() { return q; },
          session() { return q; },
          async then(res, rej) {
            try {
              let rows = db[name].filter((r) => matches(r, filter)).map(deepClone);
              if (st.sortSpec) {
                const entries = Object.entries(st.sortSpec);
                rows.sort((a, b) => {
                  for (const [k, dir] of entries) {
                    const av = cmpVal(a[k]) || 0;
                    const bv = cmpVal(b[k]) || 0;
                    if (av !== bv) return (av > bv ? 1 : -1) * dir;
                  }
                  return 0;
                });
              }
              if (st.limitN !== null) rows = rows.slice(0, st.limitN);
              res(rows.map((r) => wrap(name, r)));
            } catch (e) { rej(e); }
          },
        };
        return q;
      },
      async aggregate() {
        return [];
      },
      findOne(filter = {}) {
        const q = {
          select() { return q; },
          lean() { return q; },
          async then(res, rej) {
            try {
              const hit = db[name].find((r) => matches(r, filter));
              res(hit ? wrap(name, deepClone(hit)) : null);
            } catch (e) { rej(e); }
          },
        };
        return q;
      },
      async findOneAndUpdate(filter = {}, update = {}, opts = {}) {
        let candidates = db[name].map((r, idx) => ({ r, idx })).filter(({ r }) => matches(r, filter));
        if (candidates.length === 0) {
          if (opts.upsert) {
            const newDoc = { _id: new mongoose.Types.ObjectId(), createdAt: new Date(), ...(update.$set ? deepClone(update.$set) : {}) };
            if (name === "DemoPoolLock" && db[name].some((r) => r.lockKey === newDoc.lockKey)) {
              const dupErr = new Error("E11000 duplicate key error collection: demo_pool_locks index: lockKey_1");
              dupErr.code = 11000;
              throw dupErr;
            }
            db[name].push(newDoc);
            return wrap(name, deepClone(newDoc));
          }
          return null;
        }
        if (opts.sort) {
          const entries = Object.entries(opts.sort);
          candidates.sort((a, b) => {
            for (const [k, dir] of entries) {
              const av = cmpVal(a.r[k]) || 0;
              const bv = cmpVal(b.r[k]) || 0;
              if (av !== bv) return (av > bv ? 1 : -1) * dir;
            }
            return 0;
          });
        }
        const target = db[name][candidates[0].idx];
        applyUpdate(target, update);
        return wrap(name, deepClone(target));
      },
      async updateMany(filter = {}, update = {}) {
        let modifiedCount = 0;
        for (const r of db[name]) {
          if (matches(r, filter)) {
            applyUpdate(r, update);
            modifiedCount += 1;
          }
        }
        return { modifiedCount };
      },
      async deleteMany(filter = {}) {
        const before = db[name].length;
        db[name] = db[name].filter((r) => !matches(r, filter));
        return { deletedCount: before - db[name].length };
      },
      async deleteOne(filter = {}) {
        const idx = db[name].findIndex((r) => matches(r, filter));
        if (idx === -1) return { deletedCount: 0 };
        db[name].splice(idx, 1);
        return { deletedCount: 1 };
      },
      async countDocuments(filter = {}) {
        return db[name].filter((r) => matches(r, filter)).length;
      },
    };
  }

  async function runInTransaction(work) {
    const snap = {};
    for (const n of names) snap[n] = db[n].map(deepClone);
    try {
      return await work({ id: "mem-tx" });
    } catch (err) {
      for (const n of names) db[n] = snap[n];
      throw err;
    }
  }

  return { db, models, runInTransaction };
}

describe("Quick Demo Configuration, Security Boundaries & Deterministic Seed Verification", () => {
  it("Config safely disables demo when DEMO_MONGO_URI is missing and refuses identical production URI/DB", () => {
    const orig = { ...process.env };
    try {
      delete process.env.DEMO_MONGO_URI;
      delete process.env.DEMO_ENABLED;
      let cfg = getDemoConfig();
      assert.equal(cfg.enabled, false);

      process.env.DEMO_ENABLED = "true";
      process.env.MONGO_URI = "mongodb://cluster.example/finflow";
      process.env.DEMO_MONGO_URI = "mongodb://cluster.example/finflow";
      delete process.env.DEMO_DB_NAME;
      cfg = getDemoConfig();
      assert.equal(cfg.sameUriAndDb, true);
      assert.equal(cfg.enabled, false);

      process.env.DEMO_MONGO_URI = "mongodb://isolated-demo.example/finflow_demo";
      cfg = getDemoConfig();
      assert.equal(cfg.enabled, true);
      assert.equal(cfg.ttlMinutes, 60);
      assert.equal(cfg.maxActiveSessions, 25);
    } finally {
      process.env = orig;
    }
  });

  it("Deterministic 6-month seed produces exact Section 6 & 7 targets across both Day-1 00:05 AM and Day-30", async () => {
    for (const refDate of [new Date("2026-12-01T00:05:00.000Z"), new Date("2026-11-30T19:00:00.000Z")]) {
      const plan = buildDeterministicSeedPlan(refDate);
      assert.ok(plan.openingBalances.hdfc >= 0, "HDFC opening balance non-negative");
      assert.ok(plan.openingBalances.sbi >= 0, "SBI opening balance non-negative");
      assert.ok(plan.openingBalances.cash >= 0, "Cash opening balance non-negative");

      const { db, models, runInTransaction } = createInMemoryDemoStore();
      const demoUserId = "demo_test_unit_001";
      const seeded = await seedDemoSessionData(demoUserId, { models, runInTransaction, now: refDate });

      assert.equal(seeded.netWorth.bankBalances, 145000);
      assert.equal(seeded.netWorth.cashBalances, 5000);
      assert.equal(seeded.netWorth.liquidBalance, 150000);
      assert.equal(seeded.netWorth.stocks.currentValue, 80000);
      assert.equal(seeded.netWorth.mutualFunds.currentValue, 60000);
      assert.equal(seeded.netWorth.fixedDeposits.currentValue, 40000);
      assert.equal(seeded.netWorth.currentInvestmentValues, 180000);
      assert.equal(seeded.netWorth.outstandingReceivables, 5000);
      assert.equal(seeded.netWorth.totalAssets, 335000);
      assert.equal(seeded.netWorth.outstandingLiabilities, 40000);
      assert.equal(seeded.netWorth.netWorth, 295000);

      // Verify Current Month Cash Flow = ₹75,000 Income - ₹35,000 Expenses = ₹40,000 Savings (53.33%)
      const startOfCurMonth = new Date(refDate.getFullYear(), refDate.getMonth(), 1, 0, 0, 0, 0);
      const curIncomes = db.Income.filter((i) => i.date >= startOfCurMonth && !i.isDeleted);
      const curExpenses = db.Expense.filter((e) => e.date >= startOfCurMonth && !e.isDeleted);
      const totalCurIncome = curIncomes.reduce((s, i) => addMoney(s, i.amount), 0);
      const totalCurExpense = curExpenses.reduce((s, e) => addMoney(s, e.amount), 0);
      const monthlySavings = subMoney(totalCurIncome, totalCurExpense);
      const savingsRate = Number(((monthlySavings / totalCurIncome) * 100).toFixed(2));

      assert.equal(totalCurIncome, 75000);
      assert.equal(totalCurExpense, 35000);
      assert.equal(monthlySavings, 40000);
      assert.equal(savingsRate, 53.33);
    }
  });

  it("Section 8 verification: +5k Income -> 1.55L / 3.00L, -1k Expense -> 1.54L / 2.99L, Transfer preserves Net Worth", async () => {
    const { db, models, runInTransaction } = createInMemoryDemoStore();
    const demoUserId = "demo_test_section8";
    await seedDemoSessionData(demoUserId, { models, runInTransaction });

    const ledger = createFinancialLedgerService({ models, runInTransaction });
    const hdfc = db.Account.find((a) => a.name === "HDFC Bank");
    const sbi = db.Account.find((a) => a.name === "SBI Bank");

    // 1. Add ₹5,000 synced Income -> liquid = ₹1,55,000, net worth = ₹3,00,000
    const incRes = await ledger.createTransaction(demoUserId, {
      transactionType: "INCOME",
      amount: 5000,
      accountId: hdfc._id,
      syncWithAccount: true,
      label: "Demo Bonus",
    });
    let nw = await calculateNetWorth(demoUserId, new Date(), { models });
    assert.equal(nw.liquidBalance, 155000);
    assert.equal(nw.netWorth, 300000);

    // 2. Add ₹1,000 synced Expense -> liquid = ₹1,54,000, net worth = ₹2,99,000
    const expRes = await ledger.createTransaction(demoUserId, {
      transactionType: "EXPENSE",
      amount: 1000,
      accountId: hdfc._id,
      syncWithAccount: true,
      category: "Dining",
      expenseType: "want",
      label: "Demo Dinner",
    });
    nw = await calculateNetWorth(demoUserId, new Date(), { models });
    assert.equal(nw.liquidBalance, 154000);
    assert.equal(nw.netWorth, 299000);

    // 3. Internal transfer HDFC -> SBI ₹10,000 leaves Net Worth unchanged
    await ledger.createTransaction(demoUserId, {
      transactionType: "TRANSFER",
      amount: 10000,
      accountId: hdfc._id,
      toAccountId: sbi._id,
      syncWithAccount: true,
      label: "HDFC to SBI Transfer",
    });
    nw = await calculateNetWorth(demoUserId, new Date(), { models });
    assert.equal(nw.liquidBalance, 154000);
    assert.equal(nw.netWorth, 299000);

    // 4. Delete expense & income reverses back cleanly once
    await ledger.deleteTransaction(demoUserId, expRes.ledgerTransaction._id);
    await ledger.deleteTransaction(demoUserId, incRes.ledgerTransaction._id);
    nw = await calculateNetWorth(demoUserId, new Date(), { models });
    assert.equal(nw.liquidBalance, 150000);
    assert.equal(nw.netWorth, 295000);
  });

  it("Security guards block demo tokens on production endpoints, reject prod tokens on demoOnly routes, and abort purge on default mongoose connection", async () => {
    // 1. purgeDemoUserData refuses production mongoose.connection
    await assert.rejects(
      () => purgeDemoUserData(["demo_abc"], { connection: mongoose.connection, models: baseModels }),
      /CRITICAL SECURITY ABORT/
    );

    // 2. Production token cannot access demoOnly endpoint
    const origSecret = process.env.JWT_SECRET;
    process.env.JWT_SECRET = "test_prod_secret_at_least_32_characters_long";
    const prodToken = jwt.sign({ userId: "real_user_1" }, process.env.JWT_SECRET, { expiresIn: "1h" });

    let statusCode = 0;
    let body = null;
    const mockRes = {
      status(code) { statusCode = code; return this; },
      json(data) { body = data; return this; },
      setHeader() {},
    };

    const demoOnlyMw = requireAuth({ demoOnly: true });
    await demoOnlyMw({ headers: { authorization: `Bearer ${prodToken}` } }, mockRes, () => {});
    assert.equal(statusCode, 403);
    assert.equal(body.code, "DEMO_ONLY_ENDPOINT");

    // 3. Demo-shaped token fails on prodOnly endpoint
    const cfg = getDemoConfig();
    const demoToken = jwt.sign(
      { tokenType: "DEMO_SESSION", demo: true, sessionId: "sess123", userId: "demo_sess123" },
      cfg.demoJwtSecret,
      { expiresIn: "1h" }
    );
    const prodOnlyMw = requireAuth({ prodOnly: true });
    await prodOnlyMw({ headers: { authorization: `Bearer ${demoToken}` } }, mockRes, () => {});
    assert.equal(statusCode, 403);
    assert.equal(body.code, "DEMO_RESTRICTED_ACTION");

    // 4. Demo token cannot pass verification with JWT_SECRET on plain check
    const plainAuthMw = requireAuth();
    const spoofedWithProdSecret = jwt.sign(
      { userId: "demo_spoofed" },
      process.env.JWT_SECRET,
      { expiresIn: "1h" }
    );
    await plainAuthMw({ headers: { authorization: `Bearer ${spoofedWithProdSecret}` } }, mockRes, () => {});
    assert.equal(statusCode, 401);

    // 5. Rate limiter returns 429 on excessive creation calls
    const limiter = createRateLimiter({ windowMs: 60000, maxRequests: 2, keyPrefix: "test_rl" });
    const reqObj = { headers: {}, socket: { remoteAddress: "127.0.0.1" } };
    let nextCalls = 0;
    limiter(reqObj, mockRes, () => { nextCalls += 1; });
    limiter(reqObj, mockRes, () => { nextCalls += 1; });
    limiter(reqObj, mockRes, () => { nextCalls += 1; });
    assert.equal(nextCalls, 2);
    assert.equal(statusCode, 429);
    assert.equal(body.code, "RATE_LIMIT_EXCEEDED");

    if (origSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = origSecret;
  });

  it("Dashboard bootstrap computes single-pass summary, safe-to-spend, accounts, splits, and foundation matching seeded targets", async () => {
    const { models, runInTransaction } = createInMemoryDemoStore();
    const demoUserId = "demo_boot_unit_001";
    await seedDemoSessionData(demoUserId, { models, runInTransaction });

    const boot = await getDashboardBootstrapData(demoUserId, { models });
    assert.equal(boot.summary.summary.netWorth, 295000);
    assert.equal(boot.summary.summary.liquidBalance, 150000);
    assert.equal(boot.summary.summary.totalAssets, 335000);
    assert.equal(boot.summary.summary.outstandingLiabilities, 40000);
    assert.equal(boot.summary.expenses.total, 35000);
    assert.equal(boot.accounts.length, 3);
    assert.equal(boot.splits.length, 3);
    assert.equal(boot.splitsSummary.totalPending, 5000);
    assert.equal(boot.safeToSpend.liquidBalance, 150000);
    assert.equal(boot.foundation.milestones.emergencyFund.completed, true);
  });

  it("Session pool pre-warms READY sessions with null expiresAt, enforces distributed lock exclusivity, and sweeps stale READY versions", async () => {
    const orig = { ...process.env };
    try {
      process.env.DEMO_ENABLED = "true";
      process.env.DEMO_MONGO_URI = "mongodb://isolated-pool.example/finflow_demo";
      process.env.DEMO_POOL_MIN_READY = "2";
      process.env.DEMO_POOL_MAX_READY = "3";
      process.env.DEMO_SEED_VERSION = "1";

      const { db, models } = createInMemoryDemoStore();
      const fakeConn = { readyState: 1 };

      // 1. Peer holding active distributed lock skips replenishment cleanly
      await models.DemoPoolLock.create({
        lockKey: "pool_replenish",
        ownerId: "other_instance_1",
        lockedUntil: new Date(Date.now() + 30_000),
      });
      const skipped = await ensureReadyPool({ models, connection: fakeConn, force: true });
      assert.equal(skipped.skipped, true);
      assert.equal(skipped.reason, "lock_held_by_peer");
      assert.equal(db.DemoSession.length, 0);

      // 2. Expired lock recovers and replenishes READY sessions
      await models.DemoPoolLock.updateMany(
        { lockKey: "pool_replenish" },
        { $set: { lockedUntil: new Date(Date.now() - 1000) } }
      );
      const res = await ensureReadyPool({ models, connection: fakeConn, force: true });
      assert.equal(res.skipped, false);
      assert.ok(res.readyCount >= 2);
      for (const s of db.DemoSession) {
        assert.equal(s.status, "READY");
        assert.equal(s.expiresAt, null);
        assert.equal(s.isPoolPrewarm, true);
        assert.equal(s.seedMonthKey, getMonthKey(new Date()));
      }

      // 3. Stale version/month READY session gets swept by cleanupExpiredDemoSessions
      await models.DemoSession.create({
        sessionId: "stale_ready_001",
        userId: "demo_stale_ready_001",
        status: "READY",
        seedVersion: "0",
        seedMonthKey: "1999-01",
        expiresAt: null,
      });
      const sweep = await cleanupExpiredDemoSessions({ models, connection: fakeConn });
      assert.equal(sweep.cleanedSessions, 1);
      assert.equal(db.DemoSession.some((s) => s.sessionId === "stale_ready_001"), false);
    } finally {
      process.env = orig;
    }
  });
});
