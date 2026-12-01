import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { setOnCustomerUnauthorizedHandler } from '@/lib/api';
import { CustomerUser, shopperApi } from '@/lib/shopperApi';
import { secureStorage } from '@/lib/storage';

interface CustomerAuthContextValue {
  isLoading: boolean;
  isAuthenticated: boolean;
  customer: CustomerUser | null;
  login: (phone: string, password: string, name?: string) => Promise<void>;
  signup: (name: string, phone: string, password: string) => Promise<void>;
  refreshProfile: () => Promise<void>;
  logout: () => Promise<void>;
}

const CustomerAuthContext = createContext<CustomerAuthContextValue | null>(null);

export function CustomerAuthProvider({ children }: { children: React.ReactNode }) {
  const [isLoading, setIsLoading] = useState(true);
  const [customer, setCustomer] = useState<CustomerUser | null>(null);

  const clearAuth = useCallback(() => {
    setCustomer(null);
  }, []);

  const refreshProfile = useCallback(async () => {
    const token = await secureStorage.getCustomerToken();
    if (!token) {
      clearAuth();
      return;
    }
    try {
      const me = await shopperApi.getMe();
      if (me?.kind === 'customer' && me?.customer) {
        setCustomer(me.customer);
      } else {
        await secureStorage.setCustomerToken(null);
        clearAuth();
      }
    } catch {
      await secureStorage.setCustomerToken(null);
      clearAuth();
    }
  }, [clearAuth]);

  useEffect(() => {
    setOnCustomerUnauthorizedHandler(() => {
      clearAuth();
    });
    void (async () => {
      try {
        await refreshProfile();
      } finally {
        setIsLoading(false);
      }
    })();
    return () => setOnCustomerUnauthorizedHandler(null);
  }, [refreshProfile, clearAuth]);

  const login = useCallback(async (phone: string, password: string, name?: string) => {
    const res = await shopperApi.customerLogin({
      phone: phone.trim(),
      password: password.trim(),
      name: name?.trim() || undefined,
    });
    if (!res?.token || !res?.customer) {
      throw new Error('Sign-in failed. Please check your mobile number and password.');
    }
    await secureStorage.setCustomerToken(res.token);
    setCustomer(res.customer);
  }, []);

  const signup = useCallback(async (name: string, phone: string, password: string) => {
    const res = await shopperApi.customerSignup({
      name: name.trim(),
      phone: phone.trim(),
      password: password.trim(),
    });
    if (!res?.token || !res?.customer) {
      throw new Error('Account creation failed. Please check your details.');
    }
    await secureStorage.setCustomerToken(res.token);
    setCustomer(res.customer);
  }, []);

  const logout = useCallback(async () => {
    try {
      await shopperApi.customerLogout();
    } catch {
      // Clear local session regardless
    }
    await secureStorage.setCustomerToken(null);
    clearAuth();
  }, [clearAuth]);

  return (
    <CustomerAuthContext.Provider
      value={{
        isLoading,
        isAuthenticated: !!customer,
        customer,
        login,
        signup,
        refreshProfile,
        logout,
      }}
    >
      {children}
    </CustomerAuthContext.Provider>
  );
}

export function useCustomerAuth(): CustomerAuthContextValue {
  const ctx = useContext(CustomerAuthContext);
  if (!ctx) throw new Error('useCustomerAuth must be used inside CustomerAuthProvider');
  return ctx;
}
