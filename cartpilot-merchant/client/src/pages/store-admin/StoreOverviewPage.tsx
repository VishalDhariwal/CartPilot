import React, { useEffect, useState } from "react";
import { Link } from "wouter";
import {
  ScanBarcode,
  Truck,
  ListChecks,
  Upload,
  ClipboardList,
  Bot,
  AlertTriangle,
  PackageX,
  Receipt,
  Rocket,
  CheckCircle2,
  ChevronRight,
  ExternalLink,
} from "lucide-react";
import StoreAdminLayout from "./StoreAdminLayout";
import { platformApi } from "@/lib/api/platform";
import { useActiveStoreId } from "@/lib/activeStore";

type Attention = {
  key: string;
  count: number;
  text: string;
  action: string;
  href: string;
  icon: React.ComponentType<{ className?: string }>;
  tone: "urgent" | "normal";
};

const rupees = (paise: number) =>
  `₹${(paise / 100).toLocaleString("en-IN", { maximumFractionDigits: 0 })}`;

/**
 * Store home: everything a manager should act on today, computed from live data
 * (orders board, ops health, purchase orders, store status). No invented figures.
 */
export default function StoreOverviewPage() {
  const storeId = useActiveStoreId();
  const [store, setStore] = useState<any>(null);
  const [orders, setOrders] = useState<any[]>([]);
  const [health, setHealth] = useState<any>(null);
  const [openPOs, setOpenPOs] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!storeId) {
      setLoading(false);
      return;
    }
    setLoading(true);
    Promise.allSettled([
      platformApi.getStore(storeId),
      platformApi.getStoreOrders(storeId),
      platformApi.getOpsHealth(storeId),
      platformApi.getPurchaseOrders(storeId),
    ])
      .then(([s, o, h, p]) => {
        if (s.status === "fulfilled") setStore(s.value?.store || null);
        if (o.status === "fulfilled") setOrders(o.value?.orders || []);
        if (h.status === "fulfilled") setHealth(h.value || null);
        if (p.status === "fulfilled")
          setOpenPOs((p.value?.purchase_orders || []).filter((po: any) => ["issued", "partially_received"].includes(po.status)));
      })
      .finally(() => setLoading(false));
  }, [storeId]);

  const countStatus = (...statuses: string[]) => orders.filter((o) => statuses.includes(o.status)).length;
  const newOrders = countStatus("CONFIRMED", "RESERVED");
  const inProgress = countStatus("PICKING", "READY_FOR_PICKUP", "OUT_FOR_DELIVERY");

  const attention: Attention[] = [];
  if (store && store.status !== "live")
    attention.push({
      key: "live",
      count: 1,
      text: store.status === "paused" ? "Your store is paused. Customers can't order online." : "Your store isn't live yet. Customers can't see it.",
      action: store.status === "paused" ? "Open settings" : "Finish setup",
      href: store.status === "paused" ? "/store-admin/settings" : "/store-admin/onboarding",
      icon: Rocket,
      tone: "urgent",
    });
  if (newOrders > 0)
    attention.push({
      key: "orders",
      count: newOrders,
      text: `${newOrders} new online order${newOrders > 1 ? "s" : ""} to start packing`,
      action: "Open orders",
      href: "/store-admin/orders",
      icon: ClipboardList,
      tone: "urgent",
    });
  if (health?.negative_stock_skus > 0)
    attention.push({
      key: "negative",
      count: health.negative_stock_skus,
      text: `${health.negative_stock_skus} product${health.negative_stock_skus > 1 ? "s" : ""} sold more than the recorded stock. Count them.`,
      action: "Start a count",
      href: "/store-admin/counts",
      icon: AlertTriangle,
      tone: "urgent",
    });
  if (health?.pending_actions_count > 0)
    attention.push({
      key: "ops",
      count: health.pending_actions_count,
      text: `${health.pending_actions_count} reorder, markdown or expiry suggestion${health.pending_actions_count > 1 ? "s" : ""} waiting for your approval`,
      action: "Review",
      href: "/store-admin/ops",
      icon: Bot,
      tone: "normal",
    });
  if (openPOs.length > 0)
    attention.push({
      key: "po",
      count: openPOs.length,
      text: `${openPOs.length} purchase order${openPOs.length > 1 ? "s" : ""} to receive when the supplier delivers`,
      action: "Receive stock",
      href: "/store-admin/procurement",
      icon: Truck,
      tone: "normal",
    });
  if (health?.skus_missing_cost > 0)
    attention.push({
      key: "cost",
      count: health.skus_missing_cost,
      text: `${health.skus_missing_cost} product${health.skus_missing_cost > 1 ? "s have" : " has"} no cost price, so margins and stock value can't be calculated`,
      action: "Add costs",
      href: "/store-admin/products",
      icon: Receipt,
      tone: "normal",
    });

  const listed = Number(health?.total_listed_skus || 0);
  const inStock = Number(health?.in_stock_skus || 0);

  return (
    <StoreAdminLayout>
      <div className="space-y-8">
        <header className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
          <div>
            <h1 className="font-display text-2xl sm:text-3xl font-extrabold tracking-tight text-slate-900">
              {store?.name || "Your store"}
            </h1>
            <p className="text-sm text-slate-500 mt-1 flex items-center gap-2">
              <span
                className={`w-2 h-2 rounded-full ${
                  store?.status === "live" ? "bg-emerald-500" : store?.status === "paused" ? "bg-amber-500" : "bg-slate-300"
                }`}
              />
              {store?.status === "live" ? "Live on the marketplace" : store?.status === "paused" ? "Paused" : "Not live yet"}
            </p>
          </div>
          {store?.slug && store?.status === "live" && (
            <a
              href={`/s/${store.slug}`}
              target="_blank"
              rel="noreferrer"
              className="text-sm font-semibold text-teal-700 hover:text-teal-900 inline-flex items-center gap-1.5"
            >
              See your store page <ExternalLink className="w-4 h-4" />
            </a>
          )}
        </header>

        {/* Quick actions: the four jobs staff do most */}
        <section aria-label="Quick actions" className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          {[
            { label: "Start billing", hint: "Scan and sell at the counter", href: "/store-admin/pos", icon: ScanBarcode, primary: true },
            { label: "Receive stock", hint: "Record a supplier delivery", href: "/store-admin/procurement", icon: Truck },
            { label: "Count stock", hint: "Fix shelf vs system", href: "/store-admin/counts", icon: ListChecks },
            { label: "Import products", hint: "Upload a CSV price list", href: "/store-admin/onboarding", icon: Upload },
          ].map((a) => {
            const Icon = a.icon;
            return (
              <Link
                key={a.label}
                href={a.href}
                className={`rounded-xl p-4 border transition-colors flex flex-col gap-3 ${
                  a.primary
                    ? "bg-teal-700 border-teal-700 text-white hover:bg-teal-800"
                    : "bg-white border-slate-200 text-slate-900 hover:border-slate-300 hover:bg-slate-50"
                }`}
              >
                <Icon className={`w-5 h-5 ${a.primary ? "text-teal-100" : "text-teal-700"}`} />
                <span>
                  <span className="block text-[15px] font-semibold">{a.label}</span>
                  <span className={`block text-xs mt-0.5 ${a.primary ? "text-teal-100" : "text-slate-500"}`}>{a.hint}</span>
                </span>
              </Link>
            );
          })}
        </section>

        <div className="grid lg:grid-cols-[1.4fr_1fr] gap-6 items-start">
          {/* Needs attention */}
          <section className="bg-white rounded-2xl border border-slate-200">
            <div className="px-5 py-4 border-b border-slate-100">
              <h2 className="font-display text-lg font-extrabold text-slate-900">Needs your attention</h2>
            </div>
            {loading ? (
              <div className="p-5 space-y-3">
                {Array.from({ length: 3 }).map((_, i) => (
                  <div key={i} className="h-12 rounded-lg bg-slate-100 animate-pulse" />
                ))}
              </div>
            ) : !storeId ? (
              <p className="p-5 text-sm text-slate-500">Choose or create a store from the menu to get started.</p>
            ) : attention.length === 0 ? (
              <div className="p-8 text-center">
                <CheckCircle2 className="w-8 h-8 text-emerald-500 mx-auto" />
                <p className="mt-2 text-sm font-semibold text-slate-900">All caught up</p>
                <p className="text-sm text-slate-500">No new orders, approvals or stock problems right now.</p>
              </div>
            ) : (
              <ul className="divide-y divide-slate-100">
                {attention.map((a) => {
                  const Icon = a.icon;
                  return (
                    <li key={a.key}>
                      <Link href={a.href} className="flex items-center gap-3 px-5 py-3.5 hover:bg-slate-50 transition-colors group">
                        <span
                          className={`w-9 h-9 rounded-lg grid place-items-center shrink-0 ${
                            a.tone === "urgent" ? "bg-amber-100 text-amber-800" : "bg-slate-100 text-slate-600"
                          }`}
                        >
                          <Icon className="w-[18px] h-[18px]" />
                        </span>
                        <span className="flex-1 text-sm text-slate-800">{a.text}</span>
                        <span className="text-sm font-semibold text-teal-700 group-hover:text-teal-900 inline-flex items-center shrink-0">
                          {a.action}
                          <ChevronRight className="w-4 h-4" />
                        </span>
                      </Link>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          {/* Store numbers (all from live data; "—" when there's nothing to measure) */}
          <section className="bg-white rounded-2xl border border-slate-200">
            <div className="px-5 py-4 border-b border-slate-100">
              <h2 className="font-display text-lg font-extrabold text-slate-900">Store at a glance</h2>
            </div>
            <dl className="divide-y divide-slate-100">
              <Stat
                label="Listed items available online"
                value={health?.in_stock_rate == null ? "—" : `${health.in_stock_rate}%`}
                note={listed ? `${inStock} of ${listed} listed items` : "Nothing listed yet"}
              />
              <Stat label="Online orders in progress" value={loading ? "…" : String(inProgress)} note="Packing, ready or out for delivery" />
              <Stat
                label="Stock value at cost"
                value={health ? rupees(Number(health.stock_value_at_cost_paise || 0)) : "—"}
                note={health?.skus_missing_cost > 0 ? `${health.skus_missing_cost} items without cost not counted` : "All items have a cost price"}
              />
              <Stat
                label="Value expiring soon"
                value={health ? rupees(Number(health.expiring_value_paise || 0)) : "—"}
                note="Batches near expiry, at cost"
              />
              <Stat
                label="Slow-moving stock"
                value={health ? rupees(Number(health.dead_stock_value_paise || 0)) : "—"}
                note="No sales for the dead-stock period, at cost"
              />
            </dl>
          </section>
        </div>
      </div>
    </StoreAdminLayout>
  );
}

function Stat({ label, value, note }: { label: string; value: string; note: string }) {
  return (
    <div className="px-5 py-3.5 flex items-center justify-between gap-4">
      <div className="min-w-0">
        <dt className="text-sm text-slate-700">{label}</dt>
        <dd className="text-xs text-slate-500 mt-0.5">{note}</dd>
      </div>
      <dd className="font-display text-xl font-extrabold text-slate-900 tabular-nums shrink-0">{value}</dd>
    </div>
  );
}
