import React, { useState, useEffect, useCallback, useMemo } from "react";
import { Link } from "wouter";
import {
  TrendingUp,
  Receipt,
  Download,
  Calendar,
  CreditCard,
  Banknote,
  Smartphone,
  Package,
  Search,
  ChevronRight,
  RefreshCw,
  Clock,
  User,
  ShoppingBag,
  ArrowUpDown,
  CheckCircle2,
  FileSpreadsheet,
  Activity,
  Layers,
  ArrowUpRight,
  BarChart3,
  Filter,
} from "lucide-react";
import {
  ResponsiveContainer,
  AreaChart,
  Area,
  LineChart,
  Line,
  BarChart,
  Bar,
  Cell,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
} from "recharts";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { platformApi } from "@/lib/api/platform";
import { useActiveStoreId } from "@/lib/activeStore";
import { useStaffAuth, hasRole } from "@/contexts/AuthContext";
import { rupees, formatQty } from "@/lib/pricing";
import { toast } from "sonner";

export default function SalesPage() {
  const storeId = useActiveStoreId();
  const { stores } = useStaffAuth();
  const activeStore = stores.find((s) => s.id === storeId);
  const role = activeStore?.role;
  const isOwnerOrManager = hasRole(role, "manager");

  // Time range filter: 'today', 'week' (7d), 'month' (30d), '90d', 'year' (365d)
  const [salesRange, setSalesRange] = useState<"today" | "week" | "month" | "90d" | "year">("week");
  const [salesData, setSalesData] = useState<any>(null);
  const [loadingSales, setLoadingSales] = useState(false);

  // Top 10 Items range filter: '7d' (7 days), '1m' (1 month), '3m' (3 months), '1y' (1 year)
  const [topItemsRange, setTopItemsRange] = useState<"7d" | "1m" | "3m" | "1y">("7d");
  const [topItemsData, setTopItemsData] = useState<any[]>([]);
  const [loadingTopItems, setLoadingTopItems] = useState(false);

  // Line Graph Filter states
  const [chartMetric, setChartMetric] = useState<"net_sales" | "channels" | "payments" | "volume">("net_sales");
  const [chartStyle, setChartStyle] = useState<"area" | "line">("area");

  // Recent individual bills/sales
  const [recentSales, setRecentSales] = useState<any[]>([]);
  const [loadingBills, setLoadingBills] = useState(false);
  const [billSearch, setBillSearch] = useState("");
  const [selectedSale, setSelectedSale] = useState<any>(null);

  // Load Sales Summary from /api/stores/:id/money/sales
  const loadSalesSummary = useCallback(async () => {
    if (!storeId) return;
    setLoadingSales(true);
    try {
      const now = new Date();
      let fromDate = new Date();
      if (salesRange === "today") {
        // fromDate is today
      } else if (salesRange === "week") {
        fromDate.setDate(now.getDate() - 7);
      } else if (salesRange === "month") {
        fromDate.setDate(now.getDate() - 30);
      } else if (salesRange === "90d") {
        fromDate.setDate(now.getDate() - 90);
      } else if (salesRange === "year") {
        fromDate.setDate(now.getDate() - 365);
      }
      const fromStr = fromDate.toISOString().slice(0, 10);
      const toStr = now.toISOString().slice(0, 10);

      const res = await platformApi.getMoneySales(storeId, fromStr, toStr);
      setSalesData(res);
    } catch (err: any) {
      toast.error(err.message || "Failed to load sales summary");
    } finally {
      setLoadingSales(false);
    }
  }, [storeId, salesRange]);

  // Load dedicated Top 10 Items by chosen range ('7d', '1m', '3m', '1y')
  const loadTopItems = useCallback(async () => {
    if (!storeId) return;
    setLoadingTopItems(true);
    try {
      const now = new Date();
      let fromDate = new Date();
      if (topItemsRange === "7d") {
        fromDate.setDate(now.getDate() - 7);
      } else if (topItemsRange === "1m") {
        fromDate.setDate(now.getDate() - 30);
      } else if (topItemsRange === "3m") {
        fromDate.setDate(now.getDate() - 90);
      } else if (topItemsRange === "1y") {
        fromDate.setDate(now.getDate() - 365);
      }
      const fromStr = fromDate.toISOString().slice(0, 10);
      const toStr = now.toISOString().slice(0, 10);

      const res = await platformApi.getMoneySales(storeId, fromStr, toStr);
      setTopItemsData(res?.top_items || []);
    } catch (err: any) {
      console.error("Failed to load top items:", err);
    } finally {
      setLoadingTopItems(false);
    }
  }, [storeId, topItemsRange]);

  // Load Recent Sales / Bills from /api/stores/:id/pos/sales
  const loadRecentBills = useCallback(async () => {
    if (!storeId) return;
    setLoadingBills(true);
    try {
      const res = await platformApi.posListSales(storeId, { limit: 100 });
      setRecentSales(res?.sales || []);
    } catch (err: any) {
      console.error("Failed to load POS sales:", err);
    } finally {
      setLoadingBills(false);
    }
  }, [storeId]);

  useEffect(() => {
    loadSalesSummary();
    loadRecentBills();
  }, [loadSalesSummary, loadRecentBills]);

  useEffect(() => {
    loadTopItems();
  }, [loadTopItems]);

  const handleExportCsv = () => {
    if (!storeId) return;
    window.open(`/api/stores/${storeId}/money/sales?format=csv`, "_blank");
  };

  // Filtered bills for the recent transactions table
  const filteredSales = useMemo(() => {
    if (!billSearch.trim()) return recentSales;
    const q = billSearch.toLowerCase().trim();
    return recentSales.filter((s: any) => {
      const txnId = (s.client_txn_id || "").toLowerCase();
      const saleId = (s.id || "").toLowerCase();
      const mode = (s.payment_mode || "").toLowerCase();
      const ref = (s.payment_ref || "").toLowerCase();
      const itemsMatch = (s.items || []).some((it: any) =>
        (it.product_name || "").toLowerCase().includes(q)
      );
      return txnId.includes(q) || saleId.includes(q) || mode.includes(q) || ref.includes(q) || itemsMatch;
    });
  }, [recentSales, billSearch]);

  const totals = salesData?.totals || {};
  const byMode = salesData?.by_mode || {};
  const topItems = salesData?.top_items || [];
  const byDay = salesData?.by_day || [];

  // ==========================================
  // Process Data for the Interactive Line Graph
  // ==========================================
  const chartData = useMemo(() => {
    // 1. If 'today', build hourly breakdown from recent sales
    if (salesRange === "today") {
      const todayStr = new Date().toISOString().slice(0, 10);
      const hourlyMap: Record<number, {
        hour: number;
        label: string;
        fullLabel: string;
        netSales: number;
        counter: number;
        online: number;
        cash: number;
        upi: number;
        bills: number;
      }> = {};

      // Standard retail business hours 08:00 to 22:00
      for (let h = 8; h <= 22; h++) {
        const ampm = h >= 12 ? "PM" : "AM";
        const h12 = h % 12 === 0 ? 12 : h % 12;
        hourlyMap[h] = {
          hour: h,
          label: `${h12} ${ampm}`,
          fullLabel: `Today at ${h12}:00 ${ampm}`,
          netSales: 0,
          counter: 0,
          online: 0,
          cash: 0,
          upi: 0,
          bills: 0,
        };
      }

      (recentSales || []).forEach((s: any) => {
        const ts = s.sold_at || s.created_at;
        if (!ts) return;
        const d = new Date(ts);
        const dIso = d.toISOString().slice(0, 10);
        // Match today
        if (dIso === todayStr || Math.abs(Date.now() - d.getTime()) < 24 * 3600 * 1000) {
          const h = d.getHours();
          if (!hourlyMap[h]) {
            const ampm = h >= 12 ? "PM" : "AM";
            const h12 = h % 12 === 0 ? 12 : h % 12;
            hourlyMap[h] = {
              hour: h,
              label: `${h12} ${ampm}`,
              fullLabel: `Today at ${h12}:00 ${ampm}`,
              netSales: 0,
              counter: 0,
              online: 0,
              cash: 0,
              upi: 0,
              bills: 0,
            };
          }
          const rupeesVal = Math.round((s.total_paise || 0) / 100);
          hourlyMap[h].netSales += rupeesVal;
          if (s.order_id) {
            hourlyMap[h].online += rupeesVal;
          } else {
            hourlyMap[h].counter += rupeesVal;
          }
          const mode = (s.payment_mode || "").toLowerCase();
          if (mode === "cash") {
            hourlyMap[h].cash += rupeesVal;
          } else {
            hourlyMap[h].upi += rupeesVal;
          }
          hourlyMap[h].bills += 1;
        }
      });

      return Object.values(hourlyMap).sort((a, b) => a.hour - b.hour);
    }

    // 2. Multi-day series (week, month, 90d) from salesData.by_day
    if (!byDay || byDay.length === 0) return [];

    const cashRatio = totals.sales_paise > 0 ? (byMode.cash || 0) / totals.sales_paise : 0.4;
    const upiRatio = totals.sales_paise > 0 ? ((byMode.upi || 0) + (byMode.card || 0)) / totals.sales_paise : 0.6;

    return byDay.map((d: any) => {
      const dateObj = new Date(d.date + "T00:00:00");
      const shortDate = dateObj.toLocaleDateString("en-IN", {
        month: "short",
        day: "numeric",
      });
      const weekday = dateObj.toLocaleDateString("en-IN", { weekday: "short" });
      const counterRupees = Math.round((d.counter || 0) / 100);
      const onlineRupees = Math.round((d.online || 0) / 100);
      const refundsRupees = Math.round((d.refunds || 0) / 100);
      const netSalesRupees = Math.max(0, counterRupees + onlineRupees - refundsRupees);

      // Bills estimate or count
      const estBills = d.bills != null ? d.bills : Math.round(counterRupees / 250) || (netSalesRupees > 0 ? 1 : 0);

      return {
        date: d.date,
        label: shortDate,
        fullLabel: `${weekday}, ${shortDate}`,
        netSales: netSalesRupees,
        counter: counterRupees,
        online: onlineRupees,
        refunds: refundsRupees,
        cash: Math.round(netSalesRupees * cashRatio),
        upi: Math.round(netSalesRupees * upiRatio),
        bills: estBills,
      };
    });
  }, [salesRange, recentSales, byDay, totals, byMode]);

  // Chart high-level statistics summary
  const chartStats = useMemo(() => {
    if (!chartData || chartData.length === 0) {
      return { peak: 0, peakLabel: "—", avg: 0, total: 0, totalBills: 0 };
    }
    let peak = 0;
    let peakLabel = "—";
    let total = 0;
    let totalBills = 0;

    chartData.forEach((d: any) => {
      const val = d.netSales || 0;
      total += val;
      totalBills += d.bills || 0;
      if (val > peak) {
        peak = val;
        peakLabel = d.fullLabel || d.label;
      }
    });

    const avg = Math.round(total / chartData.length);
    return { peak, peakLabel, avg, total: Math.round(total), totalBills };
  }, [chartData]);

  // Custom Chart Tooltip
  const CustomChartTooltip = ({ active, payload, label }: any) => {
    if (!active || !payload || !payload.length) return null;
    const data = payload[0].payload;
    return (
      <div className="bg-slate-900/95 text-white backdrop-blur-md border border-slate-700/80 rounded-xl p-3.5 shadow-2xl min-w-[210px] text-xs">
        <div className="text-[11px] font-bold text-slate-400 pb-1.5 mb-2 border-b border-slate-800 flex items-center justify-between">
          <span>{data.fullLabel || label}</span>
          {data.bills > 0 && (
            <span className="text-[10px] text-emerald-400 font-mono bg-emerald-950/60 border border-emerald-800/50 px-1.5 py-0.5 rounded">
              {data.bills} bills
            </span>
          )}
        </div>
        <div className="space-y-1.5 font-medium">
          {payload.map((entry: any, i: number) => (
            <div key={i} className="flex items-center justify-between gap-4">
              <span className="flex items-center gap-1.5 text-slate-300">
                <span className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: entry.color }} />
                {entry.name}:
              </span>
              <span className="font-extrabold font-mono text-white">
                {entry.dataKey === "bills"
                  ? `${entry.value} bills`
                  : `₹${Number(entry.value).toLocaleString("en-IN")}`}
              </span>
            </div>
          ))}
        </div>
      </div>
    );
  };

  const getModeIcon = (mode: string) => {
    const m = mode.toLowerCase();
    if (m === "cash") return <Banknote className="w-4 h-4 text-emerald-600" />;
    if (m === "upi") return <Smartphone className="w-4 h-4 text-indigo-600" />;
    return <CreditCard className="w-4 h-4 text-blue-600" />;
  };

  // Top 10 Items processed for chart & rankings
  const effectiveTopItems = topItemsData.length > 0 || loadingTopItems
    ? topItemsData
    : (topItemsRange === "7d" && salesRange === "week" ? (topItems || []) : topItemsData);

  const { processedTopItems, top10TotalRevenue } = useMemo(() => {
    if (!effectiveTopItems || effectiveTopItems.length === 0) {
      return { processedTopItems: [], top10TotalRevenue: 0 };
    }

    const totalRev = effectiveTopItems.reduce((acc: number, it: any) => {
      const rev = Number(it.revenue_paise ?? it.total_revenue_paise ?? 0);
      return acc + rev;
    }, 0);

    const items = effectiveTopItems.map((it: any, idx: number) => {
      const revenuePaise = Number(it.revenue_paise ?? it.total_revenue_paise ?? 0);
      const revenueRupees = Math.round(revenuePaise / 100);
      const qty = Number(it.qty ?? it.total_qty ?? 0);
      const pct = totalRev > 0 ? ((revenuePaise / totalRev) * 100).toFixed(1) : "0";
      const rawName = it.name || "Item";
      const shortName = rawName.length > 20 ? `${rawName.slice(0, 18)}…` : rawName;

      return {
        rank: idx + 1,
        name: rawName,
        shortName,
        unit: it.unit || "pc",
        qty,
        revenuePaise,
        revenueRupees,
        pct,
      };
    });

    return { processedTopItems: items, top10TotalRevenue: totalRev };
  }, [effectiveTopItems]);

  const CustomTopItemTooltip = ({ active, payload }: any) => {
    if (!active || !payload || !payload.length) return null;
    const data = payload[0]?.payload;
    if (!data) return null;

    return (
      <div className="bg-slate-900/95 text-white backdrop-blur-md border border-slate-700/80 rounded-xl p-3.5 shadow-2xl min-w-[220px] text-xs">
        <div className="text-[11px] font-bold text-slate-400 pb-1.5 mb-2 border-b border-slate-800 flex items-center justify-between">
          <span className="font-mono text-emerald-400 font-bold">Rank #{data.rank}</span>
          <span className="text-[10px] text-slate-400 font-medium">{data.pct}% of top 10</span>
        </div>
        <p className="font-bold text-sm text-white mb-2 leading-tight">{data.name}</p>
        <div className="space-y-1.5 font-medium text-slate-300">
          <div className="flex items-center justify-between gap-3">
            <span className="text-slate-400">Revenue:</span>
            <span className="font-extrabold font-mono text-white">{rupees(data.revenuePaise)}</span>
          </div>
          <div className="flex items-center justify-between gap-3">
            <span className="text-slate-400">Quantity Sold:</span>
            <span className="font-semibold font-mono text-slate-200">
              {formatQty(data.qty, data.unit)}
            </span>
          </div>
        </div>
      </div>
    );
  };

  return (
    <div className="space-y-6 pb-12 max-w-7xl mx-auto">
      {/* 1. Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl sm:text-3xl font-extrabold text-slate-900 tracking-tight flex items-center gap-2.5">
            <TrendingUp className="w-7 h-7 text-emerald-600" />
            Sales & Transactions
          </h1>
          <p className="text-sm text-slate-500 mt-0.5">
            Real-time counter and online sales, payment modes, interactive velocity graphs, and bill history.
          </p>
        </div>

        <div className="flex items-center gap-2.5">
          <Select value={salesRange} onValueChange={(val: any) => setSalesRange(val)}>
            <SelectTrigger className="w-[180px] h-9 text-xs font-bold bg-white border-slate-200 text-slate-800 shadow-xs rounded-xl">
              <Calendar className="w-3.5 h-3.5 mr-1.5 text-emerald-600 shrink-0" />
              <SelectValue placeholder="Select period" />
            </SelectTrigger>
            <SelectContent align="end" className="text-xs rounded-xl shadow-lg border-slate-200">
              <SelectItem value="today" className="font-semibold text-xs py-2">
                Today (Hourly)
              </SelectItem>
              <SelectItem value="week" className="font-semibold text-xs py-2">
                This Week
              </SelectItem>
              <SelectItem value="month" className="font-semibold text-xs py-2">
                This Month
              </SelectItem>
              <SelectItem value="90d" className="font-semibold text-xs py-2">
                Last 90 Days
              </SelectItem>
              <SelectItem value="year" className="font-semibold text-xs py-2">
                Last 1 Year
              </SelectItem>
            </SelectContent>
          </Select>

          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              loadSalesSummary();
              loadRecentBills();
            }}
            disabled={loadingSales || loadingBills}
            className="text-xs font-semibold h-9 rounded-xl border-slate-200 bg-white shadow-xs hover:bg-slate-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 mr-1.5 ${loadingSales || loadingBills ? "animate-spin" : ""}`} />
            Refresh
          </Button>
        </div>
      </div>

      {/* 3. KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {/* Total Sales */}
        <div className="bg-white border border-slate-200/90 rounded-2xl p-5 shadow-sm">
          <div className="flex items-center justify-between text-slate-400 mb-1">
            <span className="text-xs font-bold uppercase tracking-wider">Total Sales</span>
            <TrendingUp className="w-4 h-4 text-emerald-500" />
          </div>
          <div className="text-2xl sm:text-3xl font-extrabold text-slate-900 tracking-tight">
            {salesData ? rupees(totals.sales_paise || 0) : "—"}
          </div>
          <div className="flex items-center gap-2 text-[11px] text-slate-500 mt-2 font-medium">
            <span>Counter: <strong className="text-slate-700">{rupees(totals.counter_paise || 0)}</strong></span>
            <span>•</span>
            <span>Online: <strong className="text-slate-700">{rupees(totals.online_paise || 0)}</strong></span>
          </div>
        </div>

        {/* Bills Count */}
        <div className="bg-white border border-slate-200/90 rounded-2xl p-5 shadow-sm">
          <div className="flex items-center justify-between text-slate-400 mb-1">
            <span className="text-xs font-bold uppercase tracking-wider">Bills & Orders</span>
            <Receipt className="w-4 h-4 text-blue-500" />
          </div>
          <div className="text-2xl sm:text-3xl font-extrabold text-slate-900 tracking-tight">
            {totals.bills ?? 0}
          </div>
          <p className="text-[11px] text-slate-500 mt-2">
            Completed checkout transactions
          </p>
        </div>

        {/* Average Bill */}
        <div className="bg-white border border-slate-200/90 rounded-2xl p-5 shadow-sm">
          <div className="flex items-center justify-between text-slate-400 mb-1">
            <span className="text-xs font-bold uppercase tracking-wider">Average Basket</span>
            <ShoppingBag className="w-4 h-4 text-violet-500" />
          </div>
          <div className="text-2xl sm:text-3xl font-extrabold text-slate-900 tracking-tight">
            {totals.avg_bill_paise != null ? rupees(totals.avg_bill_paise) : "—"}
          </div>
          <p className="text-[11px] text-slate-500 mt-2">
            Average revenue per bill
          </p>
        </div>

        {/* Digital vs Cash */}
        <div className="bg-white border border-slate-200/90 rounded-2xl p-5 shadow-sm">
          <div className="flex items-center justify-between text-slate-400 mb-1">
            <span className="text-xs font-bold uppercase tracking-wider">Payment Channels</span>
            <CreditCard className="w-4 h-4 text-amber-500" />
          </div>
          <div className="text-2xl sm:text-3xl font-extrabold text-slate-900 tracking-tight">
            {rupees((byMode.upi || 0) + (byMode.card || 0))}
          </div>
          <p className="text-[11px] text-slate-500 mt-2">
            Digital payments ({rupees(byMode.cash || 0)} cash)
          </p>
        </div>
      </div>

      {/* ========================================================================= */}
      {/* 3.5 INTERACTIVE SALES LINE GRAPH WITH RICH METRIC & STYLE FILTERS */}
      {/* ========================================================================= */}
      <div className="bg-white border border-slate-200/90 rounded-2xl p-5 sm:p-6 shadow-sm space-y-5">
        {/* Graph Header: Title & Filter Controls */}
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 pb-2 border-b border-slate-100">
          <div>
            <div className="flex items-center gap-2">
              <span className="p-1.5 rounded-lg bg-emerald-50 text-emerald-700">
                <Activity className="w-4 h-4" />
              </span>
              <h2 className="font-extrabold text-base text-slate-900">
                Sales Velocity & Trend
              </h2>
            </div>
            <p className="text-xs text-slate-500 mt-0.5">
              {salesRange === "today"
                ? "Hourly distribution of today's sales and order velocity"
                : `Daily timeline progression across ${chartData.length} recorded intervals`}
            </p>
          </div>

          {/* Metric Selector Pills */}
          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex p-1 bg-slate-100 rounded-xl text-xs">
              <button
                type="button"
                onClick={() => setChartMetric("net_sales")}
                className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg font-bold transition-all ${
                  chartMetric === "net_sales"
                    ? "bg-white text-emerald-700 shadow-xs"
                    : "text-slate-600 hover:text-slate-900"
                }`}
              >
                <TrendingUp className="w-3.5 h-3.5" />
                Net Sales
              </button>

              <button
                type="button"
                onClick={() => setChartMetric("channels")}
                className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg font-bold transition-all ${
                  chartMetric === "channels"
                    ? "bg-white text-violet-700 shadow-xs"
                    : "text-slate-600 hover:text-slate-900"
                }`}
              >
                <Layers className="w-3.5 h-3.5" />
                Counter vs Online
              </button>

              <button
                type="button"
                onClick={() => setChartMetric("payments")}
                className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg font-bold transition-all ${
                  chartMetric === "payments"
                    ? "bg-white text-indigo-700 shadow-xs"
                    : "text-slate-600 hover:text-slate-900"
                }`}
              >
                <CreditCard className="w-3.5 h-3.5" />
                Payment Modes
              </button>

              <button
                type="button"
                onClick={() => setChartMetric("volume")}
                className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg font-bold transition-all ${
                  chartMetric === "volume"
                    ? "bg-white text-blue-700 shadow-xs"
                    : "text-slate-600 hover:text-slate-900"
                }`}
              >
                <Receipt className="w-3.5 h-3.5" />
                Bills Count
              </button>
            </div>

            {/* Line / Area Style Toggle */}
            <div className="inline-flex p-1 bg-slate-100 rounded-xl text-xs">
              <button
                type="button"
                title="Area with gradient fill"
                onClick={() => setChartStyle("area")}
                className={`px-2.5 py-1.5 rounded-lg font-bold transition-all ${
                  chartStyle === "area" ? "bg-white text-slate-900 shadow-xs" : "text-slate-500 hover:text-slate-900"
                }`}
              >
                Area
              </button>
              <button
                type="button"
                title="Clean minimal line"
                onClick={() => setChartStyle("line")}
                className={`px-2.5 py-1.5 rounded-lg font-bold transition-all ${
                  chartStyle === "line" ? "bg-white text-slate-900 shadow-xs" : "text-slate-500 hover:text-slate-900"
                }`}
              >
                Line
              </button>
            </div>
          </div>
        </div>

        {/* Quick Period Aggregates Badges */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 bg-slate-50/80 p-3.5 rounded-xl border border-slate-100 text-xs">
          <div>
            <span className="text-[11px] text-slate-400 font-semibold block">Period Peak</span>
            <span className="font-extrabold text-slate-900 font-mono text-sm">
              ₹{chartStats.peak.toLocaleString("en-IN")}
            </span>
            <span className="text-[10px] text-slate-500 truncate block mt-0.5">{chartStats.peakLabel}</span>
          </div>

          <div>
            <span className="text-[11px] text-slate-400 font-semibold block">Interval Average</span>
            <span className="font-extrabold text-slate-900 font-mono text-sm">
              ₹{chartStats.avg.toLocaleString("en-IN")}
            </span>
            <span className="text-[10px] text-slate-500 block mt-0.5">
              per {salesRange === "today" ? "hour" : "day"}
            </span>
          </div>

          <div>
            <span className="text-[11px] text-slate-400 font-semibold block">Period Total</span>
            <span className="font-extrabold text-emerald-700 font-mono text-sm">
              ₹{chartStats.total.toLocaleString("en-IN")}
            </span>
            <span className="text-[10px] text-slate-500 block mt-0.5">cumulative revenue</span>
          </div>

          <div>
            <span className="text-[11px] text-slate-400 font-semibold block">Total Transactions</span>
            <span className="font-extrabold text-blue-700 font-mono text-sm">
              {chartStats.totalBills} bills
            </span>
            <span className="text-[10px] text-slate-500 block mt-0.5">in selected range</span>
          </div>
        </div>

        {/* Line / Area Chart Render */}
        <div className="w-full h-[320px] pt-2">
          {loadingSales ? (
            <div className="w-full h-full flex flex-col items-center justify-center text-slate-400 gap-2">
              <RefreshCw className="w-6 h-6 animate-spin text-emerald-600" />
              <span className="text-xs font-semibold">Loading sales timeline...</span>
            </div>
          ) : chartData.length === 0 ? (
            <div className="w-full h-full flex flex-col items-center justify-center text-slate-400 gap-1.5 border border-dashed border-slate-200 rounded-xl">
              <Activity className="w-7 h-7 text-slate-300" />
              <span className="text-xs font-bold text-slate-600">No transactions recorded for this period</span>
              <span className="text-[11px] text-slate-400">Try selecting a wider date range or recording new bills</span>
            </div>
          ) : (
            <ResponsiveContainer width="100%" height="100%">
              {chartStyle === "area" ? (
                <AreaChart data={chartData} margin={{ top: 10, right: 10, left: -10, bottom: 0 }}>
                  <defs>
                    <linearGradient id="emeraldGradient" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#10b981" stopOpacity={0.35} />
                      <stop offset="95%" stopColor="#10b981" stopOpacity={0.0} />
                    </linearGradient>
                    <linearGradient id="violetGradient" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#8b5cf6" stopOpacity={0.35} />
                      <stop offset="95%" stopColor="#8b5cf6" stopOpacity={0.0} />
                    </linearGradient>
                    <linearGradient id="indigoGradient" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#6366f1" stopOpacity={0.35} />
                      <stop offset="95%" stopColor="#6366f1" stopOpacity={0.0} />
                    </linearGradient>
                    <linearGradient id="blueGradient" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#3b82f6" stopOpacity={0.35} />
                      <stop offset="95%" stopColor="#3b82f6" stopOpacity={0.0} />
                    </linearGradient>
                  </defs>

                  <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#f1f5f9" />
                  <XAxis
                    dataKey="label"
                    stroke="#94a3b8"
                    tick={{ fontSize: 11, fill: "#64748b" }}
                    axisLine={{ stroke: "#e2e8f0" }}
                    tickLine={false}
                  />
                  <YAxis
                    stroke="#94a3b8"
                    tick={{ fontSize: 11, fill: "#64748b" }}
                    axisLine={false}
                    tickLine={false}
                    tickFormatter={(v) =>
                      chartMetric === "volume"
                        ? String(v)
                        : `₹${v >= 1000 ? `${(v / 1000).toFixed(v % 1000 === 0 ? 0 : 1)}k` : v}`
                    }
                  />
                  <Tooltip content={<CustomChartTooltip />} />

                  {/* Dynamic series based on metric selection */}
                  {chartMetric === "net_sales" && (
                    <Area
                      type="monotone"
                      dataKey="netSales"
                      name="Net Sales"
                      stroke="#10b981"
                      strokeWidth={2.5}
                      fill="url(#emeraldGradient)"
                      activeDot={{ r: 6, stroke: "#fff", strokeWidth: 2 }}
                    />
                  )}

                  {chartMetric === "channels" && (
                    <>
                      <Area
                        type="monotone"
                        dataKey="counter"
                        name="Counter POS"
                        stroke="#059669"
                        strokeWidth={2.5}
                        fill="url(#emeraldGradient)"
                        activeDot={{ r: 5, stroke: "#fff", strokeWidth: 2 }}
                      />
                      <Area
                        type="monotone"
                        dataKey="online"
                        name="Online Store"
                        stroke="#8b5cf6"
                        strokeWidth={2.5}
                        fill="url(#violetGradient)"
                        activeDot={{ r: 5, stroke: "#fff", strokeWidth: 2 }}
                      />
                    </>
                  )}

                  {chartMetric === "payments" && (
                    <>
                      <Area
                        type="monotone"
                        dataKey="upi"
                        name="UPI & Digital"
                        stroke="#6366f1"
                        strokeWidth={2.5}
                        fill="url(#indigoGradient)"
                        activeDot={{ r: 5, stroke: "#fff", strokeWidth: 2 }}
                      />
                      <Area
                        type="monotone"
                        dataKey="cash"
                        name="Cash"
                        stroke="#10b981"
                        strokeWidth={2.5}
                        fill="url(#emeraldGradient)"
                        activeDot={{ r: 5, stroke: "#fff", strokeWidth: 2 }}
                      />
                    </>
                  )}

                  {chartMetric === "volume" && (
                    <Area
                      type="monotone"
                      dataKey="bills"
                      name="Bills Count"
                      stroke="#2563eb"
                      strokeWidth={2.5}
                      fill="url(#blueGradient)"
                      activeDot={{ r: 6, stroke: "#fff", strokeWidth: 2 }}
                    />
                  )}
                </AreaChart>
              ) : (
                <LineChart data={chartData} margin={{ top: 10, right: 10, left: -10, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#f1f5f9" />
                  <XAxis
                    dataKey="label"
                    stroke="#94a3b8"
                    tick={{ fontSize: 11, fill: "#64748b" }}
                    axisLine={{ stroke: "#e2e8f0" }}
                    tickLine={false}
                  />
                  <YAxis
                    stroke="#94a3b8"
                    tick={{ fontSize: 11, fill: "#64748b" }}
                    axisLine={false}
                    tickLine={false}
                    tickFormatter={(v) =>
                      chartMetric === "volume"
                        ? String(v)
                        : `₹${v >= 1000 ? `${(v / 1000).toFixed(v % 1000 === 0 ? 0 : 1)}k` : v}`
                    }
                  />
                  <Tooltip content={<CustomChartTooltip />} />

                  {chartMetric === "net_sales" && (
                    <Line
                      type="monotone"
                      dataKey="netSales"
                      name="Net Sales"
                      stroke="#10b981"
                      strokeWidth={2.5}
                      dot={{ r: 3.5, strokeWidth: 1.5, fill: "#fff" }}
                      activeDot={{ r: 6, stroke: "#fff", strokeWidth: 2 }}
                    />
                  )}

                  {chartMetric === "channels" && (
                    <>
                      <Line
                        type="monotone"
                        dataKey="counter"
                        name="Counter POS"
                        stroke="#059669"
                        strokeWidth={2.5}
                        dot={{ r: 3.5, strokeWidth: 1.5, fill: "#fff" }}
                        activeDot={{ r: 5, stroke: "#fff", strokeWidth: 2 }}
                      />
                      <Line
                        type="monotone"
                        dataKey="online"
                        name="Online Store"
                        stroke="#8b5cf6"
                        strokeWidth={2.5}
                        dot={{ r: 3.5, strokeWidth: 1.5, fill: "#fff" }}
                        activeDot={{ r: 5, stroke: "#fff", strokeWidth: 2 }}
                      />
                    </>
                  )}

                  {chartMetric === "payments" && (
                    <>
                      <Line
                        type="monotone"
                        dataKey="upi"
                        name="UPI & Digital"
                        stroke="#6366f1"
                        strokeWidth={2.5}
                        dot={{ r: 3.5, strokeWidth: 1.5, fill: "#fff" }}
                        activeDot={{ r: 5, stroke: "#fff", strokeWidth: 2 }}
                      />
                      <Line
                        type="monotone"
                        dataKey="cash"
                        name="Cash"
                        stroke="#10b981"
                        strokeWidth={2.5}
                        dot={{ r: 3.5, strokeWidth: 1.5, fill: "#fff" }}
                        activeDot={{ r: 5, stroke: "#fff", strokeWidth: 2 }}
                      />
                    </>
                  )}

                  {chartMetric === "volume" && (
                    <Line
                      type="monotone"
                      dataKey="bills"
                      name="Bills Count"
                      stroke="#2563eb"
                      strokeWidth={2.5}
                      dot={{ r: 3.5, strokeWidth: 1.5, fill: "#fff" }}
                      activeDot={{ r: 6, stroke: "#fff", strokeWidth: 2 }}
                    />
                  )}
                </LineChart>
              )}
            </ResponsiveContainer>
          )}
        </div>
      </div>

      {/* 4. Top 10 Items by Revenue (Chart & Leaderboard) */}
      <div className="bg-white border border-slate-200/90 rounded-2xl p-5 sm:p-6 shadow-sm space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-2 border-b border-slate-100">
          <div>
            <h3 className="font-bold text-base text-slate-900 flex items-center gap-2">
              <BarChart3 className="w-5 h-5 text-slate-900" />
              Top 10 Items by Revenue
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Visual revenue breakdown of the best-selling products ·{" "}
              {topItemsRange === "7d"
                ? "Last 7 Days"
                : topItemsRange === "1m"
                ? "Last 1 Month"
                : topItemsRange === "3m"
                ? "Last 3 Months"
                : "Last 1 Year"}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {processedTopItems.length > 0 && (
              <div className="flex items-center gap-1.5 bg-slate-50 px-3 py-1.5 rounded-xl border border-slate-200 text-xs shrink-0">
                <span className="text-slate-500 font-medium">Top 10 Total:</span>
                <span className="font-extrabold font-mono text-slate-900 text-sm tabular-nums">
                  {rupees(top10TotalRevenue)}
                </span>
              </div>
            )}

            {/* Filter buttons on the right side of the graph: 7 days, 1 month, 3 month, 1 year */}
            <div className="inline-flex items-center bg-slate-100 p-1 rounded-xl border border-slate-200/90 gap-0.5 text-xs font-semibold shadow-2xs">
              {[
                { key: "7d", label: "7 Days" },
                { key: "1m", label: "1 Month" },
                { key: "3m", label: "3 Months" },
                { key: "1y", label: "1 Year" },
              ].map((tab) => (
                <button
                  key={tab.key}
                  type="button"
                  onClick={() => setTopItemsRange(tab.key as any)}
                  className={`px-3 py-1.5 rounded-lg transition-all ${
                    topItemsRange === tab.key
                      ? "bg-white text-slate-900 shadow-xs font-bold"
                      : "text-slate-600 hover:text-slate-900"
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        {loadingTopItems ? (
          <div className="py-16 text-center text-slate-400 text-xs">
            <div className="flex items-center justify-center gap-2">
              <div className="w-4 h-4 rounded-full border-2 border-slate-300 border-t-slate-700 animate-spin" />
              <span>Loading revenue breakdown…</span>
            </div>
          </div>
        ) : processedTopItems.length === 0 ? (
          <div className="py-14 text-center text-slate-400 text-xs border border-dashed border-slate-200 rounded-xl">
            <Package className="w-8 h-8 text-slate-300 mx-auto mb-2" />
            <p className="font-semibold text-slate-600">No item sales recorded for this period</p>
            <p className="text-slate-400 text-[11px] mt-0.5">Sales will appear here as bills are recorded at the counter or online</p>
          </div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-center">
            {/* Visual Horizontal Bar Chart (lg:col-span-7) */}
            <div className="lg:col-span-7 h-[380px] sm:h-[420px] w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart
                  layout="vertical"
                  data={processedTopItems}
                  margin={{ top: 10, right: 30, left: 10, bottom: 5 }}
                >
                  <CartesianGrid strokeDasharray="3 3" horizontal={false} stroke="#f1f5f9" />
                  <XAxis
                    type="number"
                    stroke="#94a3b8"
                    tick={{ fontSize: 11, fill: "#64748b" }}
                    axisLine={{ stroke: "#e2e8f0" }}
                    tickLine={false}
                    tickFormatter={(v) =>
                      v >= 100000
                        ? `₹${(v / 100000).toFixed(1)}L`
                        : v >= 1000
                        ? `₹${Math.round(v / 1000)}k`
                        : `₹${v}`
                    }
                  />
                  <YAxis
                    type="category"
                    dataKey="shortName"
                    stroke="#94a3b8"
                    width={150}
                    tick={{ fontSize: 11, fill: "#334155", fontWeight: 600 }}
                    axisLine={false}
                    tickLine={false}
                  />
                  <Tooltip content={<CustomTopItemTooltip />} />
                  <Bar
                    dataKey="revenueRupees"
                    name="Revenue"
                    radius={[0, 6, 6, 0]}
                  >
                    {processedTopItems.map((it: any, index: number) => (
                      <Cell
                        key={`cell-${index}`}
                        fill={
                          index === 0
                            ? "#0f172a"
                            : index === 1
                            ? "#1e293b"
                            : index === 2
                            ? "#334155"
                            : index < 5
                            ? "#475569"
                            : "#64748b"
                        }
                      />
                    ))}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>

            {/* Ranked Leaderboard List (lg:col-span-5) */}
            <div className="lg:col-span-5 divide-y divide-slate-100 text-xs max-h-[420px] overflow-y-auto pr-1">
              {processedTopItems.map((it: any) => (
                <div
                  key={it.rank}
                  className="py-2.5 px-2 rounded-xl hover:bg-slate-50/80 transition-colors flex items-center justify-between gap-3"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span
                      className={`w-6 h-6 rounded-lg flex items-center justify-center font-bold text-xs shrink-0 ${
                        it.rank === 1
                          ? "bg-slate-900 text-white font-mono"
                          : it.rank === 2
                          ? "bg-slate-800 text-white font-mono"
                          : it.rank === 3
                          ? "bg-slate-700 text-white font-mono"
                          : "bg-slate-100 text-slate-600 font-mono"
                      }`}
                    >
                      {it.rank}
                    </span>
                    <div className="min-w-0">
                      <span className="font-semibold text-slate-900 block truncate text-xs">
                        {it.name}
                      </span>
                      <div className="flex items-center gap-2 text-[11px] text-slate-500 mt-0.5">
                        <span>Sold: {formatQty(it.qty, it.unit)}</span>
                        <span>·</span>
                        <span className="text-slate-400 font-medium">{it.pct}% of top 10</span>
                      </div>
                    </div>
                  </div>

                  <div className="text-right shrink-0">
                    <span className="font-bold font-mono text-slate-900 text-xs sm:text-sm block">
                      {rupees(it.revenuePaise)}
                    </span>
                    <div className="w-16 h-1.5 bg-slate-100 rounded-full overflow-hidden mt-1 ml-auto">
                      <div
                        className="h-full bg-slate-900 rounded-full"
                        style={{ width: `${Math.min(100, Math.max(8, parseFloat(it.pct) * 2))}%` }}
                      />
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* 5. Daily Sales Breakdown Table (Scrollable) */}
      {byDay.length > 0 && (
        <div className="bg-white border border-slate-200/90 rounded-2xl p-5 shadow-sm space-y-4">
          <div className="flex items-center justify-between">
            <div>
              <h3 className="font-bold text-sm text-slate-900 flex items-center gap-2">
                <Calendar className="w-4 h-4 text-blue-600" />
                Daily Sales Breakdown
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">Counter and online revenue distribution per day</p>
            </div>
            <span className="text-xs font-semibold text-slate-400">{byDay.length} days</span>
          </div>

          <div className="overflow-x-auto rounded-xl border border-slate-100 max-h-[300px] overflow-y-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 text-slate-600 font-bold uppercase text-[10px] tracking-wider sticky top-0 border-b border-slate-200">
                <tr>
                  <th className="py-3 px-4">Date</th>
                  <th className="py-3 px-4 text-right">Counter Sales</th>
                  <th className="py-3 px-4 text-right">Online Orders</th>
                  <th className="py-3 px-4 text-right">Refunds</th>
                  <th className="py-3 px-4 text-right">Net Sales</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {byDay.map((d: any) => {
                  const net = Math.max(0, (d.counter || 0) + (d.online || 0) - (d.refunds || 0));
                  return (
                    <tr key={d.date} className="hover:bg-slate-50/70 transition-colors">
                      <td className="py-3 px-4 font-bold text-slate-800">{d.date}</td>
                      <td className="py-3 px-4 text-right font-mono text-slate-600">{rupees(d.counter)}</td>
                      <td className="py-3 px-4 text-right font-mono text-slate-600">{rupees(d.online)}</td>
                      <td className="py-3 px-4 text-right font-mono text-rose-600">
                        {d.refunds > 0 ? `-${rupees(d.refunds)}` : "—"}
                      </td>
                      <td className="py-3 px-4 text-right font-mono font-extrabold text-slate-900">
                        {rupees(net)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* 6. Recent Bills & Transactions (Scrollable with Clickable Details Popup) */}
      <div className="bg-white border border-slate-200/90 rounded-2xl p-5 shadow-sm space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h3 className="font-bold text-base text-slate-900 flex items-center gap-2">
              <Receipt className="w-4 h-4 text-emerald-600" />
              Recent Bills & Transactions
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Click any bill to view complete itemized receipt, taxes, and payment confirmation.
            </p>
          </div>

          <div className="flex items-center gap-3">
            <div className="relative w-full sm:w-64">
              <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
              <Input
                placeholder="Search bill ID, product, or mode..."
                value={billSearch}
                onChange={(e) => setBillSearch(e.target.value)}
                className="pl-9 h-9 text-xs bg-slate-50/70 border-slate-200"
              />
            </div>
            <Badge variant="outline" className="text-xs px-2.5 py-1 text-slate-500 font-semibold shrink-0">
              {filteredSales.length} bills
            </Badge>
          </div>
        </div>

        {/* Scrollable Bills Table */}
        <div className="overflow-x-auto rounded-xl border border-slate-100 max-h-[440px] overflow-y-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 text-slate-600 font-bold uppercase text-[10px] tracking-wider sticky top-0 border-b border-slate-200 z-10">
              <tr>
                <th className="py-3 px-4">Bill #</th>
                <th className="py-3 px-4">Time</th>
                <th className="py-3 px-4">Items</th>
                <th className="py-3 px-4">Payment</th>
                <th className="py-3 px-4">Cashier</th>
                <th className="py-3 px-4 text-right">Amount</th>
                <th className="py-3 px-4 text-center">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loadingBills ? (
                <tr>
                  <td colSpan={7} className="py-12 text-center text-slate-400">
                    <RefreshCw className="w-5 h-5 animate-spin mx-auto mb-2 text-emerald-600" />
                    Loading bills...
                  </td>
                </tr>
              ) : filteredSales.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-12 text-center text-slate-400">
                    No transactions match the search filter.
                  </td>
                </tr>
              ) : (
                filteredSales.map((sale: any) => {
                  const billNo = (sale.client_txn_id || sale.id).slice(-6).toUpperCase();
                  const timeStr = sale.sold_at || sale.created_at;
                  const dateFormatted = timeStr
                    ? new Date(timeStr).toLocaleString("en-IN", {
                        month: "short",
                        day: "numeric",
                        hour: "2-digit",
                        minute: "2-digit",
                      })
                    : "—";

                  const itemsCount = sale.items?.length || 0;
                  const firstItemName = sale.items?.[0]?.product_name;

                  return (
                    <tr
                      key={sale.id}
                      onClick={() => setSelectedSale(sale)}
                      className="hover:bg-emerald-50/40 cursor-pointer transition-colors group"
                    >
                      <td className="py-3 px-4 font-mono font-bold text-slate-900 group-hover:text-emerald-700">
                        #{billNo}
                      </td>
                      <td className="py-3 px-4 text-slate-500 text-[11px] whitespace-nowrap">
                        {dateFormatted}
                      </td>
                      <td className="py-3 px-4 max-w-[200px] truncate">
                        <span className="font-medium text-slate-800">
                          {itemsCount} {itemsCount === 1 ? "item" : "items"}
                        </span>
                        {firstItemName && (
                          <span className="text-[11px] text-slate-400 block truncate">
                            {firstItemName}
                            {itemsCount > 1 ? ` +${itemsCount - 1} more` : ""}
                          </span>
                        )}
                      </td>
                      <td className="py-3 px-4">
                        <div className="flex items-center gap-1.5">
                          {getModeIcon(sale.payment_mode || "cash")}
                          <span className="capitalize font-medium text-slate-700 text-xs">
                            {sale.payment_mode || "Cash"}
                          </span>
                        </div>
                      </td>
                      <td className="py-3 px-4 text-slate-500 text-xs">
                        {sale.cashier_user_name || sale.cashier_id?.slice(-4) || "Staff"}
                      </td>
                      <td className="py-3 px-4 text-right font-mono font-extrabold text-sm text-slate-900">
                        {rupees(sale.total_paise)}
                      </td>
                      <td className="py-3 px-4 text-center">
                        <span className="inline-flex items-center gap-1 text-[11px] font-bold text-emerald-700 group-hover:underline">
                          View
                          <ChevronRight className="w-3.5 h-3.5" />
                        </span>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* 7. Detailed Bill Receipt Modal Popup */}
      <Dialog open={Boolean(selectedSale)} onOpenChange={(open) => !open && setSelectedSale(null)}>
        <DialogContent className="max-w-md sm:max-w-lg p-0 overflow-hidden rounded-2xl bg-white border border-slate-200">
          {selectedSale && (
            <div>
              {/* Receipt Header */}
              <div className="bg-slate-900 text-white p-5 space-y-1">
                <div className="flex items-center justify-between">
                  <span className="text-xs uppercase tracking-wider font-semibold text-emerald-400">
                    Tax Invoice / Bill
                  </span>
                  <Badge className="bg-emerald-500/20 text-emerald-300 border-emerald-400/30 text-[10px] font-bold uppercase">
                    {selectedSale.status || "COMPLETED"}
                  </Badge>
                </div>
                <h3 className="text-xl font-mono font-extrabold tracking-tight">
                  #{(selectedSale.client_txn_id || selectedSale.id).slice(-8).toUpperCase()}
                </h3>
                <div className="flex items-center gap-3 text-xs text-slate-300 pt-1">
                  <span className="flex items-center gap-1">
                    <Clock className="w-3.5 h-3.5 text-slate-400" />
                    {selectedSale.sold_at || selectedSale.created_at
                      ? new Date(selectedSale.sold_at || selectedSale.created_at).toLocaleString("en-IN")
                      : "—"}
                  </span>
                  <span>•</span>
                  <span className="capitalize flex items-center gap-1">
                    {getModeIcon(selectedSale.payment_mode || "cash")}
                    {selectedSale.payment_mode || "Cash"}
                  </span>
                </div>
              </div>

              {/* Receipt Items List (Scrollable) */}
              <div className="p-5 space-y-4 max-h-[380px] overflow-y-auto">
                <div className="text-xs font-bold text-slate-400 uppercase tracking-wider">
                  Purchased Items ({selectedSale.items?.length || 0})
                </div>

                <div className="divide-y divide-slate-100">
                  {(selectedSale.items || []).map((it: any, i: number) => (
                    <div key={i} className="py-2.5 flex justify-between items-start">
                      <div>
                        <span className="font-bold text-slate-800 block text-xs">{it.product_name}</span>
                        <span className="text-[11px] text-slate-500">
                          {it.qty} {it.unit || "pc"} × {rupees(it.unit_price_paise)}
                        </span>
                      </div>
                      <span className="font-mono font-bold text-slate-900 text-sm">
                        {rupees(it.line_total_paise)}
                      </span>
                    </div>
                  ))}
                </div>

                {/* Bill Summary Breakdown */}
                <div className="bg-slate-50 p-4 rounded-xl space-y-2 text-xs">
                  <div className="flex justify-between text-slate-600">
                    <span>Items Subtotal</span>
                    <span className="font-mono">{rupees(selectedSale.items_total_paise || selectedSale.total_paise)}</span>
                  </div>
                  {Boolean(selectedSale.discount_paise) && (
                    <div className="flex justify-between text-emerald-700">
                      <span>Discount</span>
                      <span className="font-mono">-{rupees(selectedSale.discount_paise)}</span>
                    </div>
                  )}
                  {Boolean(selectedSale.round_off_paise) && (
                    <div className="flex justify-between text-slate-500 text-[11px]">
                      <span>Round Off</span>
                      <span className="font-mono">{rupees(selectedSale.round_off_paise)}</span>
                    </div>
                  )}
                  <div className="pt-2 border-t border-slate-200 flex justify-between font-extrabold text-slate-900 text-sm">
                    <span>Grand Total</span>
                    <span className="font-mono">{rupees(selectedSale.total_paise)}</span>
                  </div>
                </div>

                {selectedSale.payment_ref && (
                  <div className="text-[11px] text-slate-500 bg-slate-50 p-3 rounded-lg border border-slate-200">
                    <span className="font-semibold text-slate-700 block">Payment Reference:</span>
                    <code className="text-slate-600">{selectedSale.payment_ref}</code>
                  </div>
                )}
              </div>

              {/* Receipt Footer */}
              <div className="p-4 bg-slate-50 border-t border-slate-200 flex justify-end">
                <Button variant="outline" size="sm" onClick={() => setSelectedSale(null)} className="text-xs">
                  Close
                </Button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
