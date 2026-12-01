import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { useLocation } from "wouter";
import { toast } from "sonner";
import { platformApi } from "@/lib/api/platform";
import { rupees } from "@/lib/pricing";
import { formatOrderDisplayId } from "@/lib/order";

export interface LatestOrderSummary {
  id: string;
  status?: string;
  short_code: string;
  customer_name: string;
  customer_phone: string;
  fulfillment: "pickup" | "delivery";
  total_paise: number;
  payment_status: string;
  item_count: number;
  created_at: string;
}

export interface OrderInboxSummary {
  waiting_count: number;
  packing_count: number;
  ready_count: number;
  active_count?: number;
  total_active?: number;
  oldest_waiting_minutes: number;
  latest: LatestOrderSummary[];
  server_time: string;
}

interface OrderInboxContextType {
  summary: OrderInboxSummary | null;
  waitingCount: number;
  activeCount: number;
  oldestWaitingMinutes: number;
  latestOrder: LatestOrderSummary | null;
  soundEnabled: boolean;
  enableSound: () => Promise<boolean>;
  refresh: () => Promise<void>;
}

const OrderInboxContext = createContext<OrderInboxContextType>({
  summary: null,
  waitingCount: 0,
  activeCount: 0,
  oldestWaitingMinutes: 0,
  latestOrder: null,
  soundEnabled: false,
  enableSound: async () => false,
  refresh: async () => {},
});

function getSessionAlertedIds(): Set<string> {
  try {
    const raw = sessionStorage.getItem("cartpilot_alerted_orders");
    if (raw) return new Set(JSON.parse(raw));
  } catch {
    // sessionStorage might be restricted
  }
  return new Set();
}

function saveSessionAlertedIds(ids: Set<string>): void {
  try {
    sessionStorage.setItem("cartpilot_alerted_orders", JSON.stringify(Array.from(ids).slice(-200)));
  } catch {
    // ignore
  }
}

// Fallback synthesizer using Web Audio API in case mp3 can't play
function playSynthesizedChime() {
  try {
    const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const now = ctx.currentTime;

    // First tone (880 Hz)
    const osc1 = ctx.createOscillator();
    const gain1 = ctx.createGain();
    osc1.type = "sine";
    osc1.frequency.setValueAtTime(880, now);
    gain1.gain.setValueAtTime(0.25, now);
    gain1.gain.exponentialRampToValueAtTime(0.001, now + 0.35);
    osc1.connect(gain1);
    gain1.connect(ctx.destination);
    osc1.start(now);
    osc1.stop(now + 0.35);

    // Second tone (1320 Hz)
    const osc2 = ctx.createOscillator();
    const gain2 = ctx.createGain();
    osc2.type = "sine";
    osc2.frequency.setValueAtTime(1320, now + 0.12);
    gain2.gain.setValueAtTime(0.3, now + 0.12);
    gain2.gain.exponentialRampToValueAtTime(0.001, now + 0.55);
    osc2.connect(gain2);
    gain2.connect(ctx.destination);
    osc2.start(now + 0.12);
    osc2.stop(now + 0.55);
  } catch {
    // ignore audio context failures
  }
}

export function playOrderChime() {
  try {
    const audio = new Audio("/sounds/new-order.mp3");
    const playPromise = audio.play();
    if (playPromise !== undefined) {
      playPromise.catch(() => {
        playSynthesizedChime();
      });
    }
  } catch {
    playSynthesizedChime();
  }
}

export function OrderInboxProvider({
  storeId,
  children,
}: {
  storeId: string | null;
  children: React.ReactNode;
}) {
  const [, setLocation] = useLocation();
  const [summary, setSummary] = useState<OrderInboxSummary | null>(null);
  const [soundEnabled, setSoundEnabled] = useState<boolean>(() => {
    try {
      return localStorage.getItem("order_sound") === "on";
    } catch {
      return false;
    }
  });

  const alertedIdsRef = useRef<Set<string>>(getSessionAlertedIds());
  const initialLoadRef = useRef(true);
  const baseTitleRef = useRef<string>(typeof document !== "undefined" ? document.title : "CartPilot");

  const enableSound = useCallback(async () => {
    try {
      localStorage.setItem("order_sound", "on");
      setSoundEnabled(true);
      playOrderChime();
      return true;
    } catch {
      setSoundEnabled(true);
      playOrderChime();
      return true;
    }
  }, []);

  const fetchSummary = useCallback(async () => {
    if (!storeId) return;
    try {
      const data: OrderInboxSummary = await platformApi.getInboxSummary(storeId);
      setSummary(data);

      const waitingOrders = data.latest || [];
      const newOrdersToAlert: LatestOrderSummary[] = [];

      for (const ord of waitingOrders) {
        if (!alertedIdsRef.current.has(ord.id)) {
          alertedIdsRef.current.add(ord.id);
          newOrdersToAlert.push(ord);
        }
      }
      saveSessionAlertedIds(alertedIdsRef.current);

      // On first load, record existing orders without blasting a notification
      if (initialLoadRef.current) {
        initialLoadRef.current = false;
        return;
      }

      // New orders arrived after initial load: trigger chime + toast
      if (newOrdersToAlert.length > 0) {
        if (soundEnabled) {
          playOrderChime();
        }

        for (const ord of newOrdersToAlert) {
          const phoneClean = ord.customer_phone.replace(/\D/g, "");
          const uniformId = formatOrderDisplayId(ord);
          toast.success(`🛎 New order ${uniformId} · ${rupees(ord.total_paise)}`, {
            description: `${ord.customer_name || "Customer"} · ${ord.fulfillment === "pickup" ? "Store Pickup" : "Delivery"} (${ord.item_count} items)`,
            duration: 5000,
            position: "top-right",
            action: {
              label: "Open",
              onClick: () => setLocation("/store-admin/orders?tab=new"),
            },
            cancel: ord.customer_phone ? {
              label: "Call",
              onClick: () => {
                window.location.href = `tel:${phoneClean}`;
              },
            } : undefined,
          });
        }
      }
    } catch {
      // transient failure, will retry next poll
    }
  }, [storeId, soundEnabled, setLocation]);

  // Tab title updates: (N) New orders · CartPilot
  useEffect(() => {
    if (typeof document === "undefined") return;
    const waiting = summary?.waiting_count ?? 0;
    if (waiting > 0) {
      document.title = `(${waiting}) New orders · CartPilot`;
    } else {
      document.title = baseTitleRef.current;
    }
    return () => {
      document.title = baseTitleRef.current;
    };
  }, [summary?.waiting_count]);

  // Polling: 10s when tab visible, 60s when tab hidden
  useEffect(() => {
    if (!storeId) return;
    fetchSummary();

    let timer: NodeJS.Timeout;

    const setupTimer = () => {
      clearInterval(timer);
      const intervalMs = document.hidden ? 60000 : 10000;
      timer = setInterval(fetchSummary, intervalMs);
    };

    setupTimer();

    const handleVisibilityChange = () => {
      setupTimer();
      if (!document.hidden) {
        fetchSummary();
      }
    };

    const handleOrdersUpdated = () => {
      fetchSummary();
    };

    document.addEventListener("visibilitychange", handleVisibilityChange);
    window.addEventListener("cartpilot-orders-updated", handleOrdersUpdated);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      window.removeEventListener("cartpilot-orders-updated", handleOrdersUpdated);
    };
  }, [storeId, fetchSummary]);

  const waitingCount = summary?.waiting_count ?? (summary as any)?.waiting ?? 0;
  const activeCount =
    summary?.active_count ??
    (summary as any)?.total_active ??
    ((summary?.waiting_count ?? 0) + (summary?.packing_count ?? 0) + (summary?.ready_count ?? 0));
  const oldestWaitingMinutes = summary?.oldest_waiting_minutes ?? Math.floor(((summary as any)?.oldest_waiting_seconds ?? 0) / 60);
  const latestOrder = summary?.latest && summary.latest.length > 0 ? summary.latest[0] : null;

  return (
    <OrderInboxContext.Provider
      value={{
        summary,
        waitingCount,
        activeCount,
        oldestWaitingMinutes,
        latestOrder,
        soundEnabled,
        enableSound,
        refresh: fetchSummary,
      }}
    >
      {children}
    </OrderInboxContext.Provider>
  );
}

export function useOrderInbox() {
  return useContext(OrderInboxContext);
}
