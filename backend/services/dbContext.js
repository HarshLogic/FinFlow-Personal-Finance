const { AsyncLocalStorage } = require("node:async_hooks");

const dbStorage = new AsyncLocalStorage();

/**
 * Runs `fn` inside an isolated demo request database scope.
 * Never mutates global mongoose connection or production models.
 */
function runWithDemoContext({ connection, models, sessionId, userId }, fn) {
  return dbStorage.run(
    {
      mode: "demo",
      connection,
      models,
      sessionId,
      userId,
    },
    fn
  );
}

function getDbStore() {
  return dbStorage.getStore() || null;
}

function isDemoContext() {
  return dbStorage.getStore()?.mode === "demo";
}

function getDemoScopeInfo() {
  const store = dbStorage.getStore();
  if (!store || store.mode !== "demo") return null;
  return {
    sessionId: store.sessionId,
    userId: store.userId,
    dbName: store.connection?.name || null,
  };
}

function getActiveConnection() {
  return dbStorage.getStore()?.connection || null;
}

function getContextModel(name) {
  const store = dbStorage.getStore();
  if (store && store.mode === "demo" && store.models && store.models[name]) {
    return store.models[name];
  }
  return null;
}

module.exports = {
  runWithDemoContext,
  getDbStore,
  isDemoContext,
  getDemoScopeInfo,
  getActiveConnection,
  getContextModel,
};
