const mongoose = require("mongoose");
const { Schema } = mongoose;
const { getContextModel } = require("../services/dbContext");

// ── Financial Math Helpers (Exact Integer Paise/Cents Arithmetic) ─────────────
const toPaise = (val) => {
  if (val === null || val === undefined || val === "") return 0;
  let num = val;
  if (val && val._bsontype === "Decimal128") {
    num = parseFloat(val.toString());
  } else if (typeof val === "object" && val.$numberDecimal) {
    num = parseFloat(val.$numberDecimal);
  } else {
    num = Number(val);
  }
  if (!Number.isFinite(num)) return 0;
  return Math.round((num + Math.sign(num) * 1e-9) * 100);
};

const fromPaise = (paise) => {
  if (!Number.isFinite(paise)) return 0;
  return Number((Math.round(paise) / 100).toFixed(2));
};

const addMoney = (a, b) => fromPaise(toPaise(a) + toPaise(b));
const subMoney = (a, b) => fromPaise(toPaise(a) - toPaise(b));

const toDecimal128 = (val) => {
  if (val === null || val === undefined) return mongoose.Types.Decimal128.fromString("0.00");
  if (val && val._bsontype === "Decimal128") return val;
  const num = fromPaise(toPaise(val));
  return mongoose.Types.Decimal128.fromString(num.toFixed(2));
};

const decimalToNumber = (val) => {
  if (val === null || val === undefined) return 0;
  if (typeof val === "number") return Number.isFinite(val) ? fromPaise(toPaise(val)) : 0;
  if (val._bsontype === "Decimal128" || typeof val.toString === "function") {
    const parsed = parseFloat(val.toString());
    return Number.isFinite(parsed) ? fromPaise(toPaise(parsed)) : 0;
  }
  if (typeof val === "object" && val.$numberDecimal) {
    const parsed = parseFloat(val.$numberDecimal);
    return Number.isFinite(parsed) ? fromPaise(toPaise(parsed)) : 0;
  }
  return 0;
};

const transformDecimal128 = (_doc, ret, _options, depth = 0) => {
  if (!ret || typeof ret !== "object" || depth > 4) return ret;
  for (const key of Object.keys(ret)) {
    const val = ret[key];
    if (val && val._bsontype === "Decimal128") {
      ret[key] = parseFloat(val.toString());
    } else if (Array.isArray(val)) {
      ret[key] = val.map((item) => {
        if (item && item._bsontype === "Decimal128") return parseFloat(item.toString());
        if (item && typeof item === "object" && !(item instanceof Date)) {
          return transformDecimal128(null, item, null, depth + 1);
        }
        return item;
      });
    } else if (val && typeof val === "object" && !(val instanceof Date) && !val._bsontype) {
      ret[key] = transformDecimal128(null, val, null, depth + 1);
    }
  }
  return ret;
};

// ── Expense / Transaction ─────────────────────────────────────────────────────
const expenseSchema = new Schema({
  userId:              { type: String, required: true, index: true },
  date:                { type: Date,   required: true },
  category: {
    type: String,
    enum: ["Food","Travel","Utilities","Shopping","Health","Dining","Rent","Education","OTT","Savings","Other"],
    required: true,
  },
  label:               { type: String, required: true, trim: true },
  amount:              { type: Number, required: true, min: 0 },
  type:                { type: String, enum: ["need","want"], required: true },
  notes:               { type: String, default: "" },
  obligationId:        { type: Schema.Types.ObjectId, ref: "RecurringObligation" },
  accountId:           { type: Schema.Types.ObjectId, ref: "Account" },
  splitExpenseId:      { type: Schema.Types.ObjectId, ref: "SplitExpense" },
  ledgerTransactionId: { type: Schema.Types.ObjectId, ref: "LedgerTransaction" },
  source: {
    type: String,
    enum: ["MANUAL", "SMS_PASTE", "IMPORT", "OBLIGATION_PAY", "LOAN_INTEREST", "LEDGER"],
    default: "MANUAL",
  },
  externalReference:   { type: String, trim: true },
  merchant:            { type: String, trim: true },
  paymentMethod:       { type: String, trim: true },
  syncWithAccount:     { type: Boolean, default: false },
  balanceSynced:       { type: Boolean, default: false },
  syncedAmount: {
    type: Schema.Types.Decimal128,
    default: () => mongoose.Types.Decimal128.fromString("0.00"),
  },
  idempotencyKey:      { type: String, trim: true },
  isDeleted:           { type: Boolean, default: false, index: true },
  deletedAt:           { type: Date, default: null },
}, { timestamps: true });

expenseSchema.index({ userId: 1, date: -1 });
expenseSchema.index({ userId: 1, isDeleted: 1, date: -1 });
expenseSchema.index({ userId: 1, accountId: 1 });
expenseSchema.index({ userId: 1, obligationId: 1 });
expenseSchema.index({ userId: 1, externalReference: 1 });
expenseSchema.index({ userId: 1, splitExpenseId: 1 });
expenseSchema.index(
  { userId: 1, idempotencyKey: 1 },
  { unique: true, partialFilterExpression: { idempotencyKey: { $type: "string", $gt: "" } } }
);
expenseSchema.set("toJSON", { virtuals: true, transform: transformDecimal128 });

// ── Account ───────────────────────────────────────────────────────────────────
const accountSchema = new Schema({
  userId:         { type: String, required: true, index: true },
  name:           { type: String, required: true, trim: true },
  type: {
    type: String,
    enum: ["CHECKING", "SAVINGS", "WALLET", "CASH"],
    required: true,
  },
  currentBalance: {
    type: Schema.Types.Decimal128,
    required: true,
    default: () => mongoose.Types.Decimal128.fromString("0.00"),
  },
  openingBalance: {
    type: Schema.Types.Decimal128,
    default: null,
  },
  baselineBalance: {
    type: Schema.Types.Decimal128,
    default: null,
  },
  baselineDate:   { type: Date, default: null },
  syncEnabled:    { type: Boolean, default: false },
  allowOverdraft: { type: Boolean, default: false },
  currency:       { type: String, default: "INR" },
  isLiquid:       { type: Boolean, default: true },
  isActive:       { type: Boolean, default: true },
  notes:          { type: String, default: "" },
  lastReconciledAt: { type: Date, default: null },
  version:        { type: Number, default: 0 },
}, { timestamps: true });

accountSchema.index({ userId: 1, isActive: 1, createdAt: 1 });
accountSchema.index({ userId: 1, name: 1 }, { unique: true });
accountSchema.set("toJSON", { virtuals: true, transform: transformDecimal128 });

// ── RecurringObligation ───────────────────────────────────────────────────────
const recurringObligationSchema = new Schema({
  userId:                { type: String, required: true, index: true },
  accountId:             { type: Schema.Types.ObjectId, ref: "Account" },
  liabilityId:           { type: Schema.Types.ObjectId, ref: "Liability", default: null },
  title:                 { type: String, required: true, trim: true },
  amount:                { type: Schema.Types.Decimal128, required: true },
  dueDay:                { type: Number, required: true, min: 1, max: 31 },
  category:              { type: String, required: true, default: "Utilities" },
  frequency: {
    type: String,
    enum: ["MONTHLY", "WEEKLY", "YEARLY"],
    default: "MONTHLY",
  },
  isActive:              { type: Boolean, default: true },
  nextDueDate:           { type: Date },
  lastPaidDate:          { type: Date },
  lastPaidTransactionId: { type: Schema.Types.ObjectId, ref: "Expense" },
}, { timestamps: true });

recurringObligationSchema.index({ userId: 1, isActive: 1 });
recurringObligationSchema.index({ userId: 1, nextDueDate: 1 });
recurringObligationSchema.set("toJSON", { virtuals: true, transform: transformDecimal128 });

// ── BudgetCycle ───────────────────────────────────────────────────────────────
const budgetCycleSchema = new Schema({
  userId:             { type: String, required: true, unique: true, index: true },
  cycleStartDay:      { type: Number, default: 1, min: 1, max: 31 },
  monthlySavingsGoal: {
    type: Schema.Types.Decimal128,
    default: () => mongoose.Types.Decimal128.fromString("0.00"),
  },
  minSafetyBuffer:    {
    type: Schema.Types.Decimal128,
    default: () => mongoose.Types.Decimal128.fromString("0.00"),
  },
  currency:           { type: String, default: "INR" },
}, { timestamps: true });

budgetCycleSchema.set("toJSON", { virtuals: true, transform: transformDecimal128 });

// ── SplitExpense (Peer Debt / Receivables) ────────────────────────────────────
const splitExpenseSchema = new Schema({
  userId:                { type: String, required: true, index: true },
  originalTransactionId: { type: Schema.Types.ObjectId, ref: "Expense" },
  sourceAccountId:       { type: Schema.Types.ObjectId, ref: "Account", default: null },
  borrowerName:          { type: String, required: true, trim: true },
  amount:                { type: Schema.Types.Decimal128, required: true },
  settledAmount: {
    type: Schema.Types.Decimal128,
    default: () => mongoose.Types.Decimal128.fromString("0.00"),
  },
  status: {
    type: String,
    enum: ["PENDING", "PARTIAL", "SETTLED"],
    default: "PENDING",
  },
  dueDate:               { type: Date },
  notes:                 { type: String, default: "" },
  isDeleted:             { type: Boolean, default: false, index: true },
  deletedAt:             { type: Date, default: null },
  settlements: [
    {
      amount:              { type: Schema.Types.Decimal128, required: true },
      settledAt:           { type: Date, default: Date.now },
      accountId:           { type: Schema.Types.ObjectId, ref: "Account" },
      ledgerTransactionId: { type: Schema.Types.ObjectId, ref: "LedgerTransaction" },
      notes:               { type: String, default: "" },
    }
  ],
}, { timestamps: true });

splitExpenseSchema.index({ userId: 1, status: 1 });
splitExpenseSchema.index({ userId: 1, isDeleted: 1, status: 1 });
splitExpenseSchema.index({ userId: 1, createdAt: -1 });
splitExpenseSchema.index({ userId: 1, borrowerName: 1 });
splitExpenseSchema.set("toJSON", { virtuals: true, transform: transformDecimal128 });

// ── MerchantMapping (Auto Categorization Learning) ───────────────────────────
const merchantMappingSchema = new Schema({
  userId:   { type: String, required: true, index: true },
  merchant: { type: String, required: true, trim: true, lowercase: true },
  category: { type: String, required: true },
}, { timestamps: true });

merchantMappingSchema.index({ userId: 1, merchant: 1 }, { unique: true });

// ── Stock Holding ─────────────────────────────────────────────────────────────
const stockSchema = new Schema({
  userId:          { type: String, required: true, index: true },
  ticker:          { type: String, required: true, uppercase: true, trim: true },
  companyName:     { type: String, default: "" },
  qty:             { type: Number, required: true, min: 0 },
  avgPrice:        { type: Number, required: true, min: 0 },
  cmp:             { type: Number, default: 0, min: 0 },
  sector:          { type: String, default: "Others" },
  exchange:        { type: String, enum: ["NSE","BSE"], default: "NSE" },
  buyDate:         { type: Date },
  linkedAccountId: { type: Schema.Types.ObjectId, ref: "Account", default: null },
  isDeleted:       { type: Boolean, default: false, index: true },
  deletedAt:       { type: Date, default: null },
}, { timestamps: true });

stockSchema.virtual("currentValue").get(function () { return this.qty * (this.cmp || this.avgPrice || 0); });
stockSchema.virtual("investedValue").get(function () { return this.qty * this.avgPrice; });
stockSchema.virtual("pl").get(function () { return this.qty * ((this.cmp || this.avgPrice || 0) - this.avgPrice); });
stockSchema.virtual("plPct").get(function () {
  const inv = this.qty * this.avgPrice;
  return inv ? ((this.pl / inv) * 100).toFixed(2) : 0;
});
stockSchema.set("toJSON", { virtuals: true });

// ── Mutual Fund ───────────────────────────────────────────────────────────────
const mutualFundSchema = new Schema({
  userId:          { type: String, required: true, index: true },
  name:            { type: String, required: true, trim: true },
  amcName:         { type: String, default: "" },
  type:            { type: String, enum: ["Equity","Debt","Hybrid","Index","ELSS"], required: true },
  invested:        { type: Number, required: true, min: 0 },
  units:           { type: Number, default: 0 },
  navAtBuy:        { type: Number, default: 0 },
  currentNav:      { type: Number, default: 0 },
  startDate:       { type: Date },
  sipAmount:       { type: Number, default: 0 },
  linkedAccountId: { type: Schema.Types.ObjectId, ref: "Account", default: null },
  isDeleted:       { type: Boolean, default: false, index: true },
  deletedAt:       { type: Date, default: null },
}, { timestamps: true });

mutualFundSchema.index({ userId: 1, createdAt: -1 });
mutualFundSchema.virtual("currentValue").get(function () {
  if (this.units > 0 && (this.currentNav > 0 || this.navAtBuy > 0)) {
    return this.units * (this.currentNav || this.navAtBuy);
  }
  return this.invested || 0;
});
mutualFundSchema.virtual("pl").get(function () { return this.currentValue - this.invested; });
mutualFundSchema.virtual("plPct").get(function () {
  return this.invested ? ((this.pl / this.invested) * 100).toFixed(2) : 0;
});
mutualFundSchema.set("toJSON", { virtuals: true });

// ── Fixed Deposit ─────────────────────────────────────────────────────────────
const fixedDepositSchema = new Schema({
  userId:          { type: String, required: true, index: true },
  bank:            { type: String, required: true, trim: true },
  principal:       { type: Number, required: true, min: 0 },
  rate:            { type: Number, required: true },
  tenure:          { type: Number, required: true },
  startDate:       { type: Date,   required: true },
  isRenewable:     { type: Boolean, default: false },
  notes:           { type: String, default: "" },
  linkedAccountId: { type: Schema.Types.ObjectId, ref: "Account", default: null },
  isRedeemed:      { type: Boolean, default: false },
  redeemedAmount:  { type: Number, default: 0 },
  redeemedAt:      { type: Date, default: null },
  isDeleted:       { type: Boolean, default: false, index: true },
  deletedAt:       { type: Date, default: null },
}, { timestamps: true });

fixedDepositSchema.index({ userId: 1, startDate: -1 });
fixedDepositSchema.virtual("maturityDate").get(function () {
  const d = new Date(this.startDate);
  d.setMonth(d.getMonth() + this.tenure);
  return d;
});
fixedDepositSchema.virtual("maturityAmount").get(function () {
  const n = this.tenure / 12;
  const compoundsPerYear = 4;
  return Math.round(
    this.principal *
      Math.pow(1 + this.rate / (100 * compoundsPerYear), compoundsPerYear * n),
  );
});
fixedDepositSchema.virtual("currentValue").get(function () {
  if (this.isRedeemed || this.isDeleted) return 0;
  const now = new Date();
  const start = new Date(this.startDate);
  if (isNaN(start.getTime()) || now <= start) return Number(this.principal || 0);
  const maturity = this.maturityDate;
  if (now >= maturity) return this.maturityAmount;
  const elapsedYears = Math.max(0, (now.getTime() - start.getTime()) / (1000 * 60 * 60 * 24 * 365.25));
  const compoundsPerYear = 4;
  const accrued = Math.round(
    this.principal * Math.pow(1 + this.rate / (100 * compoundsPerYear), compoundsPerYear * elapsedYears)
  );
  return Math.min(this.maturityAmount, Math.max(Number(this.principal || 0), accrued));
});
fixedDepositSchema.virtual("interestEarned").get(function () {
  return this.maturityAmount - this.principal;
});
fixedDepositSchema.set("toJSON", { virtuals: true });

// ── Other Assets (Gold, Real Estate, PPF, EPF, Bonds, Crypto) ─────────────────
const otherAssetSchema = new Schema({
  userId:          { type: String, required: true, index: true },
  name:            { type: String, required: true, trim: true },
  category: {
    type: String,
    enum: ["GOLD", "REAL_ESTATE", "PPF_EPF", "BONDS", "CRYPTO", "VEHICLE", "OTHER"],
    default: "OTHER",
  },
  investedValue: {
    type: Schema.Types.Decimal128,
    default: () => mongoose.Types.Decimal128.fromString("0.00"),
  },
  currentValue: {
    type: Schema.Types.Decimal128,
    required: true,
    default: () => mongoose.Types.Decimal128.fromString("0.00"),
  },
  linkedAccountId: { type: Schema.Types.ObjectId, ref: "Account", default: null },
  valuationDate:   { type: Date, default: Date.now },
  isDeleted:       { type: Boolean, default: false, index: true },
  deletedAt:       { type: Date, default: null },
  notes:           { type: String, default: "" },
}, { timestamps: true });

otherAssetSchema.index({ userId: 1, isDeleted: 1, createdAt: -1 });
otherAssetSchema.set("toJSON", { virtuals: true, transform: transformDecimal128 });

// ── Liabilities (Loans, Credit Card Debt, Mortgages) ──────────────────────────
const liabilitySchema = new Schema({
  userId:     { type: String, required: true, index: true },
  name:       { type: String, required: true, trim: true },
  type: {
    type: String,
    enum: ["HOME_LOAN", "CAR_LOAN", "PERSONAL_LOAN", "EDUCATION_LOAN", "CREDIT_CARD_DEBT", "INFORMAL_LOAN", "OTHER"],
    default: "PERSONAL_LOAN",
  },
  lenderName: { type: String, trim: true, default: "" },
  principalAmount: {
    type: Schema.Types.Decimal128,
    required: true,
    default: () => mongoose.Types.Decimal128.fromString("0.00"),
  },
  outstandingPrincipal: {
    type: Schema.Types.Decimal128,
    required: true,
    default: () => mongoose.Types.Decimal128.fromString("0.00"),
  },
  interestRate: { type: Number, default: 0, min: 0 },
  monthlyEMI: {
    type: Schema.Types.Decimal128,
    default: () => mongoose.Types.Decimal128.fromString("0.00"),
  },
  totalInterestPaid: {
    type: Schema.Types.Decimal128,
    default: () => mongoose.Types.Decimal128.fromString("0.00"),
  },
  linkedAccountId: { type: Schema.Types.ObjectId, ref: "Account", default: null },
  startDate:  { type: Date, default: Date.now },
  dueDate:    { type: Date, default: null },
  status: {
    type: String,
    enum: ["ACTIVE", "PAID_OFF", "CLOSED"],
    default: "ACTIVE",
  },
  isDeleted:  { type: Boolean, default: false, index: true },
  deletedAt:  { type: Date, default: null },
  notes:      { type: String, default: "" },
}, { timestamps: true });

liabilitySchema.index({ userId: 1, isDeleted: 1, status: 1 });
liabilitySchema.set("toJSON", { virtuals: true, transform: transformDecimal128 });

// ── Centralized Financial Ledger Transaction ──────────────────────────────────
const ledgerEffectSchema = new Schema({
  targetCollection: { type: String, required: true },
  targetId:         { type: Schema.Types.ObjectId, required: true },
  field:            { type: String, required: true },
  delta:            { type: Schema.Types.Decimal128, required: true },
  previousValue:    { type: Schema.Types.Decimal128, default: null },
  newValue:         { type: Schema.Types.Decimal128, default: null },
}, { _id: false });

const ledgerTransactionSchema = new Schema({
  userId:          { type: String, required: true, index: true },
  transactionType: {
    type: String,
    enum: [
      "INCOME",
      "EXPENSE",
      "TRANSFER",
      "INVESTMENT_BUY",
      "INVESTMENT_SALE",
      "LOAN_RECEIVED",
      "LOAN_REPAYMENT",
      "DEBT_REPAYMENT_RECEIVED",
      "BALANCE_ADJUSTMENT",
      "OPENING_BALANCE",
      "RECONCILIATION_BASELINE",
    ],
    required: true,
    index: true,
  },
  date:            { type: Date, required: true, default: Date.now },
  amount: {
    type: Schema.Types.Decimal128,
    required: true,
    default: () => mongoose.Types.Decimal128.fromString("0.00"),
  },
  principalAmount: {
    type: Schema.Types.Decimal128,
    default: () => mongoose.Types.Decimal128.fromString("0.00"),
  },
  interestAmount: {
    type: Schema.Types.Decimal128,
    default: () => mongoose.Types.Decimal128.fromString("0.00"),
  },
  accountId:       { type: Schema.Types.ObjectId, ref: "Account", default: null },
  toAccountId:     { type: Schema.Types.ObjectId, ref: "Account", default: null },
  syncWithAccount: { type: Boolean, default: true },
  balanceSynced:   { type: Boolean, default: false },
  accountBalanceBefore:   { type: Schema.Types.Decimal128, default: null },
  accountBalanceAfter:    { type: Schema.Types.Decimal128, default: null },
  toAccountBalanceBefore: { type: Schema.Types.Decimal128, default: null },
  toAccountBalanceAfter:  { type: Schema.Types.Decimal128, default: null },
  category:        { type: String, default: "Other" },
  expenseType:     { type: String, enum: ["need", "want", null], default: null },
  label:           { type: String, required: true, trim: true },
  notes:           { type: String, default: "" },
  source: {
    type: String,
    enum: ["MANUAL", "SMS_PASTE", "IMPORT", "OBLIGATION_PAY", "SPLIT_SETTLE", "PORTFOLIO", "SYSTEM_RECONCILE"],
    default: "MANUAL",
  },
  idempotencyKey:      { type: String, trim: true },
  externalReference:   { type: String, trim: true },
  expenseId:           { type: Schema.Types.ObjectId, ref: "Expense", default: null },
  incomeId:            { type: Schema.Types.ObjectId, ref: "Income", default: null },
  obligationId:        { type: Schema.Types.ObjectId, ref: "RecurringObligation", default: null },
  splitExpenseId:      { type: Schema.Types.ObjectId, ref: "SplitExpense", default: null },
  liabilityId:         { type: Schema.Types.ObjectId, ref: "Liability", default: null },
  holdingType: {
    type: String,
    enum: ["STOCK", "MUTUAL_FUND", "FIXED_DEPOSIT", "OTHER_ASSET", null],
    default: null,
  },
  holdingId:           { type: Schema.Types.ObjectId, default: null },
  balanceAdjustmentId: { type: Schema.Types.ObjectId, ref: "BalanceAdjustment", default: null },
  appliedEffects:      [ledgerEffectSchema],
  reversalEffects:     [ledgerEffectSchema],
  isDeleted:           { type: Boolean, default: false, index: true },
  deletedAt:           { type: Date, default: null },
  reversedAt:          { type: Date, default: null },
  version:             { type: Number, default: 1 },
}, { timestamps: true });

ledgerTransactionSchema.index({ userId: 1, date: -1, createdAt: -1 });
ledgerTransactionSchema.index({ userId: 1, accountId: 1, date: -1 });
ledgerTransactionSchema.index({ userId: 1, toAccountId: 1, date: -1 });
ledgerTransactionSchema.index({ userId: 1, isDeleted: 1, date: -1 });
ledgerTransactionSchema.index(
  { userId: 1, idempotencyKey: 1 },
  { unique: true, partialFilterExpression: { idempotencyKey: { $type: "string", $gt: "" } } }
);
ledgerTransactionSchema.set("toJSON", { virtuals: true, transform: transformDecimal128 });

// ── Balance Adjustment Record ─────────────────────────────────────────────────
const balanceAdjustmentSchema = new Schema({
  userId:              { type: String, required: true, index: true },
  accountId:           { type: Schema.Types.ObjectId, ref: "Account", required: true, index: true },
  ledgerTransactionId: { type: Schema.Types.ObjectId, ref: "LedgerTransaction", default: null },
  previousBalance:     { type: Schema.Types.Decimal128, required: true },
  newBalance:          { type: Schema.Types.Decimal128, required: true },
  adjustmentAmount:    { type: Schema.Types.Decimal128, required: true },
  adjustmentType: {
    type: String,
    enum: ["MANUAL_CORRECTION", "RECONCILIATION_BASELINE", "OPENING_BALANCE"],
    default: "MANUAL_CORRECTION",
  },
  reason:              { type: String, trim: true, default: "Manual balance correction" },
  date:                { type: Date, default: Date.now },
}, { timestamps: true });

balanceAdjustmentSchema.index({ userId: 1, accountId: 1, date: -1 });
balanceAdjustmentSchema.set("toJSON", { virtuals: true, transform: transformDecimal128 });

// ── Audit Trail ───────────────────────────────────────────────────────────────
const auditTrailSchema = new Schema({
  userId:      { type: String, required: true, index: true },
  entityType:  { type: String, required: true },
  entityId:    { type: Schema.Types.ObjectId, required: true },
  action: {
    type: String,
    enum: ["CREATE", "EDIT", "SOFT_DELETE", "BALANCE_ADJUST", "BASELINE_INIT", "REVERSAL"],
    required: true,
  },
  beforeState: { type: Schema.Types.Mixed, default: null },
  afterState:  { type: Schema.Types.Mixed, default: null },
  effects:     { type: Schema.Types.Mixed, default: null },
  actorUserId: { type: String, required: true },
  timestamp:   { type: Date, default: Date.now },
}, { timestamps: true });

auditTrailSchema.index({ userId: 1, timestamp: -1 });
auditTrailSchema.index({ userId: 1, entityId: 1 });

// ── User ───────────────────────────────────────────────────────────────────────
const userSchema = new Schema({
  userId:      { type: String, required: true, unique: true },
  email:       { type: String, required: true, unique: true },
  displayName: { type: String, default: "" },
  password:    { type: String },
  googleId:    { type: String }
}, { timestamps: true });

// ── Demo Session Registry (Stored ONLY inside isolated Demo DB) ───────────────
const demoSessionSchema = new Schema({
  sessionId:         { type: String, required: true, unique: true, index: true },
  userId:            { type: String, required: true, unique: true, index: true },
  status: {
    type: String,
    enum: ["INITIALIZING", "READY", "ACTIVE", "EXPIRED", "ENDED", "RESETTING", "CLEANED", "FAILED"],
    default: "INITIALIZING",
    index: true,
  },
  seedVersion:       { type: String, default: "1" },
  seedMonthKey:      { type: String, default: "" },
  currency:          { type: String, default: "INR" },
  isPoolPrewarm:     { type: Boolean, default: false },
  createdByIpHash:   { type: String, default: "" },
  resetCount:        { type: Number, default: 0 },
  claimedAt:         { type: Date, default: null },
  expiresAt:         { type: Date, default: null, index: true },
  lastActiveAt:      { type: Date, default: Date.now },
  errorReason:       { type: String, default: null },
  bootstrapSnapshot: { type: Schema.Types.Mixed, default: null },
}, { timestamps: true });

demoSessionSchema.index({ status: 1, seedVersion: 1, seedMonthKey: 1, createdAt: 1 });
demoSessionSchema.index({ expiresAt: 1, status: 1 });

// ── Distributed Demo Pool Coordination Lock (Isolated Demo DB Only) ──────────
const demoPoolLockSchema = new Schema({
  lockKey:     { type: String, required: true, unique: true },
  ownerId:     { type: String, required: true },
  lockedUntil: { type: Date, required: true },
  updatedAt:   { type: Date, default: Date.now },
}, { timestamps: true });

// ── Income ────────────────────────────────────────────────────────────────────
const incomeSchema = new Schema({
  userId:              { type: String, required: true, index: true },
  date:                { type: Date,   required: true },
  source:              { type: String, required: true, trim: true },
  amount:              { type: Number, required: true, min: 0 },
  incomeType: {
    type: String,
    enum: ["SALARY", "FREELANCE", "BUSINESS", "DIVIDEND", "INTEREST", "GIFT", "REFUND", "OTHER"],
    default: "OTHER",
  },
  accountId:           { type: Schema.Types.ObjectId, ref: "Account" },
  ledgerTransactionId: { type: Schema.Types.ObjectId, ref: "LedgerTransaction" },
  notes:               { type: String, default: "" },
  syncWithAccount:     { type: Boolean, default: false },
  balanceSynced:       { type: Boolean, default: false },
  syncedAmount: {
    type: Schema.Types.Decimal128,
    default: () => mongoose.Types.Decimal128.fromString("0.00"),
  },
  idempotencyKey:      { type: String, trim: true },
  isDeleted:           { type: Boolean, default: false, index: true },
  deletedAt:           { type: Date, default: null },
}, { timestamps: true });

incomeSchema.index({ userId: 1, date: -1 });
incomeSchema.index({ userId: 1, isDeleted: 1, date: -1 });
incomeSchema.index(
  { userId: 1, idempotencyKey: 1 },
  { unique: true, partialFilterExpression: { idempotencyKey: { $type: "string", $gt: "" } } }
);
incomeSchema.set("toJSON", { virtuals: true, transform: transformDecimal128 });

// ── Liquid Cash (Legacy Fallback Only) ────────────────────────────────────────
const liquidSchema = new Schema({
  userId:    { type: String, required: true, unique: true },
  balance:   { type: Number, required: true, default: 0 },
  lastUpdated: { type: Date, default: Date.now },
}, { timestamps: true });

// ── SavingsGoal ───────────────────────────────────────────────────────────────
const savingsGoalSchema = new Schema({
  userId:              { type: String, required: true, index: true },
  name:                { type: String, required: true, trim: true },
  targetAmount:        { type: Schema.Types.Decimal128, required: true },
  currentAmount:       { type: Schema.Types.Decimal128, default: () => mongoose.Types.Decimal128.fromString("0.00") },
  monthlyContribution: { type: Schema.Types.Decimal128, default: () => mongoose.Types.Decimal128.fromString("0.00") },
  targetDate:          { type: Date },
  category:            { type: String, default: "Purchase" },
  sourceSimulationId:  { type: Schema.Types.ObjectId, ref: "PurchaseSimulation" },
  status:              { type: String, enum: ["ACTIVE", "COMPLETED", "PAUSED"], default: "ACTIVE" },
  notes:               { type: String, default: "" },
}, { timestamps: true });

savingsGoalSchema.index({ userId: 1, status: 1 });
savingsGoalSchema.set("toJSON", { virtuals: true, transform: transformDecimal128 });

// ── PurchaseSimulation ────────────────────────────────────────────────────────
const purchaseSimulationSchema = new Schema({
  userId:             { type: String, required: true, index: true },
  productName:        { type: String, required: true, trim: true },
  amount:             { type: Number, required: true, min: 0 },
  category:           { type: String, default: "General" },
  priority:           { type: String, enum: ["Essential", "Important", "Optional", "Luxury"], default: "Optional" },
  plannedDate:        { type: Date },
  paymentMethod:      { type: String, enum: ["FULL_PAYMENT", "EMI", "UPFRONT", "CREDIT_CARD"], default: "FULL_PAYMENT" },
  
  monthlyIncome:           { type: Number, default: 0 },
  essentialExpenses:       { type: Number, default: 0 },
  existingEMIs:            { type: Number, default: 0 },
  plannedSavings:          { type: Number, default: 0 },
  liquidBalance:           { type: Number, default: 0 },
  otherUnpaidCommitments:  { type: Number, default: 0 },
  emergencyFundMonths:     { type: Number, default: 6 },
  
  downPayment:             { type: Number, default: 0 },
  annualInterestRate:      { type: Number, default: 0 },
  tenureMonths:            { type: Number, default: 12 },
  processingFees:          { type: Number, default: 0 },
  otherUpfrontCharges:     { type: Number, default: 0 },
  
  status: {
    type: String,
    enum: ["COMFORTABLY_AFFORDABLE", "AFFORDABLE", "RISKY", "NOT_AFFORDABLE", "INSUFFICIENT_DATA"],
    default: "NOT_AFFORDABLE",
  },
  monthlyDisposableIncome:            { type: Number, default: 0 },
  requiredEmergencyFund:              { type: Number, default: 0 },
  availableSpendingBalance:           { type: Number, default: 0 },
  emergencyFundShortfall:             { type: Number, default: 0 },
  affordabilityRatio:                 { type: Number, default: 0 },
  emiAffordabilityRatio:              { type: Number, default: 0 },
  debtToIncomeRatio:                  { type: Number, default: 0 },
  postPurchaseBankBalance:            { type: Number, default: 0 },
  postPurchaseUnreservedBalance:      { type: Number, default: 0 },
  postPurchaseMonthlyDisposableIncome:{ type: Number, default: 0 },
  postPurchaseMonthlyEMIs:            { type: Number, default: 0 },
  requiredAdditionalSavings:          { type: Number, default: 0 },
  totalFundingGap:                    { type: Number, default: 0 },
  monthsRequired:                     { type: Number, default: null },
  recommendation:                     { type: String, default: "" },
  reasons:                            [{ type: String }],

  emiDetails: {
    downPayment:        { type: Number, default: 0 },
    tenureMonths:       { type: Number, default: 0 },
    annualInterestRate: { type: Number, default: 0 },
    processingFee:      { type: Number, default: 0 },
    otherUpfrontCharges:{ type: Number, default: 0 },
    monthlyEMI:         { type: Number, default: 0 },
    totalInterest:      { type: Number, default: 0 },
    totalCost:          { type: Number, default: 0 },
  },
  decision: {
    verdict:      { type: String, enum: ["COMFORTABLY_AFFORDABLE", "AFFORDABLE", "RISKY", "NOT_AFFORDABLE", "INSUFFICIENT_DATA", "SAFE_TO_BUY", "BUY_WITH_CAUTION"], required: true },
    verdictLabel: { type: String, required: true },
    headline:     { type: String, default: "" },
    explanation:  { type: String, default: "" },
    color:        { type: String, default: "#10B981" },
    riskLevel:    { type: String, enum: ["LOW", "MEDIUM", "HIGH"], default: "LOW" },
  },
  financialSnapshot: {
    before: {
      liquidBalance:         { type: Number, default: 0 },
      availableCapacity:     { type: Number, default: 0 },
      dailySafeToSpend:      { type: Number, default: 0 },
      monthlyCommitted:      { type: Number, default: 0 },
      emergencyRunwayMonths: { type: Number, default: 0 },
    },
    after: {
      liquidBalance:         { type: Number, default: 0 },
      availableCapacity:     { type: Number, default: 0 },
      dailySafeToSpend:      { type: Number, default: 0 },
      monthlyCommitted:      { type: Number, default: 0 },
      emergencyRunwayMonths: { type: Number, default: 0 },
    },
    immediateCost:        { type: Number, default: 0 },
    remainingCycleDays:   { type: Number, default: 1 },
    protectedCommitments: { type: Number, default: 0 },
  },
  alternatives: {
    additionalAmountRequired: { type: Number, default: 0 },
    estimatedMonthsToSave:    { type: Number, default: 0 },
    suggestedMonthlySavings:  { type: Number, default: 0 },
    recommendations:          [{ type: String }],
  },
  isConvertedToGoal: { type: Boolean, default: false },
  goalId:            { type: Schema.Types.ObjectId, ref: "SavingsGoal" },
}, { timestamps: true });

purchaseSimulationSchema.index({ userId: 1, createdAt: -1 });

// ── MonthlyFinancialReport ────────────────────────────────────────────────────
const monthlyFinancialReportSchema = new Schema({
  userId:          { type: String, required: true, index: true },
  year:            { type: Number, required: true },
  month:           { type: Number, required: true, min: 1, max: 12 },
  reportingPeriod: {
    startDate: { type: Date, required: true },
    endDate:   { type: Date, required: true },
    label:     { type: String, required: true },
  },
  currency:        { type: String, default: "INR" },
  isProvisional:   { type: Boolean, default: false },
  financialSummary: {
    totalIncome:                { type: Number, default: 0 },
    totalExpenses:              { type: Number, default: 0 },
    cashInflow:                 { type: Number, default: 0 },
    cashOutflow:                { type: Number, default: 0 },
    totalSavings:               { type: Number, default: 0 },
    savingsRate:                { type: Number, default: 0 },
    totalInvestments:           { type: Number, default: 0 },
    otherAssets:                { type: Number, default: 0 },
    totalAssets:                { type: Number, default: 0 },
    outstandingLiabilities:     { type: Number, default: 0 },
    fixedCommitments:           { type: Number, default: 0 },
    pendingBills:               { type: Number, default: 0 },
    outstandingReceivables:     { type: Number, default: 0 },
    liquidBalance:              { type: Number, default: 0 },
    netWorth:                   { type: Number, default: 0 },
    netWorthChange:             { type: Number, default: 0 },
    remainingDisposableIncome:  { type: Number, default: 0 },
  },
  healthScore: {
    score:  { type: Number, required: true, min: 0, max: 100 },
    rating: { type: String, required: true },
    color:  { type: String, default: "#10B981" },
    breakdown: {
      savingsPerformance:    { score: Number, max: { type: Number, default: 25 }, reason: String },
      budgetDiscipline:      { score: Number, max: { type: Number, default: 20 }, reason: String },
      emergencyFundCoverage: { score: Number, max: { type: Number, default: 20 }, reason: String, monthsCovered: Number },
      debtAndObligations:    { score: Number, max: { type: Number, default: 15 }, reason: String, ratioPct: Number },
      investmentConsistency: { score: Number, max: { type: Number, default: 10 }, reason: String },
      cashFlowStability:     { score: Number, max: { type: Number, default: 10 }, reason: String },
    },
  },
  spendingAnalysis: {
    topCategories:   [{ category: String, amount: Number, percentage: Number }],
    largestExpenses: [{ label: String, amount: Number, category: String, date: Date }],
    needSpend:       { type: Number, default: 0 },
    wantSpend:       { type: Number, default: 0 },
    needPct:         { type: Number, default: 0 },
    wantPct:         { type: Number, default: 0 },
    recurringSpend:  { type: Number, default: 0 },
    unusualPatterns: [{ type: String }],
    budgetAlerts:    [{ type: String }],
  },
  investmentAnalysis: {
    savingsTarget:           { type: Number, default: 0 },
    actualSavings:           { type: Number, default: 0 },
    targetCompletionPct:     { type: Number, default: 0 },
    investmentContributions: { type: Number, default: 0 },
    sipConsistency:          { type: String, default: "Active" },
    portfolioAllocation: {
      liquid:        { type: Number, default: 0 },
      stocks:        { type: Number, default: 0 },
      mutualFunds:   { type: Number, default: 0 },
      fixedDeposits: { type: Number, default: 0 },
      otherAssets:   { type: Number, default: 0 },
    },
    emergencyFundMonths:     { type: Number, default: 0 },
    marketDataTimestamp:     { type: Date, default: Date.now },
    isEstimated:             { type: Boolean, default: false },
  },
  previousMonthComparison: {
    hasPreviousData:    { type: Boolean, default: false },
    previousMonthLabel: { type: String, default: "" },
    incomeDiff:         { amount: { type: Number, default: 0 }, pct: { type: Number, default: 0 } },
    expenseDiff:        { amount: { type: Number, default: 0 }, pct: { type: Number, default: 0 } },
    savingsDiff:        { amount: { type: Number, default: 0 }, pct: { type: Number, default: 0 } },
    investmentsDiff:    { amount: { type: Number, default: 0 }, pct: { type: Number, default: 0 } },
    netWorthDiff:       { amount: { type: Number, default: 0 }, pct: { type: Number, default: 0 } },
    healthScoreDiff:    { type: Number, default: 0 },
    categoryChanges:    [{ category: String, diffAmount: Number, diffPct: Number, note: String }],
  },
  recommendations: [
    {
      id:              String,
      title:           String,
      reason:          String,
      supportingData:  String,
      suggestedAction: String,
      estimatedImpact: String,
      priority:        { type: String, enum: ["HIGH", "MEDIUM", "LOW"], default: "MEDIUM" },
    }
  ],
  nextMonthActionPlan: [{ type: String }],
  financialWarnings:   [{ type: String }],
  financialFoundation: {
    emergencyFund:       { type: String, default: "Unanswered" },
    healthInsurance:     { type: String, default: "Unanswered" },
    score:               { type: Number, default: 0 },
    completedMilestones: { type: Number, default: 0 },
    totalMilestones:     { type: Number, default: 2 },
    lastUpdated:         { type: Date, default: null },
    isSelfReported:      { type: Boolean, default: true },
  },
  dataCompleteness: {
    score:        { type: Number, default: 100 },
    isComplete:   { type: Boolean, default: true },
    missingItems: [{ type: String }],
    notes:        { type: String, default: "" },
  },
  calculationVersion: { type: String, default: "2.0.0" },
  generatedAt:        { type: Date, default: Date.now },
  isOutdated:         { type: Boolean, default: false },
}, { timestamps: true });

monthlyFinancialReportSchema.index({ userId: 1, year: 1, month: 1 }, { unique: true });

// ── FinancialFoundation (Milestones & Foundation Score) ───────────────────────
const financialFoundationSchema = new Schema({
  userId: { type: String, required: true, unique: true, index: true },
  milestones: {
    emergencyFund: {
      completed:   { type: Boolean, default: false },
      answered:    { type: Boolean, default: false },
      completedAt: { type: Date, default: null },
      updatedAt:   { type: Date, default: null },
    },
    healthInsurance: {
      completed:   { type: Boolean, default: false },
      answered:    { type: Boolean, default: false },
      completedAt: { type: Date, default: null },
      updatedAt:   { type: Date, default: null },
    },
  },
  onboarding: {
    status:      { type: String, enum: ["NOT_STARTED", "COMPLETED", "DISMISSED"], default: "NOT_STARTED" },
    completedAt: { type: Date, default: null },
    dismissedAt: { type: Date, default: null },
    version:     { type: Number, default: 1 },
  },
  emergencyFundMonths: { type: Number, default: 6 },
}, { timestamps: true });

financialFoundationSchema.virtual("score").get(function () {
  let s = 0;
  if (this.milestones?.emergencyFund?.completed) s += 50;
  if (this.milestones?.healthInsurance?.completed) s += 50;
  return s;
});

financialFoundationSchema.set("toJSON", { virtuals: true });

// ── Model Registration & Request-Scoped Context Proxying ───────────────────────
const SCHEMA_MAP = {
  User:                   userSchema,
  Income:                 incomeSchema,
  Expense:                expenseSchema,
  Stock:                  stockSchema,
  MutualFund:             mutualFundSchema,
  FixedDeposit:           fixedDepositSchema,
  OtherAsset:             otherAssetSchema,
  Liability:              liabilitySchema,
  Liquid:                 liquidSchema,
  Account:                accountSchema,
  RecurringObligation:    recurringObligationSchema,
  BudgetCycle:            budgetCycleSchema,
  SplitExpense:           splitExpenseSchema,
  MerchantMapping:        merchantMappingSchema,
  SavingsGoal:            savingsGoalSchema,
  PurchaseSimulation:     purchaseSimulationSchema,
  MonthlyFinancialReport: monthlyFinancialReportSchema,
  FinancialFoundation:    financialFoundationSchema,
  LedgerTransaction:      ledgerTransactionSchema,
  BalanceAdjustment:      balanceAdjustmentSchema,
  AuditTrail:             auditTrailSchema,
  DemoSession:            demoSessionSchema,
  DemoPoolLock:           demoPoolLockSchema,
};

const getOrCreateModel = (name, schema) => {
  return mongoose.models[name] || mongoose.model(name, schema);
};

function createModelsForConnection(connection) {
  const registered = {};
  for (const [name, schema] of Object.entries(SCHEMA_MAP)) {
    registered[name] = connection.models[name] || connection.model(name, schema);
  }
  registered.Transaction = registered.Expense;
  return registered;
}

function createContextModelProxy(name, prodModel) {
  return new Proxy(prodModel, {
    get(target, prop) {
      const active = getContextModel(name) || target;
      const val = Reflect.get(active, prop, active);
      return typeof val === "function" ? val.bind(active) : val;
    },
    construct(target, args) {
      const active = getContextModel(name) || target;
      return new active(...args);
    },
    getPrototypeOf(target) {
      const active = getContextModel(name) || target;
      return Object.getPrototypeOf(active);
    },
  });
}

const prodModels = {
  User:                   getOrCreateModel("User", userSchema),
  Income:                 getOrCreateModel("Income", incomeSchema),
  Expense:                getOrCreateModel("Expense", expenseSchema),
  Stock:                  getOrCreateModel("Stock", stockSchema),
  MutualFund:             getOrCreateModel("MutualFund", mutualFundSchema),
  FixedDeposit:           getOrCreateModel("FixedDeposit", fixedDepositSchema),
  OtherAsset:             getOrCreateModel("OtherAsset", otherAssetSchema),
  Liability:              getOrCreateModel("Liability", liabilitySchema),
  Liquid:                 getOrCreateModel("Liquid", liquidSchema),
  Account:                getOrCreateModel("Account", accountSchema),
  RecurringObligation:    getOrCreateModel("RecurringObligation", recurringObligationSchema),
  BudgetCycle:            getOrCreateModel("BudgetCycle", budgetCycleSchema),
  SplitExpense:           getOrCreateModel("SplitExpense", splitExpenseSchema),
  MerchantMapping:        getOrCreateModel("MerchantMapping", merchantMappingSchema),
  SavingsGoal:            getOrCreateModel("SavingsGoal", savingsGoalSchema),
  PurchaseSimulation:     getOrCreateModel("PurchaseSimulation", purchaseSimulationSchema),
  MonthlyFinancialReport: getOrCreateModel("MonthlyFinancialReport", monthlyFinancialReportSchema),
  FinancialFoundation:    getOrCreateModel("FinancialFoundation", financialFoundationSchema),
  LedgerTransaction:      getOrCreateModel("LedgerTransaction", ledgerTransactionSchema),
  BalanceAdjustment:      getOrCreateModel("BalanceAdjustment", balanceAdjustmentSchema),
  AuditTrail:             getOrCreateModel("AuditTrail", auditTrailSchema),
  DemoSession:            getOrCreateModel("DemoSession", demoSessionSchema),
  DemoPoolLock:           getOrCreateModel("DemoPoolLock", demoPoolLockSchema),
};

const Expense = createContextModelProxy("Expense", prodModels.Expense);

module.exports = {
  User:                   createContextModelProxy("User", prodModels.User),
  Income:                 createContextModelProxy("Income", prodModels.Income),
  Expense:                Expense,
  Transaction:            Expense,
  Stock:                  createContextModelProxy("Stock", prodModels.Stock),
  MutualFund:             createContextModelProxy("MutualFund", prodModels.MutualFund),
  FixedDeposit:           createContextModelProxy("FixedDeposit", prodModels.FixedDeposit),
  OtherAsset:             createContextModelProxy("OtherAsset", prodModels.OtherAsset),
  Liability:              createContextModelProxy("Liability", prodModels.Liability),
  Liquid:                 createContextModelProxy("Liquid", prodModels.Liquid),
  Account:                createContextModelProxy("Account", prodModels.Account),
  RecurringObligation:    createContextModelProxy("RecurringObligation", prodModels.RecurringObligation),
  BudgetCycle:            createContextModelProxy("BudgetCycle", prodModels.BudgetCycle),
  SplitExpense:           createContextModelProxy("SplitExpense", prodModels.SplitExpense),
  MerchantMapping:        createContextModelProxy("MerchantMapping", prodModels.MerchantMapping),
  SavingsGoal:            createContextModelProxy("SavingsGoal", prodModels.SavingsGoal),
  PurchaseSimulation:     createContextModelProxy("PurchaseSimulation", prodModels.PurchaseSimulation),
  MonthlyFinancialReport: createContextModelProxy("MonthlyFinancialReport", prodModels.MonthlyFinancialReport),
  FinancialFoundation:    createContextModelProxy("FinancialFoundation", prodModels.FinancialFoundation),
  LedgerTransaction:      createContextModelProxy("LedgerTransaction", prodModels.LedgerTransaction),
  BalanceAdjustment:      createContextModelProxy("BalanceAdjustment", prodModels.BalanceAdjustment),
  AuditTrail:             createContextModelProxy("AuditTrail", prodModels.AuditTrail),
  DemoSession:            createContextModelProxy("DemoSession", prodModels.DemoSession),
  DemoPoolLock:           createContextModelProxy("DemoPoolLock", prodModels.DemoPoolLock),
  schemas:                SCHEMA_MAP,
  prodModels,
  createModelsForConnection,
  toPaise,
  fromPaise,
  addMoney,
  subMoney,
  toDecimal128,
  decimalToNumber,
  transformDecimal128,
};
