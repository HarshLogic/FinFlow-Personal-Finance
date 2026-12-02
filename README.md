<div align="center">

```
███████╗██╗███╗   ██╗ █████╗ ███╗   ██╗ ██████╗███████╗
██╔════╝██║████╗  ██║██╔══██╗████╗  ██║██╔════╝██╔════╝
█████╗  ██║██╔██╗ ██║███████║██╔██╗ ██║██║     █████╗  
██╔══╝  ██║██║╚██╗██║██╔══██║██║╚██╗██║██║     ██╔══╝  
██║     ██║██║ ╚████║██║  ██║██║ ╚████║╚██████╗███████╗
╚═╝     ╚═╝╚═╝  ╚═══╝╚═╝  ╚═╝╚═╝  ╚═══╝ ╚═════╝╚══════╝
          ███████╗██╗      ██████╗ ██╗    ██╗
          ██╔════╝██║     ██╔═══██╗██║    ██║
          █████╗  ██║     ██║   ██║██║ █╗ ██║
          ██╔══╝  ██║     ██║   ██║██║███╗██║
          ██║     ███████╗╚██████╔╝╚███╔███╔╝
          ╚═╝     ╚══════╝ ╚═════╝  ╚══╝╚══╝ 
```

# Finance Flow — Personal Financial Operating System

**Track every rupee. Defend your safety nets. Simulate major purchases. Compound your future wealth.**

[![Node.js](https://img.shields.io/badge/Node.js-20%2B-339933?style=for-the-badge&logo=node.js&logoColor=white)](https://nodejs.org/)
[![React 19](https://img.shields.io/badge/React-19.2-61DAFB?style=for-the-badge&logo=react&logoColor=black)](https://react.dev/)
[![Express 5](https://img.shields.io/badge/Express-5.2-000000?style=for-the-badge&logo=express&logoColor=white)](https://expressjs.com/)
[![MongoDB](https://img.shields.io/badge/MongoDB-Atlas%20%2F%20Mongoose%209-47A248?style=for-the-badge&logo=mongodb&logoColor=white)](https://www.mongodb.com/)
[![Tailwind CSS](https://img.shields.io/badge/Tailwind_CSS-3.4-38B2AC?style=for-the-badge&logo=tailwind-css&logoColor=white)](https://tailwindcss.com/)
[![Tests](https://img.shields.io/badge/Tests-83%20Backend%20%7C%203%20Replica%20Set%20%7C%2030%20Frontend%20PASS-22C55E?style=for-the-badge&logo=jest&logoColor=white)](#-automated-testing--quality-assurance)
[![License: MIT](https://img.shields.io/badge/License-MIT-D4A843?style=for-the-badge)](LICENSE)

</div>

---

## 📑 Table of Contents

- [Overview](#-overview)
- [Key Features](#-key-features)
- [System Design & Architecture](#-system-design--architecture)
  - [1. User Flow Diagram](#1-user-flow-diagram)
  - [2. Data Flow Diagram (DFD)](#2-data-flow-diagram-dfd)
  - [3. System Architecture](#3-system-architecture)
  - [4. Component & Layer Responsibility](#4-component--layer-responsibility)
  - [5. Transaction Lifecycle & ACID Ledger Flow](#5-transaction-lifecycle--acid-ledger-flow)
  - [6. Core Mathematical Engines](#6-core-mathematical-engines)
  - [7. Entity-Relationship Data Model](#7-entity-relationship-data-model)
  - [8. Security & Fault Tolerance](#8-security--fault-tolerance)
- [Project Directory Structure](#-project-directory-structure)
- [Complete API Reference](#-complete-api-reference)
- [Getting Started & Local Setup](#-getting-started--local-setup)
- [Automated Testing & Quality Assurance](#-automated-testing--quality-assurance)
- [License & Acknowledgments](#-license--acknowledgments)

---

## 🌟 Overview

**FinFlow** is a modern, production-grade **Personal Financial Operating System** designed to bridge the gap between simple expense tracking and institutional-grade personal financial management. 

Traditional budgeting apps passively list past transactions. FinFlow actively protects your financial future by calculating your **real-time daily Safe-to-Spend allowance**, auditing your monthly financial health with an automated **Personal CA Report**, simulating major purchase decisions before money leaves your account (**Can I Afford It?**), and reinforcing core financial habits with a **28-rule Financial Rulebook** and **12 interactive calculators**.

---

## ⚡ Key Features

| Feature Module | Core Functionality | Real-World Value |
| :--- | :--- | :--- |
| **🛡️ Safe-to-Spend Engine** | Deducts upcoming bills, savings goals, and emergency buffers from liquid cash to compute daily disposable allowance. | Eliminates the false illusion of high bank balances; prevents end-of-month cash deficits. |
| **📊 Monthly Personal CA Report** | Automated review evaluating an explainable 0–100 Financial Health Score across 6 weighted factors. Exports 2-page PDF & CSV. | Acts as an automated Chartered Accountant review of savings, spending discipline, and net worth growth. |
| **🛒 "Can I Afford It?" Simulator** | Decision engine analyzing purchases (Full Cash vs. Reducing-Balance EMI) against available capacity without breaching emergency funds. | Prevents impulse buying and buyer's remorse; one-click conversion to active savings milestones. |
| **🎯 Financial Milestones & Score** | Dedicated 0–100 Financial Foundation Score based on Emergency Fund (+50 pts) and Health Insurance (+50 pts). | Keeps foundational risk shields strictly separate from transactional health score. |
| **📖 Financial Rulebook & 12 Calculators** | 28 timeless rules across 5 pillars inspired by Morgan Housel (*The Psychology of Money*) with 12 interactive embedded calculators. | Educates users with practical formulas, INR examples, and simulation tools (SIP, Rule of 72, 20/4/10 Car, 25x FIRE). |
| **🚀 First-Login Foundation Modal** | Non-blocking onboarding modal with real-time score feedback ($0 \rightarrow 50 \rightarrow 100$) and persistent state. | Guides new users on non-negotiable safety nets from day one. |
| **📱 Instant SMS / UPI Parser** | Clipboard parser extracting amount, merchant, method, date, and reference from bank SMS/UPI alerts. | Records expenses in under 3 seconds; includes duplicate transaction detection. |
| **👥 Peer Debt & Bill Split ("Who Owes Me")** | Equal and exact expense splitting with multi-party settlement tracking and receivable asset accounting. | Tracks shared apartment, travel, or dinner bills without awkward reminders. |
| **📈 Multi-Asset Wealth Portfolio** | Live tracking of Stocks (with inline CMP & P&L), Mutual Funds (NAV), Fixed Deposits (compound interest), and Liquid Cash. | Consolidated real-time Net Worth calculation in a single API round-trip. |
| **🤖 AI Financial Chatbot** | On-demand conversational assistant providing contextual answers to spending queries and financial concepts. | Floating interactive AI advisor available on any page. |

---

## 🏗️ System Design & Architecture

FinFlow is architected as a decoupled, multi-tier FinTech application emphasizing deterministic integer-paise arithmetic (`Decimal128`), ACID ledger synchronization, stateless dual-namespace JWT security, strict demo/production database isolation, and low-latency React code-splitting.

### 1. User Flow Diagram

```mermaid
flowchart TD
    Visitor(["Visitor Opens FinFlow SPA"]) --> Landing["Landing Page (Hero & Features)"]
    Landing -->|"Hover/Focus CTA"| Prefetch["Static JS Chunk Prefetch (Dashboard)"]
    Landing -->|"Click Quick Demo (No Signup)"| DemoCreate["POST /api/demo/session (Claim READY Pool or Bulk Seed)"]
    Landing -->|"Click Log In / Get Started"| AuthModal["Auth Modal (Email/Password or Google OAuth)"]

    DemoCreate -->|"Demo JWT + bootstrap payload"| DemoShell["Authenticated App Shell + DemoBanner + 8-Step DemoTour"]
    AuthModal -->|"Prod JWT + GET /api/summary/bootstrap"| OnboardCheck{"Onboarding Status == NOT_STARTED?"}
    OnboardCheck -->|Yes| Onboarding["OnboardingModal (Emergency Fund & Insurance Check)"]
    OnboardCheck -->|No| ProdShell["Authenticated App Shell (Live Production Workspace)"]
    Onboarding -->|"Save or Dismiss"| ProdShell

    DemoShell --> Dashboard["Overview Dashboard (Net Worth, Safe-to-Spend, Accounts, Splits, Obligations)"]
    ProdShell --> Dashboard

    Dashboard -->|"Quick SMS Paste or Log Txn"| Expenses["Expense Tracker (Synced / Un-synced Ledger, CSV Export)"]
    Dashboard -->|"Inspect Assets & Debt"| Portfolio["Portfolio Manager (Stocks, Mutual Funds, FDs, Assets, Loans)"]
    Dashboard -->|"Plan Growth"| WealthPlan["Wealth Projections & Investment Planner"]
    Dashboard -->|"Simulate Big Purchase"| Simulator["Can I Afford It? Simulator (Full Cash vs EMI or Savings Goal)"]
    Dashboard -->|"Audit Month & Export"| CAReport["Monthly Personal CA Report (6-Factor Score, PDF & CSV)"]
    Dashboard -->|"Safety Shields & Education"| Foundation["Financial Milestones (0/50/100) & 28-Rule Book + 12 Calculators"]
    Dashboard -->|"Floating AI Trigger"| Chatbot["AI Financial Assistant (Live Balance & App Q&A)"]
    Dashboard -->|"Account Settings"| Profile["User Profile & Settings (Password Update Blocked in Demo)"]

    DemoShell -->|"Reset Demo"| DemoReset["POST /api/demo/reset (Restore ₹2,95,000 Baseline)"]
    DemoReset --> Dashboard
    DemoShell -->|"Exit Demo or Session TTL Expiry"| CleanUp["DELETE /api/demo/session (Purge Isolated Records & Return Home)"]
```

---

### 2. Data Flow Diagram (DFD)

```mermaid
flowchart LR
    User(["End User (Browser / Mobile)"])
    Google["Google Identity (OAuth2)"]
    AlphaV["Alpha Vantage Market API"]

    subgraph ClientApp["React 19 Client Tier"]
        SPA["Lazy-Loaded React Views & Forms"]
        Axios["Axios API Client (JWT Bearer Header)"]
    end

    subgraph SecurityRouter["API Gateway & Context Isolation"]
        AuthMW["requireAuth Middleware (Prod JWT vs DEMO_JWT_SECRET)"]
        ALS["AsyncLocalStorage Demo Context (dbContext.js)"]
        RateLim["Sliding-Window Rate Limiter & Record Ceiling Guard"]
    end

    subgraph Engines["Backend Processing & Engines"]
        BootSvc["Dashboard Bootstrap Service (GET /api/summary/bootstrap)"]
        LedgerSvc["ACID Ledger Service (financialLedgerService.js)"]
        CalcEng["Deterministic Math Engines (Net Worth, Safe-to-Spend, EMI, Health, CA)"]
        SmsParser["SMS/UPI Parser & PDF/CSV Exporters (CWE-1236 Safe)"]
        DemoPool["Demo Pool Pre-Warmer & Bulk Seeder (DemoPoolLock)"]
    end

    subgraph Stores["Segregated Persistence Layer"]
        ProdDB[("Production MongoDB Cluster (finflow)")]
        DemoDB[("Isolated Demo MongoDB Cluster (finflow_demo)")]
    end

    User -->|"Inputs, SMS Text, Purchase Params"| SPA
    SPA -->|"Auth Credentials"| Google
    SPA -->|"REST Requests + Bearer Token"| Axios
    Axios -->|"HTTPS / JSON"| AuthMW
    AuthMW -->|"Verify OAuth Token"| Google
    AuthMW -->|"Demo Token Claim Check"| DemoDB
    AuthMW -->|"Enter Isolated Context"| ALS
    AuthMW --> RateLim

    RateLim --> BootSvc
    RateLim --> LedgerSvc
    RateLim --> CalcEng
    RateLim --> SmsParser
    RateLim --> DemoPool

    BootSvc -->|"Single-Pass .lean() Reads + Transforms"| CalcEng
    LedgerSvc -->|"Atomic $inc + Multi-Doc Session Txn"| ProdDB
    LedgerSvc -->|"Context-Proxied Atomic Session Txn"| DemoDB
    BootSvc -->|"Read Collections Scoped by userId"| ProdDB
    BootSvc -->|"Context-Proxied Read Scoped by userId"| DemoDB
    DemoPool -->|"Lease Lock + Parallel insertMany + Pool Claim"| DemoDB

    ProdDB -->|"Stock Ticker Batch (Daily Cron - Prod Only)"| AlphaV
    AlphaV -->|"Updated Closing Market Quotes"| ProdDB

    CalcEng -->|"Metrics, Verdicts, Projections"| SPA
    SmsParser -->|"Parsed Expenses, 2-Page PDF / CSV Blobs"| SPA
```

---

### 3. System Architecture

```mermaid
flowchart TD
    subgraph Client["Frontend Presentation Layer (React 19 + Tailwind CSS + Recharts)"]
        LandingUI["LandingPage.jsx (Eager Entry + Quick Demo CTA)"]
        LazyPages["React.lazy Route Chunks (Dashboard, Expenses, Portfolio, Simulator, CA Report, Milestones, Rulebook)"]
        AuthCtx["AuthContext.jsx (JWT State + One-Shot Initial Bootstrap Cache)"]
        ApiClient["Axios Singleton (api.js - 25s Timeout + 401 Expiry Dispatch)"]
        LandingUI --> LazyPages
        LandingUI --> AuthCtx
        LazyPages --> AuthCtx
        AuthCtx --> ApiClient
    end

    subgraph APILayer["API Routing & Middleware Layer (Express 5.2)"]
        CORS["CORS Origin & JSON Body Middleware"]
        Health["GET /health (Prod DB & Demo DB Status)"]
        AuthGuard["requireAuth Middleware (Prod vs Demo Namespace Guard)"]
        ContextProxy["Context-Aware Model Proxies (models/index.js + dbContext.js)"]
        Routes["Express Route Controllers (/auth, /demo, /summary, /ledger, /accounts, /expenses, /income, /budget, /obligations, /splits, /stocks, /mutualfunds, /fds, /assets, /liabilities, /reports, /affordability, /financial-foundation)"]
        CORS --> AuthGuard --> ContextProxy --> Routes
    end

    subgraph ServiceLayer["Core Deterministic Service Layer (Node.js)"]
        Ledger["FinancialLedgerService (ACID Txns, Integer Paise, AuditTrail)"]
        NetWorth["NetWorthService (Accounts, Stocks, MFs, Accrued FDs, Receivables - Liabilities)"]
        Bootstrap["DashboardBootstrapService (Single-Pass .lean() + Decimal128 Normalizer)"]
        Budget["BudgetEngine (Cycle Windows + Safe-to-Spend)"]
        Afford["AffordabilityEngine + EmiCalculator (Full Cash vs Reducing-Balance EMI)"]
        Reporting["MonthlyReportService + FinancialHealthService + RecommendationEngine"]
        Foundation["FoundationService (0/50/100 Milestones) + 28 Financial Rules"]
        DemoEng["DemoSessionService + DemoSeedService + DemoDbManager"]
        Utils["SmsParser + Zero-Dependency PDF-1.4 & CWE-1236 CSV Exporters"]
    end

    subgraph WorkerLayer["Background Workers & Pool Maintenance"]
        Cron["Node-Cron Scheduler (Production Only: Stock Sync 15:35 IST & CA Report Finalizer)"]
        PoolWorker["Async Demo Pool Pre-Warmer (DemoPoolLock + Bounded Concurrency)"]
        Cleanup["5-Minute + On-Demand Expired Demo Session Purger"]
    end

    subgraph Persistence["Database Persistence Layer (MongoDB Replica Sets)"]
        ProdMongo[("Production DB (MONGO_URI / finflow) - 21 Collections + Compound Indexes")]
        DemoMongo[("Isolated Demo DB (DEMO_MONGO_URI / finflow_demo) - Ephemeral Pool + Mirror Collections")]
    end

    ApiClient -->|"HTTPS / REST + Bearer JWT"| CORS
    Routes --> Ledger
    Routes --> NetWorth
    Routes --> Bootstrap
    Routes --> Budget
    Routes --> Afford
    Routes --> Reporting
    Routes --> Foundation
    Routes --> DemoEng
    Routes --> Utils

    Ledger -->|"Production Context"| ProdMongo
    Ledger -->|"Demo Context"| DemoMongo
    Bootstrap -->|"Deduplicated Queries"| ProdMongo
    Bootstrap -->|"Deduplicated Queries"| DemoMongo
    DemoEng -->|"Atomic Claim + Bulk Seed"| DemoMongo
    PoolWorker --> DemoMongo
    Cleanup --> DemoMongo
    Cron --> ProdMongo
```

---

### 4. Component & Layer Responsibility

1. **Frontend Presentation Tier (React 19 + Tailwind CSS + Recharts):**
   - Route-level code splitting via `React.lazy` & `<Suspense>` reduces the unauthenticated initial JS bundle to **`139.77 kB`** gzipped while keeping secondary modules (`Portfolio`, `PurchaseSimulator`, `MonthlyCAReport`, `FinancialRulebook`, `Chatbot`) in separate on-demand chunks.
   - Hovering or focusing `Quick Demo` prefetches `Dashboard`'s webpack chunk statically without hitting the database.
   - `Dashboard.jsx` consumes pre-supplied `bootstrap` payloads cleanly on initial demo launch/reset (`0` follow-up calls) or loads via single-pass `GET /api/summary/bootstrap`.
   - Comprehensive dual-theme system supporting Dark (`#1E1E1C`) and Light (`#F3EEE3`) tokens (`shared.jsx`) with `tabular-nums` alignment.

2. **API & Security Gateway (Express 5 + Dual-Namespace JWT):**
   - Enforces strict token separation between production users (`JWT_SECRET`) and ephemeral visitors (`DEMO_JWT_SECRET` + `tokenType: "DEMO_SESSION"`).
   - Uses Node's `AsyncLocalStorage` (`dbContext.js`) alongside context-aware Mongoose model proxies (`models/index.js`) so demo traffic routes exclusively to `DEMO_MONGO_URI` and never touches production collections.
   - Sliding-window rate limiting (`demoRateLimiter.js`), capacity limits (`DEMO_MAX_ACTIVE_SESSIONS=25`), and write ceilings protect demo infrastructure cleanly.

3. **Core Financial Engine Tier (Node.js Services):**
   - **Centralized ACID Ledger (`financialLedgerService.js`):** Executes all balance-impacting transactions inside MongoDB replica-set sessions (`runInTransaction`) using integer-paise arithmetic (`toPaise` / `fromPaise`), idempotency keys, and effect reversals on edit/soft-delete.
   - **Pre-Warmed Demo Pool & Bulk Seeder (`demoSessionService.js`, `demoSeedService.js`):** Maintains a pool of pre-seeded `READY` demo sessions (`min=3`, `max=5`) coordinated via `DemoPoolLock`, claiming sessions atomically via `findOneAndUpdate` and executing parallel `insertMany` cold fallbacks (~170 ms warm claim on Atlas).
   - **Safe-to-Spend, Net Worth, Affordability & CA Reporting Engines:** 100% deterministic math shared identically across regular users, demo users, and single-pass `DashboardBootstrapService`.
   - **Document Exporters:** Zero-dependency PDF-1.4 binary writer and formula-injection-safe CSV exporter (`CWE-1236`).

4. **Persistence Tier (MongoDB Atlas / Replica Sets + Mongoose 9):**
   - Compound indexes across `{ userId: 1, date: -1 }`, `{ userId: 1, isActive: 1, createdAt: 1 }`, `{ userId: 1, createdAt: -1 }`, and `{ status: 1, seedVersion: 1, seedMonthKey: 1, createdAt: 1 }` eliminate hot in-memory `SORT` stages.

---

### 5. Transaction Lifecycle & ACID Ledger Flow

```mermaid
sequenceDiagram
    autonumber
    actor User as User
    participant UI as React UI (Quick Paste / Expense Tracker)
    participant API as Express API (/api/ledger or /api/expenses)
    participant Parser as SMS Parser & Validator
    participant Ledger as FinancialLedgerService
    participant Engine as NetWorth & Safe-to-Spend
    participant DB as MongoDB Replica Set (Prod or Isolated Demo)

    User->>UI: Pastes Bank SMS alert or submits transaction
    UI->>API: POST /api/expenses/parse-sms or POST /api/ledger/transactions
    API->>Parser: Parse Amount, Payee, Date, UTR Ref & validate bounds
    Parser-->>API: Validated payload + preview delta
    API->>Ledger: Execute inside ACID runInTransaction(session)
    Ledger->>DB: Verify idempotencyKey & externalReference uniqueness
    alt Duplicate Reference or Insufficient Balance
        Ledger-->>API: Abort transaction & return 400 / 409 conflict
        API-->>UI: Surface clear duplicate / balance protection alert
    else Valid Synchronized Transaction
        Ledger->>DB: Atomic Account $inc currentBalance (conditional $gte guard)
        Ledger->>DB: Insert Domain Record (Expense/Income/Asset/Loan) + LedgerTransaction + AuditTrail
        Ledger-->>API: Commit replica-set transaction
        API->>Engine: Compute updated Net Worth & daily Safe-to-Spend
        Engine-->>API: Updated metrics
        API-->>UI: Return HTTP 201 + updated balances
        UI-->>User: Tabular-aligned UI update
    end
```

---

### 6. Core Mathematical Engines

FinFlow avoids rough approximations by adhering to institutional financial arithmetic:

#### A. Safe-to-Spend Daily Allowance Formula
$$\text{Daily Allowance} = \frac{\max\left(0, \text{Liquid Cash} - \text{Unpaid Bills} - \text{Remaining Savings Goal} - \text{Safety Buffer}\right)}{\text{Remaining Cycle Days}}$$

#### B. Standard Reducing-Balance Loan EMI
$$\text{EMI} = P \times r \times \frac{(1 + r)^n}{(1 + r)^n - 1}$$
*Where:*  
- $P = \text{Principal Loan Amount } (\text{Price} - \text{Down Payment})$  
- $r = \text{Monthly Interest Rate } (\text{Annual Rate} / 12 / 100)$  
- $n = \text{Tenure in Months } (\text{Years} \times 12)$

#### C. Financial Health Score (0–100 Explainable Scoring Matrix)
$$\text{Health Score} = S_{\text{savings}} + B_{\text{discipline}} + E_{\text{runway}} + D_{\text{debt}} + I_{\text{invest}} + C_{\text{cashflow}}$$
- **Savings Performance ($S_{\text{savings}}$, max 25 pts):** Full points for $\ge 30\%$ savings rate.
- **Budget Discipline ($B_{\text{discipline}}$, max 20 pts):** Evaluated against 50% Needs and 30% Wants targets.
- **Emergency Runway ($E_{\text{runway}}$, max 20 pts):** Ratio of liquid cash to monthly fixed expenses ($\ge 6\text{ months} = 20\text{ pts}$).
- **Debt & Commitments ($D_{\text{debt}}$, max 15 pts):** Penalizes monthly fixed bills exceeding 40% of income.
- **Investment Consistency ($I_{\text{invest}}$, max 10 pts):** Verified regular equity/SIP/FD allocations.
- **Cash Flow Stability ($C_{\text{cashflow}}$, max 10 pts):** Positive net operating cash balance.

#### D. Financial Foundation Score (Strict 0, 50, 100 Model)
$$\text{Foundation Score} = (\text{Emergency Fund Completed} \times 50) + (\text{Health Insurance Completed} \times 50)$$
- Capped strictly at 100 points maximum.
- Independent of transactional health metrics; strictly measures self-reported risk shields.

#### E. Compound Growth & Rule of 72
$$\text{Future Value} = P(1 + r)^t + \text{PMT} \times \frac{(1 + r)^t - 1}{r}$$
$$\text{Doubling Years} = \frac{72}{\text{Annual Interest Rate } (r)}$$

---

### 7. Entity-Relationship Data Model

```mermaid
erDiagram
    USER ||--o{ ACCOUNT : owns
    USER ||--o{ LEDGER_TRANSACTION : records
    USER ||--o{ BALANCE_ADJUSTMENT : reconciles
    USER ||--o{ EXPENSE : spends
    USER ||--o{ INCOME : earns
    USER ||--o{ RECURRING_OBLIGATION : commits_to
    USER ||--o{ DEBT_SPLIT : splits
    USER ||--o{ STOCK_HOLDING : holds
    USER ||--o{ MUTUAL_FUND : invests_in
    USER ||--o{ FIXED_DEPOSIT : deposits
    USER ||--o{ OTHER_ASSET : owns_other
    USER ||--o{ LIABILITY : owes
    USER ||--o{ MONTHLY_REPORT : receives
    USER ||--o{ PURCHASE_SIMULATION : simulates
    USER ||--o{ SAVINGS_GOAL : targets
    USER ||--|| FINANCIAL_FOUNDATION : maintains
    USER ||--|| BUDGET_CONFIG : configures

    USER {
        string _id PK
        string email UK
        string passwordHash
        string fullName
        string googleId
        date createdAt
    }

    ACCOUNT {
        string _id PK
        string userId FK
        string accountName
        string accountType "SAVINGS|CHECKING|WALLET|CASH"
        decimal currentBalance
        boolean isLiquid
    }

    LEDGER_TRANSACTION {
        string _id PK
        string userId FK
        string transactionType "INCOME|EXPENSE|TRANSFER|INVESTMENT_BUY|LOAN_REPAYMENT"
        decimal amount
        string idempotencyKey
        boolean isDeleted
        date date
    }

    EXPENSE {
        string _id PK
        string userId FK
        string accountId FK
        string title
        number amount
        string category
        string type "NEED|WANT"
        string referenceNo
        date date
    }

    RECURRING_OBLIGATION {
        string _id PK
        string userId FK
        string title
        decimal amount
        number dueDay "1-31"
        string category
        date lastPaidDate
    }

    FINANCIAL_FOUNDATION {
        string _id PK
        string userId FK
        boolean emergencyFund_completed
        boolean healthInsurance_completed
        number score "0|50|100"
        string onboarding_status "NOT_STARTED|COMPLETED|DISMISSED"
    }

    MONTHLY_REPORT {
        string _id PK
        string userId FK
        number year
        number month
        number healthScore "0-100"
        number savingsRate
        boolean isProvisional
    }
```

---

### 8. Security & Fault Tolerance

- **Dual-Namespace JWT Authorization:** Standard production tokens (`JWT_SECRET`) and ephemeral demo tokens (`DEMO_JWT_SECRET`, `tokenType: "DEMO_SESSION"`) are verified in separate namespaces and rejected across mismatched endpoints.
- **Database Context Isolation:** `AsyncLocalStorage` (`dbContext.js`) and context-aware Mongoose proxies route demo sessions strictly to `DEMO_MONGO_URI` (`finflow_demo`) with hard abort guards preventing cleanup scripts from running against production `mongoose.connection`.
- **CSV Formula Injection Mitigation (CWE-1236):** All exported strings in CSV generation prefixed with `'` if starting with sensitive characters (`=`, `+`, `-`, `@`, `\t`, `\r`) to neutralize spreadsheet code execution in Excel / Google Sheets.
- **Zero-Dependency PDF Stream Generator:** Avoids heavy external native bindings or headless Chromium instances by utilizing a pure Node.js PDF-1.4 stream emitter for monthly reports.
- **Integer-Paise Currency Precision:** Financial mutations use `Decimal128` (`toPaise` / `fromPaise`) inside replica-set transactions with atomic `$inc` guards preventing overdraft races or double deductions.
- **Resilient Demo & API Fallback:** External market quote APIs (`Alpha Vantage`) are bypassed automatically in demo sessions, and cold demo pool misses fall back gracefully to concurrency-bounded parallel bulk inserts (`~2.87s` Atlas / `~172ms` local RS).

---

## 🗂️ Project Directory Structure

```
FinFlow-Personal-Finance/
├── backend/
│   ├── cron/
│   │   └── schedular.js              # Production cron jobs (stock quotes, 1st-of-month CA report)
│   ├── middleware/
│   │   ├── auth.js                   # Dual-namespace JWT guard & Demo Context router
│   │   └── demoRateLimiter.js        # Sliding-window IP rate limiter for Quick Demo
│   ├── models/
│   │   └── index.js                  # 23 context-aware Mongoose schemas + compound indexes
│   ├── routes/
│   │   ├── accounts.js               # Multi-account CRUD, adjustments & reconciliation history
│   │   ├── affordability.js          # "Can I Afford It?" simulation & savings goal routes
│   │   ├── assets.js                 # Non-market physical & fixed-income assets CRUD/sale
│   │   ├── auth.js                   # Register, login, Google OAuth, password update
│   │   ├── budget.js                 # Safe-to-spend cycle configuration
│   │   ├── demo.js                   # Interactive Quick Demo pool claim, reset & teardown
│   │   ├── expenses.js               # Expense CRUD, SMS parsing, merchant auto-category
│   │   ├── foundation.js             # Milestones, onboarding modal & 28 rules API
│   │   ├── income.js                 # Income CRUD & multi-stream tracking
│   │   ├── ledger.js                 # Centralized ACID Ledger CRUD, preview & audit trail
│   │   ├── liabilities.js            # Loans CRUD & principal/interest repayment API
│   │   ├── obligations.js            # Recurring bills & payment reconciliation
│   │   ├── portfolio.js              # Mutual funds, fixed deposits, liquid cash
│   │   ├── reports.js                # Monthly CA Report generation, PDF & CSV exports
│   │   ├── splits.js                 # Peer debt splitting ("Who Owes Me") & settlements
│   │   ├── stocks.js                 # Stock portfolio tracking (live CMP disabled in Demo)
│   │   └── summary.js                # Consolidated summary, single-pass bootstrap & projection
│   ├── services/
│   │   ├── affordabilityEngine.js    # Affordability verdict & capacity math
│   │   ├── budgetEngine.js           # Core Safe-to-Spend formula implementation
│   │   ├── dashboardBootstrapService.js # Single-pass .lean() Dashboard data aggregator
│   │   ├── dbContext.js              # AsyncLocalStorage request-scoped DB model switcher
│   │   ├── dbTransaction.js          # MongoDB replica-set ACID transaction helper
│   │   ├── demoConfig.js             # Quick Demo feature flags, secrets & pool thresholds
│   │   ├── demoDbManager.js          # Isolated Demo DB connection, parallel purge & cleanup
│   │   ├── demoSeedService.js        # Compiled deterministic 6-month bulk demo data seeder
│   │   ├── demoSessionService.js     # Pre-warmed Demo Pool manager & atomic FIFO claim
│   │   ├── emiCalculator.js          # Reducing-balance loan amortization engine
│   │   ├── financialHealthService.js # 6-factor Financial Health Score calculation
│   │   ├── financialLedgerService.js # Single authoritative ACID accounting engine
│   │   ├── foundationService.js      # 0/50/100 Financial Foundation Score engine
│   │   ├── monthlyReportService.js   # Automated CA review snapshot compiler
│   │   ├── netWorthService.js        # Deterministic Net Worth calculator (no double counting)
│   │   └── recommendationEngine.js   # Rule-based financial optimization advisor
│   ├── tests/
│   │   ├── affordability.test.js     # EMI math & Section 4.5 test fixture
│   │   ├── budgetEngine.test.js      # Safe-to-Spend calculation tests
│   │   ├── demoReplicaSet.integration.js # Real replica-set ACID & pool concurrency tests
│   │   ├── demoUnit.test.js          # Quick Demo config, pool lock, bootstrap & security tests
│   │   ├── endToEndFlow.test.js      # 21-step master lifecycle audit test
│   │   ├── financialFoundation.test.js # Foundation score purity & rules integrity tests
│   │   ├── financialLedger.test.js   # 16 ACID ledger, sync, transfer & rollback scenarios
│   │   ├── integrationFlow.test.js   # Multi-module integration test
│   │   ├── monthlyReport.test.js     # Health score, recommendations & PDF/CSV tests
│   │   ├── parser.test.js            # Bank SMS regex pattern tests
│   │   ├── splitsAndAccounts.test.js # Debt split math & precision tests
│   │   └── summary.test.js           # Reconciled overview & NaN-safety tests
│   ├── utils/
│   │   ├── csvGenerator.js           # Formula-injection-safe CSV exporter
│   │   ├── financialRulesData.js     # 28 financial rules repository across 5 pillars
│   │   ├── pdfGenerator.js           # Zero-dependency PDF-1.4 binary stream generator
│   │   └── transactionParser.js      # Indian bank SMS & UPI multi-format regex parser
│   ├── server.js                     # Express app, DB connects & startup demo pool warm-up
│   └── package.json
│
├── frontend/
│   ├── src/
│   │   ├── __tests__/
│   │   │   ├── dashboardComponents.test.jsx # Widget rendering tests
│   │   │   ├── demoUi.test.jsx              # Landing CTA, DemoBanner, Tour & bootstrap tests
│   │   │   ├── ledgerSync.test.jsx          # Ledger sync preview, splits & loan tests
│   │   │   ├── milestonesAndRulebook.test.jsx # Onboarding, milestones & calculators tests
│   │   │   └── newFeatures.test.jsx         # CA report & purchase simulator tests
│   │   ├── components/
│   │   │   ├── AccountsWidget.jsx    # Bank accounts list & reconciliation drawer
│   │   │   ├── AuthModal.jsx         # Login, registration & Google sign-in modal
│   │   │   ├── Chatbot.jsx           # AI financial assistant floating interface
│   │   │   ├── DemoBanner.jsx        # Demo timer, Tour, Reset, Create Account & Exit banner
│   │   │   ├── DemoTour.jsx          # 8-step interactive product walkthrough
│   │   │   ├── ObligationsWidget.jsx # Upcoming bills and payment buttons
│   │   │   ├── OnboardingModal.jsx   # First-login "Build Your Financial Foundation" popup
│   │   │   ├── QuickPasteModal.jsx   # SMS / UPI paste drawer with live balance preview
│   │   │   ├── RuleCalculators.jsx   # 12 interactive embedded financial calculators
│   │   │   ├── SafeToSpendCard.jsx   # Hero card with daily allowance and drawer
│   │   │   └── WhoOwesMeWidget.jsx   # Peer debts, debtor toggles & settle actions
│   │   ├── context/
│   │   │   └── AuthContext.jsx       # Auth state, demo lifecycle & bootstrap cache
│   │   ├── pages/
│   │   │   ├── Dashboard.jsx         # Executive financial overview & widget grid
│   │   │   ├── ExpenseTracker.jsx    # Complete income/expense ledger with filters
│   │   │   ├── FinancialMilestones.jsx # Foundation score ring, cards & personalized steps
│   │   │   ├── FinancialRulebook.jsx # 28 rules repository, search & interactive calculators
│   │   │   ├── InvestmentPlanner.jsx # Asset allocation weighting tool
│   │   │   ├── LandingPage.jsx       # Public homepage with Quick Demo CTA + prefetch
│   │   │   ├── MonthlyCAReport.jsx   # CA review dashboard with PDF/CSV export
│   │   │   ├── Portfolio.jsx         # Stocks, MFs, FDs, other assets & loans
│   │   │   ├── PurchaseSimulator.jsx # "Can I Afford It?" simulator & goal converter
│   │   │   ├── UserProfile.jsx       # Account settings, security & password update
│   │   │   └── WealthProjection.jsx  # Interactive SIP wealth compounder
│   │   ├── api.js                    # Unified Axios API client (25s timeout)
│   │   ├── App.jsx                   # Root shell with React.lazy code splitting & Suspense
│   │   ├── index.js                  # React DOM entry point
│   │   └── shared.jsx                # Dual dark/light themes, formatters, MetricCard
│   ├── public/
│   ├── tailwind.config.js
│   └── package.json
│
├── ARCHITECTURE.md                   # System architecture & security topology specification
├── API.md                            # Complete REST endpoint & status code specification
├── DATABASE.md                       # Schema, Decimal128 & index documentation
├── DEMO.md                           # Interactive Quick Demo pooling & isolation guide
├── DEPLOYMENT.md                     # Production env vars, health checks & operations
├── TESTING.md                        # Verification strategy & regression test catalog
├── FINFLOW_FEATURES.md               # Complete documentation of implemented features
└── README.md                         # Project overview & architecture diagrams
```

---

## 🔌 Complete API Reference

All protected endpoints require an `Authorization: Bearer <token>` header. See [API.md](API.md) for complete payloads and status codes.

### 1. Authentication (`/api/auth`)
| Method | Endpoint | Description |
| :--- | :--- | :--- |
| `POST` | `/api/auth/register` | Register new user account with email & password |
| `POST` | `/api/auth/login` | Authenticate user & return signed JWT |
| `POST` | `/api/auth/google` | Verify Google OAuth credential token |
| `GET` | `/api/auth/me` | Retrieve authenticated user or active Demo User profile |
| `POST` | `/api/auth/change-password` | Update account password (disabled in Demo Mode) |

### 2. Interactive Quick Demo (`/api/demo`)
| Method | Endpoint | Description |
| :--- | :--- | :--- |
| `GET` | `/api/demo/status` | Non-secret demo availability, TTL & optional pool readiness stats |
| `POST` | `/api/demo/session` | Atomically claims a pre-warmed `READY` session (or bulk cold fallback) & returns Demo JWT + `bootstrap` |
| `GET` | `/api/demo/session` | Inspect active demo session lifetime & reset count |
| `POST` | `/api/demo/reset` | Purge caller's demo records & restore clean deterministic state |
| `DELETE` | `/api/demo/session` | End demo session and wipe isolated demo records |

### 3. Centralized Ledger & Dashboard Summary (`/api/ledger`, `/api/summary`)
| Method | Endpoint | Description |
| :--- | :--- | :--- |
| `GET` | `/api/summary` | Reconciled net worth, asset allocations, liabilities & monthly totals |
| `GET` | `/api/summary/bootstrap` | Single-pass deduplicated Dashboard payload (replaces 9 parallel requests) |
| `GET` | `/api/summary/projection` | Compound wealth projection curve calculation |
| `GET` / `POST` / `PUT` / `DELETE` | `/api/ledger/transactions` | Unified ACID synchronized/un-synced transactions, edit reversals & soft-delete |
| `POST` | `/api/ledger/preview` | Non-mutating balance preview (`previousBalance`, `expectedNewBalance`) |
| `GET` | `/api/ledger/net-worth` | Live deterministic Net Worth & balance sheet breakdown |
| `GET` | `/api/ledger/audit` | Immutable `AuditTrail` and `BalanceAdjustment` history |

### 4. Safe-to-Spend, Expenses, Portfolio, Reports & Simulator
| Area | Base Route | Core Operations |
| :--- | :--- | :--- |
| **Safe-to-Spend & Budget** | `/api/budget` | `/safe-to-spend`, `/cycle` |
| **Expenses & SMS Parser** | `/api/expenses` | CRUD, `/parse-sms`, `/quick-add`, `/analytics`, `/export` |
| **Accounts, Bills & Splits** | `/api/accounts`, `/api/obligations`, `/api/splits` | Multi-account CRUD/adjust/baseline, bill pay, partial & full split settlements |
| **Portfolio & Debt** | `/api/stocks`, `/api/mutualfunds`, `/api/fds`, `/api/assets`, `/api/liabilities` | Holdings tracking, CMP updates, asset sales & loan principal/interest repayment |
| **Monthly CA Report** | `/api/reports/monthly` | History, `/generate`, `/:year/:month`, `/pdf`, `/csv` |
| **Purchase Simulator** | `/api/affordability` | `/profile`, `/analyze`, `/save`, `/history`, `/:id/create-goal`, `/goals` |
| **Foundation & Rulebook** | `/api/financial-foundation`, `/api/financial-rules` | Milestones (`0/50/100`), onboarding status, 28 financial rules |

---

## 🚀 Getting Started & Local Setup

### Prerequisites
- **Node.js:** v20.x or higher installed (`node -v`)
- **npm:** v9.x or higher (`npm -v`)
- **MongoDB:** Local MongoDB instance (`mongodb://127.0.0.1:27017/finflow`) or MongoDB Atlas replica-set URI

### Step 1: Clone & Install
```bash
git clone https://github.com/HarshLogic/FinFlow-Personal-Finance.git
cd FinFlow-Personal-Finance

cd backend && npm install
cd ../frontend && npm install
```

### Step 2: Configure Environment Variables

Create `backend/.env` (never commit real secrets or credentials):
```env
PORT=5000
NODE_ENV=development
MONGO_URI=mongodb://127.0.0.1:27017/finflow
JWT_SECRET=<your_high_entropy_64_char_secret>
CLIENT_URL=http://localhost:3000
ALPHA_VANTAGE_API_KEY=<optional_stock_quote_key>

# Optional Isolated Interactive Quick Demo
DEMO_ENABLED=true
DEMO_MONGO_URI=mongodb+srv://<demo-user>:<demo-pwd>@<isolated-demo-cluster>/finflow_demo
DEMO_DB_NAME=finflow_demo
DEMO_POOL_MIN_READY=3
DEMO_POOL_MAX_READY=5
```

Create `frontend/.env`:
```env
REACT_APP_API_URL=http://localhost:5000/api
```

### Step 3: Run Development Servers
```bash
# Terminal 1 (Backend API)
cd backend && npm run dev

# Terminal 2 (Frontend SPA)
cd frontend && npm start
```

---

## 🧪 Automated Testing & Quality Assurance

Run all verification suites cleanly across backend and frontend:

```bash
# Backend Unit & Security Suite (83 tests across 11 files)
cd backend && node --test tests/*.test.js

# Real MongoDB Replica Set Integration Suite (3 integration tests, isolated demo DB)
cd backend && TEST_DEMO_MONGO_URI="mongodb://127.0.0.1:27027/finflow_demo?directConnection=true" node --test tests/demoReplicaSet.integration.js

# Frontend Jest & React Testing Library Suite (30 tests across 5 files)
cd frontend && CI=true npm test -- --watchAll=false

# Frontend Production Build (verified code-split bundle)
cd frontend && npm run build
```

---

## 📄 License & Acknowledgments

This project is licensed under the **MIT License** — see the [LICENSE](LICENSE) file for details.

- **Financial Wisdom:** Rules in the Financial Rulebook are inspired by Morgan Housel's *The Psychology of Money*.

<div align="center">
  <sub>Built with precision engineering, financial discipline, and compound interest.</sub>
</div>
