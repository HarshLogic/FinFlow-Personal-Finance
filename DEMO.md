# FinFlow — Interactive Quick Demo Architecture & Operations Guide

> **Status:** Production-Ready (Disabled Safely Until `DEMO_MONGO_URI` Configured)  
> **Seed Version:** `1` (`DEMO_SEED_VERSION`)  
> **Default Session Lifetime:** `60` minutes (`DEMO_SESSION_TTL_MINUTES`)  
> **Capacity Guard:** `25` simultaneous sessions (`DEMO_MAX_ACTIVE_SESSIONS`)

---

## 1. Demo Architecture

FinFlow's Interactive Quick Demo runs directly on the actual application stack — real React SPA components, Express controllers, deterministic calculation engines (`FinancialLedgerService`, `NetWorthService`, `BudgetEngine`, `AffordabilityEngine`, `MonthlyReportService`, `FinancialHealthService`), and MongoDB ACID sessions — without duplicating business logic or using hardcoded UI mockups.

```mermaid
flowchart LR
    Visitor["Landing Page ('Quick Demo' CTA + Hover Chunk Prefetch)"] -->|"POST /api/demo/session (Rate Limited)"| DemoCtrl["Demo Route Controller (/api/demo)"]
    DemoCtrl -->|"Atomic findOneAndUpdate Claim (READY -> ACTIVE)"| DemoSvc["DemoSessionService"]
    DemoSvc -->|"Pool Empty? Bounded Bulk Cold Fallback"| DemoSeed["DemoSeedService (Compiled Batch insertMany)"]
    DemoSvc -->|"Non-blocking Async Replenish (DemoPoolLock)"| PoolWorker["Background Pool Pre-Warmer (min=3, max=5)"]
    PoolWorker -->|"Full Pre-Warm + Bootstrap Snapshot"| DemoDB[("Isolated Demo DB (finflow_demo)")]
    DemoCtrl -->|"Demo JWT + bootstrap payload"| Dashboard["Lazy Dashboard Chunk (0-extra-call render)"]
    Dashboard -->|"Refreshes via GET /api/summary/bootstrap"| AuthMW["requireAuth MW (.lean() Session Check)"]
    AuthMW -->|"AsyncLocalStorage Demo Context"| Engines["FinFlow Services & Routes"]
```

---

## 2. Session Lifecycle & Pre-Initialized Session Pooling

1. **Background Pool Pre-Warming (`INITIALIZING -> READY`):**
   - On isolated Demo DB connection and after every claim/reset/end event (unless `DEMO_ENABLE_BACKGROUND_POOL=false`), `ensureReadyPool()` acquires a short-lived DB lease (`DemoPoolLock`, TTL `45s` via `DEMO_POOL_LOCK_TTL_MS`) to prevent multi-instance duplicate warm-ups.
   - Missing slots up to `DEMO_POOL_MIN_READY` (default `3`, capped at `DEMO_POOL_MAX_READY` default `5`) are pre-seeded in bounded parallel batches (`DEMO_INIT_CONCURRENCY` default `2`).
   - `seedDemoSessionData()` compiles the entire deterministic 6-month ledger plan in memory (~225 docs across `Account`, `Expense`, `Income`, `Stock`, `MutualFund`, `FixedDeposit`, `Liability`, `SplitExpense`, `RecurringObligation`, `SavingsGoal`, `LedgerTransaction`, `AuditTrail`), bulk-inserts collections in one parallel `Promise.all(insertMany)` wave, runs `analyzeAffordability()` + `generateMonthlyReport()` for past months `-5..-1`, validates `Net Worth === ₹2,95,000`, and precomputes `bootstrapSnapshot`.
   - `READY` sessions store `expiresAt: null` — the visitor countdown clock NEVER starts until a session is claimed!
2. **Atomic Claim Initialization (`POST /api/demo/session`, `READY -> ACTIVE`):**
   - Triggered when a visitor clicks **Quick Demo** on the Landing Page (zero registration or password required).
   - Executes a single atomic `DemoSession.findOneAndUpdate({ status: "READY", seedVersion, seedMonthKey }, { $set: { status: "ACTIVE", claimedAt: now, expiresAt, lastActiveAt: now, createdByIpHash } }, { sort: { createdAt: 1 }, returnDocument: "after" })` so two concurrent visitors can never claim the same session.
   - Returns `{ token, demoSession, user, summarySnapshot, bootstrap, poolHit: true }` immediately and triggers non-blocking pool replenishment via `setImmediate`.
   - **Empty Pool Fallback:** If the pool is empty under sudden burst traffic, `createDemoSession` runs through a bounded concurrency queue (`DEMO_INIT_CONCURRENCY`) using fast-mode bulk seeding (`insertMany` + latest `-1` CA report + 2 affordability simulations in parallel) and backfills historical CA months `-5..-2` safely in the background.
3. **Single-Pass Dashboard Bootstrap & Code Splitting:**
   - Upon initial entry via Quick Demo (or Demo Reset), `Dashboard.jsx` consumes the preloaded `bootstrap` payload immediately with 0 follow-up HTTP requests; subsequent loads/refreshes call `GET /api/summary/bootstrap`, executing 1 deduplicated `.lean()` parallel read wave instead of 9 redundant HTTP requests.
   - `App.jsx` splits `Dashboard`, secondary pages, `Chatbot`, `DemoTour`, and `OnboardingModal` via `React.lazy`, while hovering/focusing Quick Demo prefetches `Dashboard`'s webpack chunk cleanly without touching the backend.
4. **Guided Product Tour, Reset & Expiration Cleanup (`POST /api/demo/reset`, `DELETE /api/demo/session`):**
   - Displays persistent top `DemoBanner` and dismissible 8-step **DemoTour**.
   - **Reset:** Runs parallel `purgeDemoUserData` + fast bulk `seedDemoSessionData` (~190ms local RS / ~2.26s remote Atlas).
   - **Expiration Sweep (`ACTIVE -> EXPIRED -> CLEANED`):** Reclaims expired `ACTIVE` sessions, failed/stuck `INITIALIZING` docs (>3m), and stale `READY` sessions from prior months or older `DEMO_SEED_VERSION`s without ever deleting valid active `READY` pool entries.

---

## 3. Deterministic Synthetic Financial Dataset (`Demo User`)

All initial dashboard metrics are calculated dynamically by FinFlow's production financial services from seeded 6-month ledger history (`openingBalance` -> chronological `FinancialLedgerService` entries):

| Dimension | Preloaded Demo Profile | Initial Calculated Output |
| :--- | :--- | :--- |
| **Accounts** | HDFC Bank (₹90,000), SBI Bank (₹55,000), Cash Wallet (₹5,000) | **Liquid Cash:** `₹1,50,000` |
| **Investments** | Stocks ₹80,000 (`TCS`, `INFY`, `HDFCBANK` sample prices), MFs ₹60,000 (SIP `₹8,000/mo`), 1-Yr FD `₹40,000` (accrued today) | **Investments:** `₹1,80,000` |
| **Peer Receivables** | Priya Sharma (`₹3,500 PENDING`), Rahul Verma (`₹1,500 remaining PARTIAL`), Kabir Mehta (`₹2,000 SETTLED`) | **Outstanding Receivables:** `₹5,000` |
| **Liabilities** | Education Loan (₹60,000 original, 4 past EMIs of ₹5,000 principal + ₹450 interest paid) | **Outstanding Principal:** `₹40,000` |
| **Balance Sheet** | Total Assets `1,50,000 + 1,80,000 + 5,000 = ₹3,35,000` minus Liabilities `₹40,000` | **Net Worth:** `₹2,95,000` |
| **Current Month Cashflow** | Income `₹75,000` (Salary ₹65k + Freelance ₹10k); Expenses `₹35,000` (Needs ₹24.5k / Wants ₹10.5k) | **Savings:** `₹40,000` (`53.33%`) |
| **Obligations** | 5 Paid current-cycle bills (`₹17,700`) + 3 Upcoming bills (`₹8,750` total across Gym, Insurance, Loan EMI) | Paid bills not double-counted |
| **Budget & Goals** | `cycleStartDay: 1`, `monthlySavingsGoal: ₹25,000`, `minSafetyBuffer: ₹30,000`, 4 active Savings Goals | **Safe-to-Spend:** Dynamic live calculation |
| **History & Audits** | 6 chronological months of Salary, Freelance, Rent, Groceries, Utilities, Travel, Medical, Dining, Transfers, Investments, Loan & Split Settlements + 5 completed CA Reports | Real Health Score & Foundation Score (`50/100`) |

---

## 4. Database Isolation Mechanism

- **Zero Production Shared DB Risk:** Demo sessions connect exclusively via a dedicated Mongoose connection (`demoDbManager.js` -> `mongoose.createConnection(DEMO_MONGO_URI, { dbName: DEMO_DB_NAME })`). Production traffic remains permanently bound to default `mongoose.connection` (`MONGO_URI`).
- **Fail-Safe Disablement:** If `DEMO_ENABLED !== "true"` or `DEMO_MONGO_URI` is unset, or if normalized `(DEMO_MONGO_URI, DEMO_DB_NAME)` matches production `(MONGO_URI, prodDbName)`, initialization aborts cleanly (`503 DEMO_UNAVAILABLE`) and NEVER falls back to the production database.
- **Request-Scoped Proxies (`dbContext.js` + `models/index.js` + `dbTransaction.js`):**
  - Authenticated demo requests run inside Node's `AsyncLocalStorage` (`runWithDemoContext`).
  - Exported Mongoose models are Context-Aware Proxies forwarding calls transparently to `demoConn`'s models during demo requests and to production models otherwise.
  - `runInTransaction` opens ACID MongoDB replica-set sessions on `demoConn` during demo requests and `mongoose` during production requests.
- **Hard Guarded Cleanup:** `purgeDemoUserData` and `cleanupExpiredDemoSessions` explicitly verify `connection !== mongoose.connection` and `userId.startsWith("demo_")` before calling `deleteMany`.

---

## 5. API Endpoints (`backend/routes/demo.js`)

| Method | Endpoint | Auth | Purpose | Status Codes |
| :--- | :--- | :--- | :--- | :--- |
| `GET` | `/api/demo/status` | Public | Returns non-secret availability, TTL, and seed version status. | 200 |
| `POST` | `/api/demo/session` | Public (IP Rate-Limited) | Creates an isolated `demo_<id>` session, seeds 6-month data, returns Demo JWT + initial snapshot. | 201, 429, 503 |
| `GET` | `/api/demo/session` | Demo JWT (`demoOnly`) | Returns active session timestamps, countdown seconds, and reset count. | 200, 401, 403 |
| `POST` | `/api/demo/reset` | Demo JWT (`demoOnly`) | Purges only the caller's demo records and restores deterministic initial state. | 200, 401, 403 |
| `DELETE` | `/api/demo/session` | Demo JWT (`demoOnly`) | Purges all session-owned demo data and removes `DemoSession`. | 200, 401, 403 |

All existing feature APIs (`/api/summary`, `/api/ledger/*`, `/api/accounts/*`, `/api/expenses/*`, `/api/income/*`, `/api/budget/*`, `/api/obligations/*`, `/api/splits/*`, `/api/stocks/*`, `/api/mutualfunds/*`, `/api/fds/*`, `/api/assets/*`, `/api/liabilities/*`, `/api/reports/*`, `/api/affordability/*`, `/api/financial-foundation`, `/api/financial-rules`) are reused under Demo JWT context with strict isolation.

---

## 6. Authentication & External Integration Restrictions

- **Separate Cryptographic Namespace:** Demo JWTs are signed using `DEMO_JWT_SECRET` (or HMAC-SHA256 derived secret from `JWT_SECRET`) with `{ tokenType: "DEMO_SESSION", demo: true }`. Standard user verification explicitly rejects any token containing demo claims, and demo endpoints explicitly reject production user tokens.
- **Disabled Sensitive Account Actions:** `/api/auth/change-password`, `/api/auth/google` linking, and production user lookups return `403 DEMO_RESTRICTED_ACTION` for demo tokens. `UserProfile.jsx` surfaces clear explanatory text instead of password forms.
- **Blocked External Market Lookups:** `backend/routes/stocks.js` skips outbound AlphaVantage HTTP requests when `isDemoContext()` is `true`, preventing quota exhaustion from public demo visitors.
- **Abuse Controls:** IP-based sliding-window rate limiting (`demoRateLimiter.js`), `DEMO_MAX_ACTIVE_SESSIONS`, and per-session `DEMO_MAX_RECORDS_PER_SESSION` write limits prevent resource abuse.
- **Production Cron Exclusion:** `backend/cron/schedular.js` runs strictly on production `mongoose.connection` and never processes ephemeral demo sessions.

---

## 7. Environment Configuration (`backend/.env`)

```dotenv
DEMO_ENABLED=true
DEMO_MONGO_URI=mongodb+srv://<demo-user>:<demo-pwd>@<isolated-demo-cluster>/finflow_demo
DEMO_DB_NAME=finflow_demo
DEMO_SESSION_TTL_MINUTES=60
DEMO_MAX_ACTIVE_SESSIONS=25
DEMO_MAX_RECORDS_PER_SESSION=600
DEMO_SEED_VERSION=1
DEMO_POOL_MIN_READY=3
DEMO_POOL_MAX_READY=5
DEMO_INIT_CONCURRENCY=2
DEMO_POOL_LOCK_TTL_MS=45000
DEMO_POOL_MAX_AGE_MINUTES=360
DEMO_ENABLE_BACKGROUND_POOL=true
# Optional dedicated demo signing secret (auto-derived via HMAC-SHA256 if omitted)
DEMO_JWT_SECRET=<high-entropy-64-char-demo-secret>
```

### Observed Performance Benchmarks (Measured Before vs After)
- **Remote Atlas WAN (`DEMO_MONGO_URI`):**
  - Pre-optimization `createDemoSession()` (sequential ledger replay): `92,263.39 ms` (~92.3s)
  - Post-optimization warm pool claim: `102.16 – 206.27 ms` (`avg 170.78 ms`, **~540x faster**)
  - Post-optimization empty-pool cold fallback (bulk `insertMany` + parallel latest report & sims): `2,871.48 ms`
  - Post-optimization `resetDemoSession()`: `2,256.58 ms`
  - Post-optimization `getDashboardBootstrapData()` single pass: `41.74 ms` (replaces 9 separate HTTP requests)
- **Frontend Production Bundle (`npm run build`):**
  - Pre-optimization monolithic `main.js`: `308.43 kB` gzipped
  - Post-optimization initial `main.js`: `139.77 kB` gzipped (`-54.7%`, with lazy `page-dashboard` `13.38 kB`, Recharts chunk `99.58 kB`, and 12 secondary page/modal chunks)

---

## 8. Hosting Cost Considerations

- **Zero Duplicate Hosting Cost:** Reuses the existing React SPA bundle and Express Node.js API server.
- **Economical Isolated Database:** Runs cleanly on a separate low-cost/free-tier MongoDB Atlas `finflow_demo` replica-set cluster (M0 shared tier costs `$0/mo` with bounded storage: 25 concurrent capped sessions × ~100 small docs stays well under 5 MB total footprint thanks to automatic 5-minute + lazy session expiry cleanup).
- **Zero External API Spend:** Demo sessions disable live AlphaVantage fetches cleanly and use sample market prices.

---

## 9. Testing & Deployment Instructions

- **Backend Unit & Security Suite (`node:test`):**
  ```bash
  cd backend && node --test tests/*.test.js
  ```
- **Real MongoDB Replica Set Integration Tests:**
  Start an isolated replica set (for example `docker run -d --rm -p 27099:27017 mongo:7 --replSet rs0` + `rs.initiate(...)`) and run:
  ```bash
  cd backend
  TEST_DEMO_MONGO_URI="mongodb://127.0.0.1:27099/finflow_demo?replicaSet=rs0&directConnection=true" \
    node --test tests/demoReplicaSet.integration.js
  ```
- **Frontend Test Suite & Build:**
  ```bash
  cd frontend && CI=true npm test -- --watchAll=false && npm run build
  ```
- **Deployment Notes:** Provision an isolated MongoDB replica set / dedicated Atlas user (`finflow_demo`), configure `DEMO_ENABLED=true`, `DEMO_MONGO_URI`, and optional `DEMO_JWT_SECRET`, and verify `GET /health` reports `"demoDbConnected": true`.

---

## 10. Known Limitations

1. **Sample Stock Market Prices:** Live external stock quotes are intentionally bypassed in Demo Mode to protect AlphaVantage API quotas and maintain deterministic baseline calculations. Visitors can still update CMP manually via UI controls.
2. **In-Memory Rate Limiter Scope:** `demoRateLimiter.js` tracks sliding windows in-process to avoid adding Redis infrastructure; across multi-instance horizontal backend scaling, rate limits apply per Node worker instance (while `DEMO_MAX_ACTIVE_SESSIONS` remains globally enforced in MongoDB `DemoSession`).
3. **Ephemeral Demo Storage:** All edits, goals, and ledger transactions created inside Demo Mode exist solely inside the isolated demo database for up to `DEMO_SESSION_TTL_MINUTES` (default `60` minutes) and cannot be migrated automatically into a newly registered real user account.
