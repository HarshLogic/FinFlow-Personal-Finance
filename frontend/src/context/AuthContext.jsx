import React, { createContext, useContext, useState, useEffect, useCallback, useRef } from "react";
import { getMe, startDemoSession, resetDemoSession, endDemoSession } from "../api";

const AuthContext = createContext();

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);
  const [demoLoading, setDemoLoading] = useState(false);
  const [demoError, setDemoError] = useState("");
  const [demoExpired, setDemoExpired] = useState(false);
  const [demoVersion, setDemoVersion] = useState(0);
  const [pendingAuthModal, setPendingAuthModal] = useState(null); // "register" | "login" | null
  const demoLockRef = useRef(false);
  const demoBootstrapRef = useRef(null);

  useEffect(() => {
    const token = localStorage.getItem("token");
    if (token) {
      getMe()
        .then(({ data }) => {
          setUser(data.user);
          if (data.user?.isDemo) {
            localStorage.setItem("finflow_demo_mode", "1");
          } else {
            localStorage.removeItem("finflow_demo_mode");
          }
        })
        .catch((err) => {
          const wasDemo = localStorage.getItem("finflow_demo_mode") === "1";
          localStorage.removeItem("token");
          localStorage.removeItem("finflow_demo_mode");
          setUser(null);
          if (wasDemo || err?.response?.data?.code === "DEMO_SESSION_EXPIRED") {
            setDemoExpired(true);
          }
        })
        .finally(() => setLoading(false));
    } else {
      localStorage.removeItem("finflow_demo_mode");
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const onExpired = () => {
      localStorage.removeItem("token");
      localStorage.removeItem("finflow_demo_mode");
      setDemoExpired(true);
    };
    window.addEventListener("finflow:demo-expired", onExpired);
    return () => window.removeEventListener("finflow:demo-expired", onExpired);
  }, []);

  const login = useCallback((token, userData) => {
    localStorage.setItem("token", token);
    if (userData?.isDemo) {
      localStorage.setItem("finflow_demo_mode", "1");
    } else {
      localStorage.removeItem("finflow_demo_mode");
    }
    setDemoExpired(false);
    setDemoError("");
    setUser(userData);
  }, []);

  const logout = useCallback(() => {
    demoBootstrapRef.current = null;
    localStorage.removeItem("token");
    localStorage.removeItem("finflow_demo_mode");
    setDemoExpired(false);
    setUser(null);
  }, []);

  const consumeInitialBootstrap = useCallback(() => {
    const cached = demoBootstrapRef.current;
    demoBootstrapRef.current = null;
    return cached;
  }, []);

  const startDemo = useCallback(async () => {
    if (demoLockRef.current) return false;
    demoLockRef.current = true;
    setDemoLoading(true);
    setDemoError("");
    try {
      const { data } = await startDemoSession();
      localStorage.setItem("token", data.token);
      localStorage.setItem("finflow_demo_mode", "1");
      demoBootstrapRef.current = data.bootstrap || null;
      setDemoExpired(false);
      setPendingAuthModal(null);
      setUser(data.user);
      setDemoVersion((v) => v + 1);
      return true;
    } catch (err) {
      const msg =
        err?.code === "ECONNABORTED"
          ? "Demo server took too long to respond. Please click Retry Demo to launch immediately."
          : err?.response?.data?.error ||
            "Unable to launch Quick Demo right now. Please try again shortly.";
      setDemoError(msg);
      return false;
    } finally {
      demoLockRef.current = false;
      setDemoLoading(false);
    }
  }, []);

  const resetDemo = useCallback(async () => {
    setDemoLoading(true);
    setDemoError("");
    try {
      const { data } = await resetDemoSession();
      demoBootstrapRef.current = data.bootstrap || null;
      if (data?.demoSession?.expiresAt) {
        setUser((prev) => (prev ? { ...prev, expiresAt: data.demoSession.expiresAt } : prev));
      }
      setDemoVersion((v) => v + 1);
      return true;
    } catch (err) {
      setDemoError(err?.response?.data?.error || "Failed to reset demo session.");
      return false;
    } finally {
      setDemoLoading(false);
    }
  }, []);

  const exitDemo = useCallback(async ({ openAuthMode = null } = {}) => {
    demoBootstrapRef.current = null;
    try {
      await endDemoSession();
    } catch {
      // Ignore cleanup errors if already expired
    }
    localStorage.removeItem("token");
    localStorage.removeItem("finflow_demo_mode");
    setDemoExpired(false);
    setDemoError("");
    setUser(null);
    if (openAuthMode) {
      setPendingAuthModal(openAuthMode);
    }
  }, []);

  const dismissExpiredDemo = useCallback(() => {
    setDemoExpired(false);
    setUser(null);
  }, []);

  const clearPendingAuthModal = useCallback(() => {
    setPendingAuthModal(null);
  }, []);

  return (
    <AuthContext.Provider
      value={{
        user,
        loading,
        demoLoading,
        demoError,
        demoExpired,
        demoVersion,
        pendingAuthModal,
        login,
        logout,
        startDemo,
        resetDemo,
        exitDemo,
        dismissExpiredDemo,
        clearPendingAuthModal,
        consumeInitialBootstrap,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export const useAuth = () => useContext(AuthContext);
