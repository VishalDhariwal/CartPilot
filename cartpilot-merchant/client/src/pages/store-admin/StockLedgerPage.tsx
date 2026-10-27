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

function getInitialDates() {
  const t = new Date();
  const today = iso(t);
  const monthStart = new Date(t.getFullYear(), t.getMonth(), 1);
  return { from: iso(monthStart), to: today };
}

const fmtQty = (n: number, unit: string) => {
  const v = Number.isInteger(n) ? String(n) : n.toFixed(3).replace(/\.?0+$/, "");
  return `${v} ${unit}`;
};

const fmtDate = (d: string) => {
  if (!d) return "";
  try {
    const s = d.includes("T") ? d.slice(0, 10) : d;
    return new Date(`${s}T00:00:00`).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
  } catch {
    return d;
  }
};

export default function StockLedgerPage() {
  const storeId = useActiveStoreId();
  const initialDates = useMemo(getInitialDates, []);
  const [from, setFrom] = useState(initialDates.from);
  const [to, setTo] = useState(initialDates.to);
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

  useEffect(() => setPage(1), [from, to, query]);

  const params = (extra: Record<string, string> = {}) => {
    const p = new URLSearchParams({ from, to, kind: "all", ...extra });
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
        const rawList = r.rows || r.movements || [];
        const normalized: LedgerRow[] = rawList.map((m: any) => {
          let dateStr = m.date || "";
          let timeStr = m.time || "";
          if (m.time && m.time.includes("T")) {
            const d = new Date(m.time);
            dateStr = d.toISOString().slice(0, 10);
            timeStr = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
          }
          return {
            id: m.id,
            date: dateStr,
            time: timeStr,
            sku: m.sku || m.item_sku || "",
            item: m.item || m.item_name || "",
            brand: m.brand || "",
            movement: m.movement || m.label || m.type || "",
            type: m.type || "",
            channel: m.channel || "",
            party: m.party || "",
            reference: m.reference || "",
            qty_change: m.qty_display ?? m.qty_change ?? m.qty_delta ?? 0,
            unit: m.unit_label || m.unit || "piece",
            stock_after: m.balance_display ?? m.stock_after ?? m.balance_after ?? 0,
            by: m.by || m.recorded_by || "—",
            note: m.note || m.reason || "",
          };
        });
        setRows(normalized);
        setTotal(r.total || 0);
      })
      .catch((err: any) => !cancelled && toast.error(err.message || "Couldn't load the ledger"))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storeId, from, to, query, page]);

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

  return (
    <div className="space-y-4">
      {/* Page Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-display font-extrabold text-slate-900 tracking-tight">Stock ledger</h1>
          <p className="text-sm text-slate-500">Every item in and out, who bought it, and the stock left after.</p>
        </div>
        <Button
          onClick={download}
          disabled={downloading || total === 0}
          className="bg-slate-900 hover:bg-slate-800 text-white gap-2 h-9.5 px-4 rounded-xl shadow-2xs font-semibold text-xs"
        >
          <Download className="w-4 h-4" />
          {downloading ? "Preparing…" : "Download Excel"}
        </Button>
      </div>

      {/* Table with Integrated From & To Date Pickers in Toolbar */}
      <div className="rounded-2xl border border-slate-200 bg-white shadow-xs overflow-hidden">
        {/* Table Toolbar */}
        <div className="p-3.5 border-b border-slate-200 bg-slate-50/70 flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-3">
            <div className="flex items-center gap-2">
              <span className="text-xs font-bold text-slate-700">From</span>
              <Input
                type="date"
                value={from}
                max={to}
                onChange={(e) => setFrom(e.target.value)}
                className="h-8.5 w-[145px] text-xs font-mono bg-white border-slate-300 rounded-lg shadow-2xs"
              />
            </div>
            <div className="flex items-center gap-2">
              <span className="text-xs font-bold text-slate-700">To</span>
              <Input
                type="date"
                value={to}
                min={from}
                onChange={(e) => setTo(e.target.value)}
                className="h-8.5 w-[145px] text-xs font-mono bg-white border-slate-300 rounded-lg shadow-2xs"
              />
            </div>
            <span className="text-xs text-slate-300 hidden md:inline">|</span>
            <span className="text-xs font-medium text-slate-600">
              {loading ? "Loading movements…" : `${total.toLocaleString("en-IN")} movements`}
            </span>
          </div>

          <div className="relative sm:w-64">
            <Search className="absolute left-2.5 top-2.5 w-3.5 h-3.5 text-slate-400" />
            <Input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Search item, customer, party..."
              className="pl-8 h-8.5 text-xs bg-white border-slate-300 rounded-lg"
            />
          </div>
        </div>

        {/* Desktop table (Scrollable with sticky header) */}
        <div className="hidden md:block overflow-x-auto max-h-[580px] overflow-y-auto relative scrollbar-thin">
          <table className="w-full text-sm min-w-[800px] border-collapse">
            <thead className="sticky top-0 z-10 bg-slate-50/95 backdrop-blur-xs text-[11px] uppercase tracking-wider text-slate-500 border-b border-slate-200 shadow-2xs">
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
