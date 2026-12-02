const router = require("express").Router();
const { requireAuth } = require("../middleware/auth");
const { createRateLimiter, hashClientIp } = require("../middleware/demoRateLimiter");
const { getDemoConfig } = require("../services/demoConfig");
const {
  createDemoSession,
  getDemoSessionInfo,
  resetDemoSession,
  endDemoSession,
  getPoolStats,
  getDemoStatus,
} = require("../services/demoSessionService");

const cfg = getDemoConfig();

const createSessionLimiter = createRateLimiter({
  windowMs: cfg.rateLimitWindowMs,
  maxRequests: cfg.createRateLimitMax,
  keyPrefix: "demo_create",
});

const demoControlLimiter = createRateLimiter({
  windowMs: cfg.rateLimitWindowMs,
  maxRequests: cfg.apiRateLimitMax,
  keyPrefix: "demo_ctrl",
});

// GET /api/demo/status - Public availability & configuration summary (no secrets)
router.get("/status", async (req, res) => {
  const base = getDemoStatus();
  if (req.query.includePool === "true") {
    const pool = await getPoolStats().catch(() => null);
    return res.json({ success: true, ...base, pool });
  }
  res.json({ success: true, ...base });
});

// POST /api/demo/session - Initialize isolated demo session without login/registration
router.post("/session", createSessionLimiter, async (req, res) => {
  try {
    const clientIpHash = hashClientIp(req);
    const result = await createDemoSession({ clientIpHash });
    res.status(201).json({
      success: true,
      ...result,
    });
  } catch (err) {
    res.status(err.status || 500).json({
      error: err.message,
      code: err.code || "DEMO_CREATE_FAILED",
    });
  }
});

// GET /api/demo/session - Inspect active demo session status & remaining lifetime
router.get("/session", demoControlLimiter, requireAuth({ demoOnly: true }), async (req, res) => {
  try {
    const sessionInfo = await getDemoSessionInfo(req.auth.demoSessionId, req.auth.userId);
    res.json({ success: true, demoSession: sessionInfo });
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message, code: err.code || "DEMO_SESSION_ERROR" });
  }
});

// POST /api/demo/reset - Atomically reset current demo session to deterministic baseline
router.post("/reset", demoControlLimiter, requireAuth({ demoOnly: true }), async (req, res) => {
  try {
    const result = await resetDemoSession(req.auth.demoSessionId, req.auth.userId);
    res.json({
      success: true,
      message: "Demo session reset cleanly to initial synthetic profile.",
      ...result,
    });
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message, code: err.code || "DEMO_RESET_FAILED" });
  }
});

// DELETE /api/demo/session - End demo session and wipe session-owned demo records
router.delete("/session", demoControlLimiter, requireAuth({ demoOnly: true }), async (req, res) => {
  try {
    const resDel = await endDemoSession(req.auth.demoSessionId, req.auth.userId);
    res.json({
      success: true,
      message: "Demo session ended and isolated data cleared.",
      ...resDel,
    });
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message, code: err.code || "DEMO_DELETE_FAILED" });
  }
});

module.exports = router;
