import "@testing-library/jest-dom";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

import AccountsWidget from "../components/AccountsWidget";
import QuickPasteModal from "../components/QuickPasteModal";
import WhoOwesMeWidget from "../components/WhoOwesMeWidget";
import ExpenseTracker from "../pages/ExpenseTracker";
import Portfolio from "../pages/Portfolio";

import * as api from "../api";

jest.mock("../api");
jest.mock("recharts", () => ({
  ResponsiveContainer: ({ children }) => <div data-testid="recharts-container">{children}</div>,
  BarChart: ({ children }) => <div data-testid="bar-chart">{children}</div>,
  Bar: () => <div />,
  XAxis: () => <div />,
  YAxis: () => <div />,
  CartesianGrid: () => <div />,
  Tooltip: () => <div />,
}));

const C = {
  bg: "#12151C",
  surface: "#181C24",
  card: "#1F242E",
  border: "#2D3442",
  text: "#F3F4F6",
  muted: "#9CA3AF",
  accent: "#10B981",
  green: "#10B981",
  red: "#EF4444",
  gold: "#F59E0B",
  blue: "#3B82F6",
  warning: "#FBBF24",
};

const sampleAccounts = [
  {
    _id: "acc1",
    name: "HDFC Salary",
    type: "CHECKING",
    openingBalance: 20000,
    currentBalance: 25000,
    isLiquid: true,
    syncEnabled: true,
  },
  {
    _id: "acc2",
    name: "Legacy Wallet",
    type: "WALLET",
    openingBalance: 5000,
    currentBalance: 5000,
    isLiquid: true,
    syncEnabled: false,
  },
];

describe("Centralized Ledger & Bank Balance Synchronization UI", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    api.getAccounts.mockResolvedValue({ data: sampleAccounts });
    api.getExpenses.mockResolvedValue({ data: { expenses: [] } });
    api.getIncome.mockResolvedValue({ data: { income: [] } });
    api.getLedgerTransactions.mockResolvedValue({ data: { transactions: [] } });
    api.getStocks.mockResolvedValue({ data: [] });
    api.getMF.mockResolvedValue({ data: [] });
    api.getFDs.mockResolvedValue({ data: [] });
    api.getAssets.mockResolvedValue({ data: { assets: [] } });
    api.getLiabilities.mockResolvedValue({
      data: {
        liabilities: [
          {
            _id: "lib1",
            name: "Car Loan",
            type: "CAR_LOAN",
            principalAmount: 100000,
            outstandingPrincipal: 80000,
            totalInterestPaid: 2000,
            monthlyEMI: 5000,
            status: "ACTIVE",
          },
        ],
      },
    });
    api.repayLiability.mockResolvedValue({ data: { success: true } });
    api.getSplits.mockResolvedValue({ data: [] });
    api.getNetWorth.mockResolvedValue({ data: { data: { netWorth: 30000, totalAssets: 30000, outstandingLiabilities: 0 } } });
    api.createLedgerTransaction.mockResolvedValue({ data: { success: true } });
    api.updateAccount.mockResolvedValue({ data: { success: true } });
    api.establishAccountBaseline.mockResolvedValue({ data: { success: true } });
    api.getAccountHistory.mockResolvedValue({
      data: { transactions: [], adjustments: [] },
    });
    api.quickAddExpense.mockResolvedValue({ data: { success: true } });
    api.settleSplit.mockResolvedValue({ data: { success: true } });
  });

  test("AccountsWidget renders baseline confirmation, reconciliation adjustment preview, and submits Balance Adjustment", async () => {
    const onRefresh = jest.fn();
    render(
      <AccountsWidget
        C={C}
        currency="INR"
        accounts={sampleAccounts}
        onRefresh={onRefresh}
      />
    );

    expect(screen.getByText(/HDFC Salary/i)).toBeInTheDocument();
    expect(screen.getByText(/Opened ₹20,000/i)).toBeInTheDocument();

    // Legacy un-baselined account shows Confirm Baseline button
    const confirmBtn = screen.getByRole("button", { name: /Confirm Baseline/i });
    fireEvent.click(confirmBtn);
    await waitFor(() => {
      expect(api.establishAccountBaseline).toHaveBeenCalledWith(
        "acc2",
        expect.objectContaining({ actualBalance: 5000 })
      );
    });

    // Open Edit & Balance Adjustment modal on HDFC Salary
    const editButtons = screen.getAllByTitle("Edit account or adjust balance");
    fireEvent.click(editButtons[0]);

    expect(screen.getByText(/Edit Account & Reconcile Balance/i)).toBeInTheDocument();
    const balanceInput = screen.getByDisplayValue("25000");
    fireEvent.change(balanceInput, { target: { value: "24200" } });

    expect(screen.getByText(/Balance Adjustment:/i)).toBeInTheDocument();
    expect(screen.getByText(/-₹800/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Save & Record Adjustment/i }));
    await waitFor(() => {
      expect(api.updateAccount).toHaveBeenCalledWith(
        "acc1",
        expect.objectContaining({
          newActualBalance: 24200,
          idempotencyKey: expect.any(String),
        })
      );
    });
  });

  test("QuickPasteModal defaults auto-sync on account selection, previews balance delta, and supports historical toggle", async () => {
    const { container } = render(
      <QuickPasteModal
        C={C}
        currency="INR"
        isOpen={true}
        onClose={jest.fn()}
        onSaved={jest.fn()}
        accounts={sampleAccounts}
      />
    );

    const amountInput = container.querySelector('input[type="number"]');
    fireEvent.change(amountInput, { target: { value: "1500" } });

    // Select HDFC Salary account -> auto-sync enabled + live preview rendered
    const accountSelect = screen.getByDisplayValue("No account (Ledger only)");
    fireEvent.change(accountSelect, { target: { value: "acc1" } });

    const syncCheckbox = screen.getByRole("checkbox", { name: /Automatically update account balance/i });
    expect(syncCheckbox).toBeChecked();
    expect(screen.getByText(/Previous: ₹25,000/i)).toBeInTheDocument();
    expect(screen.getByText(/Expected New: ₹23,500/i)).toBeInTheDocument();

    // Uncheck for historical mode -> Expected New stays 25,000
    fireEvent.click(syncCheckbox);
    expect(syncCheckbox).not.toBeChecked();
    expect(screen.getByText(/Expected New: ₹25,000/i)).toBeInTheDocument();

    // Fill merchant and submit historical entry
    const merchantInput = container.querySelector('input[type="text"]');
    fireEvent.change(merchantInput, { target: { value: "Old Swiggy Bill" } });
    fireEvent.click(screen.getByRole("button", { name: /Save Transaction/i }));

    await waitFor(() => {
      expect(api.quickAddExpense).toHaveBeenCalledWith(
        expect.objectContaining({
          accountId: "acc1",
          amount: 1500,
          syncWithAccount: false,
          idempotencyKey: expect.any(String),
        })
      );
    });
  });

  test("ExpenseTracker previews live debit/credit balances, blocks insufficient funds, and dispatches synchronized ledger creation", async () => {
    render(<ExpenseTracker C={C} currency="INR" />);

    await waitFor(() => {
      expect(screen.getByText(/HDFC Salary \(₹25,000\)/i)).toBeInTheDocument();
    });

    // Auto-update checkbox is enabled by default when primary account is auto-selected
    const syncCheckbox = screen.getByRole("checkbox", { name: /Automatically update account balance/i });
    expect(syncCheckbox).toBeChecked();

    // Enter Expense amount 3,000 -> Expected New: ₹22,000
    const amountInput = screen.getByPlaceholderText("0.00");
    fireEvent.change(amountInput, { target: { value: "3000" } });

    expect(screen.getByText(/HDFC Salary Previous:/i)).toBeInTheDocument();
    expect(screen.getByText(/₹22,000/)).toBeInTheDocument();

    // Enter amount exceeding balance (40,000 > 25,000) -> Insufficient funds blocks submit
    fireEvent.change(amountInput, { target: { value: "40000" } });
    expect(screen.getByText(/Insufficient funds in selected account for this debit/i)).toBeInTheDocument();
    const submitBtn = screen.getByRole("button", { name: /\+ Record Transaction/i });
    expect(submitBtn).toBeDisabled();

    // Lower back to valid 3,000 & submit
    fireEvent.change(amountInput, { target: { value: "3000" } });
    expect(submitBtn).not.toBeDisabled();
    fireEvent.change(screen.getByPlaceholderText(/Merchant or description/i), { target: { value: "Groceries" } });
    fireEvent.click(submitBtn);

    await waitFor(() => {
      expect(api.createLedgerTransaction).toHaveBeenCalledWith(
        expect.objectContaining({
          transactionType: "EXPENSE",
          amount: 3000,
          accountId: "acc1",
          syncWithAccount: true,
          label: "Groceries",
          idempotencyKey: expect.any(String),
        })
      );
    });
  });

  test("WhoOwesMeWidget previews credit balance during settlement without misclassifying as new income", async () => {
    const sampleSplits = [
      {
        _id: "sp1",
        borrowerName: "Ananya",
        amount: 2000,
        settledAmount: 0,
        status: "PENDING",
      },
    ];

    render(
      <WhoOwesMeWidget
        C={C}
        currency="INR"
        splits={sampleSplits}
        splitsSummary={{ totalPending: 2000 }}
        accounts={sampleAccounts}
        onRefresh={jest.fn()}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: /Settle/i }));
    expect(screen.getByText(/Record Repayment/i)).toBeInTheDocument();
    expect(screen.getByText(/Reduces receivable without counting as new income/i)).toBeInTheDocument();
    expect(screen.getByText(/Previous: ₹25,000/i)).toBeInTheDocument();
    expect(screen.getByText(/New: ₹27,000/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Confirm Repayment/i }));
    await waitFor(() => {
      expect(api.settleSplit).toHaveBeenCalledWith(
        "sp1",
        expect.objectContaining({
          amount: 2000,
          accountId: "acc1",
          syncWithAccount: true,
          idempotencyKey: expect.any(String),
        })
      );
    });
  });

  test("Portfolio Loans & Liabilities tab renders loan balance and submits split Principal + Interest repayment with bank debit sync", async () => {
    render(<Portfolio C={C} currency="INR" />);

    fireEvent.click(screen.getByRole("button", { name: /Loans & Liabilities/i }));
    await waitFor(() => {
      expect(screen.getByRole("button", { name: /^Repay$/i })).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole("button", { name: /^Repay$/i }));
    expect(screen.getByText(/Repay Car Loan/i)).toBeInTheDocument();

    const modal = screen.getByText(/Repay Car Loan/i).closest("div").parentElement;
    const numberInputs = modal.querySelectorAll('input[type="number"]');
    fireEvent.change(numberInputs[0], { target: { value: "4000" } });
    fireEvent.change(numberInputs[1], { target: { value: "500" } });

    fireEvent.click(screen.getByRole("button", { name: /Confirm Repayment/i }));
    await waitFor(() => {
      expect(api.repayLiability).toHaveBeenCalledWith(
        "lib1",
        expect.objectContaining({
          principalAmount: 4000,
          interestAmount: 500,
          accountId: "acc1",
          syncWithAccount: true,
          idempotencyKey: expect.any(String),
        })
      );
    });
  });
});
