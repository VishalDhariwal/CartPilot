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
  Package,
  Truck,
  ShoppingBag,
  ExternalLink,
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
  if (diffMins < 60) return `${diffMins} min ago`;
  const diffHours = Math.floor(diffMins / 60);
  if (diffHours < 24) return `${diffHours} hr ago`;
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

  const getWaStatusMessage = () => {
    const cust = order.customer_name || "Customer";
    if (order.status === "CONFIRMED" || order.status === "RESERVED") {
      return `Namaste ${cust}, your order #${order.short_code} is confirmed by ${storeName} and is being packed. Total: ${rupees(order.total_paise)}.`;
    }
    if (order.status === "PICKING") {
      return `Namaste ${cust}, your order #${order.short_code} is being packed right now at ${storeName}. We will notify you once ready!`;
    }
    if (order.status === "READY_FOR_PICKUP") {
      return `Namaste ${cust}, your order #${order.short_code} is packed and READY FOR PICKUP at ${storeName}! Please show your pickup code at the counter.`;
    }
    if (order.status === "OUT_FOR_DELIVERY") {
      return `Namaste ${cust}, your order #${order.short_code} from ${storeName} is OUT FOR DELIVERY to your address!`;
    }
    if (order.status === "COMPLETED") {
      return `Namaste ${cust}, your order #${order.short_code} from ${storeName} has been completed. Thank you for shopping with us!`;
    }
    return `Namaste ${cust}, update on your order #${order.short_code} from ${storeName}.`;
  };

  const handleCopyPhone = () => {
    if (order.customer_phone) {
      navigator.clipboard.writeText(order.customer_phone);
      toast.success("Phone number copied");
    }
  };

  const handlePrint = () => {
    const printWindow = window.open("", "_blank");
    if (!printWindow) return;
    const itemsHtml = (order.items || [])
      .map(
        (it) => `
        <tr>
          <td style="padding: 6px 0; border-bottom: 1px dashed #ddd;">${it.product_name}</td>
          <td style="padding: 6px 0; border-bottom: 1px dashed #ddd; text-align: center;">${
            it.pack_label || formatQty(it.qty, it.unit)
          }</td>
          <td style="padding: 6px 0; border-bottom: 1px dashed #ddd; text-align: right;">${rupees(
            it.line_total_paise
          )}</td>
        </tr>`
      )
      .join("");

    printWindow.document.write(`
      <html>
        <head>
          <title>Packing Slip #${order.short_code}</title>
          <style>
            body { font-family: monospace; padding: 20px; max-width: 380px; margin: auto; }
            h2 { margin: 0 0 4px; text-align: center; }
            .sub { text-align: center; font-size: 12px; margin-bottom: 16px; }
            table { width: 100%; border-collapse: collapse; font-size: 13px; }
            .total { margin-top: 12px; text-align: right; font-size: 16px; font-weight: bold; }
          </style>
        </head>
        <body>
          <h2>${storeName}</h2>
          <div class="sub">Order #${order.short_code} · ${order.fulfillment_type.toUpperCase()}</div>
          <p><strong>Customer:</strong> ${order.customer_name || "Customer"}<br/>
             <strong>Phone:</strong> ${order.customer_phone || "—"}<br/>
             ${order.delivery_address ? `<strong>Address:</strong> ${order.delivery_address}<br/>` : ""}
             <strong>Time:</strong> ${new Date(order.created_at).toLocaleString()}</p>
          <hr style="border: none; border-top: 1px dashed #000;"/>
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
          <div class="total">Total: ${rupees(order.total_paise)} (${
            order.payment_status === "paid" ? "PAID ONLINE" : "PAY AT STORE"
          })</div>
          <script>
            window.onload = function() { window.print(); window.close(); }
          </script>
        </body>
      </html>
    `);
    printWindow.document.close();
  };

  const handleMainAction = async () => {
    if (submitting) return;

    if (order.status === "CONFIRMED") {
      setSubmitting(true);
      try {
        await onTransition(order.id, "PICKING");
        toast.success(`Order #${order.short_code} is now Packing`);
      } finally {
        setSubmitting(false);
      }
      return;
    }

    if (order.status === "RESERVED") {
      setHandoverOpen(true);
      return;
    }

    if (order.status === "PICKING") {
      setSubmitting(true);
      try {
        if (order.fulfillment_type === "pickup") {
          await onTransition(order.id, "READY_FOR_PICKUP");
          toast.success(`Order #${order.short_code} is Ready for Pickup`);
        } else {
          await onTransition(order.id, "OUT_FOR_DELIVERY");
          toast.success(`Order #${order.short_code} is Out for Delivery`);
        }
      } finally {
        setSubmitting(false);
      }
      return;
    }

    if (order.status === "READY_FOR_PICKUP") {
      setHandoverOpen(true);
      return;
    }

    if (order.status === "OUT_FOR_DELIVERY") {
      setSubmitting(true);
      try {
        await onTransition(order.id, "COMPLETED");
        toast.success(`Order #${order.short_code} marked Delivered`);
      } finally {
        setSubmitting(false);
      }
      return;
    }
  };

  const confirmHandover = async () => {
    setSubmitting(true);
    try {
      if (order.status === "RESERVED") {
        await onTransition(order.id, "COMPLETED", {
          collected_mode: collectedMode,
          pickup_code: pickupCode.trim() || undefined,
        });
      } else {
        await onTransition(order.id, "COMPLETED", {
          pickup_code: pickupCode.trim() || undefined,
        });
      }
      setHandoverOpen(false);
      setPickupCode("");
      toast.success(`Order #${order.short_code} completed`);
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

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="w-full sm:max-w-2xl max-h-[90vh] p-0 flex flex-col overflow-hidden">
          {/* Header */}
          <DialogHeader className="p-5 border-b border-slate-100 bg-slate-50/70">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <span className="font-mono text-xl font-extrabold text-slate-900 bg-white border border-slate-200 px-3 py-1 rounded-xl shadow-xs">
                  #{order.short_code}
                </span>
                <span
                  className={`text-xs font-bold px-2.5 py-1 rounded-full flex items-center gap-1.5 ${
                    order.fulfillment_type === "delivery"
                      ? "bg-purple-100 text-purple-800"
                      : "bg-blue-100 text-blue-800"
                  }`}
                >
                  {order.fulfillment_type === "delivery" ? (
                    <>
                      <Truck className="w-3.5 h-3.5" /> Delivery
                    </>
                  ) : (
                    <>
                      <ShoppingBag className="w-3.5 h-3.5" /> Pickup
                    </>
                  )}
                </span>
                {STAGE[order.status] && (
                  <span
                    className={`text-xs font-bold uppercase tracking-wider px-2.5 py-1 rounded-full ${STAGE[order.status].tag}`}
                  >
                    {STAGE[order.status].label}
                  </span>
                )}
              </div>

              <div className="flex items-center gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={handlePrint}
                  className="h-8 text-xs font-semibold gap-1.5"
                >
                  <Printer className="w-3.5 h-3.5" />
                  Print slip
                </Button>
              </div>
            </div>

            <DialogDescription className="text-xs text-slate-500 pt-1.5 flex items-center gap-1.5">
              <Clock className="w-3.5 h-3.5 text-slate-400" />
              <span>Created {age} · {createdDate}</span>
            </DialogDescription>
          </DialogHeader>

          {/* Body */}
          <div className="flex-1 overflow-y-auto p-5 space-y-4">
            {/* Customer & Delivery Card */}
            <div className="bg-slate-50 rounded-xl p-4 border border-slate-200/80 space-y-3">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div>
                  <span className="text-[11px] uppercase font-bold text-slate-400 block tracking-wider">
                    Customer Details
                  </span>
                  <h4 className="text-base font-bold text-slate-900">
                    {order.customer_name || "Customer"}
                  </h4>
                  <p className="text-sm font-bold text-slate-800 font-mono mt-0.5">
                    {formatPhoneDisplay(order.customer_phone)}
                  </p>
                </div>

                {phoneRaw && (
                  <div className="flex items-center gap-2">
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={handleCopyPhone}
                      className="h-8 text-xs px-2.5"
                    >
                      <Copy className="w-3.5 h-3.5 mr-1" />
                      Copy
                    </Button>
                    <a
                      href={`tel:${phoneRaw}`}
                      className="h-8 px-3 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-xs font-bold inline-flex items-center gap-1.5 shadow-xs"
                    >
                      <Phone className="w-3.5 h-3.5" />
                      Call
                    </a>
                    <a
                      href={`https://wa.me/${phoneClean}?text=${encodeURIComponent(getWaStatusMessage())}`}
                      target="_blank"
                      rel="noreferrer"
                      className="h-8 px-3 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold inline-flex items-center gap-1.5 shadow-xs"
                    >
                      <MessageCircle className="w-3.5 h-3.5" />
                      WhatsApp
                    </a>
                  </div>
                )}
              </div>

              {order.fulfillment_type === "delivery" && order.delivery_address && (
                <div className="pt-2.5 border-t border-slate-200/80 text-xs text-slate-700 flex items-start justify-between gap-2">
                  <div className="flex items-start gap-1.5">
                    <MapPin className="w-4 h-4 text-slate-400 shrink-0 mt-0.5" />
                    <div>
                      <span className="font-semibold text-slate-800">Delivery Address: </span>
                      {order.delivery_address}
                    </div>
                  </div>
                  {order.delivery_lat != null && order.delivery_lng != null && (
                    <a
                      href={`https://maps.google.com/?q=${order.delivery_lat},${order.delivery_lng}`}
                      target="_blank"
                      rel="noreferrer"
                      className="text-teal-700 hover:underline font-bold shrink-0 text-xs inline-flex items-center gap-1"
                    >
                      <span>Maps</span>
                      <ExternalLink className="w-3 h-3" />
                    </a>
                  )}
                </div>
              )}

              {order.slot_start && (
                <div className="text-xs font-medium text-slate-600 pt-1 border-t border-slate-200/60">
                  <span className="text-slate-400">Delivery Slot: </span>
                  <strong>{order.slot_start} {order.slot_end ? `– ${order.slot_end}` : ""}</strong>
                </div>
              )}
            </div>

            {/* Items Table (Scrollable) */}
            <div className="space-y-2">
              <div className="flex items-center justify-between text-xs font-bold text-slate-700">
                <span>Items Ordered ({order.items?.length || 0})</span>
                <span className="text-slate-500">Prices in INR</span>
              </div>

              <div className="w-full overflow-x-auto rounded-xl border border-slate-200 bg-white">
                <table className="w-full text-xs text-left border-collapse min-w-[500px]">
                  <thead className="bg-slate-50/90 text-slate-500 uppercase tracking-wider text-[10px] font-bold border-b border-slate-200">
                    <tr>
                      <th className="py-2.5 px-3">#</th>
                      <th className="py-2.5 px-3">Product Name</th>
                      <th className="py-2.5 px-3 text-center">Quantity</th>
                      <th className="py-2.5 px-3 text-right">Unit Rate</th>
                      <th className="py-2.5 px-3 text-right">Total</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {order.items && order.items.length > 0 ? (
                      order.items.map((it, idx) => (
                        <tr key={it.id || idx} className="hover:bg-slate-50/60">
                          <td className="py-2.5 px-3 text-slate-400 font-mono">{idx + 1}</td>
                          <td className="py-2.5 px-3 font-semibold text-slate-900">
                            {it.product_name}
                            {it.pack_label && (
                              <span className="text-slate-400 font-normal ml-1.5 text-[11px]">
                                ({it.pack_label})
                              </span>
                            )}
                          </td>
                          <td className="py-2.5 px-3 text-center font-mono font-medium text-slate-800">
                            {formatQty(it.qty, it.unit)}
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono text-slate-600">
                            {rupees(it.price_paise)}
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono font-bold text-slate-900">
                            {rupees(it.line_total_paise)}
                          </td>
                        </tr>
                      ))
                    ) : (
                      <tr>
                        <td colSpan={5} className="py-6 text-center text-slate-400 italic">
                          No item line details available
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Bill & Payment Summary */}
            <div className="bg-slate-50 rounded-xl p-4 border border-slate-200 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
              <div>
                <span className="text-[11px] uppercase font-bold text-slate-400 tracking-wider block">
                  Payment Status
                </span>
                <div className="mt-1 flex items-center gap-2">
                  {order.payment_status === "paid" ? (
                    <span className="inline-flex items-center gap-1.5 text-xs font-extrabold px-3 py-1 rounded-full bg-emerald-100 text-emerald-800">
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      Paid Online
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1.5 text-xs font-extrabold px-3 py-1 rounded-full bg-amber-100 text-amber-900">
                      Pay at Store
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

              <div className="text-right">
                <span className="text-[11px] uppercase font-bold text-slate-400 tracking-wider block">
                  Total Bill Amount
                </span>
                <span className="text-2xl font-display font-extrabold text-slate-900">
                  {rupees(order.total_paise)}
                </span>
              </div>
            </div>
          </div>

          {/* Footer Actions */}
          <DialogFooter className="p-4 bg-slate-50 border-t border-slate-200 flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-2.5">
            <div className="flex items-center gap-2">
              {order.status !== "COMPLETED" &&
                order.status !== "CANCELLED" &&
                order.status !== "EXPIRED" && (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => setCancelOpen(true)}
                    disabled={submitting}
                    className="text-xs text-rose-600 hover:text-rose-700 hover:bg-rose-50 font-semibold"
                  >
                    <XCircle className="w-3.5 h-3.5 mr-1" />
                    Cancel order
                  </Button>
                )}
            </div>

            <div className="flex items-center justify-end gap-2">
              <Button
                variant="outline"
                size="sm"
                onClick={() => onOpenChange(false)}
                className="text-xs"
              >
                Close
              </Button>

              {order.status === "CONFIRMED" && (
                <Button
                  onClick={handleMainAction}
                  disabled={submitting}
                  className="bg-teal-700 hover:bg-teal-800 text-white font-bold text-xs h-9 px-4 shadow-sm"
                >
                  <Package className="w-3.5 h-3.5 mr-1.5" />
                  Accept & Start Packing
                </Button>
              )}

              {order.status === "RESERVED" && (
                <Button
                  onClick={handleMainAction}
                  disabled={submitting}
                  className="bg-teal-700 hover:bg-teal-800 text-white font-bold text-xs h-9 px-4 shadow-sm"
                >
                  <CheckCircle2 className="w-3.5 h-3.5 mr-1.5" />
                  Customer Collected (Collect {rupees(order.total_paise)})
                </Button>
              )}

              {order.status === "PICKING" && (
                <Button
                  onClick={handleMainAction}
                  disabled={submitting}
                  className="bg-indigo-700 hover:bg-indigo-800 text-white font-bold text-xs h-9 px-4 shadow-sm"
                >
                  {order.fulfillment_type === "pickup" ? (
                    <>
                      <ShoppingBag className="w-3.5 h-3.5 mr-1.5" />
                      Mark Ready for Pickup
                    </>
                  ) : (
                    <>
                      <Truck className="w-3.5 h-3.5 mr-1.5" />
                      Mark Out for Delivery
                    </>
                  )}
                </Button>
              )}

              {order.status === "READY_FOR_PICKUP" && (
                <Button
                  onClick={handleMainAction}
                  disabled={submitting}
                  className="bg-emerald-700 hover:bg-emerald-800 text-white font-bold text-xs h-9 px-4 shadow-sm"
                >
                  <CheckCircle2 className="w-3.5 h-3.5 mr-1.5" />
                  Handed Over to Customer
                </Button>
              )}

              {order.status === "OUT_FOR_DELIVERY" && (
                <Button
                  onClick={handleMainAction}
                  disabled={submitting}
                  className="bg-emerald-700 hover:bg-emerald-800 text-white font-bold text-xs h-9 px-4 shadow-sm"
                >
                  <CheckCircle2 className="w-3.5 h-3.5 mr-1.5" />
                  Mark Delivered
                </Button>
              )}
            </div>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Handover Dialog */}
      <Dialog open={handoverOpen} onOpenChange={setHandoverOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Complete Handover · #{order.short_code}</DialogTitle>
            <DialogDescription>
              {order.status === "RESERVED"
                ? "This order was reserved to pay at store. Select payment mode collected."
                : "Ask the customer for the 6-digit pickup code."}
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4 py-2">
            {order.payment_status !== "paid" && (
              <div className="space-y-2">
                <Label className="text-xs font-bold text-slate-700">Payment mode collected</Label>
                <RadioGroup
                  value={collectedMode}
                  onValueChange={(v) => setCollectedMode(v as any)}
                  className="flex gap-4"
                >
                  <div className="flex items-center space-x-2">
                    <RadioGroupItem value="cash" id="dialog-mode-cash" />
                    <Label htmlFor="dialog-mode-cash" className="text-xs font-semibold">Cash</Label>
                  </div>
                  <div className="flex items-center space-x-2">
                    <RadioGroupItem value="upi" id="dialog-mode-upi" />
                    <Label htmlFor="dialog-mode-upi" className="text-xs font-semibold">UPI</Label>
                  </div>
                  <div className="flex items-center space-x-2">
                    <RadioGroupItem value="card" id="dialog-mode-card" />
                    <Label htmlFor="dialog-mode-card" className="text-xs font-semibold">Card</Label>
                  </div>
                </RadioGroup>
              </div>
            )}

            <div className="space-y-1.5">
              <Label className="text-xs font-bold text-slate-700">
                Customer Pickup Code (optional for staff override)
              </Label>
              <Input
                placeholder="e.g. 123456"
                value={pickupCode}
                onChange={(e) => setPickupCode(e.target.value)}
                maxLength={6}
                className="font-mono text-center tracking-widest text-base"
              />
            </div>
          </div>

          <DialogFooter className="gap-2 sm:gap-0">
            <Button
              variant="outline"
              onClick={() => setHandoverOpen(false)}
              disabled={submitting}
            >
              Cancel
            </Button>
            <Button
              onClick={confirmHandover}
              disabled={submitting}
              className="bg-emerald-700 hover:bg-emerald-800 text-white font-bold"
            >
              {submitting ? "Saving…" : "Confirm & Hand Over"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Cancel Order Dialog */}
      <Dialog open={cancelOpen} onOpenChange={setCancelOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Cancel Order #{order.short_code}?</DialogTitle>
            <DialogDescription>
              Are you sure? This will release reserved inventory and notify the customer.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-2 py-2">
            <Label className="text-xs font-bold text-slate-700">Reason for cancellation</Label>
            <Input
              placeholder="e.g. Item out of stock, customer requested cancellation"
              value={cancelReason}
              onChange={(e) => setCancelReason(e.target.value)}
              className="text-sm"
            />
          </div>

          <DialogFooter className="gap-2 sm:gap-0">
            <Button
              variant="outline"
              onClick={() => setCancelOpen(false)}
              disabled={submitting}
            >
              Keep Order
            </Button>
            <Button
              variant="destructive"
              onClick={submitCancel}
              disabled={submitting}
              className="font-bold"
            >
              {submitting ? "Cancelling…" : "Yes, Cancel Order"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
