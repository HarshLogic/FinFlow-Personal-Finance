const crypto = require("crypto");

function clampInt(raw, fallback, min, max) {
  const num = Number.parseInt(raw, 10);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, num));
}

function normalizeMongoUri(uri) {
  if (!uri || typeof uri !== "string") return "";
  return uri.trim().replace(/\/+$/, "");
}

function extractUriDbName(uri) {
  if (!uri) return "";
  try {
    const clean = uri.replace(/^mongodb(\+srv)?:\/\//, "http://");
    const parsed = new URL(clean);
    return parsed.pathname.replace(/^\/+/, "").split("/")[0] || "";
  } catch {
    return "";
  }
}

function getDemoConfig() {
  const prodUri = normalizeMongoUri(process.env.MONGO_URI || "mongodb://127.0.0.1:27017/finflow");
  const prodDbName = (process.env.MONGO_DB_NAME || extractUriDbName(prodUri) || "finflow").trim();

  const demoUri = normalizeMongoUri(process.env.DEMO_MONGO_URI || "");
  const demoDbName = (process.env.DEMO_DB_NAME || extractUriDbName(demoUri) || "finflow_demo").trim();

  const explicitFlag = process.env.DEMO_ENABLED;
  const enabledFlag = explicitFlag !== undefined ? explicitFlag === "true" : Boolean(demoUri);

  // Security Invariant: Demo DB configuration MUST be present and NEVER resolve to the exact production database
  const sameUriAndDb =
    Boolean(demoUri) &&
    demoUri === prodUri &&
    demoDbName.toLowerCase() === prodDbName.toLowerCase();

  const hasValidDemoUri = Boolean(demoUri) && !sameUriAndDb;

  const prodJwtSecret = process.env.JWT_SECRET || "finflow_dev_jwt_secret_fallback_2026";
  const demoJwtSecret =
    (process.env.DEMO_JWT_SECRET || "").trim() ||
    crypto.createHmac("sha256", prodJwtSecret).update("finflow-demo-token-namespace-v1").digest("hex");

  const poolMinReady = clampInt(process.env.DEMO_POOL_MIN_READY, 3, 0, 20);
  const poolMaxReady = Math.max(
    poolMinReady,
    clampInt(process.env.DEMO_POOL_MAX_READY, 5, 0, 30)
  );
  const initConcurrency = clampInt(process.env.DEMO_INIT_CONCURRENCY, 2, 1, 5);
  const poolLockTtlMs = clampInt(process.env.DEMO_POOL_LOCK_TTL_MS, 45_000, 5_000, 300_000);
  const poolMaxAgeMinutes = clampInt(process.env.DEMO_POOL_MAX_AGE_MINUTES, 360, 5, 1440);
  const enableBackgroundPool =
    process.env.DEMO_ENABLE_BACKGROUND_POOL !== undefined
      ? process.env.DEMO_ENABLE_BACKGROUND_POOL === "true"
      : process.env.NODE_ENV !== "test";

  return {
    enabled: enabledFlag && hasValidDemoUri,
    enabledFlag,
    hasValidDemoUri,
    sameUriAndDb,
    demoUri,
    demoDbName,
    prodDbName,
    ttlMinutes: clampInt(process.env.DEMO_SESSION_TTL_MINUTES, 60, 5, 240),
    maxActiveSessions: clampInt(process.env.DEMO_MAX_ACTIVE_SESSIONS, 25, 1, 500),
    maxRecordsPerSession: clampInt(process.env.DEMO_MAX_RECORDS_PER_SESSION, 600, 100, 5000),
    seedVersion: String(process.env.DEMO_SEED_VERSION || "1").trim() || "1",
    rateLimitWindowMs: clampInt(process.env.DEMO_RATE_LIMIT_WINDOW_MS, 15 * 60 * 1000, 10000, 3600000),
    createRateLimitMax: clampInt(process.env.DEMO_CREATE_RATE_LIMIT_MAX, 12, 2, 200),
    apiRateLimitMax: clampInt(process.env.DEMO_API_RATE_LIMIT_MAX, 240, 20, 2000),
    demoJwtSecret,
    poolMinReady,
    poolMaxReady,
    initConcurrency,
    poolLockTtlMs,
    poolMaxAgeMinutes,
    enableBackgroundPool,
  };
}

module.exports = {
  getDemoConfig,
  normalizeMongoUri,
  extractUriDbName,
};
