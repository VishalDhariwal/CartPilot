import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import {
  merchantApi,
  setOnUnauthorizedHandler,
  StaffStore,
  StaffUser,
  StoreRole,
} from '@/lib/api';
import { secureStorage } from '@/lib/storage';

const ROLE_RANK: Record<StoreRole, number> = { staff: 1, manager: 2, owner: 3 };

export function hasRole(role: StoreRole | undefined, minimum: StoreRole): boolean {
  return !!role && ROLE_RANK[role] >= ROLE_RANK[minimum];
}

interface StaffAuthContextValue {
  isLoading: boolean;
  isAuthenticated: boolean;
  staff: StaffUser | null;
  stores: StaffStore[];
  activeStoreId: string | null;
  activeStore: StaffStore | null;
  setActiveStoreId: (storeId: string) => Promise<void>;
  login: (email: string, password: string) => Promise<void>;
  signup: (data: {
    name: string;
    email: string;
    password: string;
    phone?: string;
    business_name: string;
    gstin?: string;
  }) => Promise<void>;
  refreshProfile: () => Promise<void>;
  logout: () => Promise<void>;
}

const StaffAuthContext = createContext<StaffAuthContextValue | null>(null);

export function StaffAuthProvider({ children }: { children: React.ReactNode }) {
  const [isLoading, setIsLoading] = useState(true);
  const [staff, setStaff] = useState<StaffUser | null>(null);
  const [stores, setStores] = useState<StaffStore[]>([]);
  const [activeStoreId, setActiveStoreIdState] = useState<string | null>(null);

  const clearSession = useCallback(async () => {
    await secureStorage.setToken(null);
    await secureStorage.setActiveStoreId(null);
    setStaff(null);
    setStores([]);
    setActiveStoreIdState(null);
  }, []);

  const hydrateFromToken = useCallback(async () => {
    const token = await secureStorage.getToken();
    if (!token) {
      setStaff(null);
      setStores([]);
      setActiveStoreIdState(null);
      return;
    }

    const me = await merchantApi.getMe();
    if (me?.kind !== 'staff') {
      await clearSession();
      throw new Error("This account can't manage stores.");
    }

    const storeList = me.stores || [];
    setStaff(me.user);
    setStores(storeList);

    const savedStoreId = await secureStorage.getActiveStoreId();
    const validSaved = storeList.find((s) => s.id === savedStoreId);
    const nextStoreId = validSaved?.id || storeList[0]?.id || null;
    setActiveStoreIdState(nextStoreId);
    if (nextStoreId) {
      await secureStorage.setActiveStoreId(nextStoreId);
    }
  }, [clearSession]);

  useEffect(() => {
    setOnUnauthorizedHandler(() => {
      void clearSession();
    });
    return () => setOnUnauthorizedHandler(null);
  }, [clearSession]);

  useEffect(() => {
    let mounted = true;
    (async () => {
      try {
        await hydrateFromToken();
      } catch {
        if (mounted) await clearSession();
      } finally {
        if (mounted) setIsLoading(false);
      }
    })();
    return () => {
      mounted = false;
    };
  }, [hydrateFromToken, clearSession]);

  const login = useCallback(
    async (email: string, password: string) => {
      const res = await merchantApi.login({ email: email.trim(), password });
      if (!res?.token) {
        throw new Error('Server did not return an authentication token.');
      }
      await secureStorage.setToken(res.token);
      try {
        await hydrateFromToken();
      } catch (err) {
        await clearSession();
        throw err;
      }
    },
    [hydrateFromToken, clearSession]
  );

  const signup = useCallback(
    async (data: {
      name: string;
      email: string;
      password: string;
      phone?: string;
      business_name: string;
      gstin?: string;
    }) => {
      const res = await merchantApi.signup(data);
      if (!res?.token) {
        throw new Error('Server did not return an authentication token.');
      }
      await secureStorage.setToken(res.token);
      try {
        await hydrateFromToken();
      } catch (err) {
        await clearSession();
        throw err;
      }
    },
    [hydrateFromToken, clearSession]
  );

  const refreshProfile = useCallback(async () => {
    await hydrateFromToken();
  }, [hydrateFromToken]);

  const setActiveStoreId = useCallback(async (storeId: string) => {
    setActiveStoreIdState(storeId);
    await secureStorage.setActiveStoreId(storeId);
  }, []);

  const logout = useCallback(async () => {
    try {
      await merchantApi.logout();
    } catch {
      // Ignore network errors during logout; local token must still be removed.
    }
    await clearSession();
  }, [clearSession]);

  const activeStore = stores.find((s) => s.id === activeStoreId) || stores[0] || null;

  return (
    <StaffAuthContext.Provider
      value={{
        isLoading,
        isAuthenticated: !!staff,
        staff,
        stores,
        activeStoreId: activeStore?.id ?? null,
        activeStore,
        setActiveStoreId,
        login,
        signup,
        refreshProfile,
        logout,
      }}
    >
      {children}
    </StaffAuthContext.Provider>
  );
}

export function useStaffAuth(): StaffAuthContextValue {
  const ctx = useContext(StaffAuthContext);
  if (!ctx) {
    throw new Error('useStaffAuth must be used inside <StaffAuthProvider>');
  }
  return ctx;
}
