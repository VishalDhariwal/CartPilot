import React, { useState } from "react";
import { Link, useLocation } from "wouter";
import {
  ShoppingBag,
  MapPin,
  Clock,
  Truck,
  CreditCard,
  Banknote,
  CheckCircle2,
  AlertTriangle,
  ArrowLeft,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { toast } from "sonner";
import MarketplaceLayout, { getSavedLocation } from "./MarketplaceLayout";
import { useCart } from "@/contexts/CartContext";
import { platformApi } from "@/lib/api/platform";

export default function CheckoutPage() {
  const [, setLocation] = useLocation();
  const { cart, clearCart, subtotalPaise } = useCart();
  const savedLoc = getSavedLocation();

  const [fulfillment, setFulfillment] = useState<"pickup" | "delivery" | "reserve">("pickup");
  const [addressLine, setAddressLine] = useState(savedLoc.name);
  const [phone, setPhone] = useState("+919876543210");
  const [name, setName] = useState("Kshitij Customer");
  const [submitting, setSubmitting] = useState(false);

  // 409 Insufficient Stock Dialog State
  const [outOfStockModal, setOutOfStockModal] = useState<{
    open: boolean;
    errorMsg: string;
    substitutes: any[];
  }>({
    open: false,
    errorMsg: "",
    substitutes: [],
  });

  if (!cart || cart.items.length === 0) {
    return (
      <MarketplaceLayout>
        <div className="max-w-md mx-auto text-center py-20 space-y-4">
          <ShoppingBag className="h-16 w-16 mx-auto text-slate-300 stroke-1" />
          <h2 className="text-xl font-bold text-slate-800 dark:text-slate-200">Your cart is empty</h2>
          <p className="text-xs text-slate-500">
            Select items from any nearby store on the marketplace before proceeding to checkout.
          </p>
          <Link href="/market">
            <Button className="bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl">
              Start Shopping
            </Button>
          </Link>
        </div>
      </MarketplaceLayout>
    );
  }

  const deliveryFeePaise = fulfillment === "delivery" ? (cart.deliveryFeePaise ?? 0) : 0;
  const totalPaise = subtotalPaise + deliveryFeePaise;
  const minOrderMet = subtotalPaise >= (cart.minOrderPaise || 0);

  const handlePlaceOrder = async () => {
    if (fulfillment === "delivery" && !addressLine.trim()) {
      toast.error("Please enter a delivery address");
      return;
    }
    if (!phone.trim()) {
      toast.error("Please enter your contact phone number");
      return;
    }

    setSubmitting(true);
    const idempotencyKey = `ord_req_${crypto.randomUUID()}`;

    try {
      const payload: any = {
        store_slug: cart.storeSlug,
        fulfillment,
        items: cart.items.map((it) => ({
          product_id: it.productId,
          qty: it.qty,
        })),
        idempotency_key: idempotencyKey,
        phone: phone.trim(),
        name: name.trim(),
      };

      if (fulfillment === "delivery") {
        payload.delivery_address = {
          address: addressLine,
          lat: savedLoc.lat,
          lng: savedLoc.lng,
        };
      }

      const res = await platformApi.placeOrder(payload);
      const order = res.order;

      // Handle Online Payment if needed
      if (fulfillment !== "reserve" && res.payment) {
        toast.success("Order reserved! Opening secure payment...");

        // Simulate payment capture or redirect
        if (res.payment.is_bypass) {
          // Immediately simulate capture via webhook simulation endpoint or transition
          try {
            await fetch("/webhook/razorpay", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                event: "payment.captured",
                account_id: "acc_demo",
                created_at: Date.now(),
                payload: {
                  payment: {
                    entity: {
                      id: `pay_mock_${crypto.randomUUID().slice(0, 8)}`,
                      order_id: res.payment.razorpay_order_id,
                      amount: totalPaise,
                      notes: { order_id: order.id },
                    },
                  },
                },
              }),
            });
          } catch (e) {
            console.warn("Bypass webhook simulation notification:", e);
          }
        }
      }

      clearCart();
      toast.success(`Order placed successfully! (#${order.id})`);
      setLocation(`/orders/${order.id}`);
    } catch (err: any) {
      console.error("Order creation failed:", err);
      if (err.status === 409 || err.code === "INSUFFICIENT_STOCK") {
        // Fetch substitutes for the first cart item
        const firstPid = cart.items[0]?.productId;
        let subs: any[] = [];
        if (firstPid) {
          try {
            const subRes = await platformApi.getProductSubstitutes(firstPid, cart.storeSlug);
            subs = subRes.substitutes || [];
          } catch {}
        }
        setOutOfStockModal({
          open: true,
          errorMsg: err.message || "Some items are temporarily unavailable in requested quantities.",
          substitutes: subs,
        });
      } else {
        toast.error(err.message || "Failed to place order");
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <MarketplaceLayout>
      <div className="max-w-4xl mx-auto space-y-6">
        <Link href="/market" className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-500 hover:text-emerald-600 transition-colors">
          <ArrowLeft className="h-3.5 w-3.5" />
          Continue Shopping
        </Link>

        <div className="flex items-center justify-between">
          <div>
            <h1 className="text-2xl font-black text-slate-900 dark:text-white">Checkout</h1>
            <p className="text-xs text-slate-500">
              Ordering directly from <strong>{cart.storeName}</strong>
            </p>
          </div>
          <Badge variant="outline" className="text-xs text-emerald-700 bg-emerald-50 border-emerald-300">
            Single-Store Verified
          </Badge>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
          {/* Checkout Steps (2 cols) */}
          <div className="md:col-span-2 space-y-6">
            {/* Step 1: Fulfillment Mode */}
            <Card className="rounded-2xl border-slate-200 dark:border-slate-800 shadow-sm p-5 space-y-4">
              <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                <Truck className="h-4 w-4 text-emerald-600" />
                1. Choose Fulfillment Mode
              </h2>

              <RadioGroup
                value={fulfillment}
                onValueChange={(val: any) => setFulfillment(val)}
                className="grid grid-cols-1 sm:grid-cols-3 gap-3"
              >
                <div>
                  <RadioGroupItem value="pickup" id="pickup" className="peer sr-only" />
                  <Label
                    htmlFor="pickup"
                    className="flex flex-col p-3 rounded-xl border border-slate-200 dark:border-slate-800 peer-data-[state=checked]:border-emerald-600 peer-data-[state=checked]:bg-emerald-50/40 cursor-pointer h-full justify-between"
                  >
                    <div>
                      <div className="font-bold text-xs text-slate-900 dark:text-slate-100">
                        In-Store Pickup
                      </div>
                      <div className="text-[11px] text-slate-500 mt-1">Ready in ~15 mins with 6-digit code</div>
                    </div>
                    <div className="font-extrabold text-xs text-emerald-600 mt-2">FREE</div>
                  </Label>
                </div>

                <div>
                  <RadioGroupItem value="delivery" id="delivery" className="peer sr-only" />
                  <Label
                    htmlFor="delivery"
                    className="flex flex-col p-3 rounded-xl border border-slate-200 dark:border-slate-800 peer-data-[state=checked]:border-emerald-600 peer-data-[state=checked]:bg-emerald-50/40 cursor-pointer h-full justify-between"
                  >
                    <div>
                      <div className="font-bold text-xs text-slate-900 dark:text-slate-100">
                        Hyperlocal Delivery
                      </div>
                      <div className="text-[11px] text-slate-500 mt-1">Direct from store to your door</div>
                    </div>
                    <div className="font-extrabold text-xs text-emerald-600 mt-2">
                      {cart.deliveryFeePaise === 0 ? "FREE" : `₹${((cart.deliveryFeePaise ?? 0) / 100).toFixed(2)}`}
                    </div>
                  </Label>
                </div>

                <div>
                  <RadioGroupItem value="reserve" id="reserve" className="peer sr-only" />
                  <Label
                    htmlFor="reserve"
                    className="flex flex-col p-3 rounded-xl border border-slate-200 dark:border-slate-800 peer-data-[state=checked]:border-emerald-600 peer-data-[state=checked]:bg-emerald-50/40 cursor-pointer h-full justify-between"
                  >
                    <div>
                      <div className="font-bold text-xs text-slate-900 dark:text-slate-100">
                        Reserve & Pay in Store
                      </div>
                      <div className="text-[11px] text-slate-500 mt-1">60-minute shelf hold, pay at counter</div>
                    </div>
                    <div className="font-extrabold text-xs text-indigo-600 mt-2">PAY AT STORE</div>
                  </Label>
                </div>
              </RadioGroup>

              {/* Delivery Address fields */}
              {fulfillment === "delivery" && (
                <div className="pt-3 border-t border-slate-100 dark:border-slate-800 space-y-2">
                  <Label className="text-xs font-semibold">Delivery Address in {savedLoc.name}</Label>
                  <Input
                    value={addressLine}
                    onChange={(e) => setAddressLine(e.target.value)}
                    placeholder="Flat/House number, Street name, Landmark..."
                    className="text-xs rounded-xl"
                  />
                  <p className="text-[11px] text-slate-400">
                    Calculated within the store's verified delivery radius.
                  </p>
                </div>
              )}
            </Card>

            {/* Step 2: Contact Information */}
            <Card className="rounded-2xl border-slate-200 dark:border-slate-800 shadow-sm p-5 space-y-4">
              <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                <ShieldCheck className="h-4 w-4 text-emerald-600" />
                2. Customer Contact & Verification
              </h2>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <Label className="text-xs font-medium">Your Name</Label>
                  <Input
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    className="text-xs rounded-xl"
                  />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs font-medium">Mobile Phone (for pickup OTP)</Label>
                  <Input
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    className="text-xs rounded-xl"
                  />
                </div>
              </div>
            </Card>
          </div>

          {/* Order Summary Column (1 col) */}
          <div className="space-y-4">
            <Card className="rounded-2xl border-slate-200 dark:border-slate-800 shadow-sm p-5 space-y-4">
              <h3 className="font-bold text-sm text-slate-900 dark:text-slate-100">
                Order Summary ({cart.items.length} items)
              </h3>

              <div className="space-y-2.5 max-h-56 overflow-y-auto pr-1">
                {cart.items.map((it) => (
                  <div key={it.productId} className="flex justify-between text-xs">
                    <span className="line-clamp-1 flex-1 mr-2 text-slate-700 dark:text-slate-300">
                      {it.qty} × {it.name}
                    </span>
                    <span className="font-semibold text-slate-900 dark:text-slate-100">
                      ₹{((it.pricePaise * it.qty) / 100).toFixed(2)}
                    </span>
                  </div>
                ))}
              </div>

              <div className="pt-3 border-t border-slate-100 dark:border-slate-800 space-y-2 text-xs text-slate-600 dark:text-slate-400">
                <div className="flex justify-between">
                  <span>Subtotal</span>
                  <span className="font-semibold text-slate-900 dark:text-slate-100">
                    ₹{(subtotalPaise / 100).toFixed(2)}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span>Delivery Fee</span>
                  <span className="font-semibold text-slate-900 dark:text-slate-100">
                    {deliveryFeePaise > 0 ? `₹${(deliveryFeePaise / 100).toFixed(2)}` : "FREE"}
                  </span>
                </div>
                <div className="flex justify-between text-sm font-extrabold text-slate-900 dark:text-white pt-2 border-t border-slate-100 dark:border-slate-800">
                  <span>Total Amount</span>
                  <span className="text-emerald-600">₹{(totalPaise / 100).toFixed(2)}</span>
                </div>
              </div>

              {!minOrderMet && (
                <div className="p-2.5 rounded-xl bg-amber-50 dark:bg-amber-950/20 text-amber-800 dark:text-amber-300 text-xs flex items-center gap-2">
                  <AlertTriangle className="h-4 w-4 shrink-0" />
                  <span>
                    Minimum order is ₹{((cart.minOrderPaise || 0) / 100).toFixed(0)}. Add ₹
                    {(((cart.minOrderPaise || 0) - subtotalPaise) / 100).toFixed(0)} more.
                  </span>
                </div>
              )}

              <Button
                disabled={submitting || !minOrderMet}
                onClick={handlePlaceOrder}
                className="w-full bg-emerald-600 hover:bg-emerald-700 text-white font-bold py-3 rounded-xl shadow-md"
              >
                {submitting ? "Reserving Stock..." : fulfillment === "reserve" ? "Confirm Reservation" : "Place Order & Pay"}
              </Button>
            </Card>
          </div>
        </div>
      </div>

      {/* 409 Out of Stock Substitute Dialog */}
      <Dialog open={outOfStockModal.open} onOpenChange={(open) => !open && setOutOfStockModal({ open: false, errorMsg: "", substitutes: [] })}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-red-600">
              <AlertTriangle className="h-5 w-5" />
              Stock Shortage at {cart.storeName}
            </DialogTitle>
            <DialogDescription>
              {outOfStockModal.errorMsg}
            </DialogDescription>
          </DialogHeader>

          {outOfStockModal.substitutes.length > 0 && (
            <div className="space-y-2 py-2">
              <div className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                Recommended in-stock alternatives from this store:
              </div>
              <div className="space-y-2">
                {outOfStockModal.substitutes.map((sub: any) => (
                  <div key={sub.product_id} className="p-2.5 rounded-xl border flex items-center justify-between text-xs">
                    <div>
                      <div className="font-semibold">{sub.product_name}</div>
                      <div className="text-slate-500">₹{(sub.price_paise / 100).toFixed(2)}</div>
                    </div>
                    <Link href={`/s/${cart.storeSlug}`}>
                      <Button size="sm" variant="outline" className="text-xs h-7">
                        View
                      </Button>
                    </Link>
                  </div>
                ))}
              </div>
            </div>
          )}

          <DialogFooter className="gap-2 sm:gap-0">
            <Link href="/market">
              <Button variant="outline" onClick={() => setOutOfStockModal({ open: false, errorMsg: "", substitutes: [] })}>
                Try Another Store
              </Button>
            </Link>
            <Button
              onClick={() => {
                setOutOfStockModal({ open: false, errorMsg: "", substitutes: [] });
                setLocation(`/s/${cart.storeSlug}`);
              }}
              className="bg-emerald-600 text-white"
            >
              Adjust Cart
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </MarketplaceLayout>
  );
}
