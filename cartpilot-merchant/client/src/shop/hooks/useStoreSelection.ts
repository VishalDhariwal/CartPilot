import { useState, useCallback } from "react";
import {
  StoredStore,
  getStoredSelectedStore,
  setStoredSelectedStore,
} from "../lib/storage";

export function useStoreSelection() {
  const [selectedStore, setSelectedStoreState] = useState<StoredStore | null>(
    getStoredSelectedStore
  );

  const selectStore = useCallback((store: StoredStore | null) => {
    setSelectedStoreState(store);
    setStoredSelectedStore(store);
  }, []);

  const clearStore = useCallback(() => {
    setSelectedStoreState(null);
    setStoredSelectedStore(null);
  }, []);

  return {
    selectedStore,
    selectStore,
    clearStore,
  };
}
