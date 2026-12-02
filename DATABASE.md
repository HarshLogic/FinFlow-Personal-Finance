# FinFlow — Database Architecture & Schema Specification

## 1. Overview
FinFlow uses **MongoDB** as its primary persistent store. This document formalizes all 15 declared Mongoose schemas, indexes, relationships, monetary precision patterns, and potential database risks.

---

## 2. Entity Relationship Diagram (ERD)

```mermaid
erDiagram
    User ||--o{ Expense : owns
    User ||--o{ Income : owns
    User ||--o{ Account : owns
    User ||--o{ RecurringObligation : owns
    User ||--|| BudgetCycle : configures
    User ||--o{ SplitExpense : tracks
    User ||--o{ Stock : holds
    User ||--o{ MutualFund : holds
    User ||--o{ FixedDeposit : holds
    User ||--o{ SavingsGoal : sets
    User ||--o{ PurchaseSimulation : simulates
    User ||--o{ MonthlyFinancialReport : generates
    User ||--|| FinancialFoundation : tracks

    Account ||--o{ Expense : debited_by
    Account ||--o{ Income : credited_by
    Account ||--o{ RecurringObligation : auto_debits_from
    Expense ||--o{ SplitExpense : originates
    RecurringObligation ||--o{ Expense : paid_via
    PurchaseSimulation ||--o| SavingsGoal : converts_to
```

---

## 3. Comprehensive Collection Catalog

### 3.1 `User`
- **Collection:** `users`
- **Fields:**
  - `userId`: `String` (Required, Unique, Index). Primary user identifier.
  - `email`: `String` (Required, Unique). User email address.
  - `password`: `String` (Optional for OAuth users). Bcrypt hashed password.
  - `googleId`: `String` (Optional). Google OAuth subject identifier.
- **Timestamps:** `{ createdAt, updatedAt }`

### 3.2 `Expense` (Aliased as `Transaction`)
- **Collection:** `expenses`
- **Fields:**
  - `userId`: `String` (Required, Index).
  - `date`: `Date` (Required). Transaction timestamp.
  - `category`: `String` (Required, Enum: `["Food","Travel","Utilities","Shopping","Health","Dining","Rent","Education","OTT","Savings","Other"]`).
  - `label`: `String` (Required, Trimmed). Payee or merchant name.
  - `amount`: `Number` (Required, Min: 0).
  - `type`: `String` (Required, Enum: `["need", "want"]`).
  - `notes`: `String` (Default: `""`).
  - `obligationId`: `ObjectId` (Ref: `RecurringObligation`, Optional).
  - `accountId`: `ObjectId` (Ref: `Account`, Optional). Account debited.
  - `splitExpenseId`: `ObjectId` (Ref: `SplitExpense`, Optional).
  - `source`: `String` (Enum: `["MANUAL", "SMS_PASTE", "IMPORT"]`, Default: `"MANUAL"`).
  - `externalReference`: `String` (Optional, Trimmed). UTR / Bank reference.
  - `merchant`: `String` (Optional, Trimmed).
  - `paymentMethod`: `String` (Optional, Trimmed).
- **Indexes:**
  - `{ userId: 1, date: -1 }` (Primary ledger chronological scan)
  - `{ userId: 1, accountId: 1 }`
  - `{ userId: 1, obligationId: 1 }`
  - `{ userId: 1, externalReference: 1 }`
  - `{ userId: 1, splitExpenseId: 1 }`

### 3.3 `Account`
- **Collection:** `accounts`
- **Fields:**
  - `userId`: `String` (Required, Index).
  - `name`: `String` (Required, Trimmed).
  - `type`: `String` (Required, Enum: `["CHECKING", "SAVINGS", "WALLET", "CASH"]`).
  - `currentBalance`: `Decimal128` (Required, Default: `0.00`).
  - `currency`: `String` (Default: `"INR"`).
  - `isLiquid`: `Boolean` (Default: `true`).
  - `isActive`: `Boolean` (Default: `true`).
- **Indexes:**
  - `{ userId: 1, name: 1 }` (Unique constraint: unique account name per user)
  - `{ userId: 1, isActive: 1 }`

### 3.4 `RecurringObligation`
- **Collection:** `recurringobligations`
- **Fields:**
  - `userId`: `String` (Required, Index).
  - `accountId`: `ObjectId` (Ref: `Account`, Optional).
  - `title`: `String` (Required, Trimmed).
  - `amount`: `Decimal128` (Required).
  - `dueDay`: `Number` (Required, Min: 1, Max: 31).
  - `category`: `String` (Required, Default: `"Utilities"`).
  - `frequency`: `String` (Enum: `["MONTHLY", "WEEKLY", "YEARLY"]`, Default: `"MONTHLY"`).
  - `isActive`: `Boolean` (Default: `true`).
  - `nextDueDate`: `Date` (Optional).
  - `lastPaidDate`: `Date` (Optional).
  - `lastPaidTransactionId`: `ObjectId` (Ref: `Expense`, Optional).
- **Indexes:**
  - `{ userId: 1, isActive: 1 }`
  - `{ userId: 1, nextDueDate: 1 }`

### 3.5 `BudgetCycle`
- **Collection:** `budgetcycles`
- **Fields:**
  - `userId`: `String` (Required, Unique, Index). Single document per user.
  - `cycleStartDay`: `Number` (Default: `1`, Min: 1, Max: 31).
  - `monthlySavingsGoal`: `Decimal128` (Default: `0.00`).
  - `minSafetyBuffer`: `Decimal128` (Default: `0.00`).
  - `currency`: `String` (Default: `"INR"`).

### 3.6 `SplitExpense` (Peer Debt)
- **Collection:** `splitexpenses`
- **Fields:**
  - `userId`: `String` (Required, Index).
  - `originalTransactionId`: `ObjectId` (Ref: `Expense`, Optional).
  - `borrowerName`: `String` (Required, Trimmed).
  - `amount`: `Decimal128` (Required).
  - `settledAmount`: `Decimal128` (Default: `0.00`).
  - `status`: `String` (Enum: `["PENDING", "PARTIAL", "SETTLED"]`, Default: `"PENDING"`).
  - `dueDate`: `Date` (Optional).
  - `notes`: `String` (Default: `""`).
  - `settlements`: Array of `{ amount: Decimal128, settledAt: Date, accountId: ObjectId, notes: String }`.
- **Indexes:**
  - `{ userId: 1, status: 1 }`
  - `{ userId: 1, borrowerName: 1 }`

### 3.7 `PurchaseSimulation`
- **Collection:** `purchasesimulations`
- **Fields:**
  - `userId`: `String` (Required, Index).
  - `productName`: `String` (Required, Trimmed).
  - `amount`: `Number` (Required, Min: 0).
  - `category`: `String` (Default: `"General"`).
  - `priority`: `String` (Enum: `["Essential", "Important", "Optional", "Luxury"]`).
  - `paymentMethod`: `String` (Enum: `["FULL_PAYMENT", "EMI", "UPFRONT", "CREDIT_CARD"]`).
  - Financial baselines: `monthlyIncome`, `essentialExpenses`, `existingEMIs`, `plannedSavings`, `liquidBalance`, `otherUnpaidCommitments`, `emergencyFundMonths`.
  - EMI parameters: `downPayment`, `annualInterestRate`, `tenureMonths`, `processingFees`, `otherUpfrontCharges`.
  - Results: `status`, `monthlyDisposableIncome`, `requiredEmergencyFund`, `availableSpendingBalance`, `affordabilityRatio`, `monthsRequired`.
  - Nested sub-documents: `emiDetails`, `decision`, `financialSnapshot` (before/after), `alternatives`.
  - `isConvertedToGoal`: `Boolean` (Default: `false`).
  - `goalId`: `ObjectId` (Ref: `SavingsGoal`, Optional).
- **Indexes:**
  - `{ userId: 1, createdAt: -1 }`

### 3.8 `MonthlyFinancialReport`
- **Collection:** `monthlyfinancialreports`
- **Fields:**
  - `userId`: `String` (Required, Index).
  - `year`: `Number` (Required).
  - `month`: `Number` (Required, 1-12).
  - `reportingPeriod`: `{ startDate: Date, endDate: Date, label: String }`.
  - `isProvisional`: `Boolean` (Default: `false`).
  - `financialSummary`: High-level monthly aggregates.
  - `healthScore`: 100-point rating and 6-factor breakdown.
  - `spendingAnalysis`: Top categories, largest expenses, need/want split.
  - `investmentAnalysis`: Portfolio allocations, actual savings.
  - `previousMonthComparison`: Percentage and delta comparisons.
  - `recommendations`: Actionable priority suggestions.
- **Indexes:**
  - `{ userId: 1, year: 1, month: 1 }` (Unique constraint: one report per month per user)

### 3.9 `FinancialFoundation`
- **Collection:** `financialfoundations`
- **Fields:**
  - `userId`: `String` (Required, Unique, Index).
  - `milestones`: `{ emergencyFund: { completed: Boolean, answered: Boolean, completedAt: Date }, healthInsurance: { ... } }`.
  - `onboarding`: `{ status: Enum["NOT_STARTED", "COMPLETED", "DISMISSED"], completedAt: Date }`.
- **Virtuals:** `score` (0, 50, or 100 points).

### 3.10 `LedgerTransaction`
- **Collection:** `ledgertransactions`
- **Fields:**
  - `userId`: `String` (Required, Index), `transactionType`: `Enum["INCOME", "EXPENSE", "TRANSFER", "INVESTMENT_BUY", "INVESTMENT_SALE", "LOAN_RECEIVED", "LOAN_REPAYMENT", "DEBT_REPAYMENT_RECEIVED", "BALANCE_ADJUSTMENT", "OPENING_BALANCE", "RECONCILIATION_BASELINE"]`.
  - `amount`: `Decimal128`, `date`: `Date`, `accountId` / `toAccountId`: `ObjectId` ref `Account`.
  - `syncWithAccount` / `balanceSynced`: `Boolean`, `accountBalanceBefore` / `accountBalanceAfter`: `Decimal128`.
  - `idempotencyKey`: `String` (Sparse Unique Index `{ userId: 1, idempotencyKey: 1 }`).
  - `appliedEffects`: `[EffectSchema]`, `reversalEffects`: `[EffectSchema]`, `isDeleted`: `Boolean`, `deletedAt`: `Date`.

### 3.11 `BalanceAdjustment`
- **Collection:** `balanceadjustments`
- **Fields:** `userId`, `accountId`, `ledgerTransactionId`, `previousBalance`: `Decimal128`, `newBalance`: `Decimal128`, `adjustmentAmount`: `Decimal128`, `adjustmentType`: `Enum["MANUAL_CORRECTION", "OPENING_BALANCE", "RECONCILIATION_BASELINE"]`, `reason`, `date`.

### 3.12 `OtherAsset`
- **Collection:** `otherassets`
- **Fields:** `userId`, `name`, `category`: `Enum["GOLD", "REAL_ESTATE", "PPF_EPF", "BONDS", "CRYPTO", "VEHICLE", "OTHER"]`, `investedValue`: `Decimal128`, `currentValue`: `Decimal128`, `linkedAccountId`, `isDeleted`: `Boolean`.

### 3.13 `Liability`
- **Collection:** `liabilities`
- **Fields:** `userId`, `name`, `type`: `Enum["HOME_LOAN", "CAR_LOAN", "PERSONAL_LOAN", "EDUCATION_LOAN", "CREDIT_CARD_DEBT", "INFORMAL_LOAN", "OTHER"]`, `principalAmount`: `Decimal128`, `outstandingPrincipal`: `Decimal128`, `totalInterestPaid`: `Decimal128`, `monthlyEMI`: `Decimal128`, `status`: `Enum["ACTIVE", "PAID_OFF", "CLOSED"]`, `isDeleted`: `Boolean`.

### 3.14 `AuditTrail`
- **Collection:** `audittrails`
- **Fields:** `userId`, `entityType`, `entityId`, `action`, `beforeState`: `Mixed`, `afterState`: `Mixed`, `effects`: `Mixed`, `timestamp`: `Date`.

### 3.15 `DemoSession` & `DemoPoolLock` (Isolated Demo Database Only)
- **Collections:** `demosessions` and `demopoollocks` (stored exclusively on dedicated `DEMO_MONGO_URI` connection, never in production `finflow` database).
- **`DemoSession` Fields:** `sessionId` (Unique), `userId` (`demo_<sessionId>`, Unique), `status` (`INITIALIZING`, `READY`, `ACTIVE`, `EXPIRED`, `ENDED`, `RESETTING`, `CLEANED`, `FAILED`), `seedVersion`, `seedMonthKey`, `isPoolPrewarm`, `currency`, `createdByIpHash`, `resetCount`, `claimedAt`, `expiresAt` (nullable until claimed, Indexed), `lastActiveAt`, `errorReason`, `bootstrapSnapshot`.
- **`DemoSession` Compound Indexes:** `{ status: 1, seedVersion: 1, seedMonthKey: 1, createdAt: 1 }` (covers atomic FIFO pool claim without in-memory sort) and `{ expiresAt: 1, status: 1 }`.
- **`DemoPoolLock` Fields:** `lockKey` (`"pool_replenish"`, Unique), `ownerId`, `lockedUntil`, `updatedAt` — coordinates single-writer asynchronous pool replenishment across horizontal backend instances without external Redis dependencies.
- **Additional Query Indexes Optimized:** `Account` (`{ userId: 1, isActive: 1, createdAt: 1 }`) and `SplitExpense` (`{ userId: 1, createdAt: -1 }`) eliminate in-memory `SORT` stages on dashboard bootstrap queries.

---

## 4. Database Risk Status & Safeguards

| Risk ID | Category | Description | Status / Mitigation |
| :--- | :--- | :--- | :--- |
| **DB-01** | Inconsistent Precision | Legacy `Expense.amount` / `Income.amount` remain `Number` for API compatibility while ledger fields use `Decimal128`. | Normalized via integer-paise arithmetic (`toPaise` / `fromPaise`) in `FinancialLedgerService` and `BalanceAdjustment`. |
| **DB-02** | Concurrency / Race Condition | Previously read-modify-write balance updates on `Account`. | **RESOLVED:** Atomic conditional `$inc` + `$gte` / `$lte` filters inside `applyAccountDelta` and `SplitExpense` settlement. |
| **DB-03** | Lack of Atomic Sessions | Previously sequential non-transactional writes across collections. | **RESOLVED:** Wrapped in `runInTransaction` (`session.withTransaction`) across `FinancialLedgerService`. |
| **DB-04** | Compound Query Indexes | Sort & pool lookup compound indexes (`Account`, `SplitExpense`, `DemoSession`). | **RESOLVED** for hot Dashboard & Demo Pool paths (`IXSCAN` verified via `explain("executionStats")`); monitor `FixedDeposit`/`MutualFund` as volume scales. |
| **DB-05** | Pagination Guards | Enforce pagination (`limit(50)` / `limit(100)`) across high-volume ledger queries. | Enforced in `/api/ledger/transactions` and `/api/expenses`. |
