# Performance & Scalability Standards

## 1. Database Query & Initialization Optimization
- **Index All Queries:** Ensure every query is backed by an index starting with `{ userId: 1 }` and append sort keys cleanly (e.g., `{ userId: 1, isActive: 1, createdAt: 1 }`) to eliminate in-memory `SORT` stages.
- **Single-Pass Bootstrap Endpoints:** Prefer consolidated `.lean()` + `Promise.all` bootstrap endpoints (`GET /api/summary/bootstrap`) over firing redundant multi-endpoint waterfalls that query identical base collections multiple times; always normalize `Decimal128` via `transformDecimal128` when returning `.lean()` docs.
- **Batch Seeding Over Sequential Loops:** Deterministic synthetic/seed dataset creation (such as Interactive Demo provisioning) must compile relational IDs in memory and execute parallel `insertMany` collection batches + pre-warmed pooling rather than sequential remote transactions.
- **Enforce Pagination:** Never return unbounded record sets. Enforce `.limit(50)` on transaction and report lists.
- **Selective Projections:** Use `.select(...)` to avoid fetching unused document fields.
- **Avoid N+1 Queries:** Use Mongoose `.populate()` or single `$in` queries instead of querying related collections inside loops.

---

## 2. Frontend Performance
- **Route-Level Code Splitting:** Lazy-load secondary pages and heavy chart/assistant views via `React.lazy` and `<Suspense>` so unauthenticated entry bundles stay compact.
- **Safe Chunk Prefetching:** Prefetch static JS chunks (e.g., Dashboard on CTA hover/focus) without triggering database writes or backend session creation on passive page views.
- **Tabular Figures:** Always apply `font-variant-numeric: tabular-nums` to numbers to prevent browser layout reflows during state updates.
- **Memoization:** Wrap expensive sorting or filtering calculations in `useMemo`.
- **Debounced Sliders:** Debounce interactive range sliders (e.g. Wealth Projection) by 300-400ms before triggering backend API calls.
- **Bundle Footprint:** Avoid importing monolithic dependencies; use modular imports (e.g. `lucide-react` tree-shaken icons).

---

## 3. Prudent Optimization Principle
- Do not introduce distributed caching (Redis) or microservice decomposition until profiling on real user load justifies the operational complexity; coordinate singleton background pool work via lightweight MongoDB leases (`DemoPoolLock`).
