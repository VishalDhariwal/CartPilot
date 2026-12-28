import React, { useState, useEffect, useCallback, useMemo } from "react";
import { Link, useLocation } from "wouter";
import {
  IndianRupee,
  CalendarCheck,
  TrendingUp,
  Receipt,
  Truck,
  RotateCcw,
  FileSpreadsheet,
  BookOpen,
  Plus,
  Trash2,
  Phone,
  MessageCircle,
  Download,
  AlertCircle,
  CheckCircle2,
  Lock,
  Share2,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { platformApi } from "@/lib/api/platform";
import { useActiveStoreId } from "@/lib/activeStore";
import { useStaffAuth, hasRole } from "@/contexts/AuthContext";
import { rupees, formatQty } from "@/lib/pricing";
import { toast } from "sonner";

export default function MoneyPage() {
  const storeId = useActiveStoreId();
  const { staff, stores } = useStaffAuth();
  const activeStore = stores.find((s) => s.id === storeId);
  const role = activeStore?.role;
  const isOwner = hasRole(role, "owner");
  const isOwnerOrManager = hasRole(role, "manager");

  const getInitialTab = () => {
    const params = new URLSearchParams(window.location.search);
    const t = params.get("tab");
    if (t === "close" || t === "close_day") return "close_day";
    if (t === "dues" || t === "supplier_dues") return "supplier_dues";
    if (t && ["sales", "profit", "expenses", "returns", "gst", "udhaar"].includes(t)) return t;
    return "close_day";
  };

  const [activeTab, setActiveTab] = useState(getInitialTab);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const t = params.get("tab");
    if (t === "close" || t === "close_day") setActiveTab("close_day");
    else if (t === "dues" || t === "supplier_dues") setActiveTab("supplier_dues");
    else if (t && ["sales", "profit", "expenses", "returns", "gst", "udhaar"].includes(t)) setActiveTab(t);
  }, []);

  // 8.1 Close Day State
  const [closingDate, setClosingDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [dayClosePreview, setDayClosePreview] = useState<any>(null);
  const [loadingDayClose, setLoadingDayClose] = useState(false);
  const [pastClosings, setPastClosings] = useState<any[]>([]);

  // Note Counter State
  const [noteCounterOpen, setNoteCounterOpen] = useState(false);
  const [noteCounts, setNoteCounts] = useState<Record<number, number>>({
    500: 0,
    200: 0,
    100: 0,
    50: 0,
    20: 0,
    10: 0,
    1: 0, // coins
  });

  const [countedCashRupees, setCountedCashRupees] = useState("");
  const [keptInDrawerRupees, setKeptInDrawerRupees] = useState("2000");
  const [closeNote, setCloseNote] = useState("");
  const [openingCashRupees, setOpeningCashRupees] = useState("");
  const [submittingClose, setSubmittingClose] = useState(false);

  // 8.2 Sales State
  const [salesRange, setSalesRange] = useState<"today" | "week" | "month">("today");
  const [salesData, setSalesData] = useState<any>(null);
  const [loadingSales, setLoadingSales] = useState(false);

  // 8.3 Profit State
  const [profitData, setProfitData] = useState<any>(null);
  const [loadingProfit, setLoadingProfit] = useState(false);

  // 8.4 Expenses State
  const [expenses, setExpenses] = useState<any[]>([]);
  const [expenseAddOpen, setExpenseAddOpen] = useState(false);
  const [expenseAmountRupees, setExpenseAmountRupees] = useState("");
  const [expenseCategory, setExpenseCategory] = useState("tea_snacks");
  const [expensePaidFrom, setExpensePaidFrom] = useState("cash");
  const [expenseNote, setExpenseNote] = useState("");
  const [expenseDate, setExpenseDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [submittingExpense, setSubmittingExpense] = useState(false);

  // 8.5 Supplier Dues State
  const [supplierDues, setSupplierDues] = useState<any[]>([]);
  const [paySupplierOpen, setPaySupplierOpen] = useState(false);
  const [selectedSupplier, setSelectedSupplier] = useState<any | null>(null);
  const [payAmountRupees, setPayAmountRupees] = useState("");
  const [payMode, setPayMode] = useState<"cash" | "upi" | "bank" | "cheque">("cash");
  const [payRef, setPayRef] = useState("");
  const [submittingPayment, setSubmittingPayment] = useState(false);

  // 8.7 Returns State
  const [returnsList, setReturnsList] = useState<any[]>([]);

  // 8.8 GST State
  const [gstMonth, setGstMonth] = useState(() => new Date().toISOString().slice(0, 7));
  const [gstData, setGstData] = useState<any>(null);

  // Load Day Close
  const loadDayClose = useCallback(async () => {
    if (!storeId) return;
    setLoadingDayClose(true);
    try {
      const [closeRes, pastRes] = await Promise.allSettled([
        platformApi.getDayClose(storeId, closingDate),
        platformApi.getDayCloses(storeId),
      ]);
      if (closeRes.status === "fulfilled") {
        setDayClosePreview(closeRes.value);
        if (closeRes.value.closing) {
          setCountedCashRupees(((closeRes.value.closing.counted_cash_paise || 0) / 100).toString());
          setKeptInDrawerRupees(((closeRes.value.closing.kept_in_drawer_paise || 0) / 100).toString());
          setCloseNote(closeRes.value.closing.note || "");
        } else {
          setOpeningCashRupees(((closeRes.value.opening_cash_paise || 0) / 100).toString());
        }
      }
      if (pastRes.status === "fulfilled") {
        setPastClosings(pastRes.value.closings || []);
      }
    } catch (err: any) {
      toast.error(err.message || "Failed to load day close figures");
    } finally {
      setLoadingDayClose(false);
    }
  }, [storeId, closingDate]);

  // Load Sales & Profit
  const loadSalesAndProfit = useCallback(async () => {
    if (!storeId) return;
    setLoadingSales(true);
    setLoadingProfit(true);
    try {
      const now = new Date();
      let fromDate = new Date();
      if (salesRange === "today") {
        // fromDate is today
      } else if (salesRange === "week") {
        fromDate.setDate(now.getDate() - 7);
      } else if (salesRange === "month") {
        fromDate.setDate(now.getDate() - 30);
      }
      const fromStr = fromDate.toISOString().slice(0, 10);
      const toStr = now.toISOString().slice(0, 10);

      const [sRes, pRes] = await Promise.allSettled([
        platformApi.getMoneySales(storeId, fromStr, toStr),
        platformApi.getMoneyProfit(storeId, fromStr, toStr),
      ]);
      if (sRes.status === "fulfilled") setSalesData(sRes.value);
      if (pRes.status === "fulfilled") setProfitData(pRes.value);
    } finally {
      setLoadingSales(false);
      setLoadingProfit(false);
    }
  }, [storeId, salesRange]);

  // Load Expenses, Supplier Dues, Returns, GST
  const loadOtherMoney = useCallback(async () => {
    if (!storeId) return;
    try {
      const [expRes, supRes, retRes, gstRes] = await Promise.allSettled([
        platformApi.getExpenses(storeId),
        platformApi.getSupplierDues(storeId),
        platformApi.getMoneyReturns(storeId),
        platformApi.getGst(storeId, gstMonth),
      ]);
      if (expRes.status === "fulfilled") setExpenses(expRes.value.expenses || []);
      if (supRes.status === "fulfilled") setSupplierDues(supRes.value.dues || []);
      if (retRes.status === "fulfilled") setReturnsList(retRes.value.returns || []);
      if (gstRes.status === "fulfilled") setGstData(gstRes.value);
    } catch {}
  }, [storeId, gstMonth]);

  useEffect(() => {
    loadDayClose();
  }, [loadDayClose]);

  useEffect(() => {
    loadSalesAndProfit();
  }, [loadSalesAndProfit]);

  useEffect(() => {
    loadOtherMoney();
  }, [loadOtherMoney]);

  // Note Counter Total
  const calculatedNoteTotal = useMemo(() => {
    return (
      (noteCounts[500] || 0) * 500 +
      (noteCounts[200] || 0) * 200 +
      (noteCounts[100] || 0) * 100 +
      (noteCounts[50] || 0) * 50 +
      (noteCounts[20] || 0) * 20 +
      (noteCounts[10] || 0) * 10 +
      (noteCounts[1] || 0)
    );
  }, [noteCounts]);

  const applyNoteCounter = () => {
    setCountedCashRupees(calculatedNoteTotal.toString());
    setNoteCounterOpen(false);
  };

  // Live Difference
  const liveDifferencePaise = useMemo(() => {
    if (!dayClosePreview) return 0;
    const countedPaise = Math.round(parseFloat(countedCashRupees || "0") * 100);
    const expectedPaise = dayClosePreview.expected_cash_paise || 0;
    return countedPaise - expectedPaise;
  }, [dayClosePreview, countedCashRupees]);

  const handleCloseDay = async () => {
    if (!storeId) return;
    const countedPaise = Math.round(parseFloat(countedCashRupees || "0") * 100);
    const keptPaise = Math.round(parseFloat(keptInDrawerRupees || "0") * 100);
    const openingPaise = openingCashRupees ? Math.round(parseFloat(openingCashRupees) * 100) : undefined;

    if (Math.abs(liveDifferencePaise) > 10000 && !closeNote.trim()) {
      toast.error("Please provide a note explaining the cash difference (> ₹100)");
      return;
    }

    setSubmittingClose(true);
    try {
      await platformApi.submitDayClose(storeId, {
        business_date: closingDate,
        counted_cash_paise: countedPaise,
        kept_in_drawer_paise: keptPaise,
        opening_cash_paise: openingPaise,
        note: closeNote.trim(),
      });
      toast.success("Day closed successfully. Cash record frozen.");
      await loadDayClose();
    } catch (err: any) {
      toast.error(err.message || "Failed to close the day");
    } finally {
      setSubmittingClose(false);
    }
  };

  const handleReopen = async (id: string) => {
    if (!storeId || !isOwner) return;
    try {
      await platformApi.reopenDayClose(storeId, id);
      toast.success("Day closing reopened for corrections");
      await loadDayClose();
    } catch (err: any) {
      toast.error(err.message || "Failed to reopen day closing");
    }
  };

  const handleAddExpense = async () => {
    if (!storeId) return;
    const amt = parseFloat(expenseAmountRupees);
    if (isNaN(amt) || amt <= 0) {
      toast.error("Please enter a valid expense amount");
      return;
    }

    setSubmittingExpense(true);
    try {
      await platformApi.createExpense(storeId, {
        spent_on: expenseDate,
        category: expenseCategory,
        amount_paise: Math.round(amt * 100),
        paid_from: expensePaidFrom,
        note: expenseNote.trim(),
      });
      toast.success("Expense recorded");
      setExpenseAddOpen(false);
      setExpenseAmountRupees("");
      setExpenseNote("");
      await Promise.all([loadOtherMoney(), loadDayClose()]);
    } catch (err: any) {
      toast.error(err.message || "Failed to record expense");
    } finally {
      setSubmittingExpense(false);
    }
  };

  const handleDeleteExpense = async (id: string) => {
    if (!storeId || !isOwner) return;
    try {
      await platformApi.deleteExpense(storeId, id);
      toast.success("Expense deleted");
      await Promise.all([loadOtherMoney(), loadDayClose()]);
    } catch (err: any) {
      toast.error(err.message || "Failed to delete expense");
    }
  };

  const handleRecordSupplierPayment = async () => {
    if (!storeId || !selectedSupplier) return;
    const amt = parseFloat(payAmountRupees);
    if (isNaN(amt) || amt <= 0) {
      toast.error("Please enter a valid payment amount");
      return;
    }

    setSubmittingPayment(true);
    try {
      await platformApi.createSupplierPayment(storeId, {
        supplier_id: selectedSupplier.supplier_id,
        amount_paise: Math.round(amt * 100),
        paid_from: payMode,
        paid_on: new Date().toISOString().slice(0, 10),
        reference: payRef.trim(),
      });
      toast.success(`Payment recorded to ${selectedSupplier.supplier_name}`);
      setPaySupplierOpen(false);
      setPayAmountRupees("");
      setPayRef("");
      setSelectedSupplier(null);
      await Promise.all([loadOtherMoney(), loadDayClose()]);
    } catch (err: any) {
      toast.error(err.message || "Failed to record payment");
    } finally {
      setSubmittingPayment(false);
    }
  };

  const handleDownloadGstCsv = () => {
    if (!storeId) return;
    window.open(`/api/stores/${storeId}/money/gst?month=${gstMonth}&format=csv`, "_blank");
  };

  const isClosed = Boolean(dayClosePreview?.closing && dayClosePreview.closing.status === "closed");

  return (
    <div className="space-y-5">
      {/* Page Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-display font-extrabold text-slate-900 tracking-tight">
            Money & Accounts
          </h1>
          <p className="text-xs sm:text-sm text-slate-500">
            Reconcile daily cash, track honest profit, monitor supplier dues, and export GST summaries.
          </p>
        </div>
      </div>

      {/* Tabs */}
      <Tabs value={activeTab} onValueChange={setActiveTab} className="w-full">
        <TabsList className="flex flex-wrap h-auto p-1 bg-slate-200/70 rounded-xl gap-1">
          <TabsTrigger value="close_day" className="h-9 text-xs sm:text-sm font-bold">
            Close the day
          </TabsTrigger>
          <TabsTrigger value="sales" className="h-9 text-xs sm:text-sm font-bold">
            Sales
          </TabsTrigger>
          <TabsTrigger value="profit" className="h-9 text-xs sm:text-sm font-bold">
            Profit
          </TabsTrigger>
          <TabsTrigger value="expenses" className="h-9 text-xs sm:text-sm font-bold">
            Expenses
          </TabsTrigger>
          <TabsTrigger value="supplier_dues" className="h-9 text-xs sm:text-sm font-bold">
            Supplier dues
          </TabsTrigger>
          <TabsTrigger value="returns" className="h-9 text-xs sm:text-sm font-bold">
            Returns
          </TabsTrigger>
          <TabsTrigger value="gst" className="h-9 text-xs sm:text-sm font-bold">
            GST export
          </TabsTrigger>
          <TabsTrigger value="udhaar" className="h-9 text-xs sm:text-sm font-bold">
            Udhaar
          </TabsTrigger>
        </TabsList>

        {/* ============================================================== */}
        {/* TAB 8.1: Close The Day                                         */}
        {/* ============================================================== */}
        <TabsContent value="close_day" className="space-y-5 pt-3">
          <div className="bg-white border border-slate-200 rounded-2xl p-5 shadow-sm space-y-5">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-100 pb-4">
              <div>
                <h3 className="font-extrabold text-base text-slate-900">
                  {isClosed ? "Day Closed & Reconciled" : "Reconcile Cash Drawer"}
                </h3>
                <p className="text-xs text-slate-500">
                  {isClosed
                    ? `Closed by ${dayClosePreview?.closing?.closed_by || "Store Staff"} on ${closingDate}`
                    : "Check counted cash against counter sales, expenses, and supplier payouts."}
                </p>
              </div>

              <div className="flex items-center gap-2">
                <Input
                  type="date"
                  value={closingDate}
                  onChange={(e) => setClosingDate(e.target.value)}
                  className="w-40 text-xs h-9"
                />
              </div>
            </div>

            {loadingDayClose ? (
              <div className="h-48 bg-slate-100 rounded-xl animate-pulse" />
            ) : (
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                {/* Left Column: Calculation Breakdown */}
                <div className="space-y-2 text-xs">
                  <div className="flex justify-between py-1.5 border-b border-slate-100">
                    <span className="text-slate-600">Opening cash</span>
                    <span className="font-mono font-bold text-slate-900">
                      {rupees(dayClosePreview?.opening_cash_paise || 0)}
                    </span>
                  </div>
                  <div className="flex justify-between py-1.5 border-b border-slate-100 text-emerald-700">
                    <span>+ Cash sales (Counter)</span>
                    <span className="font-mono font-bold">
                      {rupees(dayClosePreview?.cash_sales_paise || 0)}
                    </span>
                  </div>
                  <div className="flex justify-between py-1.5 border-b border-slate-100 text-emerald-700">
                    <span>+ Cash from online orders (Pay at store)</span>
                    <span className="font-mono font-bold">
                      {rupees(dayClosePreview?.cash_from_online_paise || 0)}
                    </span>
                  </div>
                  <div className="flex justify-between py-1.5 border-b border-slate-100 text-rose-700">
                    <span>− Cash refunds</span>
                    <span className="font-mono font-bold">
                      {rupees(dayClosePreview?.cash_refunds_paise || 0)}
                    </span>
                  </div>
                  <div className="flex justify-between py-1.5 border-b border-slate-100 text-rose-700">
                    <span>− Cash expenses</span>
                    <span className="font-mono font-bold">
                      {rupees(dayClosePreview?.cash_expenses_paise || 0)}
                    </span>
                  </div>
                  <div className="flex justify-between py-1.5 border-b border-slate-100 text-rose-700">
                    <span>− Cash paid to suppliers</span>
                    <span className="font-mono font-bold">
                      {rupees(dayClosePreview?.cash_supplier_payments_paise || 0)}
                    </span>
                  </div>

                  <div className="flex justify-between py-2.5 bg-slate-50 px-3 rounded-xl text-sm font-extrabold text-slate-900 border border-slate-200 mt-2">
                    <span>= Expected cash in drawer</span>
                    <span className="font-mono">
                      {rupees(dayClosePreview?.expected_cash_paise || 0)}
                    </span>
                  </div>

                  {/* Informational digital receipts */}
                  <div className="pt-3 space-y-1 text-slate-500">
                    <div className="flex justify-between text-[11px]">
                      <span>UPI received (info)</span>
                      <span className="font-mono font-semibold">
                        {rupees(dayClosePreview?.upi_paise || 0)}
                      </span>
                    </div>
                    <div className="flex justify-between text-[11px]">
                      <span>Card received (info)</span>
                      <span className="font-mono font-semibold">
                        {rupees(dayClosePreview?.card_paise || 0)}
                      </span>
                    </div>
                    <div className="flex justify-between text-[11px]">
                      <span>Paid online via website (info)</span>
                      <span className="font-mono font-semibold">
                        {rupees(dayClosePreview?.online_paid_paise || 0)}
                      </span>
                    </div>
                  </div>
                </div>

                {/* Right Column: Counting & Reconciliation */}
                <div className="p-4 bg-slate-50 border border-slate-200 rounded-xl space-y-4">
                  {isClosed ? (
                    <div className="space-y-3">
                      <div className="flex items-center gap-2 text-emerald-800 bg-emerald-100 px-3 py-2 rounded-xl text-xs font-bold">
                        <CheckCircle2 className="w-4 h-4" />
                        This day is closed. Figures are frozen.
                      </div>
                      <div className="space-y-1.5 text-xs">
                        <div className="flex justify-between py-1">
                          <span className="text-slate-600">Counted cash</span>
                          <span className="font-bold font-mono">
                            {rupees(dayClosePreview.closing.counted_cash_paise)}
                          </span>
                        </div>
                        <div className="flex justify-between py-1">
                          <span className="text-slate-600">Difference</span>
                          <span
                            className={`font-bold font-mono ${
                              dayClosePreview.closing.difference_paise === 0
                                ? "text-emerald-700"
                                : "text-amber-700"
                            }`}
                          >
                            {dayClosePreview.closing.difference_paise >= 0 ? "+" : ""}
                            {rupees(dayClosePreview.closing.difference_paise)}
                          </span>
                        </div>
                        <div className="flex justify-between py-1">
                          <span className="text-slate-600">Kept for tomorrow</span>
                          <span className="font-bold font-mono">
                            {rupees(dayClosePreview.closing.kept_in_drawer_paise)}
                          </span>
                        </div>
                        {dayClosePreview.closing.note && (
                          <div className="p-2 bg-white rounded-lg text-slate-700 text-xs border border-slate-200">
                            <strong>Note:</strong> {dayClosePreview.closing.note}
                          </div>
                        )}
                      </div>

                      {isOwner && (
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => handleReopen(dayClosePreview.closing.id)}
                          className="w-full text-xs font-bold text-slate-700"
                        >
                          Reopen day closing
                        </Button>
                      )}
                    </div>
                  ) : (
                    <div className="space-y-3 text-xs">
                      <div>
                        <div className="flex items-center justify-between mb-1">
                          <Label className="font-bold text-slate-700">Counted cash in drawer (₹)</Label>
                          <button
                            type="button"
                            onClick={() => setNoteCounterOpen(true)}
                            className="text-[11px] font-bold text-teal-700 hover:underline"
                          >
                            Use note counter
                          </button>
                        </div>
                        <Input
                          type="number"
                          step="any"
                          placeholder="e.g. 8450"
                          value={countedCashRupees}
                          onChange={(e) => setCountedCashRupees(e.target.value)}
                          className="font-mono text-base font-extrabold h-10 bg-white"
                        />
                      </div>

                      {/* Difference display */}
                      <div
                        className={`p-2.5 rounded-xl border flex items-center justify-between text-xs font-bold ${
                          Math.abs(liveDifferencePaise) <= 1000
                            ? "bg-emerald-50 border-emerald-200 text-emerald-800"
                            : Math.abs(liveDifferencePaise) <= 10000
                            ? "bg-amber-50 border-amber-200 text-amber-800"
                            : "bg-rose-50 border-rose-200 text-rose-800"
                        }`}
                      >
                        <span>Difference:</span>
                        <span className="font-mono text-sm">
                          {liveDifferencePaise >= 0 ? "+" : ""}
                          {rupees(liveDifferencePaise)}
                          {liveDifferencePaise === 0
                            ? " (Exact match)"
                            : liveDifferencePaise > 0
                            ? " (Excess)"
                            : " (Short)"}
                        </span>
                      </div>

                      <div>
                        <Label className="font-bold text-slate-700">Keeping in drawer for tomorrow (₹)</Label>
                        <Input
                          type="number"
                          step="any"
                          value={keptInDrawerRupees}
                          onChange={(e) => setKeptInDrawerRupees(e.target.value)}
                          className="font-mono text-xs h-9 bg-white mt-1"
                        />
                      </div>

                      <div>
                        <Label className="font-bold text-slate-700">
                          Note {Math.abs(liveDifferencePaise) > 10000 && <span className="text-rose-600">* (Required)</span>}
                        </Label>
                        <Input
                          placeholder="e.g. ₹40 coins kept aside, counted with Ramesh..."
                          value={closeNote}
                          onChange={(e) => setCloseNote(e.target.value)}
                          className="text-xs h-9 bg-white mt-1"
                        />
                      </div>

                      <Button
                        onClick={handleCloseDay}
                        disabled={submittingClose || !countedCashRupees}
                        className="w-full bg-teal-700 hover:bg-teal-800 text-white font-bold h-10 mt-2 shadow-sm"
                      >
                        Confirm & Close the Day
                      </Button>
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* Past Closings List */}
          <div className="bg-white border border-slate-200 rounded-2xl p-5 shadow-sm space-y-3">
            <h4 className="font-bold text-sm text-slate-900">Past Closings</h4>
            {pastClosings.length === 0 ? (
              <p className="text-xs text-slate-400 py-4 text-center">No past day closings recorded yet.</p>
            ) : (
              <div className="divide-y divide-slate-100 text-xs">
                {pastClosings.map((c: any) => (
                  <div key={c.id} className="py-2.5 flex items-center justify-between">
                    <div>
                      <span className="font-bold text-slate-900 block font-mono">{c.business_date}</span>
                      <span className="text-[11px] text-slate-500">
                        Closed by {c.closed_by || "Staff"} · Kept {rupees(c.kept_in_drawer_paise)}
                      </span>
                    </div>
                    <div className="text-right font-mono">
                      <span className="block font-bold text-slate-900">{rupees(c.counted_cash_paise)}</span>
                      <span
                        className={`text-[11px] font-semibold ${
                          c.difference_paise === 0 ? "text-emerald-700" : "text-amber-700"
                        }`}
                      >
                        diff: {c.difference_paise >= 0 ? "+" : ""}
                        {rupees(c.difference_paise)}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </TabsContent>

        {/* ============================================================== */}
        {/* TAB 8.2: Sales                                                 */}
        {/* ============================================================== */}
        <TabsContent value="sales" className="space-y-5 pt-3">
          <div className="flex gap-2">
            <Button
              size="sm"
              variant={salesRange === "today" ? "default" : "outline"}
              onClick={() => setSalesRange("today")}
              className="text-xs font-bold"
            >
              Today
            </Button>
            <Button
              size="sm"
              variant={salesRange === "week" ? "default" : "outline"}
              onClick={() => setSalesRange("week")}
              className="text-xs font-bold"
            >
              This week
            </Button>
            <Button
              size="sm"
              variant={salesRange === "month" ? "default" : "outline"}
              onClick={() => setSalesRange("month")}
              className="text-xs font-bold"
            >
              This month
            </Button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div className="kpi-card border rounded-2xl p-5 transition-colors">
              <span className="text-xs font-semibold text-slate-500 block">Total Sales</span>
              <div className="text-2xl sm:text-3xl font-extrabold text-slate-900 mt-1 tabular-nums">
                {salesData ? rupees(salesData.totals?.sales_paise || 0) : "—"}
              </div>
            </div>
            <div className="kpi-card border rounded-2xl p-5 transition-colors">
              <span className="text-xs font-semibold text-slate-500 block">Bills</span>
              <div className="text-2xl sm:text-3xl font-extrabold text-slate-900 mt-1 tabular-nums">
                {salesData?.totals?.bills ?? 0}
              </div>
            </div>
            <div className="kpi-card border rounded-2xl p-5 transition-colors">
              <span className="text-xs font-semibold text-slate-500 block">Average Bill</span>
              <div className="text-2xl sm:text-3xl font-extrabold text-slate-900 mt-1 tabular-nums">
                {salesData?.totals?.avg_bill_paise != null
                  ? rupees(salesData.totals.avg_bill_paise)
                  : "—"}
              </div>
            </div>
          </div>

          {/* Sales by Mode & Top items */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="bg-white border border-slate-200 rounded-2xl p-5 shadow-sm space-y-3">
              <h4 className="font-bold text-sm text-slate-900">Payment Modes</h4>
              <div className="divide-y divide-slate-100 text-xs">
                {Object.entries(salesData?.by_mode || {}).map(([mode, paise]: [string, any]) => (
                  <div key={mode} className="py-2.5 flex justify-between">
                    <span className="capitalize font-semibold text-slate-700">{mode}</span>
                    <span className="font-bold font-mono text-slate-900">{rupees(paise)}</span>
                  </div>
                ))}
              </div>
            </div>

            <div className="bg-white border border-slate-200 rounded-2xl p-5 shadow-sm space-y-3">
              <h4 className="font-bold text-sm text-slate-900">Top 10 Items by Revenue</h4>
              <div className="divide-y divide-slate-100 text-xs">
                {(salesData?.top_items || []).map((it: any, idx: number) => (
                  <div key={idx} className="py-2 flex justify-between items-center">
                    <div className="truncate mr-2">
                      <span className="font-semibold text-slate-800">{it.name}</span>
                      <span className="text-[11px] text-slate-400 ml-1.5">
                        ({formatQty(it.qty, it.unit)})
                      </span>
                    </div>
                    <span className="font-bold font-mono text-slate-900 shrink-0">
                      {rupees(it.revenue_paise)}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </TabsContent>

        {/* ============================================================== */}
        {/* TAB 8.3: Profit                                                */}
        {/* ============================================================== */}
        <TabsContent value="profit" className="space-y-5 pt-3">
          {/* Cost Coverage Banner */}
          <div className="p-4 bg-teal-50 border border-teal-200 rounded-2xl flex items-center justify-between text-xs text-teal-900">
            <div>
              <strong>Cost known for {profitData?.coverage_pct ?? 0}% of sales.</strong>
              <span className="text-teal-700 ml-1">
                Items with unknown cost are not assumed zero, so your profit numbers remain honest.
              </span>
            </div>
            <Link href="/store-admin/stock" className="font-bold text-teal-800 underline shrink-0">
              Add costs in Stock →
            </Link>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="kpi-card-featured border rounded-2xl p-5 transition-colors">
              <span className="text-xs font-semibold text-slate-500 block">Gross Profit</span>
              <div className="text-2xl sm:text-3xl font-extrabold text-slate-900 mt-1 tabular-nums">
                {profitData ? rupees(profitData.gross_profit_paise || 0) : "—"}
              </div>
              <p className="text-[11px] text-slate-500 mt-0.5">Net revenue − actual cost snapshots</p>
            </div>

            <div className="kpi-card border rounded-2xl p-5 transition-colors">
              <span className="text-xs font-semibold text-slate-500 block">Profit After Expenses</span>
              <div className="text-2xl sm:text-3xl font-extrabold text-slate-900 mt-1 tabular-nums">
                {profitData ? rupees(profitData.net_profit_paise || 0) : "—"}
              </div>
              <p className="text-[11px] text-slate-500 mt-0.5">Approx net margin</p>
            </div>
          </div>

          {/* Below Cost Alerts */}
          {profitData?.below_cost_items && profitData.below_cost_items.length > 0 && (
            <div className="bg-rose-50 border border-rose-200 rounded-2xl p-5 shadow-sm space-y-2">
              <h4 className="font-bold text-sm text-rose-900 flex items-center gap-1.5">
                <AlertCircle className="w-4 h-4 text-rose-600" />
                Items Selling Below Cost Price
              </h4>
              <div className="divide-y divide-rose-200/60 text-xs">
                {profitData.below_cost_items.map((it: any) => (
                  <div key={it.product_id} className="py-2 flex justify-between items-center">
                    <span className="font-bold text-rose-950">{it.name}</span>
                    <span className="text-rose-800">
                      Selling at {rupees(it.price_paise)} vs Cost {rupees(it.cost_paise)}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </TabsContent>

        {/* ============================================================== */}
        {/* TAB 8.4: Expenses                                              */}
        {/* ============================================================== */}
        <TabsContent value="expenses" className="space-y-4 pt-3">
          <div className="flex justify-between items-center">
            <h3 className="font-bold text-sm text-slate-900">Shop Operating Expenses</h3>
            <Button
              size="sm"
              onClick={() => setExpenseAddOpen(true)}
              className="bg-teal-700 hover:bg-teal-800 text-white text-xs font-bold gap-1"
            >
              <Plus className="w-3.5 h-3.5" />
              Add Expense
            </Button>
          </div>

          <div className="bg-white border border-slate-200 rounded-2xl shadow-sm divide-y divide-slate-100 overflow-hidden text-xs">
            {expenses.length === 0 ? (
              <p className="text-slate-400 py-8 text-center">No expenses recorded yet.</p>
            ) : (
              expenses.map((exp: any) => (
                <div key={exp.id} className="p-3.5 flex items-center justify-between">
                  <div>
                    <span className="font-bold text-slate-900 capitalize block">
                      {exp.category.replace(/_/g, " ")}
                    </span>
                    <span className="text-[11px] text-slate-500">
                      {exp.spent_on} · Paid from {exp.paid_from.toUpperCase()}{" "}
                      {exp.note ? `· ${exp.note}` : ""}
                    </span>
                  </div>
                  <div className="flex items-center gap-3">
                    <span className="font-mono font-bold text-slate-900 text-sm">
                      {rupees(exp.amount_paise)}
                    </span>
                    {isOwner && (
                      <button
                        type="button"
                        onClick={() => handleDeleteExpense(exp.id)}
                        className="text-slate-400 hover:text-rose-600 p-1"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              ))
            )}
          </div>
        </TabsContent>

        {/* ============================================================== */}
        {/* TAB 8.5: Supplier Dues                                         */}
        {/* ============================================================== */}
        <TabsContent value="supplier_dues" className="space-y-4 pt-3">
          <div className="bg-white border border-slate-200 rounded-2xl shadow-sm divide-y divide-slate-100 overflow-hidden text-xs">
            {supplierDues.length === 0 ? (
              <p className="text-slate-400 py-8 text-center">
                All suppliers are fully paid. No pending dues.
              </p>
            ) : (
              supplierDues.map((sup: any) => {
                const phoneClean = sup.phone?.replace(/\D/g, "") || "";
                return (
                  <div
                    key={sup.supplier_id}
                    className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                  >
                    <div>
                      <h4 className="font-bold text-sm text-slate-900">{sup.supplier_name}</h4>
                      <p className="text-[11px] text-slate-500 mt-0.5">
                        {sup.phone || "No phone"} · Payment terms: {sup.payment_terms_days || 15} days
                      </p>
                      {sup.next_due_date && (
                        <span className="inline-block mt-1 text-[11px] font-bold text-amber-700 bg-amber-50 px-2 py-0.5 rounded">
                          Due date: {sup.next_due_date}
                        </span>
                      )}
                    </div>

                    <div className="flex items-center gap-3">
                      <div className="text-right">
                        <span className="text-xs text-slate-400 block">Due Amount</span>
                        <span className="text-base font-extrabold text-slate-900 font-mono">
                          {rupees(sup.due_paise)}
                        </span>
                      </div>

                      <div className="flex items-center gap-1.5">
                        {phoneClean && (
                          <>
                            <a
                              href={`tel:${phoneClean}`}
                              className="p-2 rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-50"
                              title="Call"
                            >
                              <Phone className="w-3.5 h-3.5" />
                            </a>
                            <a
                              href={`https://wa.me/91${phoneClean}`}
                              target="_blank"
                              rel="noreferrer"
                              className="p-2 rounded-lg border border-slate-200 text-emerald-600 hover:bg-slate-50"
                              title="WhatsApp"
                            >
                              <MessageCircle className="w-3.5 h-3.5" />
                            </a>
                          </>
                        )}
                        <Button
                          size="sm"
                          onClick={() => {
                            setSelectedSupplier(sup);
                            setPayAmountRupees(((sup.due_paise || 0) / 100).toString());
                            setPaySupplierOpen(true);
                          }}
                          className="bg-teal-700 hover:bg-teal-800 text-white font-bold text-xs h-8"
                        >
                          Record Payment
                        </Button>
                      </div>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </TabsContent>

        {/* ============================================================== */}
        {/* TAB 8.7: Returns                                               */}
        {/* ============================================================== */}
        <TabsContent value="returns" className="space-y-4 pt-3">
          <div className="bg-white border border-slate-200 rounded-2xl shadow-sm divide-y divide-slate-100 overflow-hidden text-xs">
            {returnsList.length === 0 ? (
              <p className="text-slate-400 py-8 text-center">No cancelled bills or returns recorded.</p>
            ) : (
              returnsList.map((ret: any) => (
                <div key={ret.id} className="p-3.5 flex items-center justify-between">
                  <div>
                    <span className="font-bold text-slate-900 block">
                      Bill #{ret.sale_code || "—"} · {ret.kind?.toUpperCase()}
                    </span>
                    <span className="text-[11px] text-slate-500">
                      {ret.created_at?.slice(0, 10)} · By {ret.staff_name || "Staff"} · Mode:{" "}
                      {ret.refund_mode?.toUpperCase()}
                    </span>
                    {ret.reason && (
                      <p className="text-[11px] text-slate-600 mt-0.5">Reason: {ret.reason}</p>
                    )}
                  </div>
                  <span className="font-mono font-bold text-rose-700 text-sm">
                    {rupees(ret.refund_amount_paise)}
                  </span>
                </div>
              ))
            )}
          </div>
        </TabsContent>

        {/* ============================================================== */}
        {/* TAB 8.8: GST Export                                            */}
        {/* ============================================================== */}
        <TabsContent value="gst" className="space-y-4 pt-3">
          <div className="p-4 bg-slate-50 border border-slate-200 rounded-2xl flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
            <div>
              <h4 className="font-bold text-slate-900">Monthly Tax Summary</h4>
              <p className="text-slate-500">
                For your accountant / CA. CartPilot does not file GST.
              </p>
            </div>

            <div className="flex items-center gap-2">
              <Input
                type="month"
                value={gstMonth}
                onChange={(e) => setGstMonth(e.target.value)}
                className="w-36 text-xs h-9 bg-white"
              />
              <Button
                size="sm"
                onClick={handleDownloadGstCsv}
                className="bg-teal-700 hover:bg-teal-800 text-white font-bold text-xs h-9 gap-1"
              >
                <Download className="w-3.5 h-3.5" />
                Download CSV
              </Button>
            </div>
          </div>

          {gstData?.slabs && (
            <div className="bg-white border border-slate-200 rounded-2xl shadow-sm overflow-x-auto text-xs">
              <table className="w-full text-left min-w-[540px]">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-500 font-semibold">
                  <tr>
                    <th className="p-3">Tax Slab</th>
                    <th className="p-3 text-right">Taxable Value</th>
                    <th className="p-3 text-right">CGST</th>
                    <th className="p-3 text-right">SGST</th>
                    <th className="p-3 text-right">Total Tax</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 font-mono">
                  {gstData.slabs.map((slab: any, idx: number) => (
                    <tr key={idx}>
                      <td className="p-3 font-bold font-sans">{slab.rate}% Slab</td>
                      <td className="p-3 text-right">{rupees(slab.taxable_paise)}</td>
                      <td className="p-3 text-right">{rupees(slab.cgst_paise)}</td>
                      <td className="p-3 text-right">{rupees(slab.sgst_paise)}</td>
                      <td className="p-3 text-right font-bold text-slate-900">
                        {rupees(slab.total_tax_paise)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </TabsContent>

        {/* ============================================================== */}
        {/* TAB 8.9: Udhaar                                                */}
        {/* ============================================================== */}
        <TabsContent value="udhaar" className="space-y-4 pt-3">
          <div className="bg-white border border-slate-200 rounded-2xl p-12 text-center max-w-md mx-auto my-6 space-y-3">
            <BookOpen className="w-12 h-12 text-teal-600 mx-auto opacity-80" />
            <h3 className="font-extrabold text-base text-slate-900">Coming Soon: Customer Udhaar Book</h3>
            <p className="text-xs text-slate-500 leading-relaxed">
              Maintain customer khata balances, set credit limits, send automatic WhatsApp reminders, and settle payments at the counter.
            </p>
          </div>
        </TabsContent>
      </Tabs>

      {/* Note Counter Dialog */}
      <Dialog open={noteCounterOpen} onOpenChange={setNoteCounterOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Cash Note Counter</DialogTitle>
            <DialogDescription>
              Enter the count of each note in your drawer.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-2 py-2 text-xs">
            {[500, 200, 100, 50, 20, 10].map((denomination) => (
              <div key={denomination} className="flex items-center justify-between gap-3">
                <span className="font-mono font-bold text-slate-700 w-16">₹{denomination} ×</span>
                <Input
                  type="number"
                  min="0"
                  value={noteCounts[denomination] || ""}
                  onChange={(e) =>
                    setNoteCounts((prev) => ({
                      ...prev,
                      [denomination]: parseInt(e.target.value) || 0,
                    }))
                  }
                  className="font-mono text-center h-8"
                />
                <span className="font-mono font-bold text-slate-900 w-24 text-right">
                  = ₹{((noteCounts[denomination] || 0) * denomination).toLocaleString()}
                </span>
              </div>
            ))}

            <div className="flex items-center justify-between gap-3 pt-2 border-t border-slate-100">
              <span className="font-bold text-slate-700 w-16">Coins (₹)</span>
              <Input
                type="number"
                min="0"
                value={noteCounts[1] || ""}
                onChange={(e) =>
                  setNoteCounts((prev) => ({
                    ...prev,
                    1: parseInt(e.target.value) || 0,
                  }))
                }
                className="font-mono text-center h-8"
              />
              <span className="font-mono font-bold text-slate-900 w-24 text-right">
                = ₹{(noteCounts[1] || 0).toLocaleString()}
              </span>
            </div>

            <div className="p-3 bg-teal-50 border border-teal-200 rounded-xl flex items-center justify-between text-sm font-extrabold text-teal-900 mt-3">
              <span>Total Counted:</span>
              <span className="font-mono">₹{calculatedNoteTotal.toLocaleString()}</span>
            </div>
          </div>

          <DialogFooter className="gap-2 sm:gap-0">
            <Button variant="outline" onClick={() => setNoteCounterOpen(false)}>
              Cancel
            </Button>
            <Button onClick={applyNoteCounter} className="bg-teal-700 hover:bg-teal-800 text-white font-bold">
              Use Total (₹{calculatedNoteTotal.toLocaleString()})
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Add Expense Dialog */}
      <Dialog open={expenseAddOpen} onOpenChange={setExpenseAddOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Record Shop Expense</DialogTitle>
            <DialogDescription>
              Record rent, electricity, tea/snacks, transport or other store expenses.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-3 py-2 text-xs">
            <div className="space-y-1">
              <Label className="font-bold text-slate-700">Amount (₹)</Label>
              <Input
                type="number"
                step="any"
                placeholder="e.g. 150"
                value={expenseAmountRupees}
                onChange={(e) => setExpenseAmountRupees(e.target.value)}
                className="font-mono text-sm"
              />
            </div>

            <div className="space-y-1">
              <Label className="font-bold text-slate-700">Category</Label>
              <select
                value={expenseCategory}
                onChange={(e) => setExpenseCategory(e.target.value)}
                className="w-full h-9 rounded-md border border-slate-200 text-xs px-2.5 bg-white"
              >
                <option value="tea_snacks">Tea & snacks</option>
                <option value="electricity">Electricity bill</option>
                <option value="rent">Shop rent</option>
                <option value="salary">Staff salary</option>
                <option value="transport">Transport / Tempo</option>
                <option value="repairs">Repairs & maintenance</option>
                <option value="packaging">Packaging bags</option>
                <option value="other">Other</option>
              </select>
            </div>

            <div className="space-y-1">
              <Label className="font-bold text-slate-700">Paid from</Label>
              <select
                value={expensePaidFrom}
                onChange={(e) => setExpensePaidFrom(e.target.value)}
                className="w-full h-9 rounded-md border border-slate-200 text-xs px-2.5 bg-white"
              >
                <option value="cash">Cash (from drawer)</option>
                <option value="upi">UPI</option>
                <option value="bank">Bank transfer</option>
              </select>
            </div>

            <div className="space-y-1">
              <Label className="font-bold text-slate-700">Date</Label>
              <Input
                type="date"
                value={expenseDate}
                onChange={(e) => setExpenseDate(e.target.value)}
                className="text-xs"
              />
            </div>

            <div className="space-y-1">
              <Label className="font-bold text-slate-700">Note (optional)</Label>
              <Input
                placeholder="e.g. Chai for customer visit"
                value={expenseNote}
                onChange={(e) => setExpenseNote(e.target.value)}
                className="text-xs"
              />
            </div>
          </div>

          <DialogFooter className="gap-2 sm:gap-0">
            <Button variant="outline" onClick={() => setExpenseAddOpen(false)} disabled={submittingExpense}>
              Cancel
            </Button>
            <Button
              onClick={handleAddExpense}
              disabled={submittingExpense || !expenseAmountRupees}
              className="bg-teal-700 hover:bg-teal-800 text-white font-bold"
            >
              Save Expense
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Record Supplier Payment Dialog */}
      <Dialog open={paySupplierOpen} onOpenChange={setPaySupplierOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Pay Supplier · {selectedSupplier?.supplier_name}</DialogTitle>
            <DialogDescription>
              Record cash, UPI or bank payment made to this supplier.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-3 py-2 text-xs">
            <div className="space-y-1">
              <Label className="font-bold text-slate-700">Amount to pay (₹)</Label>
              <Input
                type="number"
                step="any"
                value={payAmountRupees}
                onChange={(e) => setPayAmountRupees(e.target.value)}
                className="font-mono text-sm"
              />
            </div>

            <div className="space-y-1">
              <Label className="font-bold text-slate-700">Payment mode</Label>
              <select
                value={payMode}
                onChange={(e) => setPayMode(e.target.value as any)}
                className="w-full h-9 rounded-md border border-slate-200 text-xs px-2.5 bg-white"
              >
                <option value="cash">Cash (from drawer)</option>
                <option value="upi">UPI</option>
                <option value="bank">Bank transfer / NEFT</option>
                <option value="cheque">Cheque</option>
              </select>
            </div>

            <div className="space-y-1">
              <Label className="font-bold text-slate-700">Reference / UTR / Cheque number</Label>
              <Input
                placeholder="e.g. UTR12345678"
                value={payRef}
                onChange={(e) => setPayRef(e.target.value)}
                className="text-xs font-mono"
              />
            </div>
          </div>

          <DialogFooter className="gap-2 sm:gap-0">
            <Button variant="outline" onClick={() => setPaySupplierOpen(false)} disabled={submittingPayment}>
              Cancel
            </Button>
            <Button
              onClick={handleRecordSupplierPayment}
              disabled={submittingPayment || !payAmountRupees}
              className="bg-teal-700 hover:bg-teal-800 text-white font-bold"
            >
              Confirm Payment
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
