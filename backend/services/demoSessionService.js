const crypto = require("crypto");
const jwt = require("jsonwebtoken");
const { getDemoConfig } = require("./demoConfig");
const {
  connectDemoDatabase,
  isDemoDbConnected,
  getDemoModels,
  getDemoConnection,
  purgeDemoUserData,
  cleanupExpiredDemoSessions,
  getDemoStatus,
  getMonthKey,
} = require("./demoDbManager");
const { runWithDemoContext } = require("./dbContext");
const { seedDemoSessionData } = require("./demoSeedService");
const { getDashboardBootstrapData } = require("./dashboardBootstrapService");
const { generateMonthlyReport } = require("./monthlyReportService");

const INSTANCE_OWNER_ID = `node_${process.pid}_${crypto.randomBytes(4).toString("hex")}`;

let activeReplenishPromise = null;
const coldFallbackQueue = [];
let activeColdWorkers = 0;

class DemoError extends Error {
  constructor(message, status = 400, code = "DEMO_ERROR") {
    super(message);
    this.name = "DemoError";
    this.status = status;
    this.code = code;
  }
}

async function ensureDemoDatabaseReady() {
  if (!isDemoDbConnected()) {
    const connRes = await connectDemoDatabase();
    if (!connRes.connected || !isDemoDbConnected()) {
      throw new DemoError(
        "Interactive Quick Demo is unavailable because the isolated demo database is not configured or reachable.",
        503,
        "DEMO_UNAVAILABLE"
      );
    }
  }
  return { models: getDemoModels(), connection: getDemoConnection() };
}

function issueDemoToken(sessionId, userId, config) {
  return jwt.sign(
    {
      tokenType: "DEMO_SESSION",
      demo: true,
      sessionId,
      userId,
      seedVersion: config.seedVersion,
    },
    config.demoJwtSecret,
    { expiresIn: `${config.ttlMinutes}m` }
  );
}

function formatSessionResponse(sessionDoc, config) {
  const now = Date.now();
  const expMs = sessionDoc.expiresAt ? new Date(sessionDoc.expiresAt).getTime() : now + config.ttlMinutes * 60_000;
  return {
    sessionId: sessionDoc.sessionId,
    userId: sessionDoc.userId,
    status: sessionDoc.status,
    seedVersion: sessionDoc.seedVersion,
    currency: sessionDoc.currency,
    resetCount: sessionDoc.resetCount || 0,
    claimedAt: sessionDoc.claimedAt || null,
    createdAt: sessionDoc.createdAt,
    expiresAt: sessionDoc.expiresAt,
    lastActiveAt: sessionDoc.lastActiveAt,
    ttlMinutes: config.ttlMinutes,
    remainingSeconds: Math.max(0, Math.floor((expMs - now) / 1000)),
  };
}

function formatDemoUser(demoUserId, sessionDoc) {
  return {
    userId: demoUserId,
    displayName: "Demo User",
    email: "demo@finflow.example",
    isDemo: true,
    demoSessionId: sessionDoc.sessionId,
    expiresAt: sessionDoc.expiresAt,
    createdAt: sessionDoc.createdAt,
    authMethod: "Interactive Demo Session",
  };
}

/**
 * Concurrency-bounded queue preventing thundering-herd DB saturation on cold empty-pool bursts.
 */
async function withBoundedColdConcurrency(concurrencyLimit, fn) {
  const limit = Math.max(1, Number(concurrencyLimit) || 2);
  if (activeColdWorkers >= limit) {
    await new Promise((resolve) => coldFallbackQueue.push(resolve));
  }
  activeColdWorkers += 1;
  try {
    return await fn();
  } finally {
    activeColdWorkers -= 1;
    const next = coldFallbackQueue.shift();
    if (next) next();
  }
}

function isConnectionClosedError(err) {
  const msg = String(err?.message || "");
  return (
    msg.includes("Client must be connected") ||
    msg.includes("Operation interrupted") ||
    msg.includes("Topology is closed")
  );
}

/**
 * Safely warms historical months -5..-2 asynchronously in the background after fast cold start/reset.
 * Verifies session is still active before persisting each month.
 */
function scheduleHistoricalReportsFill(demoUserId, { sessionId, models, connection, now = new Date() }) {
  if (!isDemoDbConnected() || connection?.readyState !== 1) return;
  const cfg = getDemoConfig();
  if (!cfg.enableBackgroundPool && process.env.NODE_ENV === "test") return;

  setImmediate(async () => {
    try {
      for (let mOffset = -5; mOffset <= -2; mOffset += 1) {
        if (!isDemoDbConnected() || connection?.readyState !== 1) return;
        const stillValid = await models.DemoSession.findOne({
          sessionId,
          userId: demoUserId,
          status: "ACTIVE",
        })
          .select("_id")
          .lean();
        if (!stillValid) return;

        const dt = new Date(now.getFullYear(), now.getMonth() + mOffset, 1);
        await runWithDemoContext({ connection, models, sessionId, userId: demoUserId }, () =>
          generateMonthlyReport(demoUserId, dt.getFullYear(), dt.getMonth() + 1, false)
        );
      }
    } catch (err) {
      if (!isConnectionClosedError(err)) {
        console.warn("Background CA history fill notice:", err.message);
      }
    }
  });
}

/**
 * Acquires the distributed lease in DemoPoolLock so only one instance replenishes at a time.
 */
async function acquirePoolLock(models, lockTtlMs) {
  if (!models.DemoPoolLock) return true; // Support minimal mocks cleanly
  const now = new Date();
  const lockedUntil = new Date(now.getTime() + lockTtlMs);
  try {
    const lockDoc = await models.DemoPoolLock.findOneAndUpdate(
      {
        lockKey: "pool_replenish",
        $or: [{ lockedUntil: { $lte: now } }, { ownerId: INSTANCE_OWNER_ID }],
      },
      {
        $set: {
          lockKey: "pool_replenish",
          ownerId: INSTANCE_OWNER_ID,
          lockedUntil,
          updatedAt: now,
        },
      },
      { upsert: true, returnDocument: "after" }
    );
    return Boolean(lockDoc && lockDoc.ownerId === INSTANCE_OWNER_ID);
  } catch (err) {
    if (err?.code === 11000) return false;
    console.warn("Pool lock acquisition notice:", err.message);
    return false;
  }
}

async function releasePoolLock(models) {
  if (!models.DemoPoolLock) return;
  await models.DemoPoolLock.findOneAndUpdate(
    { lockKey: "pool_replenish", ownerId: INSTANCE_OWNER_ID },
    { $set: { lockedUntil: new Date(0), updatedAt: new Date() } },
    { returnDocument: "after" }
  ).catch(() => {});
}

/**
 * Creates a single pre-warmed READY session inside the pool with full historical CA reports,
 * affordability simulations, validated Net Worth (₹2,95,000), and precomputed DB bootstrap snapshot.
 */
async function createPrewarmedReadySession({ models, connection, config }) {
  const sessionId = crypto.randomBytes(12).toString("hex");
  const demoUserId = `demo_${sessionId}`;
  const now = new Date();
  const monthKey = getMonthKey(now);

  const sessionDoc = await models.DemoSession.create({
    sessionId,
    userId: demoUserId,
    status: "INITIALIZING",
    seedVersion: config.seedVersion,
    seedMonthKey: monthKey,
    currency: "INR",
    isPoolPrewarm: true,
    claimedAt: null,
    expiresAt: null,
    lastActiveAt: now,
  });

  try {
    const { seedResult, bootstrap } = await runWithDemoContext(
      { connection, models, sessionId, userId: demoUserId },
      async () => {
        const res = await seedDemoSessionData(demoUserId, { now, reportMode: "full" });
        const boot = await getDashboardBootstrapData(demoUserId, { now });
        return { seedResult: res, bootstrap: boot };
      }
    );

    if (seedResult?.netWorth?.netWorth !== 295000) {
      throw new Error(`Invalid pre-warmed demo netWorth: ${seedResult?.netWorth?.netWorth}`);
    }

    const readyDoc = await models.DemoSession.findOneAndUpdate(
      { _id: sessionDoc._id, status: "INITIALIZING" },
      {
        $set: {
          status: "READY",
          bootstrapSnapshot: bootstrap,
          lastActiveAt: new Date(),
        },
      },
      { returnDocument: "after" }
    );

    return readyDoc;
  } catch (err) {
    await purgeDemoUserData([demoUserId], { models, connection }).catch(() => {});
    await models.DemoSession.deleteOne({ sessionId }).catch(() => {});
    throw err;
  }
}

/**
 * Ensures READY pool maintains configured minimum threshold asynchronously with bounded concurrency.
 */
async function ensureReadyPool(options = {}) {
  const config = getDemoConfig();
  if (!config.enabled || config.poolMinReady <= 0) {
    return { skipped: true, created: 0, readyCount: 0 };
  }

  if (activeReplenishPromise && !options.force) {
    return activeReplenishPromise;
  }

  const run = async () => {
    const { models, connection } = options.models && options.connection
      ? options
      : await ensureDemoDatabaseReady().catch(() => ({ models: null, connection: null }));

    if (!models || !connection || connection.readyState !== 1) {
      return { skipped: true, created: 0, readyCount: 0 };
    }

    const gotLock = await acquirePoolLock(models, config.poolLockTtlMs);
    if (!gotLock) {
      return { skipped: true, reason: "lock_held_by_peer", created: 0 };
    }

    let created = 0;
    try {
      await cleanupExpiredDemoSessions({ models, connection });

      const currentMonthKey = getMonthKey(new Date());
      const [readyCount, initializingCount] = await Promise.all([
        models.DemoSession.countDocuments({
          status: "READY",
          seedVersion: config.seedVersion,
          seedMonthKey: currentMonthKey,
        }),
        models.DemoSession.countDocuments({
          status: "INITIALIZING",
          isPoolPrewarm: true,
        }),
      ]);

      const effectiveReady = readyCount + initializingCount;
      if (effectiveReady >= config.poolMinReady) {
        return { skipped: false, created: 0, readyCount };
      }

      const targetLevel = Math.min(config.poolMaxReady, Math.max(config.poolMinReady, config.poolMinReady + 1));
      const toCreate = Math.max(0, Math.min(config.poolMaxReady - effectiveReady, targetLevel - effectiveReady));
      if (toCreate === 0) {
        return { skipped: false, created: 0, readyCount };
      }

      const batchSize = Math.max(1, config.initConcurrency);
      for (let i = 0; i < toCreate; i += batchSize) {
        if (!isDemoDbConnected() && !options.connection) break;
        const count = Math.min(batchSize, toCreate - i);
        const batchResults = await Promise.allSettled(
          Array.from({ length: count }, () => createPrewarmedReadySession({ models, connection, config }))
        );
        for (const r of batchResults) {
          if (r.status === "fulfilled" && r.value) created += 1;
        }
      }

      const finalReady = await models.DemoSession.countDocuments({
        status: "READY",
        seedVersion: config.seedVersion,
        seedMonthKey: currentMonthKey,
      });
      return { skipped: false, created, readyCount: finalReady };
    } finally {
      await releasePoolLock(models);
    }
  };

  if (options.force) {
    return run();
  }

  activeReplenishPromise = run().finally(() => {
    activeReplenishPromise = null;
  });
  return activeReplenishPromise;
}

function triggerBackgroundPoolReplenishment(reason = "background") {
  const cfg = getDemoConfig();
  if (!cfg.enabled || !cfg.enableBackgroundPool || cfg.poolMinReady <= 0) return;
  if (!isDemoDbConnected()) return;

  setImmediate(() => {
    if (!isDemoDbConnected()) return;
    ensureReadyPool({ reason }).catch((err) => {
      if (!isConnectionClosedError(err)) {
        console.warn(`⚠️ Demo pool replenish (${reason}) warning:`, err.message);
      }
    });
  });
}

/**
 * Claims an existing READY session atomically via findOneAndUpdate, or falls back to
 * bounded-concurrency fast bulk creation if the pool is empty.
 */
async function createDemoSession({ clientIpHash = "" } = {}) {
  const config = getDemoConfig();
  if (!config.enabled) {
    throw new DemoError(
      "Interactive Quick Demo is currently disabled or missing isolated DEMO_MONGO_URI configuration.",
      503,
      "DEMO_UNAVAILABLE"
    );
  }

  const { models, connection } = await ensureDemoDatabaseReady();
  const now = new Date();
  const monthKey = getMonthKey(now);

  // Check active visitor capacity (reclaim expired sessions cleanly ONLY if near/at capacity)
  let activeCount = await models.DemoSession.countDocuments({
    status: { $in: ["ACTIVE", "RESETTING"] },
    expiresAt: { $gt: now },
  });

  if (activeCount >= config.maxActiveSessions) {
    await cleanupExpiredDemoSessions({ models, connection });
    activeCount = await models.DemoSession.countDocuments({
      status: { $in: ["ACTIVE", "RESETTING"] },
      expiresAt: { $gt: new Date() },
    });
    if (activeCount >= config.maxActiveSessions) {
      throw new DemoError(
        "Demo environment has reached active capacity. Please retry shortly.",
        429,
        "DEMO_CAPACITY_REACHED"
      );
    }
  }

  const expiresAt = new Date(now.getTime() + config.ttlMinutes * 60_000);

  // 1. Hot Path: Atomic claim of oldest valid pre-warmed READY session
  const claimedDoc = await models.DemoSession.findOneAndUpdate(
    {
      status: "READY",
      seedVersion: config.seedVersion,
      seedMonthKey: monthKey,
    },
    {
      $set: {
        status: "ACTIVE",
        claimedAt: now,
        expiresAt,
        lastActiveAt: now,
        createdByIpHash: clientIpHash,
      },
    },
    {
      sort: { createdAt: 1 },
      returnDocument: "after",
    }
  );

  if (claimedDoc) {
    const claimedAgeMs = now.getTime() - new Date(claimedDoc.createdAt).getTime();
    const sameDay = new Date(claimedDoc.createdAt).toDateString() === now.toDateString();

    // Keep FD accrued value at ₹40,000 exact if session sat pre-warmed > 30 mins
    if (claimedAgeMs > 30 * 60_000 && models.FixedDeposit) {
      await models.FixedDeposit.updateOne(
        { userId: claimedDoc.userId, isRedeemed: { $ne: true } },
        { $set: { startDate: now } }
      );
    }

    let bootstrap = claimedDoc.bootstrapSnapshot && sameDay ? claimedDoc.bootstrapSnapshot : null;
    if (!bootstrap) {
      bootstrap = await runWithDemoContext(
        { connection, models, sessionId: claimedDoc.sessionId, userId: claimedDoc.userId },
        () => getDashboardBootstrapData(claimedDoc.userId, { now })
      );
    }

    const token = issueDemoToken(claimedDoc.sessionId, claimedDoc.userId, config);
    triggerBackgroundPoolReplenishment("post-claim");

    return {
      token,
      poolHit: true,
      demoSession: formatSessionResponse(claimedDoc, config),
      user: formatDemoUser(claimedDoc.userId, claimedDoc),
      summarySnapshot: bootstrap?.summary?.netWorthBreakdown || null,
      bootstrap,
    };
  }

  // 2. Empty Pool Fallback: Bounded-concurrency fast bulk creation
  return withBoundedColdConcurrency(config.initConcurrency, async () => {
    const freshNow = new Date();
    const freshExpiresAt = new Date(freshNow.getTime() + config.ttlMinutes * 60_000);

    // Re-check capacity right before cold allocation
    const currentActive = await models.DemoSession.countDocuments({
      status: { $in: ["ACTIVE", "RESETTING"] },
      expiresAt: { $gt: freshNow },
    });
    if (currentActive >= config.maxActiveSessions) {
      throw new DemoError(
        "Demo environment has reached active capacity. Please retry shortly.",
        429,
        "DEMO_CAPACITY_REACHED"
      );
    }

    const sessionId = crypto.randomBytes(12).toString("hex");
    const demoUserId = `demo_${sessionId}`;

    const sessionDoc = await models.DemoSession.create({
      sessionId,
      userId: demoUserId,
      status: "INITIALIZING",
      seedVersion: config.seedVersion,
      seedMonthKey: getMonthKey(freshNow),
      currency: "INR",
      isPoolPrewarm: false,
      createdByIpHash: clientIpHash,
      claimedAt: freshNow,
      expiresAt: freshExpiresAt,
      lastActiveAt: freshNow,
    });

    try {
      const { seedResult, bootstrap } = await runWithDemoContext(
        { connection, models, sessionId, userId: demoUserId },
        async () => {
          const res = await seedDemoSessionData(demoUserId, { now: freshNow, reportMode: "fast" });
          const boot = await getDashboardBootstrapData(demoUserId, { now: freshNow });
          return { seedResult: res, bootstrap: boot };
        }
      );

      const activeDoc = await models.DemoSession.findOneAndUpdate(
        { _id: sessionDoc._id },
        {
          $set: {
            status: "ACTIVE",
            lastActiveAt: new Date(),
          },
        },
        { returnDocument: "after" }
      );

      scheduleHistoricalReportsFill(demoUserId, { sessionId, models, connection, now: freshNow });
      triggerBackgroundPoolReplenishment("cold-fallback");

      const token = issueDemoToken(sessionId, demoUserId, config);

      return {
        token,
        poolHit: false,
        demoSession: formatSessionResponse(activeDoc || sessionDoc, config),
        user: formatDemoUser(demoUserId, activeDoc || sessionDoc),
        summarySnapshot: seedResult.netWorth,
        bootstrap,
      };
    } catch (seedErr) {
      await purgeDemoUserData([demoUserId], { models, connection }).catch(() => {});
      await models.DemoSession.deleteOne({ sessionId }).catch(() => {});
      throw new DemoError(
        seedErr.message || "Failed to initialize isolated demo data",
        seedErr.status || 500,
        seedErr.code || "DEMO_INIT_FAILED"
      );
    }
  });
}

async function getDemoSessionInfo(sessionId, userId) {
  const config = getDemoConfig();
  const { models } = await ensureDemoDatabaseReady();

  const doc = await models.DemoSession.findOne({ sessionId, userId });
  if (!doc || doc.status !== "ACTIVE" || !doc.expiresAt || new Date(doc.expiresAt) <= new Date()) {
    throw new DemoError("Demo session expired or inactive.", 401, "DEMO_SESSION_EXPIRED");
  }

  doc.lastActiveAt = new Date();
  await doc.save();

  return formatSessionResponse(doc, config);
}

/**
 * Resets ONLY the requesting visitor's demo session to initial deterministic state cleanly and quickly.
 */
async function resetDemoSession(sessionId, userId) {
  const config = getDemoConfig();
  const { models, connection } = await ensureDemoDatabaseReady();

  const doc = await models.DemoSession.findOne({ sessionId, userId });
  if (!doc || (doc.status !== "ACTIVE" && doc.status !== "RESETTING") || !doc.expiresAt || new Date(doc.expiresAt) <= new Date()) {
    throw new DemoError("Demo session expired or inactive.", 401, "DEMO_SESSION_EXPIRED");
  }

  doc.status = "RESETTING";
  await doc.save();

  try {
    const resetNow = new Date();
    await purgeDemoUserData([userId], { models, connection });
    const { seedResult, bootstrap } = await runWithDemoContext(
      { connection, models, sessionId, userId },
      async () => {
        const res = await seedDemoSessionData(userId, { now: resetNow, reportMode: "fast" });
        const boot = await getDashboardBootstrapData(userId, { now: resetNow });
        return { seedResult: res, bootstrap: boot };
      }
    );

    doc.status = "ACTIVE";
    doc.resetCount = (doc.resetCount || 0) + 1;
    doc.lastActiveAt = new Date();
    doc.bootstrapSnapshot = null;
    await doc.save();

    scheduleHistoricalReportsFill(userId, { sessionId, models, connection, now: resetNow });

    return {
      demoSession: formatSessionResponse(doc, config),
      summarySnapshot: seedResult.netWorth,
      bootstrap,
    };
  } catch (err) {
    doc.status = "ENDED";
    await doc.save().catch(() => {});
    throw new DemoError(err.message || "Failed to reset demo session", 500, "DEMO_RESET_FAILED");
  }
}

/**
 * Cleanly ends a demo session and removes ONLY its isolated records.
 */
async function endDemoSession(sessionId, userId) {
  const { models, connection } = await ensureDemoDatabaseReady();
  const deletedDocs = await purgeDemoUserData([userId], { models, connection });
  await models.DemoSession.deleteOne({ sessionId, userId });
  triggerBackgroundPoolReplenishment("post-end");
  return { deletedDocs };
}

/**
 * Returns live pool counts for diagnostics and health checks (no PII or secrets).
 */
async function getPoolStats() {
  if (!isDemoDbConnected()) {
    return { connected: false, ready: 0, active: 0, initializing: 0, total: 0 };
  }
  const models = getDemoModels();
  const cfg = getDemoConfig();
  const now = new Date();
  const monthKey = getMonthKey(now);

  const [ready, initializing, active] = await Promise.all([
    models.DemoSession.countDocuments({
      status: "READY",
      seedVersion: cfg.seedVersion,
      seedMonthKey: monthKey,
    }),
    models.DemoSession.countDocuments({ status: "INITIALIZING" }),
    models.DemoSession.countDocuments({
      status: { $in: ["ACTIVE", "RESETTING"] },
      expiresAt: { $gt: now },
    }),
  ]);

  return {
    connected: true,
    ready,
    initializing,
    active,
    poolMinReady: cfg.poolMinReady,
    poolMaxReady: cfg.poolMaxReady,
    maxActiveSessions: cfg.maxActiveSessions,
  };
}

module.exports = {
  DemoError,
  createDemoSession,
  getDemoSessionInfo,
  resetDemoSession,
  endDemoSession,
  ensureReadyPool,
  triggerBackgroundPoolReplenishment,
  createPrewarmedReadySession,
  getPoolStats,
  getDemoStatus,
};
