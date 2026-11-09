import { useEffect, useState, useCallback, useRef } from "react";
import { platformApi } from "./api/platform";

/**
 * Counter bills made while the internet is down.
 * Rules (a real shop already took the customer's money for every bill in here):
 *  - Only a NETWORK failure puts a bill in this queue. An error from the server is shown to the
 *    cashier instead (see PosScreen), never hidden as "saved offline".
 *  - Syncing never deletes a bill unless the server confirmed it's recorded.
 *  - If the server rejects a queued bill, it's kept as "needs attention" (not retried forever,
 *    not dropped) so a manager can fix and retry it, or consciously discard it.
 */

const DB_NAME = "cartpilot_pos_db";
const DB_VERSION = 1;
const STORE_NAME = "pending_sales";

export interface QueuedSale {
  client_txn_id: string;
  store_id: string;
  queued_at: string;
  sold_at?: string;
  failed?: boolean;
  last_error?: { status?: number; code?: string; message?: string; at: string };
  [key: string]: any;
}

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

async function put(record: QueuedSale): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readwrite");
    tx.objectStore(STORE_NAME).put(record);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function saveOfflineSale(storeId: string, saleData: any): Promise<void> {
  const seqKey = `cartpilot_pos_seq_${storeId}`;
  let nextSeq = 1;
  try {
    nextSeq = (parseInt(localStorage.getItem(seqKey) || "0", 10) || 0) + 1;
    localStorage.setItem(seqKey, String(nextSeq));
  } catch {
    /* ignore storage errors */
  }

  const recordedAt = saleData.sold_at || new Date().toISOString();

  await put({
    ...saleData,
    store_id: storeId,
    offline_seq_num: nextSeq,
    client_recorded_at: recordedAt,
    sold_at: recordedAt,
    offline: true,
    queued_at: new Date().toISOString(),
    failed: false,
  });
}

async function getAll(storeId: string): Promise<QueuedSale[]> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readonly");
    const request = tx.objectStore(STORE_NAME).getAll();
    request.onsuccess = () => resolve((request.result || []).filter((r: QueuedSale) => r.store_id === storeId));
    request.onerror = () => reject(request.error);
  });
}

/** Bills waiting for the internet. */
export async function getPendingSales(storeId: string): Promise<QueuedSale[]> {
  return (await getAll(storeId)).filter((r) => !r.failed);
}

/** Bills the server refused; they need a person to look at them. */
export async function getFailedSales(storeId: string): Promise<QueuedSale[]> {
  return (await getAll(storeId)).filter((r) => r.failed);
}

export async function removePendingSale(clientTxnId: string): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readwrite");
    tx.objectStore(STORE_NAME).delete(clientTxnId);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function sendOne(storeId: string, sale: QueuedSale): Promise<"synced" | "failed" | "offline"> {
  const { store_id, queued_at, failed, last_error, ...payload } = sale;
  try {
    await platformApi.createPosSale(storeId, payload);
    await removePendingSale(sale.client_txn_id); // 200 = recorded (or already recorded: idempotent)
    return "synced";
  } catch (err: any) {
    if (!err?.status) return "offline"; // still no connection: keep waiting
    await put({
      ...sale,
      failed: true,
      last_error: { status: err.status, code: err.code, message: err.message, at: new Date().toISOString() },
    });
    return "failed";
  }
}

export async function syncPendingSales(storeId: string): Promise<{ synced: number; failed: number }> {
  let synced = 0;
  let failed = 0;
  const pending = await getPendingSales(storeId);
  if (!pending.length) return { synced: 0, failed: 0 };

  // If 2 or more bills, attempt high-efficiency batch sync first
  if (pending.length >= 2) {
    try {
      const batchPayload = pending.map(({ store_id, queued_at, failed, last_error, ...p }) => ({
        ...p,
        offline: true,
      }));
      const res = await platformApi.syncOfflineSales(storeId, batchPayload);
      if (res?.results && Array.isArray(res.results)) {
        for (const item of res.results) {
          if (item.status === "synced") {
            await removePendingSale(item.client_txn_id);
            synced++;
          } else {
            const orig = pending.find((p) => p.client_txn_id === item.client_txn_id);
            if (orig) {
              await put({
                ...orig,
                failed: true,
                last_error: { message: item.error || "Batch sync error", at: new Date().toISOString() },
              });
            }
            failed++;
          }
        }
        return { synced, failed };
      }
    } catch (batchErr: any) {
      if (!batchErr?.status) return { synced: 0, failed: 0 }; // offline: keep waiting
      // Otherwise fall through to individual loop
    }
  }

  for (const sale of pending) {
    const r = await sendOne(storeId, sale);
    if (r === "offline") break;
    if (r === "synced") synced++;
    else failed++;
  }
  return { synced, failed };
}

/** Manager: try a refused bill again (after fixing e.g. the product setup). */
export async function retryFailedSale(storeId: string, sale: QueuedSale) {
  return sendOne(storeId, { ...sale, failed: false });
}

export function useOfflineSync(storeId: string) {
  const [isOnline, setIsOnline] = useState<boolean>(typeof navigator !== "undefined" ? navigator.onLine : true);
  const [apiDegraded, setApiDegraded] = useState(false);
  const healthFailuresRef = useRef(0);
  const [pendingCount, setPendingCount] = useState(0);
  const [failedCount, setFailedCount] = useState(0);

  const refreshCount = useCallback(async () => {
    if (!storeId) return;
    try {
      const all = await getAll(storeId);
      setPendingCount(all.filter((r) => !r.failed).length);
      setFailedCount(all.filter((r) => r.failed).length);
    } catch {
      /* IndexedDB unavailable (private mode): nothing queued */
    }
  }, [storeId]);

  const triggerSync = useCallback(async () => {
    if (!storeId || !navigator.onLine) return;
    try {
      await syncPendingSales(storeId);
    } finally {
      await refreshCount();
    }
  }, [storeId, refreshCount]);

  useEffect(() => {
    refreshCount();
    const handleOnline = () => {
      setIsOnline(true);
      triggerSync();
    };
    const handleOffline = () => setIsOnline(false);
    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);
    const interval = setInterval(() => (navigator.onLine ? triggerSync() : refreshCount()), 15000);

    // Periodic /healthz ping: if 2 failures occur, flag apiDegraded
    const checkHealth = async () => {
      try {
        const res = await fetch("/healthz");
        if (res.ok) {
          healthFailuresRef.current = 0;
          setApiDegraded(false);
        } else {
          healthFailuresRef.current++;
          if (healthFailuresRef.current >= 2) {
            setApiDegraded(true);
          }
        }
      } catch {
        healthFailuresRef.current++;
        if (healthFailuresRef.current >= 2) {
          setApiDegraded(true);
        }
      }
    };
    checkHealth();
    const hInterval = setInterval(checkHealth, 30000);

    return () => {
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
      clearInterval(interval);
      clearInterval(hInterval);
    };
  }, [storeId, refreshCount, triggerSync]);

  return { isOnline, apiDegraded, pendingCount, failedCount, refreshCount, triggerSync };
}
