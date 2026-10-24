import React, { useState, useEffect, useCallback, useMemo } from "react";
import { Link } from "wouter";
import {
  Search,
  RefreshCw,
  ShoppingBag,
  Clock,
  PackageCheck,
  CheckCircle2,
  AlertCircle,
  Star,
  MessageSquare,
  Phone,
  MessageCircle,
  ExternalLink,
  ChevronRight,
  ShieldCheck,
  Send,
} from "lucide-react";
import { platformApi } from "@/lib/api/platform";
import { useActiveStoreId } from "@/lib/activeStore";
import { useStaffAuth } from "@/contexts/AuthContext";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { OrderCard, StoreOrder } from "@/components/store-admin/orders/OrderCard";
import { useOrderInbox } from "@/hooks/useOrderInbox";
import { toast } from "sonner";

type TabKey = "new" | "packing" | "ready" | "done_today" | "issues" | "ratings";

interface IssueItem {
  id: string;
  order_id: string;
  short_code?: string;
  customer_name?: string;
  customer_phone?: string;
  kind: string;
  item_ids?: string[];
  affected_items?: Array<{
    id: string;
    product_name: string;
    qty: number;
    pack_label?: string;
  }>;
  message: string;
  status: "open" | "in_progress" | "resolved" | "closed";
  resolution?: "replaced" | "delivered_missing" | "apology" | "not_valid" | "other" | null;
  store_note?: string | null;
  created_at: string;
}

interface RatingItem {
  order_id: string;
  short_code?: string;
  stars: number;
  tags?: string[];
  comment?: string;
  store_reply?: string | null;
  store_replied_at?: string | null;
  created_at: string;
  customer_name?: string;
  customer_phone?: string;
}

export default function StoreOrdersBoard() {
  const storeId = useActiveStoreId();
  const { stores } = useStaffAuth();
  const activeStore = stores.find((s) => s.id === storeId);

  // Parse initial tab from URL query if present
  const initialTab = useMemo<TabKey>(() => {
    try {
      const search = window.location.search;
      const params = new URLSearchParams(search);
      const t = params.get("tab");
      if (
        t === "new" ||
        t === "packing" ||
        t === "ready" ||
        t === "done_today" ||
        t === "issues" ||
        t === "ratings"
      ) {
        return t;
      }
    } catch {
      // ignore
    }
    return "new";
  }, []);

  const [currentTab, setCurrentTab] = useState<TabKey>(initialTab);
  const [searchQuery, setSearchQuery] = useState("");
  const [orders, setOrders] = useState<StoreOrder[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  // Issues state
  const [issues, setIssues] = useState<IssueItem[]>([]);
  const [openIssuesCount, setOpenIssuesCount] = useState(0);
  const [issueStatusFilter, setIssueStatusFilter] = useState<string>("open");
  const [resolvingIssue, setResolvingIssue] = useState<IssueItem | null>(null);
  const [resolveStatus, setResolveStatus] = useState<string>("resolved");
  const [resolveResolution, setResolveResolution] = useState<string>("replaced");
  const [resolveNote, setResolveNote] = useState<string>("");
  const [submittingIssue, setSubmittingIssue] = useState(false);

  // Ratings state
  const [ratings, setRatings] = useState<RatingItem[]>([]);
  const [ratingsTotal, setRatingsTotal] = useState(0);
  const [replyingOrderId, setReplyingOrderId] = useState<string | null>(null);
  const [replyText, setReplyText] = useState("");
  const [submittingReply, setSubmittingReply] = useState(false);

  const { refresh: refreshInboxSummary, waitingCount } = useOrderInbox();

  // Load order data
  const loadOrders = useCallback(
    async (isSilent = false) => {
      if (!storeId) return;
      if (currentTab === "issues" || currentTab === "ratings") return;
      if (!isSilent) setLoading(true);
      else setRefreshing(true);

      try {
        const res = await platformApi.getStoreOrders(storeId, {
          tab: currentTab,
          search: searchQuery.trim() || undefined,
        });
        setOrders(res.orders || []);
      } catch (err: any) {
        toast.error(err.message || "Failed to load orders");
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [storeId, currentTab, searchQuery]
  );

  // Load issues data
  const loadIssues = useCallback(
    async (isSilent = false) => {
      if (!storeId) return;
      if (!isSilent) setLoading(true);
      else setRefreshing(true);

      try {
        const res = await platformApi.getStoreIssues(
          storeId,
          issueStatusFilter === "all" ? undefined : issueStatusFilter
        );
        setIssues(res.issues || []);
        if (typeof res.open_count === "number") {
          setOpenIssuesCount(res.open_count);
        }
      } catch (err: any) {
        toast.error(err.message || "Failed to load problem reports");
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [storeId, issueStatusFilter]
  );

  // Load ratings data
  const loadRatings = useCallback(
    async (isSilent = false) => {
      if (!storeId) return;
      if (!isSilent) setLoading(true);
      else setRefreshing(true);

      try {
        const res = await platformApi.getRatings(storeId);
        setRatings(res.ratings || []);
        setRatingsTotal(res.total || 0);
      } catch (err: any) {
        toast.error(err.message || "Failed to load store ratings");
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [storeId]
  );

  // Fetch issue count badge in background
  const fetchIssuesBadge = useCallback(async () => {
    if (!storeId) return;
    try {
      const res = await platformApi.getStoreIssues(storeId, "open");
      if (typeof res.open_count === "number") {
        setOpenIssuesCount(res.open_count);
      }
    } catch {
      // ignore
    }
  }, [storeId]);

  useEffect(() => {
    fetchIssuesBadge();
  }, [fetchIssuesBadge]);

  useEffect(() => {
    if (currentTab === "issues") {
      loadIssues();
    } else if (currentTab === "ratings") {
      loadRatings();
    } else {
      loadOrders();
    }
    const timer = setInterval(() => {
      if (currentTab === "issues") loadIssues(true);
      else if (currentTab === "ratings") loadRatings(true);
      else loadOrders(true);
      fetchIssuesBadge();
    }, 15000);
    return () => clearInterval(timer);
  }, [currentTab, loadOrders, loadIssues, loadRatings, fetchIssuesBadge, waitingCount]);

  const handleTransition = async (orderId: string, nextStatus: string, payload: any = {}) => {
    if (!storeId) return;
    try {
      await platformApi.transitionStoreOrder(storeId, orderId, {
        to_status: nextStatus,
        pickup_code: payload.pickup_code,
        collected_mode: payload.collected_mode,
        note: payload.note,
      });
      toast.success(`Order moved to ${nextStatus.toLowerCase().replace(/_/g, " ")}`);
      await Promise.all([loadOrders(true), refreshInboxSummary()]);
    } catch (err: any) {
      toast.error(err.message || "Failed to update order status");
      throw err;
    }
  };

  const handleCancel = async (orderId: string, reason: string) => {
    if (!storeId) return;
    try {
      await platformApi.cancelStoreOrder(storeId, orderId, reason);
      toast.success("Order cancelled");
      await Promise.all([loadOrders(true), refreshInboxSummary()]);
    } catch (err: any) {
      toast.error(err.message || "Failed to cancel order");
      throw err;
    }
  };

  // Issue actions
  const handleStartIssue = async (issue: IssueItem) => {
    if (!storeId) return;
    try {
      await platformApi.updateIssue(storeId, issue.id, {
        status: "in_progress",
      });
      toast.success("Issue marked In Progress");
      loadIssues(true);
    } catch (err: any) {
      toast.error(err.message || "Failed to update issue");
    }
  };

  const submitResolveIssue = async () => {
    if (!storeId || !resolvingIssue) return;
    setSubmittingIssue(true);
    try {
      await platformApi.updateIssue(storeId, resolvingIssue.id, {
        status: resolveStatus,
        resolution: resolveStatus === "resolved" ? resolveResolution : undefined,
        store_note: resolveNote.trim() || undefined,
      });
      toast.success("Issue status updated");
      setResolvingIssue(null);
      setResolveNote("");
      loadIssues(true);
      fetchIssuesBadge();
    } catch (err: any) {
      toast.error(err.message || "Failed to update issue");
    } finally {
      setSubmittingIssue(false);
    }
  };

  // Rating reply
  const submitRatingReply = async (orderId: string) => {
    if (!storeId || !replyText.trim()) return;
    setSubmittingReply(true);
    try {
      await platformApi.replyRating(storeId, orderId, replyText.trim());
      toast.success("Public reply saved");
      setReplyingOrderId(null);
      setReplyText("");
      loadRatings(true);
    } catch (err: any) {
      toast.error(err.message || "Failed to save reply");
    } finally {
      setSubmittingReply(false);
    }
  };

  // Filter orders by search locally
  const filteredOrders = useMemo(() => {
    if (!searchQuery.trim()) return orders;
    const q = searchQuery.toLowerCase().trim();
    return orders.filter((o) => {
      const code = o.short_code?.toLowerCase() || "";
      const name = o.customer_name?.toLowerCase() || "";
      const phone = o.customer_phone?.replace(/\D/g, "") || "";
      return code.includes(q) || name.includes(q) || phone.endsWith(q);
    });
  }, [orders, searchQuery]);

  const kindLabel = (kind: string) => {
    switch (kind) {
      case "missing_item":
        return "Missing Item";
      case "wrong_item":
        return "Wrong Item";
      case "damaged_item":
        return "Damaged Item";
      case "quality":
        return "Quality Problem";
      case "late":
        return "Late Delivery";
      default:
        return "Other Issue";
    }
  };

  return (
    <div className="space-y-5">
      {/* Page Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-display font-extrabold text-slate-900 tracking-tight">
            Online Orders
          </h1>
          <p className="text-xs sm:text-sm text-slate-500">
            Accept incoming shopper orders, track packing, handle customer issues, and reply to reviews.
          </p>
        </div>

        <div className="flex items-center gap-2">
          {currentTab !== "issues" && currentTab !== "ratings" && (
            <div className="relative w-full sm:w-64">
              <Search className="w-4 h-4 absolute left-2.5 top-2.5 text-slate-400" />
              <Input
                placeholder="Search code, name, phone..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="pl-8 text-xs h-9 bg-white"
              />
            </div>
          )}
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              if (currentTab === "issues") loadIssues(false);
              else if (currentTab === "ratings") loadRatings(false);
              else loadOrders(false);
            }}
            disabled={loading || refreshing}
            className="h-9 shrink-0 text-xs gap-1"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? "animate-spin" : ""}`} />
            <span className="hidden sm:inline">Refresh</span>
          </Button>
        </div>
      </div>

      {/* Tabs navigation */}
      <Tabs
        value={currentTab}
        onValueChange={(val) => {
          setCurrentTab(val as TabKey);
          try {
            const url = new URL(window.location.href);
            url.searchParams.set("tab", val);
            window.history.replaceState({}, "", url.toString());
          } catch {
            // ignore
          }
        }}
        className="w-full"
      >
        <TabsList className="grid grid-cols-3 sm:grid-cols-6 w-full h-auto p-1 bg-slate-200/70 rounded-xl gap-1">
          <TabsTrigger
            value="new"
            className="h-10 text-xs sm:text-sm font-bold flex items-center justify-center gap-1.5 data-[state=active]:bg-white data-[state=active]:shadow-sm rounded-lg"
          >
            <Clock className="w-4 h-4 text-amber-600" />
            <span>New</span>
            {waitingCount > 0 && (
              <span className="ml-1 px-1.5 py-0.2 rounded-full bg-rose-600 text-white text-[11px] font-extrabold animate-pulse">
                {waitingCount}
              </span>
            )}
          </TabsTrigger>

          <TabsTrigger
            value="packing"
            className="h-10 text-xs sm:text-sm font-bold flex items-center justify-center gap-1.5 data-[state=active]:bg-white data-[state=active]:shadow-sm rounded-lg"
          >
            <ShoppingBag className="w-4 h-4 text-indigo-600" />
            <span>Packing</span>
          </TabsTrigger>

          <TabsTrigger
            value="ready"
            className="h-10 text-xs sm:text-sm font-bold flex items-center justify-center gap-1.5 data-[state=active]:bg-white data-[state=active]:shadow-sm rounded-lg"
          >
            <PackageCheck className="w-4 h-4 text-emerald-600" />
            <span>Ready</span>
          </TabsTrigger>

          <TabsTrigger
            value="done_today"
            className="h-10 text-xs sm:text-sm font-bold flex items-center justify-center gap-1.5 data-[state=active]:bg-white data-[state=active]:shadow-sm rounded-lg"
          >
            <CheckCircle2 className="w-4 h-4 text-slate-500" />
            <span>Done</span>
          </TabsTrigger>

          <TabsTrigger
            value="issues"
            className="h-10 text-xs sm:text-sm font-bold flex items-center justify-center gap-1.5 data-[state=active]:bg-white data-[state=active]:shadow-sm rounded-lg"
          >
            <AlertCircle className="w-4 h-4 text-rose-600" />
            <span>Issues</span>
            {openIssuesCount > 0 && (
              <span className="ml-1 px-1.5 py-0.2 rounded-full bg-rose-600 text-white text-[11px] font-extrabold animate-pulse">
                {openIssuesCount}
              </span>
            )}
          </TabsTrigger>

          <TabsTrigger
            value="ratings"
            className="h-10 text-xs sm:text-sm font-bold flex items-center justify-center gap-1.5 data-[state=active]:bg-white data-[state=active]:shadow-sm rounded-lg"
          >
            <Star className="w-4 h-4 text-amber-500 fill-amber-500" />
            <span>Ratings</span>
          </TabsTrigger>
        </TabsList>
      </Tabs>

      {/* ------------------------------------------------------------- */}
      {/* 1. ISSUES TAB CONTENT */}
      {/* ------------------------------------------------------------- */}
      {currentTab === "issues" && (
        <div className="space-y-4">
          {/* Issue filter bar */}
          <div className="flex items-center gap-2 overflow-x-auto pb-1">
            {[
              { id: "open", label: "Open Issues" },
              { id: "in_progress", label: "In Progress" },
              { id: "resolved", label: "Resolved" },
              { id: "all", label: "All History" },
            ].map((f) => (
              <button
                key={f.id}
                type="button"
                onClick={() => setIssueStatusFilter(f.id)}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-colors ${
                  issueStatusFilter === f.id
                    ? "bg-slate-900 text-white shadow-sm"
                    : "bg-white text-slate-600 hover:bg-slate-100 border border-slate-200"
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>

          {loading ? (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {[1, 2].map((n) => (
                <div key={n} className="h-44 rounded-2xl bg-white border border-slate-200 p-5 animate-pulse" />
              ))}
            </div>
          ) : issues.length === 0 ? (
            <div className="bg-white border border-slate-200 rounded-2xl p-12 text-center max-w-md mx-auto my-6 space-y-3">
              <div className="w-12 h-12 rounded-full bg-emerald-50 text-emerald-600 grid place-items-center mx-auto text-xl">
                <ShieldCheck className="w-6 h-6" />
              </div>
              <h3 className="font-bold text-base text-slate-900">
                {issueStatusFilter === "open" ? "No open issues!" : "No problem reports found"}
              </h3>
              <p className="text-xs text-slate-500 leading-relaxed">
                When shoppers report missing, damaged, or late items on their orders, they will show here so you can call or WhatsApp them directly.
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {issues.map((iss) => {
                const phoneDigits = iss.customer_phone?.replace(/\D/g, "") || "";
                const phoneClean = phoneDigits.startsWith("91") && phoneDigits.length === 12 ? phoneDigits : `91${phoneDigits}`;
                const waText = encodeURIComponent(
                  `Namaste ${iss.customer_name || "Customer"}, this is ${activeStore?.name || "the store"} regarding the issue reported on your order #${iss.short_code || ""}.`
                );

                return (
                  <div
                    key={iss.id}
                    className="bg-white rounded-2xl border border-slate-200 p-4 shadow-sm space-y-3 flex flex-col justify-between"
                  >
                    <div>
                      {/* Issue Header */}
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-sm font-extrabold text-slate-900 bg-slate-100 px-2 py-0.5 rounded-lg">
                            #{iss.short_code || iss.order_id.slice(-4).toUpperCase()}
                          </span>
                          <span
                            className={`text-xs font-bold px-2 py-0.5 rounded-full ${
                              iss.status === "open"
                                ? "bg-rose-100 text-rose-800 animate-pulse"
                                : iss.status === "in_progress"
                                ? "bg-amber-100 text-amber-900"
                                : iss.status === "resolved"
                                ? "bg-emerald-100 text-emerald-800"
                                : "bg-slate-100 text-slate-600"
                            }`}
                          >
                            {iss.status.replace("_", " ").toUpperCase()}
                          </span>
                        </div>
                        <span className="text-[11px] text-slate-400">
                          {new Date(iss.created_at).toLocaleDateString([], {
                            month: "short",
                            day: "numeric",
                            hour: "2-digit",
                            minute: "2-digit",
                          })}
                        </span>
                      </div>

                      {/* Customer + Call / WhatsApp Bar */}
                      <div className="mt-2.5 p-2.5 bg-slate-50 rounded-xl flex items-center justify-between">
                        <div>
                          <p className="text-xs font-bold text-slate-900">{iss.customer_name || "Customer"}</p>
                          <p className="text-xs font-mono text-slate-600">{iss.customer_phone || "—"}</p>
                        </div>
                        {phoneDigits && (
                          <div className="flex items-center gap-1.5">
                            <a
                              href={`tel:${phoneDigits}`}
                              className="h-7 px-2 rounded-lg bg-teal-700 text-white hover:bg-teal-800 text-xs font-bold inline-flex items-center gap-1 shadow-sm"
                            >
                              <Phone className="w-3 h-3" /> Call
                            </a>
                            <a
                              href={`https://wa.me/${phoneClean}?text=${waText}`}
                              target="_blank"
                              rel="noreferrer"
                              className="h-7 px-2 rounded-lg bg-emerald-600 text-white hover:bg-emerald-700 text-xs font-bold inline-flex items-center gap-1 shadow-sm"
                            >
                              <MessageCircle className="w-3 h-3" /> WhatsApp
                            </a>
                          </div>
                        )}
                      </div>

                      {/* Problem Kind & Details */}
                      <div className="mt-3 space-y-2">
                        <div className="flex items-center gap-1.5">
                          <span className="text-xs font-extrabold px-2 py-0.5 rounded bg-rose-50 text-rose-700 border border-rose-200">
                            {kindLabel(iss.kind)}
                          </span>
                        </div>

                        {iss.affected_items && iss.affected_items.length > 0 && (
                          <div className="text-xs bg-slate-50 p-2 rounded-lg space-y-1">
                            <span className="text-[11px] font-semibold text-slate-500">Affected items:</span>
                            {iss.affected_items.map((it) => (
                              <div key={it.id} className="font-medium text-slate-800">
                                • {it.product_name} {it.pack_label ? `(${it.pack_label})` : ""} × {it.qty}
                              </div>
                            ))}
                          </div>
                        )}

                        <div className="text-xs text-slate-700 bg-slate-100/70 p-2.5 rounded-xl border border-slate-200/50">
                          <p className="font-semibold text-slate-500 text-[10px] uppercase tracking-wider mb-0.5">
                            Customer Message:
                          </p>
                          <p className="whitespace-pre-line">{iss.message || "No comment provided."}</p>
                        </div>

                        {/* Store Resolution Notes if any */}
                        {iss.resolution && (
                          <div className="text-xs bg-emerald-50 border border-emerald-200 p-2.5 rounded-xl space-y-1">
                            <div className="flex items-center justify-between">
                              <span className="font-bold text-emerald-900">
                                Resolution: {iss.resolution.replace("_", " ").toUpperCase()}
                              </span>
                            </div>
                            {iss.store_note && (
                              <p className="text-emerald-800 text-[11px] italic">Note: {iss.store_note}</p>
                            )}
                            {(iss.resolution === "replaced" || iss.resolution === "delivered_missing") && (
                              <div className="pt-1.5 border-t border-emerald-200/60 flex items-center justify-between">
                                <span className="text-[11px] text-emerald-800">Stock changed?</span>
                                <Link
                                  href="/store-admin/stock"
                                  className="text-[11px] font-extrabold text-teal-700 hover:underline inline-flex items-center gap-0.5"
                                >
                                  Record in Stock Ledger <ExternalLink className="w-3 h-3" />
                                </Link>
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    </div>

                    {/* Action Bar */}
                    <div className="pt-2 border-t border-slate-100 flex items-center justify-end gap-2">
                      {iss.status === "open" && (
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => handleStartIssue(iss)}
                          className="h-8 text-xs font-bold"
                        >
                          Mark In Progress
                        </Button>
                      )}
                      <Button
                        size="sm"
                        onClick={() => {
                          setResolvingIssue(iss);
                          setResolveStatus(iss.status === "resolved" ? "resolved" : "resolved");
                          setResolveResolution(iss.resolution || "replaced");
                          setResolveNote(iss.store_note || "");
                        }}
                        className="h-8 text-xs font-bold bg-teal-700 hover:bg-teal-800 text-white"
                      >
                        {iss.status === "resolved" ? "Edit Resolution" : "Resolve Issue"}
                      </Button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* Resolve Issue Dialog */}
          <Dialog open={!!resolvingIssue} onOpenChange={(open) => !open && setResolvingIssue(null)}>
            <DialogContent className="sm:max-w-md">
              <DialogHeader>
                <DialogTitle>Resolve Problem Report · #{resolvingIssue?.short_code}</DialogTitle>
                <DialogDescription>
                  Communicate with the customer first, then log the outcome here. Stock movements must be recorded separately.
                </DialogDescription>
              </DialogHeader>

              <div className="space-y-4 py-2">
                <div className="space-y-1.5">
                  <label className="text-xs font-bold text-slate-700">Status</label>
                  <Select value={resolveStatus} onValueChange={setResolveStatus}>
                    <SelectTrigger className="h-9 text-xs">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="in_progress">In Progress</SelectItem>
                      <SelectItem value="resolved">Resolved</SelectItem>
                      <SelectItem value="closed">Closed (No action)</SelectItem>
                    </SelectContent>
                  </Select>
                </div>

                {resolveStatus === "resolved" && (
                  <div className="space-y-1.5">
                    <label className="text-xs font-bold text-slate-700">Resolution Type</label>
                    <Select value={resolveResolution} onValueChange={setResolveResolution}>
                      <SelectTrigger className="h-9 text-xs">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="replaced">Replaced Item</SelectItem>
                        <SelectItem value="delivered_missing">Delivered Missing Item</SelectItem>
                        <SelectItem value="apology">Apology & Clarification</SelectItem>
                        <SelectItem value="not_valid">Issue Not Valid</SelectItem>
                        <SelectItem value="other">Other Resolution</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                )}

                <div className="space-y-1.5">
                  <label className="text-xs font-bold text-slate-700">Internal Store Note</label>
                  <Textarea
                    placeholder="Details of what was agreed or communicated with customer..."
                    value={resolveNote}
                    onChange={(e) => setResolveNote(e.target.value)}
                    rows={3}
                    maxLength={1000}
                    className="text-xs resize-none"
                  />
                  <span className="text-[10px] text-slate-400 block text-right">{resolveNote.length}/1000</span>
                </div>

                <div className="p-3 bg-amber-50 border border-amber-200 rounded-xl text-xs text-amber-900 space-y-1">
                  <p className="font-bold">⚠️ Note on Stock and Payments:</p>
                  <p className="text-[11px] leading-relaxed">
                    Resolving this issue does not automatically adjust inventory or money. If you gave replacement items to the customer, record a Stock Fix from the Stock page.
                  </p>
                </div>
              </div>

              <DialogFooter className="gap-2 sm:gap-0">
                <Button
                  variant="outline"
                  onClick={() => setResolvingIssue(null)}
                  disabled={submittingIssue}
                  className="h-9 text-xs"
                >
                  Cancel
                </Button>
                <Button
                  onClick={submitResolveIssue}
                  disabled={submittingIssue}
                  className="h-9 text-xs font-bold bg-teal-700 hover:bg-teal-800 text-white"
                >
                  {submittingIssue ? "Saving..." : "Save Resolution"}
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        </div>
      )}

      {/* ------------------------------------------------------------- */}
      {/* 2. RATINGS TAB CONTENT */}
      {/* ------------------------------------------------------------- */}
      {currentTab === "ratings" && (
        <div className="space-y-4">
          <div className="bg-white border border-slate-200 rounded-2xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h3 className="font-bold text-base text-slate-900">Shopper Reviews & Ratings</h3>
              <p className="text-xs text-slate-500">
                Customer feedback submitted on completed orders. You can post a public reply to any review.
              </p>
            </div>
            <div className="flex items-center gap-2">
              <span className="text-xs font-extrabold text-slate-700 bg-slate-100 px-3 py-1.5 rounded-lg">
                Total Reviews: {ratingsTotal}
              </span>
            </div>
          </div>

          {loading ? (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {[1, 2].map((n) => (
                <div key={n} className="h-44 rounded-2xl bg-white border border-slate-200 p-5 animate-pulse" />
              ))}
            </div>
          ) : ratings.length === 0 ? (
            <div className="bg-white border border-slate-200 rounded-2xl p-12 text-center max-w-md mx-auto my-6 space-y-3">
              <div className="w-12 h-12 rounded-full bg-amber-50 text-amber-600 grid place-items-center mx-auto text-xl">
                ★
              </div>
              <h3 className="font-bold text-base text-slate-900">No ratings yet</h3>
              <p className="text-xs text-slate-500 leading-relaxed">
                When customers complete orders, they can leave star ratings and feedback here within 14 days.
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {ratings.map((r) => (
                <div
                  key={r.order_id}
                  className="bg-white rounded-2xl border border-slate-200 p-4 shadow-sm space-y-3 flex flex-col justify-between"
                >
                  <div className="space-y-2">
                    {/* Header */}
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-1.5">
                        <span className="font-mono text-xs font-extrabold text-slate-900 bg-slate-100 px-2 py-0.5 rounded">
                          #{r.short_code || r.order_id.slice(-4).toUpperCase()}
                        </span>
                        <span className="text-xs font-bold text-slate-700">{r.customer_name || "Customer"}</span>
                      </div>
                      <span className="text-[11px] text-slate-400">
                        {new Date(r.created_at).toLocaleDateString([], {
                          month: "short",
                          day: "numeric",
                        })}
                      </span>
                    </div>

                    {/* Stars */}
                    <div className="flex items-center gap-1">
                      {[1, 2, 3, 4, 5].map((star) => (
                        <Star
                          key={star}
                          className={`w-4 h-4 ${
                            star <= r.stars ? "text-amber-400 fill-amber-400" : "text-slate-200"
                          }`}
                        />
                      ))}
                      <span className="text-xs font-extrabold text-slate-800 ml-1.5">{r.stars}.0</span>
                    </div>

                    {/* Tags */}
                    {r.tags && r.tags.length > 0 && (
                      <div className="flex flex-wrap gap-1 pt-1">
                        {r.tags.map((tag) => (
                          <span
                            key={tag}
                            className="px-2 py-0.5 rounded-full bg-slate-100 text-slate-700 text-[11px] font-semibold"
                          >
                            #{tag.replace(/_/g, " ")}
                          </span>
                        ))}
                      </div>
                    )}

                    {/* Customer Comment */}
                    {r.comment && (
                      <p className="text-xs text-slate-800 bg-slate-50 p-2.5 rounded-xl border border-slate-100 leading-relaxed italic">
                        "{r.comment}"
                      </p>
                    )}

                    {/* Store Reply Block */}
                    {r.store_reply ? (
                      <div className="p-2.5 bg-indigo-50/60 border border-indigo-100 rounded-xl space-y-1 text-xs">
                        <div className="flex items-center justify-between text-[11px] text-indigo-900 font-bold">
                          <span>Your Public Reply:</span>
                          <button
                            type="button"
                            onClick={() => {
                              setReplyingOrderId(r.order_id);
                              setReplyText(r.store_reply || "");
                            }}
                            className="text-indigo-600 hover:underline"
                          >
                            Edit
                          </button>
                        </div>
                        <p className="text-indigo-950 text-xs">{r.store_reply}</p>
                      </div>
                    ) : replyingOrderId !== r.order_id ? (
                      <div className="pt-1">
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => {
                            setReplyingOrderId(r.order_id);
                            setReplyText("");
                          }}
                          className="h-7 text-xs font-bold text-teal-700 hover:text-teal-800 hover:bg-teal-50 px-2"
                        >
                          <MessageSquare className="w-3.5 h-3.5 mr-1" /> Reply to review
                        </Button>
                      </div>
                    ) : null}

                    {/* Active Reply Input */}
                    {replyingOrderId === r.order_id && (
                      <div className="p-3 bg-slate-50 border border-slate-200 rounded-xl space-y-2 mt-2">
                        <label className="text-[11px] font-bold text-slate-700 block">
                          Public reply to this customer:
                        </label>
                        <Textarea
                          placeholder="Thank the customer or explain how the issue was handled (max 300 chars)..."
                          value={replyText}
                          onChange={(e) => setReplyText(e.target.value)}
                          maxLength={300}
                          rows={2}
                          className="text-xs resize-none bg-white"
                        />
                        <div className="flex items-center justify-between">
                          <span className="text-[10px] text-slate-400">{replyText.length}/300</span>
                          <div className="flex items-center gap-1.5">
                            <Button
                              variant="outline"
                              size="sm"
                              onClick={() => {
                                setReplyingOrderId(null);
                                setReplyText("");
                              }}
                              className="h-7 text-xs"
                            >
                              Cancel
                            </Button>
                            <Button
                              size="sm"
                              disabled={submittingReply || !replyText.trim()}
                              onClick={() => submitRatingReply(r.order_id)}
                              className="h-7 text-xs font-bold bg-teal-700 hover:bg-teal-800 text-white"
                            >
                              <Send className="w-3 h-3 mr-1" /> Post Reply
                            </Button>
                          </div>
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* ------------------------------------------------------------- */}
      {/* 3. NORMAL ORDERS GRID (NEW / PACKING / READY / DONE) */}
      {/* ------------------------------------------------------------- */}
      {currentTab !== "issues" && currentTab !== "ratings" && (
        <>
          {loading ? (
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4 pt-2">
              {[1, 2, 3].map((n) => (
                <div
                  key={n}
                  className="h-64 rounded-2xl border border-slate-200 bg-white p-5 animate-pulse space-y-4"
                >
                  <div className="h-6 bg-slate-100 rounded w-1/3" />
                  <div className="h-16 bg-slate-100 rounded-xl" />
                  <div className="h-20 bg-slate-100 rounded-xl" />
                  <div className="h-10 bg-slate-100 rounded-lg" />
                </div>
              ))}
            </div>
          ) : filteredOrders.length === 0 ? (
            <div className="bg-white border border-slate-200 rounded-2xl p-12 text-center max-w-md mx-auto my-6 space-y-3">
              <div className="w-12 h-12 rounded-full bg-slate-100 text-slate-400 grid place-items-center mx-auto text-xl">
                📦
              </div>
              <h3 className="font-bold text-base text-slate-900">
                {searchQuery ? "No matching orders found" : `No orders in "${currentTab.replace("_", " ")}"`}
              </h3>
              <p className="text-xs text-slate-500 leading-relaxed">
                {currentTab === "new"
                  ? "New online orders from customers will appear here with an audio alert. Keep this tab open."
                  : currentTab === "packing"
                  ? "Accepted orders being packed will show here."
                  : currentTab === "ready"
                  ? "Orders packed and awaiting customer collection or delivery handover."
                  : "Orders completed, cancelled or expired today."}
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4 pt-2">
              {filteredOrders.map((ord) => (
                <OrderCard
                  key={ord.id}
                  order={ord}
                  storeName={activeStore?.name || "our shop"}
                  onTransition={handleTransition}
                  onCancel={handleCancel}
                />
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}
