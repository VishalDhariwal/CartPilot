import React, { useCallback, useMemo } from "react";
import { platformApi } from "@/lib/api/platform";
import { setActiveStoreId } from "@/lib/activeStore";
import {
  CustomerSession,
  StaffSession,
  StaffStore,
  StoreRole,
  getStaffSession,
  parseSession,
  setCustomerSession,
  setStaffSession,
  useCustomerSessionRaw,
  useStaffSessionRaw,
} from "@/lib/session";

/**
 * Real sign-in for both sides of CartPilot, backed by the API (no client-side role switching):
 *  - useAuth()      → the SHOPPER on the web store (phone + one-time code)
 *  - useStaffAuth() → the STORE OWNER / MANAGER / STAFF in store management (email + password)
 * They are independent: logging into one never logs you into, or out of, the other.
 */

// Kept so existing imports (<AuthProvider>) keep working; sessions live in lib/session.ts.
export function AuthProvider({ children }: { children: React.ReactNode }) {
  return <>{children}</>;
}

// ---------------------------------------------------------------------------
// Shopper
// ---------------------------------------------------------------------------

export interface ShopperProfile {
  kind: "customer";
  id: string;
  name: string;
  phone: string;
  email: string;
  address?: string;
  pincode?: string;
  // legacy fields read by old, unrouted pages; always empty now
  role?: "buyer";
  storeName?: string;
  spendCapPaise?: number;
}

export function useAuth() {
  const raw = useCustomerSessionRaw();
  const session = useMemo(() => parseSession<CustomerSession>(raw), [raw]);

  const user = useMemo<ShopperProfile | null>(() => {
    if (!session) return null;
    const c = session.customer;
    return {
      kind: "customer",
      id: c.id,
      name: c.name || "",
      phone: c.phone,
      email: c.email || "",
      address: c.default_address?.address,
      pincode: c.default_address?.pincode,
    };
  }, [session]);

  const loginCustomer = useCallback(async (phone: string, password?: string, name?: string) => {
    const res: any = await platformApi.customerLogin({ phone, password: password || "123456", name });
    if (!res?.customer) throw new Error("Sign-in failed. Please check your credentials.");
    setCustomerSession({ customer: res.customer });
    return res.customer;
  }, []);

  const signupCustomer = useCallback(async (name: string, phone: string, password: string) => {
    const res: any = await platformApi.customerSignup({ name, phone, password });
    if (!res?.customer) throw new Error("Sign-up failed. Please check your details.");
    setCustomerSession({ customer: res.customer });
    return res.customer;
  }, []);

  const requestOtp = useCallback(async (phone: string) => {
    const res: any = await platformApi.requestOtp(phone);
    if (res?.customer) {
      setCustomerSession({ customer: res.customer });
    }
    return res;
  }, []);

  const verifyOtp = useCallback(async (phone: string, code: string) => {
    const res: any = await platformApi.verifyOtp(phone, code);
    if (!res?.customer) throw new Error("Sign-in failed. Request a new code and try again.");
    setCustomerSession({ customer: res.customer });
    return res.customer;
  }, []);

  const logout = useCallback(async () => {
    try {
      await platformApi.customerLogout();
    } catch {}
    setCustomerSession(null);
  }, []);

  return {
    user,
    customer: session?.customer ?? null,
    isAuthenticated: !!session,
    loginCustomer,
    signupCustomer,
    requestOtp,
    verifyOtp,
    logout,
  };
}

// ---------------------------------------------------------------------------
// Store owner / manager / staff
// ---------------------------------------------------------------------------

const ROLE_RANK: Record<StoreRole, number> = { staff: 1, manager: 2, owner: 3 };

export function hasRole(role: StoreRole | undefined, minimum: StoreRole): boolean {
  return !!role && ROLE_RANK[role] >= ROLE_RANK[minimum];
}

async function loadStaffSession(): Promise<StaffSession> {
  let me: any;
  try {
    me = await platformApi.getMe();
  } catch (e) {
    setStaffSession(null);
    throw e;
  }
  if (me?.kind !== "staff") {
    setStaffSession(null);
    throw new Error("This account can't manage stores.");
  }
  const session: StaffSession = {
    user: me.user,
    stores: (me.stores || []) as StaffStore[],
  };
  setStaffSession(session);
  return session;
}

export function useStaffAuth() {
  const raw = useStaffSessionRaw();
  const session = useMemo(() => parseSession<StaffSession>(raw), [raw]);

  const login = useCallback(async (email: string, password: string) => {
    await platformApi.login({ email, password });
    return loadStaffSession();
  }, []);

  const signup = useCallback(
    async (data: { name: string; email: string; password: string; phone?: string; business_name: string; gstin?: string }) => {
      await platformApi.signup(data);
      return loadStaffSession();
    },
    []
  );

  /** Re-reads the person's stores and roles (after creating a store, or when access may have changed). */
  const refresh = useCallback(async () => {
    return loadStaffSession();
  }, []);

  const logout = useCallback(async () => {
    try {
      await platformApi.logout();
    } catch {}
    setStaffSession(null);
    setActiveStoreId("");
  }, []);

  return {
    staff: session?.user ?? null,
    stores: session?.stores ?? [],
    isAuthenticated: !!session?.user?.id,
    login,
    signup,
    refresh,
    logout,
  };
}
