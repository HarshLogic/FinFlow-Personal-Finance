const mongoose = require("mongoose");
const { getActiveConnection } = require("./dbContext");

/**
 * Determines whether a Mongoose/Mongo error indicates a standalone server
 * that does not support multi-document transactions.
 */
function isStandaloneTopologyError(err) {
  if (!err) return false;
  const msg = String(err.message || "");
  return (
    err.code === 20 ||
    err.codeName === "IllegalOperation" ||
    msg.includes("Transaction numbers are only allowed on a replica set member or mongos") ||
    msg.includes("Sessions are not supported")
  );
}

/**
 * Executes `work(session)` inside an ACID multi-document MongoDB transaction.
 * Aborts cleanly on any failure so partial financial mutations never persist.
 *
 * Supports custom `sessionFactory` injection for deterministic unit/integration testing.
 */
async function runInTransaction(work, options = {}) {
  const activeConn = getActiveConnection();
  const startSessionFn =
    options.startSession ||
    (() => (activeConn ? activeConn.startSession() : mongoose.startSession()));
  const requireTransaction =
    options.requireTransaction !== undefined
      ? options.requireTransaction
      : process.env.NODE_ENV === "production";

  let session = null;
  try {
    session = await startSessionFn();
  } catch (err) {
    if (!requireTransaction && isStandaloneTopologyError(err)) {
      return work(null);
    }
    throw err;
  }

  let result;
  try {
    if (typeof session.withTransaction === "function") {
      await session.withTransaction(async () => {
        result = await work(session);
      });
      return result;
    }

    // Fallback explicit session lifecycle if custom session mock uses start/commit/abort
    session.startTransaction();
    try {
      result = await work(session);
      await session.commitTransaction();
      return result;
    } catch (innerErr) {
      await session.abortTransaction();
      throw innerErr;
    }
  } catch (err) {
    if (!requireTransaction && isStandaloneTopologyError(err)) {
      console.warn(
        "⚠️ MongoDB standalone topology detected; executing non-production ledger operation without replica-set session."
      );
      return work(null);
    }
    throw err;
  } finally {
    if (session && typeof session.endSession === "function") {
      await session.endSession();
    }
  }
}

module.exports = {
  runInTransaction,
  isStandaloneTopologyError,
};
