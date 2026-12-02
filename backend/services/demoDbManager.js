const mongoose = require("mongoose");
const { getDemoConfig, extractUriDbName } = require("./demoConfig");
const { createModelsForConnection } = require("../models");

const state = {
  connection: null,
  models: null,
  connectingPromise: null,
  lastError: null,
  cleanupTimer: null,
  uriOverride: null,
};

function getMonthKey(date = new Date()) {
  const d = new Date(date);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

function isDemoDbConnected() {
  return Boolean(state.connection && state.connection.readyState === 1 && state.models);
}

function getDemoModels() {
  return isDemoDbConnected() ? state.models : null;
}

function getDemoConnection() {
  return isDemoDbConnected() ? state.connection : null;
}

/**
 * Safely deletes all demo-owned records for the supplied demo user IDs across
 * the isolated demo connection ONLY using parallel batch deletion.
 * Explicitly aborts if the connection resembles production DB.
 */
async function purgeDemoUserData(userIds = [], opts = {}) {
  const models = opts.models || state.models;
  const conn = opts.connection || state.connection;
  if (!models || !conn) return 0;

  if (conn === mongoose.connection) {
    throw new Error("CRITICAL SECURITY ABORT: purgeDemoUserData cannot run on default production connection.");
  }

  const validDemoIds = (Array.isArray(userIds) ? userIds : [userIds])
    .filter((id) => typeof id === "string" && id.startsWith("demo_"));

  if (validDemoIds.length === 0) return 0;

  const collectionsToPurge = [
    models.Income,
    models.Expense,
    models.Stock,
    models.MutualFund,
    models.FixedDeposit,
    models.OtherAsset,
    models.Liability,
    models.Liquid,
    models.Account,
    models.RecurringObligation,
    models.BudgetCycle,
    models.SplitExpense,
    models.MerchantMapping,
    models.SavingsGoal,
    models.PurchaseSimulation,
    models.MonthlyFinancialReport,
    models.FinancialFoundation,
    models.LedgerTransaction,
    models.BalanceAdjustment,
    models.AuditTrail,
    models.User,
  ].filter(Boolean);

  const results = await Promise.all(
    collectionsToPurge.map((Model) => Model.deleteMany({ userId: { $in: validDemoIds } }))
  );

  return results.reduce((sum, res) => sum + (res?.deletedCount || 0), 0);
}

/**
 * Sweeps expired, ended, failed, stuck INITIALIZING, or stale READY demo sessions
 * inside the isolated demo DB only. Never deletes valid fresh READY pool sessions.
 */
async function cleanupExpiredDemoSessions(opts = {}) {
  const models = opts.models || state.models;
  const conn = opts.connection || state.connection;
  if (!models || !conn || conn.readyState !== 1) {
    return { cleanedSessions: 0, deletedDocs: 0 };
  }

  if (conn === mongoose.connection) {
    throw new Error("CRITICAL SECURITY ABORT: cleanupExpiredDemoSessions cannot run on production connection.");
  }

  const cfg = getDemoConfig();
  const now = new Date();
  const staleInitCutoff = new Date(now.getTime() - 3 * 60 * 1000); // INITIALIZING stuck > 3 mins
  const readyMaxAgeCutoff = new Date(now.getTime() - cfg.poolMaxAgeMinutes * 60 * 1000);
  const currentMonthKey = getMonthKey(now);

  const expiredSessions = await models.DemoSession.find({
    $or: [
      { status: { $in: ["ACTIVE", "RESETTING"] }, expiresAt: { $ne: null, $lte: now } },
      { status: { $in: ["EXPIRED", "ENDED", "FAILED", "CLEANED"] } },
      { status: "INITIALIZING", createdAt: { $lte: staleInitCutoff } },
      { status: "READY", seedVersion: { $ne: cfg.seedVersion } },
      { status: "READY", seedMonthKey: { $nin: ["", currentMonthKey] } },
      { status: "READY", createdAt: { $lte: readyMaxAgeCutoff } },
    ],
  })
    .select("sessionId userId status")
    .lean();

  if (!expiredSessions || expiredSessions.length === 0) {
    return { cleanedSessions: 0, deletedDocs: 0 };
  }

  const sessionIds = expiredSessions.map((s) => s.sessionId);
  const userIds = expiredSessions.map((s) => s.userId);

  // Transition active sessions to EXPIRED -> CLEANED logically before hard record purge
  await models.DemoSession.updateMany(
    { sessionId: { $in: sessionIds }, status: "ACTIVE" },
    { $set: { status: "EXPIRED" } }
  );

  const deletedDocs = await purgeDemoUserData(userIds, { models, connection: conn });

  await models.DemoSession.deleteMany({
    sessionId: { $in: sessionIds },
  });

  return { cleanedSessions: expiredSessions.length, deletedDocs };
}

/**
 * Initializes an isolated Mongoose connection dedicated to demo sessions.
 * Never falls back to MONGO_URI if DEMO_MONGO_URI is missing or unsafe.
 */
async function connectDemoDatabase(uriOverride = null) {
  if (uriOverride) {
    state.uriOverride = uriOverride;
  }

  const cfg = getDemoConfig();
  const targetUri = (uriOverride || state.uriOverride || cfg.demoUri || "").trim();
  const targetDbName = uriOverride
    ? extractUriDbName(uriOverride) || cfg.demoDbName || "finflow_demo"
    : cfg.demoDbName || "finflow_demo";

  if (!uriOverride && !cfg.enabledFlag) {
    state.lastError = "DEMO_ENABLED is not enabled.";
    return { connected: false, reason: state.lastError };
  }

  if (!targetUri) {
    state.lastError = "DEMO_MONGO_URI is missing; demo mode disabled cleanly without touching production DB.";
    return { connected: false, reason: state.lastError };
  }

  if (!uriOverride && cfg.sameUriAndDb) {
    state.lastError = "DEMO_MONGO_URI points to the same host and database name as production MONGO_URI; rejected for data isolation.";
    return { connected: false, reason: state.lastError };
  }

  if (state.connection && state.connection.readyState === 1 && !uriOverride) {
    return { connected: true, dbName: state.connection.name };
  }

  if (state.connectingPromise && !uriOverride) {
    return state.connectingPromise;
  }

  state.connectingPromise = (async () => {
    try {
      if (state.connection) {
        await state.connection.close().catch(() => {});
        state.connection = null;
        state.models = null;
      }

      const conn = await mongoose
        .createConnection(targetUri, {
          dbName: targetDbName,
          serverSelectionTimeoutMS: 10000,
          connectTimeoutMS: 10000,
          socketTimeoutMS: 30000,
          maxPoolSize: 20,
          minPoolSize: 2,
        })
        .asPromise();

      state.connection = conn;
      state.models = createModelsForConnection(conn);
      state.lastError = null;

      if (!state.cleanupTimer && process.env.NODE_ENV !== "test") {
        state.cleanupTimer = setInterval(() => {
          cleanupExpiredDemoSessions().catch((err) => {
            console.warn("⚠️ Demo session cleanup warning:", err.message);
          });
        }, 5 * 60 * 1000);
        if (typeof state.cleanupTimer.unref === "function") {
          state.cleanupTimer.unref();
        }
      }

      return { connected: true, dbName: conn.name };
    } catch (err) {
      state.lastError = err.message;
      state.connection = null;
      state.models = null;
      return { connected: false, reason: err.message };
    } finally {
      state.connectingPromise = null;
    }
  })();

  return state.connectingPromise;
}

async function closeDemoDatabase() {
  if (state.cleanupTimer) {
    clearInterval(state.cleanupTimer);
    state.cleanupTimer = null;
  }
  state.uriOverride = null;
  if (state.connection) {
    await state.connection.close().catch(() => {});
    state.connection = null;
  }
  state.models = null;
}

function getDemoStatus() {
  const cfg = getDemoConfig();
  return {
    enabled: cfg.enabled,
    available: isDemoDbConnected(),
    reason: isDemoDbConnected() ? null : state.lastError || (!cfg.hasValidDemoUri ? "DEMO_MONGO_URI not configured" : "Demo DB disconnected"),
    ttlMinutes: cfg.ttlMinutes,
    maxActiveSessions: cfg.maxActiveSessions,
    poolMinReady: cfg.poolMinReady,
    poolMaxReady: cfg.poolMaxReady,
    seedVersion: cfg.seedVersion,
    dbName: state.connection?.name || null,
  };
}

module.exports = {
  connectDemoDatabase,
  closeDemoDatabase,
  isDemoDbConnected,
  getDemoModels,
  getDemoConnection,
  purgeDemoUserData,
  cleanupExpiredDemoSessions,
  getDemoStatus,
  getMonthKey,
};
