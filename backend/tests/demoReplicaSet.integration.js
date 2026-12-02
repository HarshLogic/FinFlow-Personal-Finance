const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");

const { connectDemoDatabase, closeDemoDatabase, purgeDemoUserData } = require("../services/demoDbManager");
const { createDemoSession, getDemoSessionInfo, resetDemoSession, endDemoSession, ensureReadyPool, getPoolStats } = require("../services/demoSessionService");
const { runWithDemoContext } = require("../services/dbContext");
const ledgerService = require("../services/financialLedgerService");
const { calculateNetWorth } = require("../services/netWorthService");
const { calculateSafeToSpend } = require("../services/budgetEngine");
const { analyzeAffordability } = require("../services/affordabilityEngine");
const { generateMonthlyReport } = require("../services/monthlyReportService");

const REPLICA_URI = (process.env.TEST_DEMO_MONGO_URI || process.env.DEMO_MONGO_URI || "").trim();

describe("Real MongoDB Replica Set Demo Isolation, ACID Transactions & Rollback Integration", { skip: !REPLICA_URI }, () => {
  before(async () => {
    process.env.DEMO_ENABLED = "true";
    process.env.DEMO_MONGO_URI = REPLICA_URI;
    process.env.DEMO_MAX_ACTIVE_SESSIONS = "10";
    process.env.DEMO_SESSION_TTL_MINUTES = "60";

    const res = await connectDemoDatabase(REPLICA_URI);
    assert.equal(res.connected, true, `Failed to connect replica set: ${res.reason}`);
  });

  after(async () => {
    await closeDemoDatabase();
  });

  it("Seeds two isolated concurrent sessions, executes ACID replica-set transactions, verifies Net Worth + Safe-to-Spend + Affordability + CA Report, resets cleanly, and enforces cross-session isolation", async () => {
    // 1. Launch two independent sessions concurrently
    const [s1, s2] = await Promise.all([
      createDemoSession({ clientIpHash: "ip_a" }),
      createDemoSession({ clientIpHash: "ip_b" }),
    ]);

    assert.ok(s1.token);
    assert.ok(s2.token);
    assert.notEqual(s1.demoSession.sessionId, s2.demoSession.sessionId);
    assert.notEqual(s1.demoSession.userId, s2.demoSession.userId);
    assert.equal(s1.summarySnapshot.netWorth, 295000);
    assert.equal(s2.summarySnapshot.netWorth, 295000);

    const { getDemoModels, getDemoConnection } = require("../services/demoDbManager");
    const models = getDemoModels();
    const connection = getDemoConnection();

    // 2. Verify S1 mutations inside real ACID session never affect S2 & abort rolls back cleanly
    await runWithDemoContext(
      { connection, models, sessionId: s1.demoSession.sessionId, userId: s1.demoSession.userId },
      async () => {
        const hdfc = await models.Account.findOne({ userId: s1.demoSession.userId, name: "HDFC Bank" });
        const sbi = await models.Account.findOne({ userId: s1.demoSession.userId, name: "SBI Bank" });

        // +₹5,000 synced income
        await ledgerService.createTransaction(s1.demoSession.userId, {
          transactionType: "INCOME",
          amount: 5000,
          accountId: hdfc._id,
          syncWithAccount: true,
          label: "Replica Set Income",
        });
        // -₹1,000 synced expense
        await ledgerService.createTransaction(s1.demoSession.userId, {
          transactionType: "EXPENSE",
          amount: 1000,
          accountId: hdfc._id,
          syncWithAccount: true,
          category: "Dining",
          expenseType: "want",
          label: "Replica Set Expense",
        });
        // Internal transfer
        await ledgerService.createTransaction(s1.demoSession.userId, {
          transactionType: "TRANSFER",
          amount: 5000,
          accountId: hdfc._id,
          toAccountId: sbi._id,
          syncWithAccount: true,
          label: "Replica Transfer",
        });

        const nw = await calculateNetWorth(s1.demoSession.userId);
        assert.equal(nw.liquidBalance, 154000);
        assert.equal(nw.netWorth, 299000);

        // Verify ACID rollback when transfer destination does not exist after source debit
        await assert.rejects(
          () =>
            ledgerService.createTransaction(s1.demoSession.userId, {
              transactionType: "TRANSFER",
              amount: 20000,
              accountId: hdfc._id,
              toAccountId: new mongoose.Types.ObjectId(),
              syncWithAccount: true,
            })
        );
        const nwAfterAbort = await calculateNetWorth(s1.demoSession.userId);
        assert.equal(nwAfterAbort.netWorth, 299000);

        // Verify Safe-to-Spend, Affordability & Monthly Report execute against live replica-set records
        const safeRes = await calculateSafeToSpend(s1.demoSession.userId);
        assert.equal(safeRes.success, true);
        assert.equal(safeRes.data.liquidBalance, 154000);

        const simRes = await analyzeAffordability(s1.demoSession.userId, {
          productName: "Tablet",
          amount: 25000,
          paymentMethod: "FULL_PAYMENT",
        });
        assert.ok(simRes.decision.verdict);

        const now = new Date();
        const report = await generateMonthlyReport(s1.demoSession.userId, now.getFullYear(), now.getMonth() + 1, true);
        assert.equal(report.financialSummary.totalIncome, 80000);
      }
    );

    // 3. S2 remains completely isolated at initial ₹2,95,000 Net Worth!
    await runWithDemoContext(
      { connection, models, sessionId: s2.demoSession.sessionId, userId: s2.demoSession.userId },
      async () => {
        const s2Nw = await calculateNetWorth(s2.demoSession.userId);
        assert.equal(s2Nw.liquidBalance, 150000);
        assert.equal(s2Nw.netWorth, 295000);
      }
    );

    // 4. Reset S1 restores ₹2,95,000 while keeping S2 untouched & info active
    const resetRes = await resetDemoSession(s1.demoSession.sessionId, s1.demoSession.userId);
    assert.equal(resetRes.summarySnapshot.netWorth, 295000);
    assert.equal(resetRes.demoSession.resetCount, 1);

    const info = await getDemoSessionInfo(s1.demoSession.sessionId, s1.demoSession.userId);
    assert.equal(info.status, "ACTIVE");

    // 5. Cleanly end both sessions and confirm records purged from isolated Demo DB
    await endDemoSession(s1.demoSession.sessionId, s1.demoSession.userId);
    await endDemoSession(s2.demoSession.sessionId, s2.demoSession.userId);

    const remainingS1Accounts = await models.Account.countDocuments({ userId: s1.demoSession.userId });
    assert.equal(remainingS1Accounts, 0);
  });

  it("Expired session purge deletes ONLY expired demo sessions & preserves production/active sessions", async () => {
    const expiredSess = await createDemoSession({ clientIpHash: "ip_exp" });
    const activeSess = await createDemoSession({ clientIpHash: "ip_act" });

    const { getDemoModels, getDemoConnection, cleanupExpiredDemoSessions } = require("../services/demoDbManager");
    const models = getDemoModels();
    const connection = getDemoConnection();

    await models.DemoSession.updateOne(
      { sessionId: expiredSess.demoSession.sessionId },
      { $set: { expiresAt: new Date(Date.now() - 10_000) } }
    );

    const sweep = await cleanupExpiredDemoSessions({ models, connection });
    assert.ok(sweep.cleanedSessions >= 1);

    const expAccounts = await models.Account.countDocuments({ userId: expiredSess.demoSession.userId });
    const actAccounts = await models.Account.countDocuments({ userId: activeSess.demoSession.userId });
    assert.equal(expAccounts, 0);
    assert.equal(actAccounts, 3);

    await endDemoSession(activeSess.demoSession.sessionId, activeSess.demoSession.userId);
  });

  it("Pre-warms pool on real replica set, prevents duplicate claims under concurrent burst, enforces capacity, and uses indexed queries", async () => {
    const { getDemoModels, getDemoConnection } = require("../services/demoDbManager");
    const models = getDemoModels();
    const connection = getDemoConnection();

    // 1. Pre-warm READY pool to min=3
    process.env.DEMO_POOL_MIN_READY = "3";
    process.env.DEMO_POOL_MAX_READY = "5";
    const poolRes = await ensureReadyPool({ models, connection, force: true });
    assert.ok(poolRes.readyCount >= 3);

    const statsBefore = await getPoolStats();
    assert.ok(statsBefore.ready >= 3);

    // 2. Concurrent burst of 5 visitors (3 hit READY pool + 2 cleanly execute bounded cold fallback)
    const burst = await Promise.all(
      Array.from({ length: 5 }, (_, idx) => createDemoSession({ clientIpHash: `burst_ip_${idx}` }))
    );

    const sessionIds = new Set(burst.map((b) => b.demoSession.sessionId));
    const userIds = new Set(burst.map((b) => b.demoSession.userId));
    assert.equal(sessionIds.size, 5, "No two concurrent visitors may claim the same session");
    assert.equal(userIds.size, 5);

    const poolHits = burst.filter((b) => b.poolHit === true).length;
    assert.ok(poolHits >= 3, `Expected at least 3 warm pool hits, got ${poolHits}`);

    for (const s of burst) {
      assert.equal(s.demoSession.status, "ACTIVE");
      assert.ok(s.demoSession.claimedAt);
      assert.ok(s.demoSession.expiresAt);
      assert.equal(s.summarySnapshot.netWorth, 295000);
      assert.ok(s.bootstrap);
      assert.equal(s.bootstrap.summary.summary.netWorth, 295000);
    }

    // 3. Verify IXSCAN on Account sort query & DemoSession pool query
    const sampleUser = burst[0].demoSession.userId;
    const accExplain = await models.Account.find({ userId: sampleUser, isActive: true })
      .sort({ createdAt: 1 })
      .explain("executionStats");
    assert.notEqual(accExplain.queryPlanner?.winningPlan?.stage, "COLLSCAN");

    const sessExplain = await models.DemoSession.find({
      status: "READY",
      seedVersion: "1",
      seedMonthKey: require("../services/demoDbManager").getMonthKey(new Date()),
    })
      .sort({ createdAt: 1 })
      .explain("executionStats");
    assert.notEqual(sessExplain.queryPlanner?.winningPlan?.stage, "COLLSCAN");

    // 4. Clean up burst + remaining READY sessions
    for (const s of burst) {
      await endDemoSession(s.demoSession.sessionId, s.demoSession.userId);
    }
    const leftovers = await models.DemoSession.find({ status: { $in: ["READY", "INITIALIZING"] } }).lean();
    if (leftovers.length > 0) {
      await purgeDemoUserData(leftovers.map((l) => l.userId), { models, connection });
      await models.DemoSession.deleteMany({ sessionId: { $in: leftovers.map((l) => l.sessionId) } });
    }
  });
});
