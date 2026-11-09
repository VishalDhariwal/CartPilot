import { useCallback, useMemo, useSyncExternalStore } from "react";
import {
  StoredStore,
  STORE_KEY,
  readShopStorageRaw,
  setStoredSelectedStore,
  subscribeShopStorage,
} from "../lib/storage";

/**
 * The customer's "shop from" store filter, shared by every component on the page.
 * null = all stores near the customer.
 */
export function useStoreSelection() {
  const raw = useSyncExternalStore(
    subscribeShopStorage,
    () => readShopStorageRaw(STORE_KEY),
    () => null
  );

  const selectedStore = useMemo<StoredStore | null>(() => {
    if (!raw) return null;
    try {
      return JSON.parse(raw);
    } catch {
      return null;
    }
  }, [raw]);

  const selectStore = useCallback((store: StoredStore | null) => {
    setStoredSelectedStore(store);
  }, []);

  const clearStore = useCallback(() => {
    setStoredSelectedStore(null);
  }, []);

  return { selectedStore, selectStore, clearStore };
}
