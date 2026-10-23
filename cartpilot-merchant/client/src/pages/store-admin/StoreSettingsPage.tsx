import React, { useState, useEffect } from "react";
import {
  Settings,
  Clock,
  Truck,
  ShieldAlert,
  Save,
  CheckCircle,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { toast } from "sonner";
import StoreAdminLayout from "./StoreAdminLayout";
import { platformApi } from "@/lib/api/platform";

export default function StoreSettingsPage() {
  const [storeId, setStoreId] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  // Settings
  const [defaultOnlineBuffer, setDefaultOnlineBuffer] = useState(1);
  const [fewLeftThreshold, setFewLeftThreshold] = useState(5);
  const [hideOutOfStockOnline, setHideOutOfStockOnline] = useState(false);
  const [autoListOnImport, setAutoListOnImport] = useState(true);
  const [paymentTtlMinutes, setPaymentTtlMinutes] = useState(15);
  const [reserveHoldMinutes, setReserveHoldMinutes] = useState(120);
  const [allowRestrictedCategories, setAllowRestrictedCategories] = useState(false);

  // Counter & payments
  const [upiVpa, setUpiVpa] = useState("");
  const [upiPayeeName, setUpiPayeeName] = useState("");
  const [staffDiscountRupees, setStaffDiscountRupees] = useState("5");
  // Loose goods sold online (kg)
  const [looseBufferKg, setLooseBufferKg] = useState("1");
  const [looseFewLeftKg, setLooseFewLeftKg] = useState("5");

  // Delivery & Fees
  const [deliveryRadiusKm, setDeliveryRadiusKm] = useState(10);
  const [deliveryFeeRupees, setDeliveryFeeRupees] = useState("30.00");
  const [minOrderRupees, setMinOrderRupees] = useState("200.00");

  // Fulfillment modes
  const [pickupEnabled, setPickupEnabled] = useState(true);
  const [deliveryEnabled, setDeliveryEnabled] = useState(true);
  const [reserveEnabled, setReserveEnabled] = useState(true);

  useEffect(() => {
    const sId = localStorage.getItem("cartpilot_active_store") || "";
    setStoreId(sId);
    if (!sId) return;

    platformApi
      .getStore(sId)
      .then((res) => {
        const store = res.store;
        const s = store.settings || {};
        setDefaultOnlineBuffer(s.default_online_buffer ?? 1);
        setFewLeftThreshold(s.few_left_threshold ?? 5);
        setHideOutOfStockOnline(Boolean(s.hide_out_of_stock_online));
        setAutoListOnImport(s.auto_list_on_import ?? true);
        setPaymentTtlMinutes(s.payment_ttl_minutes ?? 15);
        setReserveHoldMinutes(s.reserve_hold_minutes ?? 120);
        setAllowRestrictedCategories(Boolean(s.allow_restricted_categories));
        setUpiVpa(s.upi_vpa || "");
        setUpiPayeeName(s.upi_payee_name || "");
        setStaffDiscountRupees(String((s.max_staff_discount_paise ?? 500) / 100));
        setLooseBufferKg(String((s.default_loose_buffer_g ?? 1000) / 1000));
        setLooseFewLeftKg(String((s.few_left_loose_g ?? 5000) / 1000));

        setDeliveryRadiusKm(store.delivery_radius_km ?? 10);
        setDeliveryFeeRupees(((store.delivery_fee_paise || 0) / 100).toFixed(2));
        setMinOrderRupees(((store.min_order_paise || 0) / 100).toFixed(2));

        const modes = store.fulfillment_modes || [];
        setPickupEnabled(modes.includes("pickup"));
        setDeliveryEnabled(modes.includes("delivery"));
        setReserveEnabled(modes.includes("reserve"));
      })
      .catch((err) => toast.error("Failed to load store settings"))
      .finally(() => setLoading(false));
  }, []);

  const handleSaveSettings = async () => {
    setSaving(true);
    try {
      const modes: string[] = [];
      if (pickupEnabled) modes.push("pickup");
      if (deliveryEnabled) modes.push("delivery");
      if (reserveEnabled) modes.push("reserve");

      await platformApi.updateStore(storeId, {
        fulfillment_modes: modes,
        delivery_radius_km: deliveryRadiusKm,
        delivery_fee_paise: Math.round(parseFloat(deliveryFeeRupees) * 100),
        min_order_paise: Math.round(parseFloat(minOrderRupees) * 100),
        settings: {
          default_online_buffer: defaultOnlineBuffer,
          few_left_threshold: fewLeftThreshold,
          hide_out_of_stock_online: hideOutOfStockOnline,
          auto_list_on_import: autoListOnImport,
          payment_ttl_minutes: paymentTtlMinutes,
          reserve_hold_minutes: reserveHoldMinutes,
          allow_restricted_categories: allowRestrictedCategories,
          upi_vpa: upiVpa.trim() || null,
          upi_payee_name: upiPayeeName.trim() || null,
          max_staff_discount_paise: Math.max(0, Math.round(parseFloat(staffDiscountRupees || "0") * 100)),
          default_loose_buffer_g: Math.max(0, Math.round(parseFloat(looseBufferKg || "0") * 1000)),
          few_left_loose_g: Math.max(0, Math.round(parseFloat(looseFewLeftKg || "0") * 1000)),
        },
      });

      toast.success("Store settings updated successfully!");
    } catch (err: any) {
      toast.error(err.message || "Failed to save settings");
    } finally {
      setSaving(false);
    }
  };

  return (
    <StoreAdminLayout>
      <div className="max-w-4xl mx-auto space-y-6">
        <div className="flex items-center justify-between">
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white flex items-center gap-2">
              <Settings className="h-6 w-6 text-emerald-600" /> Store Settings
            </h1>
            <p className="text-sm text-slate-500">
              Configure inventory buffer parameters, fulfillment modes, and online ordering rules.
            </p>
          </div>
          <Button onClick={handleSaveSettings} disabled={saving} className="bg-emerald-600 hover:bg-emerald-700 gap-1.5">
            <Save className="h-4 w-4" /> {saving ? "Saving..." : "Save Changes"}
          </Button>
        </div>

        {/* Counter & payments */}
        <Card className="border-slate-200 dark:border-slate-800">
          <CardHeader>
            <CardTitle className="text-base font-bold">Counter & payments</CardTitle>
            <CardDescription>
              The billing counter shows a UPI QR only for the UPI ID you enter here. Check it carefully: customers pay this ID.
            </CardDescription>
          </CardHeader>
          <CardContent className="grid sm:grid-cols-2 gap-4">
            <label className="space-y-1.5">
              <span className="text-sm font-medium">Your UPI ID</span>
              <Input value={upiVpa} onChange={(e) => setUpiVpa(e.target.value)} placeholder="e.g. shopname@okaxis" autoComplete="off" />
            </label>
            <label className="space-y-1.5">
              <span className="text-sm font-medium">Name shown in the customer's UPI app</span>
              <Input value={upiPayeeName} onChange={(e) => setUpiPayeeName(e.target.value)} placeholder="Shop name" />
            </label>
            <label className="space-y-1.5">
              <span className="text-sm font-medium">Most discount staff can give on one bill (₹)</span>
              <Input type="number" min={0} step="1" value={staffDiscountRupees} onChange={(e) => setStaffDiscountRupees(e.target.value)} />
              <span className="text-xs text-slate-500">Managers and owners can give more.</span>
            </label>
          </CardContent>
        </Card>

        {/* Loose goods online */}
        <Card className="border-slate-200 dark:border-slate-800">
          <CardHeader>
            <CardTitle className="text-base font-bold">Loose goods sold online</CardTitle>
            <CardDescription>
              For atta, dal, rice and other items sold by weight. Kept aside so online orders don't take the last of a sack. A product's own buffer overrides this.
            </CardDescription>
          </CardHeader>
          <CardContent className="grid sm:grid-cols-2 gap-4">
            <label className="space-y-1.5">
              <span className="text-sm font-medium">Keep aside from online sale (kg)</span>
              <Input type="number" min={0} step="0.1" value={looseBufferKg} onChange={(e) => setLooseBufferKg(e.target.value)} />
            </label>
            <label className="space-y-1.5">
              <span className="text-sm font-medium">Show "few left" below (kg)</span>
              <Input type="number" min={0} step="0.1" value={looseFewLeftKg} onChange={(e) => setLooseFewLeftKg(e.target.value)} />
            </label>
          </CardContent>
        </Card>

        {/* Inventory & Safety Buffers (§5.6) */}
        <Card className="border-slate-200 dark:border-slate-800">
          <CardHeader>
            <CardTitle className="text-base font-bold">Inventory Safety & Online Buffers</CardTitle>
            <CardDescription>
              Buffer parameters insulate the customer marketplace from counter walk-in sales latency.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="space-y-1">
                <label className="text-xs font-semibold text-slate-600">Default Online Buffer (Units)</label>
                <Input
                  type="number"
                  min="0"
                  value={defaultOnlineBuffer}
                  onChange={(e) => setDefaultOnlineBuffer(parseInt(e.target.value) || 0)}
                />
                <span className="text-[11px] text-slate-400">Keeps the last N units off the website.</span>
              </div>
              <div className="space-y-1">
                <label className="text-xs font-semibold text-slate-600">Few Left Threshold</label>
                <Input
                  type="number"
                  min="1"
                  value={fewLeftThreshold}
                  onChange={(e) => setFewLeftThreshold(parseInt(e.target.value) || 1)}
                />
                <span className="text-[11px] text-slate-400">Triggers 'Few Left' scarcity badge on marketplace.</span>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2">
              <div className="space-y-1">
                <label className="text-xs font-semibold text-slate-600">Payment TTL (Minutes)</label>
                <Input
                  type="number"
                  min="1"
                  value={paymentTtlMinutes}
                  onChange={(e) => setPaymentTtlMinutes(parseInt(e.target.value) || 1)}
                />
                <span className="text-[11px] text-slate-400">Deadline before unpaid online reservations expire.</span>
              </div>
              <div className="space-y-1">
                <label className="text-xs font-semibold text-slate-600">Reserve & Pay In-Store Hold (Minutes)</label>
                <Input
                  type="number"
                  min="15"
                  value={reserveHoldMinutes}
                  onChange={(e) => setReserveHoldMinutes(parseInt(e.target.value) || 15)}
                />
                <span className="text-[11px] text-slate-400">How long reserve orders are held at the counter.</span>
              </div>
            </div>

            <div className="pt-2 border-t space-y-3">
              <div className="flex items-center justify-between">
                <div>
                  <div className="font-medium text-sm">Auto-List Newly Imported Products</div>
                  <div className="text-xs text-slate-500">Automatically make new CSV products available online</div>
                </div>
                <Switch checked={autoListOnImport} onCheckedChange={setAutoListOnImport} />
              </div>
              <div className="flex items-center justify-between">
                <div>
                  <div className="font-medium text-sm">Hide Out-of-Stock Items Online</div>
                  <div className="text-xs text-slate-500">Remove zero-stock items completely from public search results</div>
                </div>
                <Switch checked={hideOutOfStockOnline} onCheckedChange={setHideOutOfStockOnline} />
              </div>
              <div className="flex items-center justify-between">
                <div>
                  <div className="font-medium text-sm">Allow Restricted Categories</div>
                  <div className="text-xs text-slate-500">Permit online listing of Pharma / Tobacco / Alcohol categories</div>
                </div>
                <Switch checked={allowRestrictedCategories} onCheckedChange={setAllowRestrictedCategories} />
              </div>
            </div>
          </CardContent>
        </Card>

        {/* Fulfillment & Delivery Modes */}
        <Card className="border-slate-200 dark:border-slate-800">
          <CardHeader>
            <CardTitle className="text-base font-bold flex items-center gap-2">
              <Truck className="h-4 w-4 text-emerald-600" /> Fulfillment & Delivery Configuration
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="space-y-2">
              <label className="text-xs font-semibold text-slate-500 uppercase tracking-wider">Active Fulfillment Modes</label>
              <div className="grid grid-cols-3 gap-3">
                <div className={`p-3 rounded-lg border flex items-center justify-between cursor-pointer ${pickupEnabled ? "bg-emerald-50 dark:bg-emerald-950/40 border-emerald-300" : ""}`}>
                  <div>
                    <div className="font-bold text-sm">Store Pickup</div>
                    <div className="text-xs text-slate-500">Customer collects in store</div>
                  </div>
                  <Switch checked={pickupEnabled} onCheckedChange={setPickupEnabled} />
                </div>
                <div className={`p-3 rounded-lg border flex items-center justify-between cursor-pointer ${deliveryEnabled ? "bg-emerald-50 dark:bg-emerald-950/40 border-emerald-300" : ""}`}>
                  <div>
                    <div className="font-bold text-sm">Direct Delivery</div>
                    <div className="text-xs text-slate-500">Store delivers directly</div>
                  </div>
                  <Switch checked={deliveryEnabled} onCheckedChange={setDeliveryEnabled} />
                </div>
                <div className={`p-3 rounded-lg border flex items-center justify-between cursor-pointer ${reserveEnabled ? "bg-emerald-50 dark:bg-emerald-950/40 border-emerald-300" : ""}`}>
                  <div>
                    <div className="font-bold text-sm">Reserve & Pay</div>
                    <div className="text-xs text-slate-500">Hold & pay at POS</div>
                  </div>
                  <Switch checked={reserveEnabled} onCheckedChange={setReserveEnabled} />
                </div>
              </div>
            </div>

            <div className="grid grid-cols-3 gap-3 pt-2">
              <div className="space-y-1">
                <label className="text-xs font-semibold text-slate-600">Delivery Radius (km)</label>
                <Input
                  type="number"
                  value={deliveryRadiusKm}
                  onChange={(e) => setDeliveryRadiusKm(parseFloat(e.target.value) || 0)}
                />
              </div>
              <div className="space-y-1">
                <label className="text-xs font-semibold text-slate-600">Delivery Fee (₹)</label>
                <Input
                  value={deliveryFeeRupees}
                  onChange={(e) => setDeliveryFeeRupees(e.target.value)}
                />
              </div>
              <div className="space-y-1">
                <label className="text-xs font-semibold text-slate-600">Minimum Order (₹)</label>
                <Input
                  value={minOrderRupees}
                  onChange={(e) => setMinOrderRupees(e.target.value)}
                />
              </div>
            </div>
          </CardContent>
        </Card>
      </div>
    </StoreAdminLayout>
  );
}
