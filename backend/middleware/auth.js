const jwt = require("jsonwebtoken");
require("dotenv").config();
const { getDemoConfig } = require("../services/demoConfig");
const { isDemoDbConnected, connectDemoDatabase, getDemoModels, getDemoConnection } = require("../services/demoDbManager");
const { runWithDemoContext } = require("../services/dbContext");
const { createRateLimiter } = require("./demoRateLimiter");

let cachedDemoLimiter = null;
function getDemoRequestLimiter() {
  if (!cachedDemoLimiter) {
    const cfg = getDemoConfig();
    cachedDemoLimiter = createRateLimiter({
      windowMs: cfg.rateLimitWindowMs,
      maxRequests: cfg.apiRateLimitMax,
      keyPrefix: "demo_api",
    });
  }
  return cachedDemoLimiter;
}

/**
 * Inspects unverified token payload hint strictly to select verification secret
 * or route DB readiness checks safely (signature is ALWAYS cryptographically verified afterwards).
 */
function isDemoTokenHint(token) {
  try {
    const decoded = jwt.decode(token);
    return Boolean(decoded && (decoded.tokenType === "DEMO_SESSION" || decoded.demo === true));
  } catch {
    return false;
  }
}

async function authenticateDemoToken(token, cfg) {
  const decoded = jwt.verify(token, cfg.demoJwtSecret);
  if (
    decoded.tokenType !== "DEMO_SESSION" ||
    decoded.demo !== true ||
    !decoded.sessionId ||
    typeof decoded.userId !== "string" ||
    !decoded.userId.startsWith("demo_")
  ) {
    const err = new Error("Invalid demo authorization claim");
    err.status = 401;
    err.code = "INVALID_DEMO_TOKEN";
    throw err;
  }

  if (!cfg.enabled) {
    const err = new Error("Interactive demo mode is currently disabled.");
    err.status = 503;
    err.code = "DEMO_UNAVAILABLE";
    throw err;
  }

  if (!isDemoDbConnected()) {
    const connRes = await connectDemoDatabase();
    if (!connRes.connected || !isDemoDbConnected()) {
      const err = new Error("Isolated demo database is unavailable.");
      err.status = 503;
      err.code = "DEMO_UNAVAILABLE";
      throw err;
    }
  }

  const demoModels = getDemoModels();
  const demoConn = getDemoConnection();
  const sessionDoc = await demoModels.DemoSession.findOne({
    sessionId: decoded.sessionId,
    userId: decoded.userId,
  })
    .select("sessionId userId status expiresAt")
    .lean();

  if (!sessionDoc || sessionDoc.status !== "ACTIVE" || !sessionDoc.expiresAt || new Date(sessionDoc.expiresAt) <= new Date()) {
    const err = new Error("Demo session has expired or ended.");
    err.status = 401;
    err.code = "DEMO_SESSION_EXPIRED";
    throw err;
  }

  return { decoded, demoModels, demoConn, sessionDoc };
}

/**
 * Unified Auth & Demo Isolation Middleware.
 * Options:
 *  - demoOnly: true  -> rejects real-user tokens (used on /api/demo/reset etc.)
 *  - prodOnly: true  -> rejects demo tokens (used on sensitive real-account endpoints)
 */
const requireAuth = (options = {}) => {
  const { demoOnly = false, prodOnly = false } = options;

  return async (req, res, next) => {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      return res.status(401).json({ error: "Unauthorized" });
    }

    const token = authHeader.split(" ")[1];
    const isProd = process.env.NODE_ENV === "production";
    if (isProd && (!process.env.JWT_SECRET || process.env.JWT_SECRET.includes("fallback"))) {
      return res.status(500).json({ error: "Server authentication configuration error" });
    }

    const JWT_SECRET = process.env.JWT_SECRET || "finflow_dev_jwt_secret_fallback_2026";
    const cfg = getDemoConfig();

    if (isDemoTokenHint(token)) {
      if (prodOnly) {
        return res.status(403).json({
          error: "This action is restricted in Interactive Demo Mode.",
          code: "DEMO_RESTRICTED_ACTION",
        });
      }

      try {
        const { decoded, demoModels, demoConn, sessionDoc } = await authenticateDemoToken(token, cfg);

        req.auth = {
          userId: decoded.userId,
          isDemo: true,
          demoSessionId: decoded.sessionId,
          expiresAt: sessionDoc.expiresAt,
        };

        // Per-session record ceiling enforcement on mutating POST writes
        if (req.method === "POST" && !req.originalUrl.startsWith("/api/demo")) {
          const [txnCount, expCount, incCount] = await Promise.all([
            demoModels.LedgerTransaction.countDocuments({ userId: decoded.userId }),
            demoModels.Expense.countDocuments({ userId: decoded.userId }),
            demoModels.Income.countDocuments({ userId: decoded.userId }),
          ]);
          if (txnCount + expCount + incCount >= cfg.maxRecordsPerSession) {
            return res.status(429).json({
              error: "Demo session record limit reached. Please click Reset Demo to continue.",
              code: "DEMO_RECORD_LIMIT",
            });
          }
        }

        const limiter = getDemoRequestLimiter();
        return limiter(req, res, () => {
          return runWithDemoContext(
            {
              connection: demoConn,
              models: demoModels,
              sessionId: decoded.sessionId,
              userId: decoded.userId,
            },
            () => next()
          );
        });
      } catch (err) {
        return res.status(err.status || 401).json({
          error: err.message || "Invalid demo token",
          code: err.code || "INVALID_DEMO_TOKEN",
        });
      }
    }

    // Standard Production User Authentication
    if (demoOnly) {
      return res.status(403).json({
        error: "This endpoint requires an active Interactive Demo session.",
        code: "DEMO_ONLY_ENDPOINT",
      });
    }

    try {
      const decoded = jwt.verify(token, JWT_SECRET);
      // Belt-and-suspenders guard: reject demo-shaped claims even if signed differently
      if (decoded.tokenType === "DEMO_SESSION" || decoded.demo === true || (typeof decoded.userId === "string" && decoded.userId.startsWith("demo_"))) {
        return res.status(401).json({ error: "Demo tokens cannot authenticate as production users." });
      }
      req.auth = { userId: decoded.userId, isDemo: false };
      return next();
    } catch {
      return res.status(401).json({ error: "Invalid token" });
    }
  };
};

module.exports = {
  requireAuth,
  isDemoTokenHint,
  authenticateDemoToken,
};
