import { useSyncExternalStore } from "react";

/** The store a staff member is currently managing (shared by the sidebar and every admin page). */
export const ACTIVE_STORE_KEY = "cartpilot_active_store";

const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  const onStorage = (e: StorageEvent) => {
    if (!e.key || e.key === ACTIVE_STORE_KEY) listener();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

export function getActiveStoreId(): string {
  try {
    return localStorage.getItem(ACTIVE_STORE_KEY) || "";
  } catch {
    return "";
  }
}

export function setActiveStoreId(storeId: string): void {
  try {
    localStorage.setItem(ACTIVE_STORE_KEY, storeId);
  } catch {}
  listeners.forEach((l) => l());
}

export function useActiveStoreId(): string {
  return useSyncExternalStore(subscribe, getActiveStoreId, () => "");
}
