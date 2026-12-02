import "@testing-library/jest-dom";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

import LandingPage from "../pages/LandingPage";
import Dashboard from "../pages/Dashboard";
import DemoBanner from "../components/DemoBanner";
import DemoTour from "../components/DemoTour";
import QuickPasteModal from "../components/QuickPasteModal";
import WhoOwesMeWidget from "../components/WhoOwesMeWidget";
import UserProfile from "../pages/UserProfile";
import { useAuth } from "../context/AuthContext";
import * as api from "../api";

jest.mock("../api");
jest.mock("../context/AuthContext", () => ({
  useAuth: jest.fn(),
}));
jest.mock("../components/AuthModal", () => () => <div data-testid="auth-modal" />);
jest.mock("framer-motion", () => ({
  motion: new Proxy({}, {
    get: (_t, prop) => ({ children, whileInView, viewport, initial, animate, transition, variants, exit, ...rest }) => {
      const Tag = prop === "nav" ? "nav" : prop === "h1" ? "h1" : prop === "h2" ? "h2" : prop === "p" ? "p" : "div";
      return <Tag {...rest}>{children}</Tag>;
    },
  }),
  AnimatePresence: ({ children }) => <>{children}</>,
}));

const C = {
  bg: "#0D1117",
  surface: "#161B22",
  card: "#1C2430",
  border: "#26303D",
  text: "#F1F5F9",
  muted: "#94A3B8",
  accent: "#10B981",
  green: "#34D399",
  error: "#F87171",
  red: "#F87171",
  warning: "#FBBF24",
  gold: "#F59E0B",
};

describe("Interactive Quick Demo UI, Landing Launch, Banner, Tour & Restrictions", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  test("LandingPage Quick Demo button triggers startDemo without login, disables while loading, and displays retry alert on failure", () => {
    const startDemo = jest.fn();
    useAuth.mockReturnValue({
      startDemo,
      demoLoading: false,
      demoError: "",
      demoExpired: false,
      dismissExpiredDemo: jest.fn(),
      pendingAuthModal: null,
      clearPendingAuthModal: jest.fn(),
    });

    const { rerender } = render(<LandingPage />);
    const heroBtn = screen.getAllByRole("button", { name: /^Quick Demo$/i })[1];
    fireEvent.click(heroBtn);
    expect(startDemo).toHaveBeenCalledTimes(1);

    // Loading state prevents duplicate clicks
    useAuth.mockReturnValue({
      startDemo,
      demoLoading: true,
      demoError: "",
      demoExpired: false,
      dismissExpiredDemo: jest.fn(),
      pendingAuthModal: null,
      clearPendingAuthModal: jest.fn(),
    });
    rerender(<LandingPage />);
    const launchingBtn = screen.getByRole("button", { name: /Launching Quick Demo/i });
    expect(launchingBtn).toBeDisabled();

    // Error state displays clear alert and retry CTA
    useAuth.mockReturnValue({
      startDemo,
      demoLoading: false,
      demoError: "Interactive Quick Demo is temporarily unavailable.",
      demoExpired: false,
      dismissExpiredDemo: jest.fn(),
      pendingAuthModal: null,
      clearPendingAuthModal: jest.fn(),
    });
    rerender(<LandingPage />);
    expect(screen.getByRole("alert")).toHaveTextContent(/Interactive Quick Demo is temporarily unavailable/i);
    fireEvent.click(screen.getByRole("button", { name: /Retry Demo/i }));
    expect(startDemo).toHaveBeenCalledTimes(2);
  });

  test("DemoBanner renders disclosure text, requires confirmation for Reset Demo, and supports Create Account / Exit Demo", async () => {
    const onResetDemo = jest.fn(() => Promise.resolve(true));
    const onExitDemo = jest.fn();
    const onCreateAccount = jest.fn();
    const onStartTour = jest.fn();

    render(
      <DemoBanner
        C={C}
        expiresAt={new Date(Date.now() + 45 * 60 * 1000).toISOString()}
        isMobile={false}
        demoLoading={false}
        onResetDemo={onResetDemo}
        onExitDemo={onExitDemo}
        onCreateAccount={onCreateAccount}
        onStartTour={onStartTour}
      />
    );

    expect(screen.getByText(/You're exploring FinFlow in Demo Mode\. All financial data is fictional\./i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Tour/i }));
    expect(onStartTour).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: /Reset Demo/i }));
    expect(screen.getByText(/Restore baseline data\?/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Confirm/i }));
    await waitFor(() => {
      expect(onResetDemo).toHaveBeenCalledTimes(1);
    });

    fireEvent.click(screen.getByRole("button", { name: /Create Free Account/i }));
    expect(onCreateAccount).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: /Exit Demo/i }));
    expect(onExitDemo).toHaveBeenCalledTimes(1);
  });

  test("DemoTour steps through guided modules and allows dismissing", () => {
    const onNavigate = jest.fn();
    const onClose = jest.fn();

    render(<DemoTour C={C} isOpen={true} onNavigate={onNavigate} onClose={onClose} />);

    expect(screen.getByText(/Guided Tour · Step 1 of 8/i)).toBeInTheDocument();
    expect(screen.getByText(/Financial Dashboard/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Next Step/i }));
    expect(screen.getByText(/Guided Tour · Step 2 of 8/i)).toBeInTheDocument();
    expect(onNavigate).toHaveBeenCalledWith("dashboard");

    fireEvent.click(screen.getByRole("button", { name: /Next Step/i }));
    expect(onNavigate).toHaveBeenCalledWith("expenses");

    fireEvent.click(screen.getByRole("button", { name: /Skip Tour/i }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  test("QuickPasteModal provides clickable fictional SMS sample and displays security notice", () => {
    render(
      <QuickPasteModal
        C={C}
        currency="INR"
        isOpen={true}
        onClose={jest.fn()}
        onSaved={jest.fn()}
        accounts={[{ _id: "a1", name: "HDFC Bank", type: "CHECKING", currentBalance: 90000 }]}
      />
    );

    expect(screen.getByText(/Never paste sensitive real banking details/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Sample: HDFC UPI Merchant/i }));
    const textarea = screen.getByPlaceholderText(/e\.g\. Rs\.450\.00 debited/i);
    expect(textarea.value).toMatch(/INR 1,250\.00 debited/i);
  });

  test("WhoOwesMeWidget supports Equal and Percentage split calculations before submission", async () => {
    api.createSplit.mockResolvedValue({ data: { _id: "sp_new" } });
    render(
      <WhoOwesMeWidget
        C={C}
        currency="INR"
        splits={[]}
        splitsSummary={{ totalPending: 0 }}
        accounts={[]}
        onRefresh={jest.fn()}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: /Add/i }));
    fireEvent.click(screen.getByRole("button", { name: /Percent %/i }));
    fireEvent.change(screen.getByPlaceholderText("Total bill (₹)"), { target: { value: "4000" } });
    fireEvent.change(screen.getByPlaceholderText("Borrower %"), { target: { value: "25" } });
    expect(screen.getByPlaceholderText("1000").value).toBe("1000");

    fireEvent.change(screen.getByPlaceholderText("Rahul, Aman, Priya"), { target: { value: "Neha" } });
    fireEvent.click(screen.getByRole("button", { name: /Save Split/i }));

    await waitFor(() => {
      expect(api.createSplit).toHaveBeenCalledWith(
        expect.objectContaining({
          borrowerName: "Neha",
          amount: 1000,
        })
      );
    });
  });

  test("UserProfile disables password modification in Interactive Demo Mode", () => {
    useAuth.mockReturnValue({
      user: {
        userId: "demo_abc123",
        email: "demo@finflow.example",
        authMethod: "Interactive Demo Session",
        isDemo: true,
      },
    });

    render(<UserProfile C={C} />);
    expect(screen.getByText(/Password updates, Google account linking, email delivery, and production security settings are disabled inside demo sessions/i)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Change Password/i })).not.toBeInTheDocument();
  });

  test("Dashboard consumes cached demo bootstrap payload immediately without firing redundant HTTP calls", async () => {
    const mockBoot = {
      summary: {
        summary: {
          netWorth: 295000,
          liquidBalance: 150000,
          totalAssets: 335000,
          outstandingLiabilities: 40000,
          totalInvested: 165000,
          totalPL: 15000,
          allocation: {
            liquid: { value: 150000, pct: "44.8" },
            stocks: { value: 80000, pct: "23.9" },
            mutualFunds: { value: 60000, pct: "17.9" },
            fixedDeposits: { value: 40000, pct: "11.9" },
            otherAssets: { value: 0, pct: "0.0" },
            receivables: { value: 5000, pct: "1.5" },
          },
        },
        stocks: { value: 80000, cost: 71000, pl: 9000, plPct: "12.68" },
        mf: { value: 60000, cost: 54000, pl: 6000, plPct: "11.11" },
        fds: { currentValue: 40000, maturity: 42980, principal: 40000, interest: 0, projectedInterest: 2980 },
        otherAssets: { currentValue: 0 },
        receivables: 5000,
        liabilities: { totalOutstanding: 40000, monthlyEMIs: 5450, count: 1 },
        expenses: { needSpend: 25000, wantSpend: 10000, total: 35000 },
      },
      analytics: [],
      safeToSpend: {
        liquidBalance: 150000,
        remainingObligations: 8750,
        remainingSavingsGoal: 25000,
        safetyBuffer: 30000,
        monthSafeToSpend: 86250,
        remainingDays: 15,
        dailySafeToSpend: 5750,
        shortfall: 0,
        status: "ON_TRACK",
      },
      accounts: [{ _id: "acc1", name: "HDFC Bank", type: "CHECKING", currentBalance: 90000 }],
      splits: [],
      splitsSummary: { totalPending: 5000 },
      latestReport: null,
      latestSimulation: null,
      foundation: { score: 50, completionPercentage: 50 },
    };

    const consumeInitialBootstrap = jest.fn(() => mockBoot);
    useAuth.mockReturnValue({
      user: { userId: "demo_ui_1", isDemo: true },
      consumeInitialBootstrap,
    });

    render(<Dashboard C={C} currency="INR" setPage={jest.fn()} />);
    await waitFor(() => {
      expect(screen.getAllByText(/2,95,000/).length).toBeGreaterThan(0);
    });
    expect(consumeInitialBootstrap).toHaveBeenCalledTimes(1);
    expect(api.getSummaryBootstrap).not.toHaveBeenCalled();
  });
});
