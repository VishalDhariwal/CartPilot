import { useAuth } from "@/contexts/AuthContext";
import { useLocation } from "wouter";
import { useCallback } from "react";

export function useCustomerAuth() {
  const { user, login, logout, isAuthenticated } = useAuth();
  const [, setLocation] = useLocation();

  const isCustomer = !!user && (user.kind === "customer" || user.role === "buyer");
  const isStaff = !!user && (user.kind === "staff" || user.role === "merchant");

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
    isCustomer,
    isStaff,
    login,
    logout,
    requireCustomerAuth,
  };
}
