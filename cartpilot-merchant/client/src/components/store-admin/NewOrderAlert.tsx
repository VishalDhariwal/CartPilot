import React, { useState } from "react";
import { Link } from "wouter";
import { Bell, BellRing, Phone, ArrowRight, X } from "lucide-react";
import { useOrderInbox } from "@/hooks/useOrderInbox";

interface NewOrderAlertProps {
  compact?: boolean;
}

function formatWaitTime(minutes: number): string {
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const remM = minutes % 60;
  if (hours < 24) {
    return remM ? `${hours}h ${remM}m` : `${hours}h`;
  }
  const days = Math.floor(hours / 24);
  const remH = hours % 24;
  return remH ? `${days}d ${remH}h` : `${days}d`;
}

export function NewOrderAlert({ compact = false }: NewOrderAlertProps) {
  const { waitingCount, oldestWaitingMinutes, latestOrder, soundEnabled, enableSound } = useOrderInbox();
  const [dismissed, setDismissed] = useState<boolean>(() => {
    try {
      return localStorage.getItem("cartpilot_sound_banner_dismissed") === "1";
    } catch {
      return false;
    }
  });

  const handleDismiss = () => {
    setDismissed(true);
    try {
      localStorage.setItem("cartpilot_sound_banner_dismissed", "1");
    } catch {
      /* ignore */
    }
  };

  if (waitingCount <= 0 && (soundEnabled || dismissed)) {
    return null;
  }

  // If no waiting orders, but sound is not unlocked, show a dismissible notice
  if (waitingCount <= 0 && !soundEnabled && !dismissed) {
    return (
      <div className="bg-slate-100 border-b border-slate-200 px-4 py-1.5 flex items-center justify-between text-xs text-slate-600 shrink-0">
        <span className="flex items-center gap-1.5">
          <Bell className="w-3.5 h-3.5 text-slate-500" />
          Sound alerts are off for online orders
        </span>
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => enableSound()}
            className="font-medium text-teal-700 hover:text-teal-800 hover:underline flex items-center gap-1 cursor-pointer"
          >
            <BellRing className="w-3.5 h-3.5" />
            Turn on order sound
          </button>
          <button
            type="button"
            onClick={handleDismiss}
            title="Dismiss notice"
            className="text-slate-400 hover:text-slate-700 p-0.5 rounded hover:bg-slate-200 cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    );
  }

  const isUrgent = oldestWaitingMinutes >= 10;
  const phoneClean = latestOrder?.customer_phone ? latestOrder.customer_phone.replace(/\D/g, "") : null;

  if (compact) {
    return (
      <div
        className={`w-full px-3 py-1.5 border-b flex items-center justify-between text-xs transition-colors shrink-0 ${
          isUrgent
            ? "bg-rose-600 text-white border-rose-700 animate-pulse font-medium"
            : "bg-amber-400 text-slate-950 border-amber-500 font-medium"
        }`}
      >
        <div className="flex items-center gap-2 truncate">
          <span className="text-sm">🛎</span>
          <span className="truncate">
            <strong>{waitingCount} new order{waitingCount > 1 ? "s" : ""} waiting</strong>
            {" · "}
            {isUrgent ? `Customer waiting ${formatWaitTime(oldestWaitingMinutes)}!` : `oldest ${formatWaitTime(oldestWaitingMinutes)}`}
          </span>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          {phoneClean && (
            <a
              href={`tel:${phoneClean}`}
              className={`px-2 py-0.5 rounded text-[11px] font-bold flex items-center gap-1 ${
                isUrgent ? "bg-white text-rose-700" : "bg-slate-900 text-white"
              }`}
            >
              <Phone className="w-3 h-3" />
              Call {latestOrder?.customer_name || "Customer"}
            </a>
          )}
          <Link
            href="/store-admin/orders?tab=new"
            className={`px-2 py-0.5 rounded text-[11px] font-bold flex items-center gap-1 ${
              isUrgent ? "bg-rose-950 text-white" : "bg-slate-900 text-white"
            }`}
          >
            Orders <ArrowRight className="w-3 h-3" />
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div
      className={`sticky top-0 z-40 w-full px-4 py-2.5 border-b shadow-sm flex flex-wrap items-center justify-between gap-3 transition-colors ${
        isUrgent
          ? "bg-rose-600 text-white border-rose-700"
          : "bg-amber-400 text-slate-950 border-amber-500"
      }`}
    >
      <div className="flex items-center gap-2.5 min-w-0">
        <span className="text-xl shrink-0">🛎</span>
        <div className="min-w-0">
          <div className="text-sm font-extrabold flex items-center gap-2">
            <span>
              {waitingCount} new order{waitingCount > 1 ? "s" : ""} waiting
            </span>
            {isUrgent && (
              <span className="bg-rose-800 text-white text-[11px] font-bold px-2 py-0.5 rounded-full uppercase tracking-wider">
                Needs attention
              </span>
            )}
          </div>
          <div className={`text-xs ${isUrgent ? "text-rose-100" : "text-slate-800"}`}>
            {isUrgent
              ? `Customer waiting ${formatWaitTime(oldestWaitingMinutes)} · accept order and start packing now`
              : `Oldest order received ${formatWaitTime(oldestWaitingMinutes)} ago`}
          </div>
        </div>
      </div>

      <div className="flex items-center gap-2 shrink-0">
        {!soundEnabled && (
          <button
            type="button"
            onClick={() => enableSound()}
            className={`px-2.5 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 ${
              isUrgent ? "bg-rose-700 text-white hover:bg-rose-800" : "bg-amber-500 text-slate-950 hover:bg-amber-600"
            }`}
          >
            <BellRing className="w-3.5 h-3.5" />
            Turn on sound
          </button>
        )}
        {phoneClean && (
          <a
            href={`tel:${phoneClean}`}
            className={`h-9 px-3 rounded-lg text-xs font-bold inline-flex items-center gap-1.5 shadow-sm transition-colors ${
              isUrgent
                ? "bg-white text-rose-700 hover:bg-rose-50"
                : "bg-white text-slate-900 hover:bg-slate-50 border border-amber-600/30"
            }`}
          >
            <Phone className="w-3.5 h-3.5" />
            Call {latestOrder?.customer_name || "Customer"}
          </a>
        )}
        <Link
          href="/store-admin/orders?tab=new"
          className={`h-9 px-4 rounded-lg text-xs font-bold inline-flex items-center gap-1.5 shadow-sm transition-colors ${
            isUrgent
              ? "bg-slate-950 text-white hover:bg-slate-900"
              : "bg-slate-950 text-white hover:bg-slate-900"
          }`}
        >
          View orders
          <ArrowRight className="w-3.5 h-3.5" />
        </Link>
      </div>
    </div>
  );
}
