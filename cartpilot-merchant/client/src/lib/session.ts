import { useSyncExternalStore } from "react";

/**
 * Two completely separate sign-ins live in one browser:
 *  - staff session    → store owners / managers / staff using the store management app (/store-admin)
 *  - customer session → shoppers using the web store (/, /search, /cart, /orders ...)
 * Each has its own token. A request only ever carries the token for its own side (see apiRequest).
 */

export type StoreRole = "owner" | "manager" | "staff";

export interface StaffStore {
  id: string;
  name: string;
  slug: string;
  status: string;
  tenant_id: string;
  tenant_name?: string;
  role: StoreRole;
}

export interface StaffSession {
  token?: string;
  user: { id: string; name: string; email?: string | null; phone?: string | null; is_platform_admin?: boolean };
  stores: StaffStore[];
}

export interface CustomerSession {
  token?: string;
  customer: {
    id: string;
    phone: string;
    name?: string | null;
    email?: string | null;
    default_address?: { address?: string; pincode?: string; lat?: number; lng?: number } | null;
  };
}

export const STAFF_SESSION_KEY = "cartpilot_staff_session";
export const CUSTOMER_SESSION_KEY = "cartpilot_customer_session";
const LEGACY_KEYS = ["cartpilot_token", "cartpilot_auth_user"]; // old shared token + fake demo profile

const listeners = new Set<() => void>();

function notify() {
  listeners.forEach((l) => l());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  const onStorage = (e: StorageEvent) => {
    if (!e.key || e.key === STAFF_SESSION_KEY || e.key === CUSTOMER_SESSION_KEY) listener();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

function readRaw(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function parse<T>(raw: string | null): T | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

function write(key: string, value: unknown | null) {
  try {
    if (value === null) {
      localStorage.removeItem(key);
    } else {
      // Security: Strip raw JWT tokens from localStorage; HttpOnly cookies manage auth credentials.
      if (typeof value === "object" && value !== null && "token" in value) {
        const { token, ...safeValue } = value as Record<string, unknown>;
        localStorage.setItem(key, JSON.stringify(safeValue));
      } else {
        localStorage.setItem(key, JSON.stringify(value));
      }
    }
  } catch {}
  notify();
}

// One-time cleanup of the old shared token / fake profile, so nobody stays "logged in" through them.
try {
  LEGACY_KEYS.forEach((k) => localStorage.removeItem(k));
} catch {}

export const getStaffSession = () => parse<StaffSession>(readRaw(STAFF_SESSION_KEY));
export const getCustomerSession = () => parse<CustomerSession>(readRaw(CUSTOMER_SESSION_KEY));
export const setStaffSession = (s: StaffSession | null) => write(STAFF_SESSION_KEY, s);
export const setCustomerSession = (s: CustomerSession | null) => write(CUSTOMER_SESSION_KEY, s);

export function useStaffSessionRaw(): string | null {
  return useSyncExternalStore(subscribe, () => readRaw(STAFF_SESSION_KEY), () => null);
}

export function useCustomerSessionRaw(): string | null {
  return useSyncExternalStore(subscribe, () => readRaw(CUSTOMER_SESSION_KEY), () => null);
}

export { parse as parseSession };
