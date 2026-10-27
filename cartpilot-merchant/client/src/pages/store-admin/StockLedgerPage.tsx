import React, { useEffect, useMemo, useState } from "react";
import { Download, Search, ChevronLeft, ChevronRight } from "lucide-react";
import { toast } from "sonner";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { apiRequest, getAuthToken } from "@/lib/api/platform";
import { useActiveStoreId } from "@/lib/activeStore";

/**
 * Stock ledger: every stock movement in a date range, who it went to (online customer name,
 * "Bought in store", supplier…), and the stock left after it. Download as Excel.
 */

type Kind = "all" | "sales" | "online" | "store" | "received" | "returns" | "adjustments";

interface LedgerRow {
  id: string;
  date: string;
  time: string;
  sku?: string;
  item: string;
  brand: string;
  movement: string;
  type: string;
  channel: string;
  party: string;
  reference: string;
  qty_change: number;
  unit: string;
  stock_after: number;
  by: string;
  note: string;
}

const KINDS: { key: Kind; label: string }[] = [
  { key: "all", label: "All" },
  { key: "sales", label: "All sales" },
  { key: "online", label: "Sold online" },
  { key: "store", label: "Sold in store" },
  { key: "received", label: "Received" },
  { key: "returns", label: "Returns" },
  { key: "adjustments", label: "Fixes & damage" },
];

const iso = (d: Date) => {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
};

function presets() {
  const t = new Date();
  const today = iso(t);
  const y = new Date(t);
  y.setDate(t.getDate() - 1);
  const monday = new Date(t);
  monday.setDate(t.getDate() - ((t.getDay() + 6) % 7));
  const monthStart = new Date(t.getFullYear(), t.getMonth(), 1);
  const lastMonthStart = new Date(t.getFullYear(), t.getMonth() - 1, 1);
  const lastMonthEnd = new Date(t.getFullYear(), t.getMonth(), 0);
  return [
    { label: "Today", from: today, to: today },
    { label: "Yesterday", from: iso(y), to: iso(y) },
    { label: "This week", from: iso(monday), to: today },
    { label: "This month", from: iso(monthStart), to: today },
    { label: "Last month", from: iso(lastMonthStart), to: iso(lastMonthEnd) },
  ];
}

const fmtQty = (n: number, unit: string) => {
  const v = Number.isInteger(n) ? String(n) : n.toFixed(3).replace(/\.?0+$/, "");
  return `${v} ${unit}`;
};

const fmtDate = (d: string) =>
  new Date(`${d}T00:00:00`).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });

export default function StockLedgerPage() {
  const storeId = useActiveStoreId();
  const ranges = useMemo(presets, []);
  const [from, setFrom] = useState(ranges[3].from);
  const [to, setTo] = useState(ranges[3].to);
  const [kind, setKind] = useState<Kind>("all");
  const [q, setQ] = useState("");
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const [rows, setRows] = useState<LedgerRow[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const limit = 50;

  // debounce the search box
  useEffect(() => {
    const t = setTimeout(() => setQuery(q.trim()), 350);
    return () => clearTimeout(t);
  }, [q]);

  useEffect(() => setPage(1), [from, to, kind, query]);

  const params = (extra: Record<string, string> = {}) => {
    const p = new URLSearchParams({ from, to, kind, ...extra });
    if (query) p.set("q", query);
    return p.toString();
  };

  useEffect(() => {
    if (!storeId || !from || !to) return;
    let cancelled = false;
    setLoading(true);
    apiRequest(`/api/stores/${storeId}/stock/ledger?${params({ page: String(page), limit: String(limit) })}`)
      .then((r: any) => {
        if (cancelled) return;
        setRows(r.rows || []);
        setTotal(r.total || 0);
      })
      .catch((err: any) => !cancelled && toast.error(err.message || "Couldn't load the ledger"))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storeId, from, to, kind, query, page]);

  const download = async () => {
    if (!storeId) return;
    setDownloading(true);
    try {
      const token = getAuthToken();
      const res = await fetch(`/api/stores/${storeId}/stock/ledger?${params({ format: "xlsx" })}`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!res.ok) {
        let msg = `Download failed (${res.status})`;
        try {
          const j = await res.json();
          msg = j?.error?.message || j?.detail || msg;
        } catch {
          /* not json */
        }
        throw new Error(msg);
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `stock-ledger_${from}_to_${to}.xlsx`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err: any) {
      toast.error(err.message || "Couldn't download");
    } finally {
      setDownloading(false);
    }
  };

  const pages = Math.max(1, Math.ceil(total / limit));
  const activePreset = ranges.find((r) => r.from === from && r.to === to)?.label;

  return (
    <div className="space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-display font-extrabold text-slate-900 tracking-tight">Stock ledger</h1>
          <p className="text-sm text-slate-500">Every item in and out, who bought it, and the stock left after.</p>
        </div>
        <Button
          onClick={download}
          disabled={downloading || total === 0}
          className="bg-teal-700 hover:bg-teal-800 text-white gap-2 h-10"
        >
          <Download className="w-4 h-4" />
          {downloading ? "Preparing…" : "Download Excel"}
        </Button>
      </div>

      {/* Filters */}
      <div className="rounded-xl border border-slate-200 bg-white p-3 space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          {ranges.map((r) => (
            <button
              key={r.label}
              type="button"
              onClick={() => {
                setFrom(r.from);
                setTo(r.to);
              }}
              className={`h-8 px-3 rounded-full text-xs font-semibold border ${
                activePreset === r.label
                  ? "bg-slate-900 text-white border-slate-900"
                  : "border-slate-200 text-slate-600 hover:bg-slate-50"
              }`}
            >
              {r.label}
            </button>
          ))}
          <div className="flex items-center gap-1.5 text-xs text-slate-500">
            <Input type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} className="h-8 w-[140px] text-xs" />
            <span>to</span>
            <Input type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} className="h-8 w-[140px] text-xs" />
          </div>
        </div>
        <div className="flex flex-col sm:flex-row sm:items-center gap-2">
          <div className="flex gap-1 overflow-x-auto scrollbar-none">
            {KINDS.map((k) => (
              <button
                key={k.key}
                type="button"
                onClick={() => setKind(k.key)}
                className={`h-8 px-3 rounded-lg text-xs whitespace-nowrap ${
                  kind === k.key ? "bg-teal-50 text-teal-900 font-semibold" : "text-slate-600 hover:bg-slate-100"
                }`}
              >
                {k.label}
              </button>
            ))}
          </div>
          <div className="relative sm:ml-auto sm:w-64">
            <Search className="absolute left-2.5 top-2.5 w-4 h-4 text-slate-400" />
            <Input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Item, customer or supplier"
              className="pl-8 h-9 text-sm"
            />
          </div>
        </div>
      </div>

      {/* Table */}
      <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
        <div className="px-4 py-2.5 border-b border-slate-100 text-xs text-slate-500">
          {loading ? "Loading…" : `${total.toLocaleString("en-IN")} movement${total === 1 ? "" : "s"} · ${fmtDate(from)} – ${fmtDate(to)}`}
        </div>

        {/* Desktop table */}
        <div className="hidden md:block overflow-x-auto">
          <table className="w-full text-sm min-w-[800px]">
            <thead className="bg-slate-50 text-[11px] uppercase tracking-wider text-slate-500">
              <tr>
                <th className="text-left font-semibold px-4 py-2">When</th>
                <th className="text-left font-semibold px-3 py-2">SKU</th>
                <th className="text-left font-semibold px-3 py-2">Item</th>
                <th className="text-left font-semibold px-3 py-2">Movement</th>
                <th className="text-left font-semibold px-3 py-2">Customer / Party</th>
                <th className="text-right font-semibold px-3 py-2">Qty</th>
                <th className="text-right font-semibold px-3 py-2">Stock after</th>
                <th className="text-left font-semibold px-4 py-2">By</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {!loading && rows.length === 0 && (
                <tr>
                  <td colSpan={8} className="px-4 py-10 text-center text-slate-400">
                    No stock movements in this period.
                  </td>
                </tr>
              )}
              {rows.map((r) => (
                <tr key={r.id} className="hover:bg-slate-50/60">
                  <td className="px-4 py-2.5 whitespace-nowrap text-slate-600">
                    {fmtDate(r.date)} <span className="text-slate-400">{r.time}</span>
                  </td>
                  <td className="px-3 py-2.5 whitespace-nowrap font-mono text-xs font-semibold text-teal-800">
                    {r.sku ? (
                      <span className="bg-teal-50 border border-teal-200/60 px-1.5 py-0.5 rounded">
                        {r.sku}
                      </span>
                    ) : (
                      <span className="text-slate-300">—</span>
                    )}
                  </td>
                  <td className="px-3 py-2.5">
                    <div className="font-medium text-slate-900">{r.item}</div>
                    {r.brand && <div className="text-xs text-slate-400">{r.brand}</div>}
                  </td>
                  <td className="px-3 py-2.5 text-slate-700">
                    {r.movement}
                    {r.reference && <div className="text-xs text-slate-400">{r.reference}</div>}
                  </td>
                  <td className="px-3 py-2.5">
                    <span className={r.channel === "Online" ? "font-medium text-slate-900" : "text-slate-600"}>{r.party || "—"}</span>
                    {r.note && <div className="text-xs text-slate-400 line-clamp-1" title={r.note}>{r.note}</div>}
                  </td>
                  <td
                    className={`px-3 py-2.5 text-right tabular-nums font-semibold whitespace-nowrap ${
                      r.qty_change < 0 ? "text-rose-700" : "text-emerald-700"
                    }`}
                  >
                    {r.qty_change > 0 ? "+" : ""}
                    {fmtQty(r.qty_change, r.unit)}
                  </td>
                  <td className="px-3 py-2.5 text-right tabular-nums text-slate-700 whitespace-nowrap">
                    {fmtQty(r.stock_after, r.unit)}
                  </td>
                  <td className="px-4 py-2.5 text-slate-600">{r.by || "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {/* Mobile list */}
        <ul className="md:hidden divide-y divide-slate-100">
          {!loading && rows.length === 0 && (
            <li className="px-4 py-10 text-center text-sm text-slate-400">No stock movements in this period.</li>
          )}
          {rows.map((r) => (
            <li key={r.id} className="px-4 py-3">
              <div className="flex justify-between gap-3">
                <div className="min-w-0">
                  <div className="font-medium text-slate-900 truncate">{r.item}</div>
                  <div className="text-xs text-slate-500 flex items-center gap-1.5 flex-wrap mt-0.5">
                    {r.sku && (
                      <span className="font-mono text-[10px] font-bold text-teal-800 bg-teal-50 border border-teal-200/60 px-1 py-0.2 rounded">
                        {r.sku}
                      </span>
                    )}
                    <span>{r.movement}</span>
                    {r.party ? <span>· {r.party}</span> : null}
                  </div>
                </div>
                <div className={`text-right tabular-nums font-semibold ${r.qty_change < 0 ? "text-rose-700" : "text-emerald-700"}`}>
                  {r.qty_change > 0 ? "+" : ""}
                  {fmtQty(r.qty_change, r.unit)}
                  <div className="text-[11px] font-normal text-slate-400">left {fmtQty(r.stock_after, r.unit)}</div>
                </div>
              </div>
              <div className="mt-1 text-[11px] text-slate-400">
                {fmtDate(r.date)} {r.time}
                {r.reference ? ` · ${r.reference}` : ""}
                {r.by ? ` · ${r.by}` : ""}
              </div>
            </li>
          ))}
        </ul>

        {pages > 1 && (
          <div className="flex items-center justify-between px-4 py-2.5 border-t border-slate-100 text-xs text-slate-500">
            <span>
              Page {page} of {pages}
            </span>
            <div className="flex gap-1">
              <button
                type="button"
                disabled={page <= 1}
                onClick={() => setPage((p) => p - 1)}
                className="w-8 h-8 rounded-lg grid place-items-center hover:bg-slate-100 disabled:opacity-40"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
              <button
                type="button"
                disabled={page >= pages}
                onClick={() => setPage((p) => p + 1)}
                className="w-8 h-8 rounded-lg grid place-items-center hover:bg-slate-100 disabled:opacity-40"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
