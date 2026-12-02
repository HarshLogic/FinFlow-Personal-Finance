const crypto = require("crypto");

/**
 * Lightweight zero-dependency sliding-window in-memory rate limiter
 * protecting public demo creation and demo API abuse.
 */
function createRateLimiter({ windowMs = 60_000, maxRequests = 60, keyPrefix = "rl" } = {}) {
  const hits = new Map();

  // Periodic background prune avoiding unbounded Map growth
  const pruneTimer = setInterval(() => {
    const now = Date.now();
    for (const [k, entry] of hits.entries()) {
      if (now - entry.windowStart >= windowMs) {
        hits.delete(k);
      }
    }
  }, Math.max(30_000, windowMs));
  if (typeof pruneTimer.unref === "function") pruneTimer.unref();

  return function rateLimitMiddleware(req, res, next) {
    if (process.env.DEMO_DISABLE_RATE_LIMIT === "true") {
      return next();
    }

    const rawIp =
      req.headers["x-forwarded-for"]?.split(",")[0]?.trim() ||
      req.ip ||
      req.socket?.remoteAddress ||
      "unknown";
    const key = `${keyPrefix}:${req.auth?.sessionId || rawIp}`;
    const now = Date.now();

    let entry = hits.get(key);
    if (!entry || now - entry.windowStart >= windowMs) {
      entry = { count: 0, windowStart: now };
    }
    entry.count += 1;
    hits.set(key, entry);

    const remaining = Math.max(0, maxRequests - entry.count);
    res.setHeader("X-RateLimit-Limit", String(maxRequests));
    res.setHeader("X-RateLimit-Remaining", String(remaining));

    if (entry.count > maxRequests) {
      const retryAfterSec = Math.ceil((entry.windowStart + windowMs - now) / 1000);
      res.setHeader("Retry-After", String(Math.max(1, retryAfterSec)));
      return res.status(429).json({
        error: "Too many demo requests. Please wait briefly before retrying.",
        code: "RATE_LIMIT_EXCEEDED",
        retryAfterSeconds: Math.max(1, retryAfterSec),
      });
    }
    return next();
  };
}

function hashClientIp(req) {
  const rawIp =
    req.headers["x-forwarded-for"]?.split(",")[0]?.trim() ||
    req.ip ||
    req.socket?.remoteAddress ||
    "unknown";
  return crypto.createHash("sha256").update(rawIp).digest("hex").slice(0, 16);
}

module.exports = {
  createRateLimiter,
  hashClientIp,
};
