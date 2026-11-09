import { useCallback } from "react";
import { useLocation } from "wouter";
import { useAuth } from "@/contexts/AuthContext";

/** Shopper sign-in helpers for web-store pages (separate from store-management sign-in). */
export function useCustomerAuth() {
  const { user, isAuthenticated, logout, requestOtp, verifyOtp } = useAuth();
  const [, setLocation] = useLocation();

  /** Sends the shopper to /login (and back to `redirectTo` afterwards) when not signed in. */
  const requireCustomerAuth = useCallback(
    (redirectTo?: string) => {
      if (!isAuthenticated) {
        const dest = redirectTo || window.location.pathname;
        setLocation(`/login?redirect=${encodeURIComponent(dest)}`);
        return false;
      }
      return true;
    },
    [isAuthenticated, setLocation]
  );

  return {
    user,
    isAuthenticated,
    isCustomer: isAuthenticated,
    logout,
    requestOtp,
    verifyOtp,
    requireCustomerAuth,
  };
}
