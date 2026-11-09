import React, { useState } from "react";
import {
  Phone,
  MessageCircle,
  MapPin,
  Clock,
  Printer,
  Copy,
  XCircle,
  CheckCircle2,
  ShoppingBag,
  Truck,
  ExternalLink,
  CreditCard,
  Banknote,
  Receipt,
  AlertCircle,
  Star,
} from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { rupees, formatQty } from "@/lib/pricing";
import { formatAddress, getOrderCoordinates } from "@/lib/address";
import { formatOrderDisplayId } from "@/lib/order";
import { toast } from "sonner";
import { STAGE, type StoreOrder } from "./OrderCard";

interface OrderDetailsDialogProps {
  order: StoreOrder | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  storeName?: string;
  onTransition: (orderId: string, nextStatus: string, payload?: any) => Promise<void>;
  onCancel: (orderId: string, reason: string) => Promise<void>;
}

function timeAgo(dateString: string): string {
  const diffMs = Date.now() - new Date(dateString).getTime();
  const diffMins = Math.max(0, Math.floor(diffMs / 60000));
  if (diffMins < 1) return "Just now";
  if (diffMins < 60) return `${diffMins}m ago`;
  const diffHours = Math.floor(diffMins / 60);
  if (diffHours < 24) return `${diffHours}h ago`;
  const diffDays = Math.floor(diffHours / 24);
  return `${diffDays}d ago`;
}

function formatPhoneDisplay(phone?: string | null): string {
  if (!phone) return "—";
  const digits = phone.replace(/\D/g, "");
  if (digits.length === 10) {
    return `+91 ${digits.slice(0, 5)} ${digits.slice(5)}`;
  }
  if (digits.length === 12 && digits.startsWith("91")) {
    return `+91 ${digits.slice(2, 7)} ${digits.slice(7)}`;
  }
  return phone;
}

export function OrderDetailsDialog({
  order,
  open,
  onOpenChange,
  storeName = "our shop",
  onTransition,
  onCancel,
}: OrderDetailsDialogProps) {
  const [submitting, setSubmitting] = useState(false);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [cancelReason, setCancelReason] = useState("");
  const [handoverOpen, setHandoverOpen] = useState(false);
  const [pickupCode, setPickupCode] = useState("");
  const [collectedMode, setCollectedMode] = useState<"cash" | "upi" | "card">("cash");

  if (!order) return null;

  const phoneRaw = order.customer_phone?.replace(/\D/g, "");
  const phoneClean =
    phoneRaw && phoneRaw.length === 10
      ? `91${phoneRaw}`
      : phoneRaw && phoneRaw.length === 12 && phoneRaw.startsWith("91")
      ? phoneRaw
      : "";

  const uniformOrderId = formatOrderDisplayId(order, storeName);

  const getWaStatusMessage = () => {
    const cust = order.customer_name || "Customer";
    if (order.status === "CONFIRMED" || order.status === "RESERVED") {
      return `Namaste ${cust}, your order ${uniformOrderId} is confirmed by ${storeName} and is being packed. Total: ${rupees(order.total_paise)}.`;
    }
    if (order.status === "PICKING") {
      return `Namaste ${cust}, your order ${uniformOrderId} is being packed right now at ${storeName}. We will notify you once ready!`;
    }
    if (order.status === "READY_FOR_PICKUP") {
      return `Namaste ${cust}, your order ${uniformOrderId} is packed and READY FOR PICKUP at ${storeName}! Please show your pickup code at the counter.`;
    }
    if (order.status === "OUT_FOR_DELIVERY") {
      return `Namaste ${cust}, your order ${uniformOrderId} from ${storeName} is OUT FOR DELIVERY to your address!`;
    }
    if (order.status === "COMPLETED") {
      return `Namaste ${cust}, your order ${uniformOrderId} from ${storeName} has been completed. Thank you for shopping with us!`;
    }
    return `Namaste ${cust}, update on your order ${uniformOrderId} from ${storeName}.`;
  };

  const handleCopyPhone = () => {
    if (order.customer_phone) {
      navigator.clipboard.writeText(order.customer_phone);
      toast.success("Phone number copied to clipboard");
    }
  };

  const handlePrint = () => {
    const printWindow = window.open("", "_blank");
    if (!printWindow) return;
    const itemsHtml = (order.items || [])
      .map(
        (it) => `
        <tr>
          <td style="padding: 6px 0; border-bottom: 1px dashed #ddd;">${it.product_name || (it as any).name || "Item"}</td>
          <td style="padding: 6px 0; border-bottom: 1px dashed #ddd; text-align: center; font-variant-numeric: tabular-nums;">${
            it.pack_label || formatQty(it.qty, it.unit || "pc")
          }</td>
          <td style="padding: 6px 0; border-bottom: 1px dashed #ddd; text-align: right; font-variant-numeric: tabular-nums;">${rupees(
            it.line_total_paise
          )}</td>
        </tr>`
      )
      .join("");

    const fulfillmentLabel = (order.fulfillment_type || (order as any).fulfillment || "order").toUpperCase();

    printWindow.document.write(`
      <html>
        <head>
          <title>Packing Slip ${uniformOrderId}</title>
          <style>
            body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, monospace; padding: 18px; max-width: 380px; margin: auto; color: #111; }
            h2 { margin: 0 0 4px; text-align: center; font-size: 18px; }
            .sub { text-align: center; font-size: 11px; margin-bottom: 14px; text-transform: uppercase; letter-spacing: 0.05em; color: #555; }
            .meta { font-size: 12px; line-height: 1.4; margin-bottom: 12px; }
            table { width: 100%; border-collapse: collapse; font-size: 12px; }
            th { border-bottom: 1px solid #333; padding-bottom: 4px; }
            .total { margin-top: 14px; padding-top: 8px; border-top: 1px dashed #333; text-align: right; font-size: 15px; font-weight: bold; }
          </style>
        </head>
        <body>
          <h2>${storeName}</h2>
          <div class="sub">Order ${uniformOrderId} · ${fulfillmentLabel}</div>
          <div class="meta">
            <div><strong>Customer:</strong> ${order.customer_name || "Customer"}</div>
            <div><strong>Phone:</strong> ${formatPhoneDisplay(order.customer_phone)}</div>
            ${formatAddress(order.delivery_address) ? `<div><strong>Address:</strong> ${formatAddress(order.delivery_address)}</div>` : ""}
            <div><strong>Placed:</strong> ${new Date(order.created_at).toLocaleString("en-IN")}</div>
          </div>
          <table>
            <thead>
              <tr>
                <th style="text-align: left;">Item</th>
                <th style="text-align: center;">Qty</th>
                <th style="text-align: right;">Total</th>
              </tr>
            </thead>
            <tbody>${itemsHtml}</tbody>
          </table>
          <div class="total">
            Total: ${rupees(order.total_paise)} 
            <span style="font-size: 11px; font-weight: normal; margin-left: 6px;">(${
              order.payment_status === "paid" ? "PAID ONLINE" : "COLLECT AT COUNTER"
            })</span>
          </div>
          <script>
            window.onload = function() { window.print(); window.close(); }
          </script>
        </body>
      </html>
    `);
    printWindow.document.close();
  };

  const handleMarkReady = async () => {
    if (submitting) return;
    setSubmitting(true);
    try {
      const isDelivery = (order.fulfillment_type || (order as any).fulfillment) === "delivery";
      const nextStatus = isDelivery ? "OUT_FOR_DELIVERY" : "READY_FOR_PICKUP";
      await onTransition(order.id, nextStatus);
      toast.success(
        isDelivery
          ? `Order ${uniformOrderId} is Out for Delivery!`
          : `Order ${uniformOrderId} marked Ready! Customer notified.`
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleMarkFinished = async () => {
    if (submitting) return;
    if (order.payment_status === "paid") {
      setSubmitting(true);
      try {
        await onTransition(order.id, "COMPLETED");
        toast.success(`Order ${uniformOrderId} completed. Goods handed over.`);
        onOpenChange(false);
      } finally {
        setSubmitting(false);
      }
    } else {
      setHandoverOpen(true);
    }
  };

  const confirmHandover = async () => {
    setSubmitting(true);
    try {
      await onTransition(order.id, "COMPLETED", {
        collected_mode: order.payment_status !== "paid" ? collectedMode : undefined,
        pickup_code: pickupCode.trim() || undefined,
      });
      setHandoverOpen(false);
      setPickupCode("");
      toast.success(`Order ${uniformOrderId} completed! Goods delivered & payment collected.`);
      onOpenChange(false);
    } finally {
      setSubmitting(false);
    }
  };

  const submitCancel = async () => {
    if (!cancelReason.trim()) {
      toast.error("Please enter a reason for cancelling");
      return;
    }
    setSubmitting(true);
    try {
      await onCancel(order.id, cancelReason.trim());
      setCancelOpen(false);
      setCancelReason("");
      onOpenChange(false);
    } finally {
      setSubmitting(false);
    }
  };

  const age = timeAgo(order.created_at);
  const createdDate = new Date(order.created_at).toLocaleString("en-IN", {
    dateStyle: "medium",
    timeStyle: "short",
  });

  const isDelivery = (order.fulfillment_type || (order as any).fulfillment) === "delivery";
  const isPending = order.status === "CONFIRMED" || order.status === "RESERVED" || order.status === "PICKING";
  const isReady = order.status === "READY_FOR_PICKUP" || order.status === "OUT_FOR_DELIVERY";
  const isFinished = order.status === "COMPLETED" || order.status === "CANCELLED" || order.status === "EXPIRED";

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="w-[96vw] sm:max-w-2xl max-h-[90vh] p-0 flex flex-col overflow-hidden rounded-2xl border border-slate-200 shadow-xl bg-white">
          {/* Header */}
          <DialogHeader className="p-4 sm:p-5 border-b border-slate-200 bg-slate-50/90 shrink-0">
            <div className="flex items-center justify-between gap-3 pr-8">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="font-mono text-base sm:text-lg font-bold text-slate-900 bg-white border border-slate-200 px-3 py-1 rounded-lg shadow-2xs tabular-nums">
                  {uniformOrderId}
                </span>

                <span className="text-xs font-semibold px-2.5 py-1 rounded-md flex items-center gap-1.5 bg-slate-100 text-slate-700 border border-slate-200">
                  {isDelivery ? (
                    <>
                      <Truck className="w-3.5 h-3.5 text-slate-600" />
                      <span>Delivery</span>
                    </>
                  ) : (
                    <>
                      <ShoppingBag className="w-3.5 h-3.5 text-slate-600" />
                      <span>Pickup</span>
                    </>
                  )}
                </span>

                {STAGE[order.status] && (
                  <span
                    className={`text-xs font-semibold px-2.5 py-1 rounded-md border ${
                      isPending
                        ? "bg-amber-50 text-amber-800 border-amber-200"
                        : isReady
                        ? "bg-emerald-50 text-emerald-800 border-emerald-200"
                        : order.status === "COMPLETED"
                        ? "bg-slate-100 text-slate-700 border-slate-200"
                        : "bg-rose-50 text-rose-700 border-rose-200"
                    }`}
                  >
                    {STAGE[order.status].label}
                  </span>
                )}
              </div>

              <Button
                variant="outline"
                size="sm"
                onClick={handlePrint}
                className="h-8 text-xs font-semibold gap-1.5 border-slate-200 text-slate-700 hover:bg-slate-100 hover:text-slate-900 shrink-0 shadow-2xs"
              >
                <Printer className="w-3.5 h-3.5 text-slate-500" />
                <span className="hidden sm:inline">Print slip</span>
              </Button>
            </div>

            <DialogDescription className="text-xs text-slate-500 pt-1.5 flex items-center gap-1.5">
              <Clock className="w-3.5 h-3.5 text-slate-400 shrink-0" />
              <span>
                Placed {age} ({createdDate})
              </span>
            </DialogDescription>
          </DialogHeader>

          {/* Body */}
          <div className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-4 max-w-full scrollbar-thin">
            {/* Customer & Delivery Section */}
            <div className="bg-slate-50/80 rounded-xl p-4 border border-slate-200 space-y-3">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-[10px] uppercase font-bold text-slate-500 tracking-wider">
                    Customer Information
                  </div>
                  <h3 className="text-base font-bold text-slate-900 truncate mt-0.5">
                    {order.customer_name || "Customer"}
                  </h3>
                  <div className="text-xs font-semibold text-slate-700 font-mono tabular-nums mt-0.5">
                    {formatPhoneDisplay(order.customer_phone)}
                  </div>
                </div>

                {phoneRaw && (
                  <div className="flex items-center gap-2 flex-wrap shrink-0">
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={handleCopyPhone}
                      className="h-8 text-xs px-2.5 border-slate-200 text-slate-700 hover:bg-slate-100 shadow-2xs"
                    >
                      <Copy className="w-3.5 h-3.5 mr-1 text-slate-400" />
                      Copy
                    </Button>
                    <a
                      href={`tel:${phoneRaw}`}
                      className="h-8 px-3 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 text-slate-700 text-xs font-semibold inline-flex items-center gap-1.5 transition-colors shadow-2xs"
                    >
                      <Phone className="w-3.5 h-3.5 text-slate-500" />
                      Call
                    </a>
                    <a
                      href={`https://wa.me/${phoneClean}?text=${encodeURIComponent(getWaStatusMessage())}`}
                      target="_blank"
                      rel="noreferrer"
                      className="h-8 px-3 rounded-lg border border-emerald-200 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 text-xs font-semibold inline-flex items-center gap-1.5 transition-colors shadow-2xs"
                    >
                      <MessageCircle className="w-3.5 h-3.5 text-emerald-600" />
                      WhatsApp
                    </a>
                  </div>
                )}
              </div>

              {isDelivery && Boolean(formatAddress(order.delivery_address)) && (() => {
                const coords = getOrderCoordinates(order);
                return (
                  <div className="pt-3 border-t border-slate-200 text-xs text-slate-700 flex items-start justify-between gap-2">
                    <div className="flex items-start gap-2 min-w-0">
                      <MapPin className="w-4 h-4 text-slate-400 shrink-0 mt-0.5" />
                      <div className="break-words">
                        <span className="font-semibold text-slate-800">Address: </span>
                        {formatAddress(order.delivery_address)}
                      </div>
                    </div>
                    {coords.lat != null && coords.lng != null && (
                      <a
                        href={`https://maps.google.com/?q=${coords.lat},${coords.lng}`}
                        target="_blank"
                        rel="noreferrer"
                        className="text-indigo-600 hover:text-indigo-800 font-semibold shrink-0 text-xs inline-flex items-center gap-1 ml-2"
                      >
                        <span>Open Maps</span>
                        <ExternalLink className="w-3 h-3 text-indigo-500" />
                      </a>
                    )}
                  </div>
                );
              })()}

              {order.slot_start && (
                <div className="text-xs font-medium text-slate-600 pt-2 border-t border-slate-200 flex items-center gap-1.5">
                  <Clock className="w-3.5 h-3.5 text-slate-400" />
                  <span>
                    Scheduled Slot:{" "}
                    <strong className="text-slate-800 tabular-nums font-mono">
                      {order.slot_start} {order.slot_end ? `– ${order.slot_end}` : ""}
                    </strong>
                  </span>
                </div>
              )}
            </div>

            {/* Items Table */}
            <div className="space-y-2">
              <div className="flex items-center justify-between text-xs font-semibold text-slate-700 px-0.5">
                <span>Items Ordered ({order.items?.length || 0})</span>
                <span className="text-[11px] text-slate-400 font-normal">All rates inclusive of tax</span>
              </div>

              <div className="w-full overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-2xs">
                <table className="w-full text-xs text-left border-collapse">
                  <thead className="bg-slate-50 text-slate-500 uppercase tracking-wider text-[10px] font-semibold border-b border-slate-200">
                    <tr>
                      <th className="py-2.5 px-3 w-8 text-center">#</th>
                      <th className="py-2.5 px-3">Product Name</th>
                      <th className="py-2.5 px-3 text-center whitespace-nowrap">Quantity</th>
                      <th className="py-2.5 px-3 text-right whitespace-nowrap">Unit Rate</th>
                      <th className="py-2.5 px-4 text-right whitespace-nowrap">Amount</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {order.items && order.items.length > 0 ? (
                      order.items.map((it, idx) => (
                        <tr key={it.id || idx} className="hover:bg-slate-50/60 transition-colors">
                          <td className="py-2.5 px-3 text-center text-slate-400 font-mono text-[11px] tabular-nums">
                            {idx + 1}
                          </td>
                          <td className="py-2.5 px-3 font-semibold text-slate-900 break-words">
                            <div>{it.product_name || (it as any).name || "Item"}</div>
                            {it.pack_label && (
                              <div className="text-slate-500 font-normal text-[11px] mt-0.5">
                                {it.pack_label}
                              </div>
                            )}
                          </td>
                          <td className="py-2.5 px-3 text-center font-mono font-medium text-slate-800 whitespace-nowrap tabular-nums">
                            {formatQty(it.qty, it.unit || "pc")}
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono text-slate-600 whitespace-nowrap tabular-nums">
                            {rupees(it.price_paise || (it as any).unit_price_paise || 0)}
                          </td>
                          <td className="py-2.5 px-4 text-right font-mono font-bold text-slate-900 whitespace-nowrap tabular-nums">
                            {rupees(it.line_total_paise)}
                          </td>
                        </tr>
                      ))
                    ) : (
                      <tr>
                        <td colSpan={5} className="py-8 text-center text-slate-400 italic">
                          No item line details available
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Bill & Payment Summary */}
            <div className="bg-slate-50/80 rounded-xl p-4 border border-slate-200 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
              <div>
                <span className="text-[10px] uppercase font-bold text-slate-500 tracking-wider block">
                  Payment Status
                </span>
                <div className="mt-1.5 flex items-center gap-2 flex-wrap">
                  {order.payment_status === "paid" ? (
                    <span className="inline-flex items-center gap-1.5 text-xs font-semibold px-2.5 py-1 rounded-md bg-emerald-50 text-emerald-800 border border-emerald-200 shadow-2xs">
                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                      <span>Paid Online</span>
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1.5 text-xs font-semibold px-2.5 py-1 rounded-md bg-amber-50 text-amber-800 border border-amber-200 shadow-2xs">
                      <Banknote className="w-3.5 h-3.5 text-amber-600" />
                      <span>Collect at Counter</span>
                      {order.collected_mode && ` (${order.collected_mode.toUpperCase()})`}
                    </span>
                  )}
                  {order.payment_method && (
                    <span className="text-xs text-slate-500 font-medium capitalize">
                      via {order.payment_method}
                    </span>
                  )}
                </div>
              </div>

              <div className="text-left sm:text-right">
                <span className="text-[10px] uppercase font-bold text-slate-500 tracking-wider block">
                  Total Bill Amount
                </span>
                <span className="text-2xl font-display font-extrabold text-slate-900 tabular-nums">
                  {rupees(order.total_paise)}
                </span>
              </div>
            </div>

            {/* Customer Rating & Review (Spec 16) */}
            {order.rating && (
              <div className="bg-gradient-to-br from-amber-50/80 to-amber-100/40 rounded-xl p-4 border border-amber-200/90 shadow-2xs space-y-2.5">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <span className="text-[10px] uppercase font-bold text-amber-900 tracking-wider">
                      Customer Rating & Review
                    </span>
                    <div className="flex items-center gap-0.5">
                      {[1, 2, 3, 4, 5].map((s) => (
                        <Star
                          key={s}
                          className={`w-4 h-4 ${
                            s <= (order.rating?.stars || 0)
                              ? "text-amber-500 fill-amber-500"
                              : "text-slate-200"
                          }`}
                        />
                      ))}
                    </div>
                    <span className="text-xs font-extrabold text-amber-950 font-mono">
                      {order.rating.stars} / 5
                    </span>
                  </div>
                  {order.rating.created_at && (
                    <span className="text-[11px] text-slate-500 font-medium">
                      Rated {timeAgo(order.rating.created_at)}
                    </span>
                  )}
                </div>

                {order.rating.tags && order.rating.tags.length > 0 && (
                  <div className="flex flex-wrap gap-1.5 pt-0.5">
                    {order.rating.tags.map((tag, idx) => (
                      <span
                        key={idx}
                        className="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-white text-amber-900 border border-amber-200 shadow-2xs"
                      >
                        {tag}
                      </span>
                    ))}
                  </div>
                )}

                {order.rating.comment && (
                  <div className="bg-white/90 p-2.5 rounded-lg border border-amber-100 text-xs text-slate-800 italic">
                    "{order.rating.comment}"
                  </div>
                )}

                {order.rating.store_reply && (
                  <div className="bg-teal-50/90 border border-teal-200 rounded-lg p-2.5 space-y-0.5">
                    <p className="text-[10px] font-bold uppercase tracking-wider text-teal-800">Store Reply</p>
                    <p className="text-xs text-teal-950 italic">"{order.rating.store_reply}"</p>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Footer Actions */}
          <DialogFooter className="p-4 bg-slate-50 border-t border-slate-200 flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-2 shrink-0">
            <div>
              {!isFinished && (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => setCancelOpen(true)}
                  disabled={submitting}
                  className="text-xs text-slate-500 hover:text-rose-600 hover:bg-rose-50 font-medium"
                >
                  <XCircle className="w-3.5 h-3.5 mr-1" />
                  Cancel order
                </Button>
              )}
            </div>

            <div className="flex items-center justify-end gap-2 flex-wrap">
              <Button
                variant="outline"
                size="sm"
                onClick={() => onOpenChange(false)}
                className="text-xs border-slate-200 text-slate-700 hover:bg-slate-100"
              >
                Close
              </Button>

              {/* Ready Button for pending orders */}
              {isPending && (
                <Button
                  onClick={handleMarkReady}
                  disabled={submitting}
                  className="bg-[#4a6fa5] hover:bg-[#3d5e8f] text-white font-semibold text-xs h-9 px-4 rounded-lg shadow-sm transition-all active:scale-98"
                >
                  <ShoppingBag className="w-3.5 h-3.5 mr-1.5" />
                  Mark as Ready
                </Button>
              )}

              {/* Mark Finished Button for active orders */}
              {!isFinished && (
                <Button
                  onClick={handleMarkFinished}
                  disabled={submitting}
                  className="bg-[#3d7a5e] hover:bg-[#316655] text-white font-semibold text-xs h-9 px-4 rounded-lg shadow-sm transition-all active:scale-98"
                >
                  <CheckCircle2 className="w-3.5 h-3.5 mr-1.5" />
                  Mark Finished (Paid & Taken)
                </Button>
              )}
            </div>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Handover & Cash Collection Dialog */}
      <Dialog open={handoverOpen} onOpenChange={setHandoverOpen}>
        <DialogContent className="sm:max-w-md rounded-2xl">
          <DialogHeader>
            <DialogTitle className="text-base font-bold text-slate-900">
              Complete Order · {uniformOrderId}
            </DialogTitle>
            <DialogDescription className="text-xs text-slate-500">
              Confirm that {order.customer_name || "customer"} has paid{" "}
              <strong className="text-slate-800 font-mono tabular-nums">{rupees(order.total_paise)}</strong> and collected all goods.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4 py-2">
            {order.payment_status !== "paid" && (
              <div className="space-y-2">
                <Label className="text-xs font-bold text-slate-700">Payment method collected</Label>
                <RadioGroup
                  value={collectedMode}
                  onValueChange={(v) => setCollectedMode(v as any)}
                  className="grid grid-cols-3 gap-2"
                >
                  {(["cash", "upi", "card"] as const).map((mode) => (
                    <label
                      key={mode}
                      htmlFor={`dialog-mode-${mode}`}
                      className={`flex items-center justify-center gap-1.5 h-9 rounded-lg border text-xs font-bold uppercase cursor-pointer transition-all ${
                        collectedMode === mode
                          ? "bg-slate-900 text-white border-slate-900 shadow-2xs"
                          : "bg-white text-slate-700 border-slate-200 hover:bg-slate-50"
                      }`}
                    >
                      <RadioGroupItem value={mode} id={`dialog-mode-${mode}`} className="sr-only" />
                      <span>{mode}</span>
                    </label>
                  ))}
                </RadioGroup>
              </div>
            )}

            <div className="space-y-1.5">
              <Label className="text-xs font-bold text-slate-700">
                Customer Pickup Code (Optional)
              </Label>
              <Input
                placeholder="e.g. 123456"
                value={pickupCode}
                onChange={(e) => setPickupCode(e.target.value)}
                maxLength={6}
                className="font-mono text-center tracking-widest text-base h-10 rounded-xl"
              />
            </div>
          </div>

          <DialogFooter className="gap-2 sm:gap-0">
            <Button
              variant="outline"
              onClick={() => setHandoverOpen(false)}
              disabled={submitting}
              className="text-xs"
            >
              Cancel
            </Button>
            <Button
              onClick={confirmHandover}
              disabled={submitting}
              className="bg-[#3d7a5e] hover:bg-[#316655] text-white font-semibold text-xs h-9 px-4 rounded-lg shadow-sm transition-all active:scale-98"
            >
              {submitting ? "Saving…" : "Confirm Finished (Paid & Taken)"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Cancel Order Dialog */}
      <Dialog open={cancelOpen} onOpenChange={setCancelOpen}>
        <DialogContent className="sm:max-w-md rounded-2xl">
          <DialogHeader>
            <DialogTitle className="text-base font-bold text-slate-900">
              Cancel Order {uniformOrderId}?
            </DialogTitle>
            <DialogDescription className="text-xs text-slate-500">
              This will release reserved inventory back into stock and notify the customer.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-2 py-2">
            <Label className="text-xs font-bold text-slate-700">Reason for cancellation</Label>
            <Input
              placeholder="e.g. Customer cancelled, out of stock, incorrect address"
              value={cancelReason}
              onChange={(e) => setCancelReason(e.target.value)}
              className="text-sm rounded-xl"
            />
          </div>

          <DialogFooter className="gap-2 sm:gap-0">
            <Button
              variant="outline"
              onClick={() => setCancelOpen(false)}
              disabled={submitting}
              className="text-xs"
            >
              Keep Order
            </Button>
            <Button
              variant="destructive"
              onClick={submitCancel}
              disabled={submitting}
              className="text-xs font-semibold rounded-lg"
            >
              {submitting ? "Cancelling…" : "Yes, Cancel Order"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
