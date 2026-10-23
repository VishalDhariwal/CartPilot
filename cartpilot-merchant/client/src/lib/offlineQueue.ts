import { useEffect, useState, useCallback } from "react";
import { platformApi } from "./api/platform";

const DB_NAME = "cartpilot_pos_db";
const DB_VERSION = 1;
const STORE_NAME = "pending_sales";

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: "client_txn_id" });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function saveOfflineSale(storeId: string, saleData: any): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readwrite");
    const store = tx.objectStore(STORE_NAME);
    const record = {
      ...saleData,
      store_id: storeId,
      queued_at: new Date().toISOString(),
    };
    store.put(record);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function getPendingSales(storeId: string): Promise<any[]> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readonly");
    const store = tx.objectStore(STORE_NAME);
    const request = store.getAll();
    request.onsuccess = () => {
      const all = request.result || [];
      resolve(all.filter((item: any) => item.store_id === storeId));
    };
    request.onerror = () => reject(request.error);
  });
}

export async function removePendingSale(clientTxnId: string): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readwrite");
    const store = tx.objectStore(STORE_NAME);
    store.delete(clientTxnId);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function syncPendingSales(
  storeId: string,
  onSaleSynced?: (sale: any) => void
): Promise<{ synced: number; failed: number }> {
  const pending = await getPendingSales(storeId);
  let synced = 0;
  let failed = 0;

  for (const sale of pending) {
    try {
      const res = await platformApi.createPosSale(storeId, sale);
      await removePendingSale(sale.client_txn_id);
      synced += 1;
      if (onSaleSynced) onSaleSynced(res);
    } catch (err: any) {
      // If error is 409 or conflict, sale was already recorded! Safe to remove
      if (err.status === 409 || err.code === "CONFLICT") {
        await removePendingSale(sale.client_txn_id);
        synced += 1;
      } else {
        failed += 1;
      }
    }
  }

  return { synced, failed };
}

export function useOfflineSync(storeId: string) {
  const [isOnline, setIsOnline] = useState<boolean>(
    typeof navigator !== "undefined" ? navigator.onLine : true
  );
  const [pendingCount, setPendingCount] = useState<number>(0);

  const refreshCount = useCallback(async () => {
    if (!storeId) return;
    try {
      const items = await getPendingSales(storeId);
      setPendingCount(items.length);
    } catch {
      // Ignore idb errors
    }
  }, [storeId]);

  const triggerSync = useCallback(async () => {
    if (!storeId || !navigator.onLine) return;
    try {
      await syncPendingSales(storeId);
      await refreshCount();
    } catch {
      // Ignore sync network errors
    }
  }, [storeId, refreshCount]);

  useEffect(() => {
    refreshCount();

    const handleOnline = () => {
      setIsOnline(true);
      triggerSync();
    };

    const handleOffline = () => {
      setIsOnline(false);
    };

    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);

    const interval = setInterval(() => {
      if (navigator.onLine) {
        triggerSync();
      } else {
        refreshCount();
      }
    }, 15000);

    return () => {
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
      clearInterval(interval);
    };
  }, [storeId, refreshCount, triggerSync]);

  return { isOnline, pendingCount, refreshCount, triggerSync };
}
