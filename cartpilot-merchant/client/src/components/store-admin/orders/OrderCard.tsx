import React, { useState } from "react";
import {
  Phone,
  MessageCircle,
  MapPin,
  Clock,
  MoreVertical,
  Printer,
  Copy,
  XCircle,
  CheckCircle2,
  Package,
  Truck,
  ShoppingBag,
  Star,
} from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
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
import { formatOrderDisplayId } from "@/lib/order";
import { formatAddress, getOrderCoordinates } from "@/lib/address";
export { formatAddress, getOrderCoordinates };
import { toast } from "sonner";

export interface OrderItemData {
  id?: string;
  product_id?: string;
  product_name?: string;
  name?: string;
  qty: number;
  unit?: string;
  pack_label?: string | null;
  price_paise?: number;
  unit_price_paise?: number;
  line_total_paise: number;
}

export interface OrderRatingData {
  stars: number;
  tags?: string[];
  comment?: string | null;
  store_reply?: string | null;
  created_at?: string;
}

export interface StoreOrder {
  id: string;
  short_code: string;
  customer_name?: string | null;
  customer_phone?: string | null;
  fulfillment_type?: "pickup" | "delivery";
  fulfillment?: "pickup" | "delivery";
  status: string;
  total_paise: number;
  payment_status: string;
  payment_method?: string | null;
  delivery_address?: string | Record<string, any> | null;
  delivery_lat?: number | null;
  delivery_lng?: number | null;
  slot_start?: string | null;
  slot_end?: string | null;
  collected_mode?: string | null;
  pickup_code?: string | null;
  created_at: string;
  items?: OrderItemData[];
  rating?: OrderRatingData | null;
}

interface OrderCardProps {
  order: StoreOrder;
  storeName?: string;
  onTransition: (orderId: string, nextStatus: string, payload?: any) => Promise<void>;
  onCancel: (orderId: string, reason: string) => Promise<void>;
  /** Just arrived on the live board: highlighted for a few seconds */
  isNew?: boolean;
}

/** One small tag per stage, instead of tabs */
export const STAGE: Record<string, { label: string; tag: string; bar: string }> = {
  CONFIRMED: { label: "New", tag: "bg-rose-600 text-white", bar: "border-t-rose-500" },
  RESERVED: { label: "New · pay at store", tag: "bg-rose-600 text-white", bar: "border-t-rose-500" },
  PENDING_PAYMENT: { label: "New · Payment Pending", tag: "bg-amber-600 text-white", bar: "border-t-amber-500" },
  PICKING: { label: "Packing", tag: "bg-amber-100 text-amber-900", bar: "border-t-amber-400" },
  READY_FOR_PICKUP: { label: "Ready", tag: "bg-emerald-100 text-emerald-800", bar: "border-t-emerald-500" },
  OUT_FOR_DELIVERY: { label: "On the way", tag: "bg-sky-100 text-sky-800", bar: "border-t-sky-500" },
  COMPLETED: { label: "Done", tag: "bg-slate-100 text-slate-600", bar: "border-t-slate-200" },
  CANCELLED: { label: "Cancelled", tag: "bg-slate-100 text-slate-500", bar: "border-t-slate-200" },
  EXPIRED: { label: "Payment timed out", tag: "bg-slate-100 text-slate-500", bar: "border-t-slate-200" },
};

function timeAgo(dateString: string): { label: string; minutes: number } {
  const diffMs = Date.now() - new Date(dateString).getTime();
  const diffMins = Math.max(0, Math.floor(diffMs / 60000));
  if (diffMins < 1) return { label: "Just now", minutes: 0 };
  if (diffMins < 60) return { label: `${diffMins} min ago`, minutes: diffMins };
  const diffHours = Math.floor(diffMins / 60);
  if (diffHours < 24) return { label: `${diffHours} hr ago`, minutes: diffMins };
  const diffDays = Math.floor(diffHours / 24);
  return { label: `${diffDays}d ago`, minutes: diffMins };
}

function formatPhoneDisplay(phone?: string | null): string {
  if (!phone) return "—";
  const digits = phone.replace(/\D/g, "");
  if (digits.length === 10) {
    return `${digits.slice(0, 5)} ${digits.slice(5)}`;
  }
  if (digits.length === 12 && digits.startsWith("91")) {
    return `+91 ${digits.slice(2, 7)} ${digits.slice(7)}`;
  }
  return phone;
}

export function OrderCard({
  order,
  storeName = "our shop",
  onTransition,
  onCancel,
  isNew = false,
}: OrderCardProps) {
  const [cancelOpen, setCancelOpen] = useState(false);
  const [cancelReason, setCancelReason] = useState("");
  const [handoverOpen, setHandoverOpen] = useState(false);
  const [pickupCode, setPickupCode] = useState("");
  const [collectedMode, setCollectedMode] = useState<"cash" | "upi" | "card">("cash");
  const [submitting, setSubmitting] = useState(false);

  const { label: ageLabel, minutes: ageMinutes } = timeAgo(order.created_at);

  const isUrgent =
    (order.status === "CONFIRMED" || order.status === "RESERVED" || order.status === "PICKING") &&
    ageMinutes >= 20;
  const isWarning =
    (order.status === "CONFIRMED" || order.status === "RESERVED" || order.status === "PICKING") &&
    ageMinutes >= 10 &&
    !isUrgent;

  const phoneRaw = order.customer_phone?.replace(/\D/g, "") || "";
  const phoneClean = phoneRaw.length === 12 && phoneRaw.startsWith("91") ? phoneRaw : `91${phoneRaw}`;

  const statusInWords =
    order.status === "CONFIRMED" || order.status === "RESERVED"
      ? "received and being packed"
      : order.status === "PICKING"
      ? "being packed right now"
      : order.status === "READY_FOR_PICKUP"
      ? "packed and ready for pickup at our counter"
      : order.status === "OUT_FOR_DELIVERY"
      ? "out for delivery to your address"
      : order.status === "COMPLETED"
      ? "completed. Thank you for shopping with us"
      : "updated";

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
      return `Namaste ${cust}, your order ${uniformOrderId} from ${storeName} has been delivered / completed. Thank you for shopping with us!`;
    }
    return `Namaste ${cust}, update on your order ${uniformOrderId} from ${storeName}: ${statusInWords}.`;
  };

  const waText = encodeURIComponent(getWaStatusMessage());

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
            it.pack_label || formatQty(it.qty, it.unit || "pc")
          }</td>
          <td style="padding: 6px 0; border-bottom: 1px dashed #ddd; text-align: right;">${rupees(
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
            body { font-family: monospace; padding: 20px; max-width: 380px; margin: auto; }
            h2 { margin: 0 0 4px; text-align: center; }
            .sub { text-align: center; font-size: 12px; margin-bottom: 16px; }
            table { width: 100%; border-collapse: collapse; font-size: 13px; }
            .total { margin-top: 12px; text-align: right; font-size: 16px; font-weight: bold; }
          </style>
        </head>
        <body>
          <h2>${storeName}</h2>
          <div class="sub">Order ${uniformOrderId} · ${fulfillmentLabel}</div>
          <p><strong>Customer:</strong> ${order.customer_name || "Customer"}<br/>
             <strong>Phone:</strong> ${order.customer_phone || "—"}<br/>
             ${
               formatAddress(order.delivery_address)
                 ? `<strong>Address:</strong> ${formatAddress(order.delivery_address)}<br/>`
                 : ""
             }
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
      } finally {
        setSubmitting(false);
      }
      return;
    }

    if (order.status === "RESERVED") {
      // Pay at store reserved order: opening handover modal to record collected_mode
      setHandoverOpen(true);
      return;
    }

    if (order.status === "PICKING") {
      setSubmitting(true);
      try {
        if (order.fulfillment_type === "pickup") {
          await onTransition(order.id, "READY_FOR_PICKUP");
        } else {
          await onTransition(order.id, "OUT_FOR_DELIVERY");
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
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className={`bg-white rounded-2xl border border-slate-200 border-t-4 ${STAGE[order.status]?.bar || "border-t-slate-200"} p-4 shadow-sm hover:shadow transition-all duration-500 flex flex-col justify-between gap-4 ${
        isNew ? "ring-2 ring-rose-400 ring-offset-2 animate-[pulse_1.2s_ease-in-out_3]" : ""
      }`}
    >
      {/* 1. Header */}
      <div>
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="font-mono text-base font-extrabold text-slate-900 bg-slate-100 px-2.5 py-0.5 rounded-lg">
              {uniformOrderId}
            </span>
            <span
              className={`text-xs font-bold px-2 py-0.5 rounded-full flex items-center gap-1 ${
                order.fulfillment_type === "delivery"
                  ? "bg-purple-100 text-purple-800"
                  : "bg-blue-100 text-blue-800"
              }`}
            >
              {order.fulfillment_type === "delivery" ? (
                <>
                  <Truck className="w-3 h-3" /> Delivery
                </>
              ) : (
                <>
                  <ShoppingBag className="w-3 h-3" /> Pickup
                </>
              )}
            </span>
            {STAGE[order.status] && (
              <span className={`text-[11px] font-bold uppercase tracking-wide px-2 py-0.5 rounded-full ${STAGE[order.status].tag}`}>
                {STAGE[order.status].label}
              </span>
            )}
            {order.rating && (
              <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-amber-100 text-amber-900 border border-amber-300 flex items-center gap-1 shadow-2xs">
                <Star className="w-3 h-3 text-amber-500 fill-amber-500" />
                {order.rating.stars}★
              </span>
            )}
          </div>

          <div className="flex items-center gap-1.5">
            <span
              className={`text-xs font-semibold px-2 py-0.5 rounded-md flex items-center gap-1 ${
                isUrgent
                  ? "bg-rose-100 text-rose-800 animate-pulse font-bold"
                  : isWarning
                  ? "bg-amber-100 text-amber-900 font-bold"
                  : "text-slate-500"
              }`}
            >
              <Clock className="w-3 h-3" />
              {ageLabel}
            </span>

            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100"
                  aria-label="Order actions"
                >
                  <MoreVertical className="w-4 h-4" />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-48">
                <DropdownMenuItem onClick={handlePrint} className="cursor-pointer text-xs">
                  <Printer className="w-3.5 h-3.5 mr-2" />
                  Print packing slip
                </DropdownMenuItem>
                <DropdownMenuItem onClick={handleCopyPhone} className="cursor-pointer text-xs">
                  <Copy className="w-3.5 h-3.5 mr-2" />
                  Copy phone
                </DropdownMenuItem>
                {order.status !== "COMPLETED" &&
                  order.status !== "CANCELLED" &&
                  order.status !== "EXPIRED" && (
                    <>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem
                        onClick={() => setCancelOpen(true)}
                        className="cursor-pointer text-xs text-rose-600 focus:text-rose-600 focus:bg-rose-50"
                      >
                        <XCircle className="w-3.5 h-3.5 mr-2" />
                        Cancel order
                      </DropdownMenuItem>
                    </>
                  )}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>

        {/* 2. Customer Block */}
        <div className="mt-3 p-3 bg-slate-50 rounded-xl space-y-2 border border-slate-100">
          <div className="flex items-center justify-between">
            <div>
              <h4 className="text-sm font-bold text-slate-900">
                {order.customer_name || "Customer"}
              </h4>
              <p className="text-base font-extrabold text-slate-800 font-mono tracking-tight mt-0.5">
                {formatPhoneDisplay(order.customer_phone)}
              </p>
            </div>

            {phoneRaw && (
              <div className="flex items-center gap-1.5">
                <a
                  href={`tel:${phoneRaw}`}
                  className="h-8 px-2.5 rounded-lg bg-teal-700 text-white hover:bg-teal-800 text-xs font-bold inline-flex items-center gap-1 shadow-sm"
                  title="Call Customer"
                >
                  <Phone className="w-3.5 h-3.5" />
                  Call
                </a>
                <a
                  href={`https://wa.me/${phoneClean}?text=${waText}`}
                  target="_blank"
                  rel="noreferrer"
                  className="h-8 px-2.5 rounded-lg bg-emerald-600 text-white hover:bg-emerald-700 text-xs font-bold inline-flex items-center gap-1 shadow-sm"
                  title="WhatsApp Customer"
                >
                  <MessageCircle className="w-3.5 h-3.5" />
                  WA
                </a>
              </div>
            )}
          </div>

          {order.fulfillment_type === "delivery" && Boolean(formatAddress(order.delivery_address)) && (() => {
            const coords = getOrderCoordinates(order);
            return (
              <div className="text-xs text-slate-600 flex items-start justify-between gap-2 pt-1 border-t border-slate-200/60">
                <span className="truncate flex-1" title={formatAddress(order.delivery_address)}>
                  <MapPin className="w-3 h-3 inline mr-1 text-slate-400" />
                  {formatAddress(order.delivery_address)}
                </span>
                {coords.lat != null && coords.lng != null && (
                  <a
                    href={`https://maps.google.com/?q=${coords.lat},${coords.lng}`}
                    target="_blank"
                    rel="noreferrer"
                    className="text-teal-700 hover:underline font-bold shrink-0 text-[11px]"
                  >
                    Map ↗
                  </a>
                )}
              </div>
            );
          })()}

          {order.slot_start && (
            <div className="text-[11px] font-semibold text-slate-500">
              Delivery Slot: {order.slot_start}
              {order.slot_end ? ` – ${order.slot_end}` : ""}
            </div>
          )}
        </div>

        {/* 3. Items list */}
        <div className="mt-3 space-y-1.5">
          <div className="text-xs font-semibold text-slate-400 flex items-center justify-between">
            <span>Items ({order.items?.length || 0})</span>
            <span>Total</span>
          </div>
          <div className="max-h-40 overflow-y-auto space-y-1 text-xs pr-1">
            {order.items && order.items.length > 0 ? (
              order.items.map((it, idx) => (
                <div key={it.id || idx} className="flex items-center justify-between text-slate-700 py-0.5">
                  <div className="truncate mr-2">
                    <span className="font-medium">{it.product_name || it.name || "Item"}</span>
                    <span className="text-slate-400 ml-1.5 text-[11px]">
                      {it.pack_label || `× ${formatQty(it.qty, it.unit || "pc")}`}
                    </span>
                  </div>
                  <span className="font-semibold text-slate-900 shrink-0">
                    {rupees(it.line_total_paise)}
                  </span>
                </div>
              ))
            ) : (
              <div className="text-xs text-slate-400 italic">No item details</div>
            )}
          </div>
        </div>
      </div>

      {/* 4. Money + Main Action Button */}
      <div className="pt-3 border-t border-slate-100 space-y-3">
        <div className="flex items-center justify-between">
          <div>
            <span className="text-xs text-slate-500 block">Bill Amount</span>
            <span className="text-lg font-extrabold text-slate-900">
              {rupees(order.total_paise)}
            </span>
          </div>

          <div>
            {order.payment_status === "paid" ? (
              <span className="inline-flex items-center gap-1 text-xs font-extrabold px-2.5 py-1 rounded-full bg-emerald-100 text-emerald-800">
                <CheckCircle2 className="w-3.5 h-3.5" />
                Paid Online
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 text-xs font-extrabold px-2.5 py-1 rounded-full bg-amber-100 text-amber-900">
                Pay at store
                {order.collected_mode && ` (${order.collected_mode.toUpperCase()})`}
              </span>
            )}
          </div>
        </div>

        {/* Action Button */}
        {order.status === "CONFIRMED" && (
          <Button
            onClick={handleMainAction}
            disabled={submitting}
            className="w-full h-11 bg-teal-700 hover:bg-teal-800 text-white font-bold text-sm shadow-sm"
          >
            <Package className="w-4 h-4 mr-1.5" />
            Accept & Start Packing
          </Button>
        )}

        {order.status === "RESERVED" && (
          <Button
            onClick={handleMainAction}
            disabled={submitting}
            className="w-full h-11 bg-teal-700 hover:bg-teal-800 text-white font-bold text-sm shadow-sm"
          >
            <CheckCircle2 className="w-4 h-4 mr-1.5" />
            Customer Collected (Collect ₹{order.total_paise / 100})
          </Button>
        )}

        {order.status === "PICKING" && (
          <Button
            onClick={handleMainAction}
            disabled={submitting}
            className="w-full h-11 bg-indigo-700 hover:bg-indigo-800 text-white font-bold text-sm shadow-sm"
          >
            {order.fulfillment_type === "pickup" ? (
              <>
                <ShoppingBag className="w-4 h-4 mr-1.5" />
                Mark Ready for Pickup
              </>
            ) : (
              <>
                <Truck className="w-4 h-4 mr-1.5" />
                Mark Out for Delivery
              </>
            )}
          </Button>
        )}

        {order.status === "READY_FOR_PICKUP" && (
          <Button
            onClick={handleMainAction}
            disabled={submitting}
            className="w-full h-11 bg-emerald-700 hover:bg-emerald-800 text-white font-bold text-sm shadow-sm"
          >
            <CheckCircle2 className="w-4 h-4 mr-1.5" />
            Handed Over to Customer
          </Button>
        )}

        {order.status === "OUT_FOR_DELIVERY" && (
          <Button
            onClick={handleMainAction}
            disabled={submitting}
            className="w-full h-11 bg-emerald-700 hover:bg-emerald-800 text-white font-bold text-sm shadow-sm"
          >
            <CheckCircle2 className="w-4 h-4 mr-1.5" />
            Mark Delivered
          </Button>
        )}

        {(order.status === "COMPLETED" ||
          order.status === "CANCELLED" ||
          order.status === "EXPIRED") && (
          <div className="w-full py-2 text-center text-xs font-semibold text-slate-500 bg-slate-50 rounded-lg">
            Order {order.status.toLowerCase()}
          </div>
        )}

        {phoneRaw && (
          <a
            href={`https://wa.me/${phoneClean}?text=${encodeURIComponent(getWaStatusMessage())}`}
            target="_blank"
            rel="noreferrer"
            className="w-full h-8 inline-flex items-center justify-center gap-1.5 rounded-lg bg-emerald-50 text-emerald-800 hover:bg-emerald-100 border border-emerald-200 text-xs font-bold transition-colors"
          >
            <MessageCircle className="w-3.5 h-3.5 text-emerald-600" />
            Tell customer on WhatsApp
          </a>
        )}
      </div>

      {/* Handover Dialog for Pickup code or Collected Mode */}
      <Dialog open={handoverOpen} onOpenChange={setHandoverOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Complete Handover · {uniformOrderId}</DialogTitle>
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
                    <RadioGroupItem value="cash" id="mode-cash" />
                    <Label htmlFor="mode-cash" className="text-xs font-semibold">Cash</Label>
                  </div>
                  <div className="flex items-center space-x-2">
                    <RadioGroupItem value="upi" id="mode-upi" />
                    <Label htmlFor="mode-upi" className="text-xs font-semibold">UPI</Label>
                  </div>
                  <div className="flex items-center space-x-2">
                    <RadioGroupItem value="card" id="mode-card" />
                    <Label htmlFor="mode-card" className="text-xs font-semibold">Card</Label>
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
              Confirm Handover
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Cancel Order Dialog */}
      <Dialog open={cancelOpen} onOpenChange={setCancelOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Cancel Order {uniformOrderId}</DialogTitle>
            <DialogDescription>
              Please call the customer first before cancelling an online order.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-3 py-2">
            {phoneRaw && (
              <div className="p-3 bg-amber-50 border border-amber-200 rounded-xl flex items-center justify-between">
                <span className="text-xs text-amber-900 font-medium">
                  Call {order.customer_name || "Customer"}: <strong>{formatPhoneDisplay(order.customer_phone)}</strong>
                </span>
                <a
                  href={`tel:${phoneRaw}`}
                  className="px-3 py-1 bg-amber-700 text-white text-xs font-bold rounded-lg shadow-sm"
                >
                  Call Now
                </a>
              </div>
            )}

            <div className="space-y-1.5">
              <Label className="text-xs font-bold text-slate-700">Reason for cancellation (required)</Label>
              <Input
                placeholder="e.g. Customer requested cancel, item unavailable..."
                value={cancelReason}
                onChange={(e) => setCancelReason(e.target.value)}
              />
            </div>
          </div>

          <DialogFooter className="gap-2 sm:gap-0">
            <Button
              variant="outline"
              onClick={() => setCancelOpen(false)}
              disabled={submitting}
            >
              Back
            </Button>
            <Button
              variant="destructive"
              onClick={submitCancel}
              disabled={!cancelReason.trim() || submitting}
              className="font-bold"
            >
              Confirm Cancel
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
