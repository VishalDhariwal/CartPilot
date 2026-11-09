import React, { useState, useEffect, useRef } from "react";
import { useParams, Link } from "wouter";
import {
  Package,
  Store,
  MapPin,
  Clock,
  CheckCircle2,
  Bike,
  XCircle,
  ArrowLeft,
  Phone,
  MessageCircle,
  Star,
  FileText,
  AlertCircle,
  ShieldCheck,
  Send,
  ExternalLink,
  ShoppingBag,
} from "lucide-react";
import { getOrderDetails, cancelOrder } from "../api/orders";
import type { CustomerOrder } from "../api/types";
import { formatINR, formatDate } from "../lib/format";
import { formatAddress } from "@/lib/address";
import { formatOrderDisplayId } from "@/lib/order";
import { platformApi } from "@/lib/api/platform";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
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
import { toast } from "sonner";

const ORDER_STEPS = [
  { key: "placed", label: "Order Placed", desc: "Order received by platform" },
  { key: "accepted", label: "Accepted", desc: "Confirmed by merchant" },
  { key: "packed", label: "Packed", desc: "Bagged and ready for dispatch" },
  { key: "out_for_delivery", label: "Out for Delivery", desc: "Courier on the way" },
  { key: "completed", label: "Completed", desc: "Delivered or picked up" },
];

const RATING_TAG_OPTIONS = [
  { id: "fresh", label: "Fresh items" },
  { id: "quick", label: "Super quick" },
  { id: "well_packed", label: "Well packed" },
  { id: "polite", label: "Polite staff" },
  { id: "late", label: "Late delivery" },
  { id: "missing_item", label: "Missing item" },
  { id: "wrong_item", label: "Wrong item" },
  { id: "damaged", label: "Damaged item" },
];

export function OrderTrackingPage() {
  const params = useParams<{ id: string }>();
  const orderId = params.id;

  const [order, setOrder] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [cancelling, setCancelling] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Rating state
  const [ratingStars, setRatingStars] = useState(5);
  const [selectedTags, setSelectedTags] = useState<string[]>([]);
  const [ratingComment, setRatingComment] = useState("");
  const [submittingRating, setSubmittingRating] = useState(false);
  const [ratingSubmitted, setRatingSubmitted] = useState(false);

  // Issue reporting state
  const [issueModalOpen, setIssueModalOpen] = useState(false);
  const [issueKind, setIssueKind] = useState("missing_item");
  const [issueItemIds, setIssueItemIds] = useState<string[]>([]);
  const [issueMessage, setIssueMessage] = useState("");
  const [submittingIssue, setSubmittingIssue] = useState(false);

  const prevStatusRef = useRef<string | null>(null);

  const fetchOrder = () => {
    if (!orderId) return;
    getOrderDetails(orderId)
      .then((data: any) => {
        setOrder(data);
        if (data.rating) {
          setRatingStars(data.rating.stars || 5);
          setSelectedTags(data.rating.tags || []);
          setRatingComment(data.rating.comment || "");
          setRatingSubmitted(true);
        }
      })
      .catch((err) => setError(err.message || "Failed to load order."))
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    fetchOrder();
    // Request notification permission if not yet decided
    if (typeof Notification !== "undefined" && Notification.permission === "default") {
      Notification.requestPermission().catch(() => {});
    }
  }, [orderId]);

  // Status change notification when tab in background (Spec 13 §7.2)
  useEffect(() => {
    if (order?.status && prevStatusRef.current && prevStatusRef.current !== order.status) {
      if (document.hidden && typeof Notification !== "undefined" && Notification.permission === "granted") {
        new Notification(`Order ${formatOrderDisplayId(order)} Update`, {
          body: `Status changed to ${order.status.replace("_", " ")}`,
        });
      }
    }
    prevStatusRef.current = order?.status || null;
  }, [order?.status, order?.display_id, order?.id]);

  // Periodic polling every 20s while open
  useEffect(() => {
    const timer = setInterval(() => {
      if (order?.status !== "completed" && order?.status !== "cancelled") {
        fetchOrder();
      }
    }, 20000);
    return () => clearInterval(timer);
  }, [orderId, order?.status]);

  const handleCancel = async () => {
    if (!orderId || !confirm("Are you sure you want to cancel this order?")) return;
    setCancelling(true);
    try {
      await cancelOrder(orderId);
      fetchOrder();
      toast.success("Order cancelled");
    } catch (err: any) {
      toast.error(err.message || "Could not cancel order.");
    } finally {
      setCancelling(false);
    }
  };

  const handleRatingSubmit = async () => {
    if (!orderId) return;
    setSubmittingRating(true);
    try {
      await platformApi.rateOrder(orderId, {
        stars: ratingStars,
        tags: selectedTags,
        comment: ratingComment.trim() || undefined,
      });
      toast.success("Thank you for your rating!");
      setRatingSubmitted(true);
      fetchOrder();
    } catch (err: any) {
      toast.error(err.message || "Failed to submit rating");
    } finally {
      setSubmittingRating(false);
    }
  };

  const handleIssueSubmit = async () => {
    if (!orderId || !issueMessage.trim()) {
      toast.error("Please describe the issue");
      return;
    }
    setSubmittingIssue(true);
    try {
      await platformApi.reportOrderIssue(orderId, {
        kind: issueKind,
        item_ids: issueItemIds.length > 0 ? issueItemIds : undefined,
        message: issueMessage.trim(),
      });
      toast.success("Problem reported. The store has been notified!");
      setIssueModalOpen(false);
      setIssueMessage("");
      setIssueItemIds([]);
      fetchOrder();
    } catch (err: any) {
      toast.error(err.message || "Failed to report issue");
    } finally {
      setSubmittingIssue(false);
    }
  };

  const toggleTag = (tagId: string) => {
    setSelectedTags((prev) =>
      prev.includes(tagId) ? prev.filter((t) => t !== tagId) : [...prev, tagId]
    );
  };

  const toggleItemSelect = (itemId: string) => {
    setIssueItemIds((prev) =>
      prev.includes(itemId) ? prev.filter((id) => id !== itemId) : [...prev, itemId]
    );
  };

  if (loading) {
    return (
      <div className="max-w-2xl mx-auto px-4 py-16 text-center text-slate-400">
        Loading live tracking status...
      </div>
    );
  }

  if (error || !order) {
    return (
      <div className="max-w-md mx-auto px-4 py-16 text-center space-y-4">
        <h3 className="text-lg font-bold text-slate-800">Order Not Found</h3>
        <p className="text-xs text-slate-500">{error || "Unable to find tracking information."}</p>
        <Link
          href="/orders"
          className="inline-block px-4 py-2 rounded-xl bg-teal-700 text-white font-bold text-xs"
        >
          View All Orders
        </Link>
      </div>
    );
  }

  const normalizedStatus = (order.status || "").toLowerCase();
  const isCancelled = normalizedStatus === "cancelled";
  const isCompleted = normalizedStatus === "completed";

  // 3-point timeline: Placed (0) -> Packed (1) -> Completed (2)
  let currentPointIdx = 0;
  if (["ready_for_pickup", "packed", "out_for_delivery"].includes(normalizedStatus)) {
    currentPointIdx = 1;
  } else if (normalizedStatus === "completed") {
    currentPointIdx = 2;
  }

  const POINTS = [
    { label: "Placed", desc: "Received & confirmed" },
    { label: "Packed", desc: "Bagged at store counter" },
    { label: "Completed", desc: "Picked up or delivered" },
  ];

  const orderedItems = order.items || order.lines || [];

  const storePhoneRaw = (order.store_phone || order.contact_phone || "").replace(/\D/g, "");
  const storePhoneClean = storePhoneRaw.startsWith("91") && storePhoneRaw.length === 12 ? storePhoneRaw : `91${storePhoneRaw}`;
  const uniformOrderId = formatOrderDisplayId(order);
  const displayCode = uniformOrderId;
  const waHelpText = encodeURIComponent(
    `Hi ${order.store_name || "Store"}, I need help regarding my order ${uniformOrderId}.`
  );

  return (
    <div className="max-w-4xl mx-auto px-4 sm:px-6 py-6 sm:py-8 space-y-6">
      {/* Back button & Bill link */}
      <div className="flex items-center justify-between">
        <Link
          href="/orders"
          className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-600 hover:text-teal-700 transition-colors"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>Back to All Orders</span>
        </Link>

        {isCompleted && (
          <a
            href={`/api/orders/${order.id}/bill`}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-bold text-slate-700 shadow-xs transition-colors"
          >
            <FileText className="w-3.5 h-3.5 text-teal-700" />
            <span>View & Print Bill</span>
          </a>
        )}
      </div>

      {/* Top Header Card */}
      <div className="bg-white rounded-3xl border border-slate-200/90 p-6 sm:p-8 shadow-xs space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-slate-100">
          <div>
            <div className="flex items-center gap-2">
              <span className="font-mono text-base font-extrabold text-slate-900">
                Order {uniformOrderId}
              </span>
              {isCancelled ? (
                <span className="text-xs font-bold px-2.5 py-0.5 rounded-full bg-rose-50 text-rose-700">
                  Cancelled
                </span>
              ) : (
                <span className="text-xs font-bold px-2.5 py-0.5 rounded-full bg-emerald-50 text-emerald-800">
                  {(order.status || "").replace(/_/g, " ").toUpperCase()}
                </span>
              )}
            </div>
            <p className="text-xs text-slate-400 mt-1 flex items-center gap-1.5">
              <Clock className="w-3.5 h-3.5" />
              <span>Placed on {formatDate(order.created_at)}</span>
            </p>
          </div>

          {(normalizedStatus === "placed" || normalizedStatus === "created" || normalizedStatus === "confirmed" || normalizedStatus === "reserved" || normalizedStatus === "pending_payment") && (
            <button
              type="button"
              disabled={cancelling}
              onClick={handleCancel}
              className="self-start sm:self-auto px-3.5 py-1.5 rounded-xl border border-rose-200 text-rose-700 hover:bg-rose-50 font-bold text-xs transition-colors"
            >
              {cancelling ? "Cancelling..." : "Cancel Order"}
            </button>
          )}
        </div>

        {/* Visual Stepper: Clean horizontal status line with points */}
        {!isCancelled ? (
          <div className="py-4 px-2 sm:px-8">
            <div className="relative flex items-center justify-between">
              {/* Background Connecting Line */}
              <div className="absolute left-8 right-8 top-4 h-1 bg-slate-200 -translate-y-1/2 z-0" />

              {/* Active Progress Line */}
              <div
                className="absolute left-8 top-4 h-1 bg-teal-600 -translate-y-1/2 z-0 transition-all duration-500"
                style={{
                  width:
                    currentPointIdx === 0
                      ? "0%"
                      : currentPointIdx === 1
                      ? "calc(50% - 16px)"
                      : "calc(100% - 64px)",
                }}
              />

              {POINTS.map((pt, idx) => {
                const isDone = idx <= currentPointIdx;
                const isCurrent = idx === currentPointIdx;

                return (
                  <div key={pt.label} className="flex flex-col items-center text-center relative z-10 w-24 sm:w-32">
                    <div
                      className={`w-8 h-8 rounded-full flex items-center justify-center font-bold text-xs transition-all duration-300 ${
                        isDone
                          ? "bg-teal-700 text-white ring-4 ring-teal-50 shadow-sm"
                          : "bg-white text-slate-400 border-2 border-slate-300"
                      }`}
                    >
                      {isDone ? (
                        <CheckCircle2 className="w-5 h-5 stroke-[2.5]" />
                      ) : (
                        <span>{idx + 1}</span>
                      )}
                    </div>
                    <span
                      className={`text-xs font-bold mt-2 ${
                        isCurrent
                          ? "text-teal-900"
                          : isDone
                          ? "text-slate-800"
                          : "text-slate-400"
                      }`}
                    >
                      {pt.label}
                    </span>
                    <span className="text-[10px] text-slate-400 hidden sm:block mt-0.5">
                      {pt.desc}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>
        ) : (
          <div className="p-4 bg-rose-50 border border-rose-200 rounded-2xl flex items-center gap-3 text-xs text-rose-800">
            <XCircle className="w-5 h-5 text-rose-600 shrink-0" />
            <span>This order was cancelled. Any inventory reservations were released.</span>
          </div>
        )}
      </div>

      {/* ------------------------------------------------------------------ */}
      {/* COMPLETED: Rating & Review Card (Spec 13 §3.3)                     */}
      {/* ------------------------------------------------------------------ */}
      {isCompleted && (
        <div className="bg-white rounded-3xl border border-amber-200/80 p-6 shadow-xs space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="font-extrabold text-base text-slate-900 flex items-center gap-2">
              <Star className="w-5 h-5 text-amber-500 fill-amber-500" />
              <span>How was your order?</span>
            </h3>
            {ratingSubmitted && (
              <span className="text-xs font-bold text-emerald-700 bg-emerald-50 px-2.5 py-0.5 rounded-full">
                Rating Saved
              </span>
            )}
          </div>

          <div className="space-y-3">
            {/* 5-star interactive picker */}
            <div className="flex items-center gap-2">
              {[1, 2, 3, 4, 5].map((s) => (
                <button
                  key={s}
                  type="button"
                  disabled={ratingSubmitted}
                  onClick={() => !ratingSubmitted && setRatingStars(s)}
                  className={`p-1 transition-transform ${ratingSubmitted ? "cursor-default opacity-90" : "hover:scale-110"}`}
                >
                  <Star
                    className={`w-7 h-7 ${
                      s <= ratingStars ? "text-amber-400 fill-amber-400" : "text-slate-200"
                    }`}
                  />
                </button>
              ))}
              <span className="text-sm font-extrabold text-slate-800 ml-2">
                {ratingStars === 5
                  ? "Excellent! (5★)"
                  : ratingStars === 4
                  ? "Good (4★)"
                  : ratingStars === 3
                  ? "Average (3★)"
                  : ratingStars === 2
                  ? "Poor (2★)"
                  : "Very Bad (1★)"}
              </span>
            </div>

            {/* Tag Chips */}
            <div className="space-y-1.5">
              <span className="text-xs text-slate-500 font-semibold block">
                {ratingSubmitted ? "Selected feedback:" : "Select tags:"}
              </span>
              <div className="flex flex-wrap gap-2">
                {RATING_TAG_OPTIONS.map((tag) => {
                  const active = selectedTags.includes(tag.id);
                  if (ratingSubmitted && !active) return null;
                  return (
                    <button
                      key={tag.id}
                      type="button"
                      disabled={ratingSubmitted}
                      onClick={() => !ratingSubmitted && toggleTag(tag.id)}
                      className={`px-3 py-1 rounded-full text-xs font-bold border transition-colors ${
                        active
                          ? "bg-amber-100 text-amber-900 border-amber-300 shadow-xs"
                          : "bg-slate-50 text-slate-600 border-slate-200 hover:bg-slate-100"
                      } ${ratingSubmitted ? "cursor-default" : ""}`}
                    >
                      {tag.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Comment textarea */}
            <div className="space-y-1">
              <Textarea
                placeholder="Share any details about fresh produce, quick packing, delivery, or packaging..."
                value={ratingComment}
                onChange={(e) => setRatingComment(e.target.value)}
                readOnly={ratingSubmitted}
                disabled={ratingSubmitted}
                maxLength={500}
                rows={2}
                className={`text-xs resize-none ${ratingSubmitted ? "bg-slate-50 text-slate-700 cursor-default" : ""}`}
              />
              {!ratingSubmitted && (
                <span className="text-[10px] text-slate-400 block text-right">{ratingComment.length}/500</span>
              )}
            </div>

            <div className="flex items-center justify-between">
              {ratingSubmitted ? (
                <div className="flex items-center gap-1.5 text-xs text-slate-500 italic">
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                  <span>Rating submitted & locked. Ratings cannot be modified.</span>
                </div>
              ) : (
                <span className="text-[11px] text-slate-400">Your feedback helps local kiranas improve.</span>
              )}

              {!ratingSubmitted && (
                <Button
                  onClick={handleRatingSubmit}
                  disabled={submittingRating}
                  className="h-9 px-4 text-xs font-bold bg-teal-700 hover:bg-teal-800 text-white"
                >
                  {submittingRating ? "Saving..." : "Submit Rating"}
                </Button>
              )}
            </div>

            {/* Store reply if owner replied */}
            {order.rating?.store_reply && (
              <div className="mt-3 p-3 bg-teal-50 border border-teal-200 rounded-xl space-y-1">
                <p className="text-xs font-bold text-teal-900">Reply from {order.store_name || "Store"}:</p>
                <p className="text-xs text-teal-950 italic">"{order.rating.store_reply}"</p>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ------------------------------------------------------------------ */}
      {/* NEED HELP & PROBLEM REPORTS (Spec 13 §4.3)                         */}
      {/* ------------------------------------------------------------------ */}
      <div className="bg-white rounded-3xl border border-slate-200/90 p-6 shadow-xs space-y-4">
        <div className="flex items-center justify-between">
          <h3 className="font-extrabold text-base text-slate-900 flex items-center gap-2">
            <AlertCircle className="w-5 h-5 text-teal-700" />
            <span>Need Help with this Order?</span>
          </h3>
          <Button
            variant="outline"
            size="sm"
            onClick={() => setIssueModalOpen(true)}
            className="h-8 text-xs font-bold border-rose-200 text-rose-700 hover:bg-rose-50"
          >
            Report a Problem
          </Button>
        </div>

        {/* Contact Buttons */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
          {storePhoneRaw && (
            <a
              href={`tel:${storePhoneRaw}`}
              className="p-3 rounded-2xl bg-slate-50 hover:bg-slate-100 border border-slate-200 flex items-center gap-3 transition-colors"
            >
              <div className="w-8 h-8 rounded-full bg-teal-700 text-white grid place-items-center shrink-0">
                <Phone className="w-4 h-4" />
              </div>
              <div className="min-w-0">
                <span className="font-bold text-xs text-slate-900 block">Call Store</span>
                <span className="text-[11px] text-slate-500 font-mono truncate">{order.store_phone || order.contact_phone}</span>
              </div>
            </a>
          )}

          {storePhoneRaw && (
            <a
              href={`https://wa.me/${storePhoneClean}?text=${waHelpText}`}
              target="_blank"
              rel="noreferrer"
              className="p-3 rounded-2xl bg-emerald-50 hover:bg-emerald-100/70 border border-emerald-200 flex items-center gap-3 transition-colors"
            >
              <div className="w-8 h-8 rounded-full bg-emerald-600 text-white grid place-items-center shrink-0">
                <MessageCircle className="w-4 h-4" />
              </div>
              <div className="min-w-0">
                <span className="font-bold text-xs text-emerald-950 block">WhatsApp Store</span>
                <span className="text-[11px] text-emerald-700">Chat directly about order #{displayCode}</span>
              </div>
            </a>
          )}
        </div>

        {/* Existing issues if reported */}
        {order.issues && order.issues.length > 0 && (
          <div className="pt-3 border-t border-slate-100 space-y-2">
            <span className="text-xs font-bold text-slate-700">Reported Problem History:</span>
            <div className="space-y-2">
              {order.issues.map((iss: any) => (
                <div key={iss.id} className="p-3 bg-slate-50 rounded-2xl border border-slate-200 text-xs space-y-1.5">
                  <div className="flex items-center justify-between">
                    <span className="font-bold capitalize text-slate-900">
                      Problem: {iss.kind.replace("_", " ")}
                    </span>
                    <span
                      className={`text-[10px] font-extrabold px-2 py-0.5 rounded-full ${
                        iss.status === "resolved"
                          ? "bg-emerald-100 text-emerald-800"
                          : iss.status === "in_progress"
                          ? "bg-amber-100 text-amber-900"
                          : "bg-rose-100 text-rose-800"
                      }`}
                    >
                      {iss.status.toUpperCase()}
                    </span>
                  </div>
                  <p className="text-slate-600">{iss.message}</p>
                  {iss.resolution && (
                    <div className="p-2 bg-emerald-50 border border-emerald-200 rounded-xl space-y-0.5">
                      <p className="font-bold text-emerald-900">
                        Resolution: {iss.resolution.replace("_", " ").toUpperCase()}
                      </p>
                      {iss.store_note && <p className="text-emerald-800 italic">{iss.store_note}</p>}
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Details Grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        {/* Store & Fulfillment Info */}
        <div className="bg-white rounded-2xl border border-slate-200/90 p-5 shadow-xs space-y-4">
          <h4 className="text-xs font-bold uppercase tracking-wider text-slate-400">
            Fulfillment Info
          </h4>

          {/* Store Info */}
          <div className="flex items-start gap-3 text-xs">
            <Store className="w-4 h-4 text-teal-700 shrink-0 mt-0.5" />
            <div>
              <span className="font-bold text-slate-900 block">{order.store_name || "Sharma Super Kirana"}</span>
              <span className="text-slate-500">Merchant Store Partner</span>
            </div>
          </div>

          {/* Fulfillment mode */}
          <div className="flex items-start gap-3 text-xs pt-2 border-t border-slate-100">
            {order.fulfillment === "delivery" ? (
              <Bike className="w-4 h-4 text-teal-700 shrink-0 mt-0.5" />
            ) : (
              <ShoppingBag className="w-4 h-4 text-teal-700 shrink-0 mt-0.5" />
            )}
            <div>
              <span className="font-bold text-slate-900 block capitalize">
                {order.fulfillment === "delivery" ? "Doorstep Delivery" : "Store Counter Pickup"}
              </span>
              <span className="text-slate-500">
                {order.fulfillment === "delivery"
                  ? "Delivered directly by neighborhood store"
                  : "Collect your packaged items at store counter"}
              </span>
            </div>
          </div>

          {/* Pickup Verification Code if counter pickup */}
          {order.pickup_code && order.fulfillment !== "delivery" && (
            <div className="p-3 bg-teal-50 border border-teal-200 rounded-xl space-y-1">
              <span className="text-[10px] font-bold uppercase tracking-wider text-teal-800 block">
                Pickup Verification Code
              </span>
              <span className="font-mono text-xl font-black text-teal-950 tracking-wider">
                {order.pickup_code}
              </span>
              <p className="text-[11px] text-teal-700">Present this 6-digit code at store counter</p>
            </div>
          )}

          {/* Delivery address if delivery */}
          {Boolean(formatAddress(order.delivery_address)) && (
            <div className="flex items-start gap-3 text-xs pt-2 border-t border-slate-100">
              <MapPin className="w-4 h-4 text-teal-700 shrink-0 mt-0.5" />
              <div>
                <span className="font-bold text-slate-900 block">Delivery Address</span>
                <span className="text-slate-600 leading-relaxed">{formatAddress(order.delivery_address)}</span>
              </div>
            </div>
          )}

          {order.contact_phone && (
            <div className="flex items-center gap-3 text-xs pt-2 border-t border-slate-100">
              <Phone className="w-4 h-4 text-teal-700 shrink-0" />
              <div>
                <span className="text-slate-500">Contact: </span>
                <span className="font-semibold text-slate-800">{order.contact_phone}</span>
              </div>
            </div>
          )}
        </div>

        {/* Ordered Items & Bill Summary */}
        <div className="bg-white rounded-2xl border border-slate-200/90 p-5 shadow-xs space-y-4">
          <h4 className="text-xs font-bold uppercase tracking-wider text-slate-400">
            Ordered Items ({orderedItems.length})
          </h4>

          <div className="space-y-3 max-h-56 overflow-y-auto divide-y divide-slate-100 pr-1">
            {orderedItems.map((l: any, i: number) => {
              const name = l.name_snapshot || l.product_name || l.name || "Item";
              const unitPrice = l.unit_price_paise ?? 0;
              const total = l.line_total_paise || l.total_paise || (unitPrice * (l.qty || 1));

              return (
                <div key={i} className="flex justify-between items-center gap-2 pt-2.5 first:pt-0 text-xs">
                  <div className="min-w-0 pr-2">
                    <div className="font-bold text-slate-900 truncate">
                      {name}
                    </div>
                    <div className="text-[11px] text-slate-400 mt-0.5">
                      {l.qty} × {formatINR(unitPrice)}
                    </div>
                  </div>
                  <div className="font-black text-slate-900 shrink-0">
                    {formatINR(total)}
                  </div>
                </div>
              );
            })}
          </div>

          <div className="pt-3 border-t border-slate-100 space-y-1.5 text-xs text-slate-600">
            <div className="flex justify-between">
              <span>Items Subtotal</span>
              <span className="font-semibold text-slate-800">{formatINR(order.subtotal_paise)}</span>
            </div>
            <div className="flex justify-between">
              <span>Delivery Fee</span>
              <span className="font-semibold text-slate-800">{formatINR(order.delivery_fee_paise || 0)}</span>
            </div>
            <div className="flex justify-between text-base font-black text-slate-900 pt-2 border-t border-slate-200">
              <span>Total Paid</span>
              <span className="text-teal-700">{formatINR(order.total_paise)}</span>
            </div>
          </div>
        </div>
      </div>

      {/* Report a Problem Sheet / Dialog */}
      <Dialog open={issueModalOpen} onOpenChange={setIssueModalOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Report a Problem with Order #{displayCode}</DialogTitle>
            <DialogDescription>
              Tell us what went wrong. The store owner will inspect and resolve this directly with you.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4 py-2">
            <div className="space-y-1.5">
              <label className="text-xs font-bold text-slate-700">What is the problem?</label>
              <Select value={issueKind} onValueChange={setIssueKind}>
                <SelectTrigger className="h-9 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="missing_item">Missing Item</SelectItem>
                  <SelectItem value="wrong_item">Wrong Item Delivered</SelectItem>
                  <SelectItem value="damaged_item">Damaged Item</SelectItem>
                  <SelectItem value="quality">Quality / Freshness Problem</SelectItem>
                  <SelectItem value="late">Late Delivery</SelectItem>
                  <SelectItem value="other">Other Issue</SelectItem>
                </SelectContent>
              </Select>
            </div>

            {/* Item checkboxes */}
            {orderedItems && orderedItems.length > 0 && (
              <div className="space-y-1.5">
                <label className="text-xs font-bold text-slate-700">Which items are affected? (Optional)</label>
                <div className="max-h-36 overflow-y-auto space-y-1 border border-slate-200 rounded-xl p-2 bg-slate-50">
                  {orderedItems.map((l: any, idx: number) => {
                    const itemId = l.id || l.product_id || String(idx);
                    const checked = issueItemIds.includes(itemId);
                    const name = l.product_name || l.name_snapshot || l.name || "Item";
                    return (
                      <label
                        key={itemId}
                        className="flex items-center gap-2 p-1.5 rounded-lg hover:bg-white text-xs cursor-pointer select-none"
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleItemSelect(itemId)}
                          className="rounded text-teal-700"
                        />
                        <span className="truncate flex-1 font-medium text-slate-800">
                          {name} ({l.qty}x)
                        </span>
                      </label>
                    );
                  })}
                </div>
              </div>
            )}

            <div className="space-y-1.5">
              <label className="text-xs font-bold text-slate-700">Explain the issue</label>
              <Textarea
                placeholder="Give details so the store can check stock, repack, or contact you..."
                value={issueMessage}
                onChange={(e) => setIssueMessage(e.target.value)}
                rows={3}
                maxLength={1000}
                className="text-xs resize-none"
              />
              <span className="text-[10px] text-slate-400 block text-right">{issueMessage.length}/1000</span>
            </div>
          </div>

          <DialogFooter className="gap-2 sm:gap-0">
            <Button
              variant="outline"
              onClick={() => setIssueModalOpen(false)}
              disabled={submittingIssue}
              className="h-9 text-xs"
            >
              Cancel
            </Button>
            <Button
              onClick={handleIssueSubmit}
              disabled={submittingIssue || !issueMessage.trim()}
              className="h-9 text-xs font-bold bg-teal-700 hover:bg-teal-800 text-white"
            >
              {submittingIssue ? "Submitting..." : "Submit Problem Report"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
