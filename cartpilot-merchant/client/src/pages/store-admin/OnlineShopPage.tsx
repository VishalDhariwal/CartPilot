import React, { useState, useEffect, useCallback } from "react";
import { Link } from "wouter";
import {
  Globe,
  Clock,
  Truck,
  ShoppingBag,
  ExternalLink,
  Save,
  AlertTriangle,
  Layers,
  CheckCircle2,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { platformApi } from "@/lib/api/platform";
import { useActiveStoreId } from "@/lib/activeStore";
import { useStaffAuth, hasRole } from "@/contexts/AuthContext";
import { rupees } from "@/lib/pricing";
import { toast } from "sonner";

export default function OnlineShopPage() {
  const storeId = useActiveStoreId();
  const { stores } = useStaffAuth();
  const activeStore = stores.find((s) => s.id === storeId);
  const role = activeStore?.role;
  const isOwnerOrManager = hasRole(role, "manager");

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [storeData, setStoreData] = useState<any>(null);

  // Status & Note
  const [onlinePaused, setOnlinePaused] = useState(false);
  const [pausedNote, setPausedNote] = useState("");

  // Delivery settings
  const [pickupEnabled, setPickupEnabled] = useState(true);
  const [deliveryEnabled, setDeliveryEnabled] = useState(true);
  const [deliveryRadiusKm, setDeliveryRadiusKm] = useState("5");
  const [deliveryFeeRupees, setDeliveryFeeRupees] = useState("30");
  const [freeDeliveryAboveRupees, setFreeDeliveryAboveRupees] = useState("500");
  const [minOrderRupees, setMinOrderRupees] = useState("100");

  // Keep back for counter buffers
  const [defaultOnlineBuffer, setDefaultOnlineBuffer] = useState("2");
  const [defaultLooseBufferKg, setDefaultLooseBufferKg] = useState("1");
  const [fewLeftLooseKg, setFewLeftLooseKg] = useState("2");

  // Categories
  const [categories, setCategories] = useState<any[]>([]);

  const loadStore = useCallback(async () => {
    if (!storeId) return;
    setLoading(true);
    try {
      const s = await platformApi.getStore(storeId);
      setStoreData(s);
      const settings = s.settings || {};
      setOnlinePaused(Boolean(settings.online_paused));
      setPausedNote(settings.online_paused_note || "");
      setPickupEnabled(settings.pickup_enabled ?? true);
      setDeliveryEnabled(settings.delivery_enabled ?? true);
      setDeliveryRadiusKm((settings.delivery_radius_km ?? 5).toString());
      setDeliveryFeeRupees(((settings.delivery_fee_paise ?? 3000) / 100).toString());
      setFreeDeliveryAboveRupees(
        settings.free_delivery_above_paise ? (settings.free_delivery_above_paise / 100).toString() : ""
      );
      setMinOrderRupees(((settings.min_order_paise ?? 10000) / 100).toString());
      setDefaultOnlineBuffer((settings.default_online_buffer ?? 2).toString());
      setDefaultLooseBufferKg(((settings.default_loose_buffer_g ?? 1000) / 1000).toString());
      setFewLeftLooseKg(((settings.few_left_loose_g ?? 2000) / 1000).toString());
    } catch (err: any) {
      toast.error(err.message || "Failed to load online store settings");
    } finally {
      setLoading(false);
    }
  }, [storeId]);

  useEffect(() => {
    loadStore();
  }, [loadStore]);

  const handleSave = async () => {
    if (!storeId || !isOwnerOrManager) return;
    setSaving(true);
    try {
      await platformApi.updateStore(storeId, {
        settings: {
          online_paused: onlinePaused,
          online_paused_note: onlinePaused ? pausedNote.trim() : "",
          pickup_enabled: pickupEnabled,
          delivery_enabled: deliveryEnabled,
          delivery_radius_km: parseFloat(deliveryRadiusKm) || 5,
          delivery_fee_paise: Math.round((parseFloat(deliveryFeeRupees) || 0) * 100),
          free_delivery_above_paise: freeDeliveryAboveRupees
            ? Math.round(parseFloat(freeDeliveryAboveRupees) * 100)
            : null,
          min_order_paise: Math.round((parseFloat(minOrderRupees) || 0) * 100),
          default_online_buffer: parseInt(defaultOnlineBuffer, 10) || 2,
          default_loose_buffer_g: Math.round((parseFloat(defaultLooseBufferKg) || 1) * 1000),
          few_left_loose_g: Math.round((parseFloat(fewLeftLooseKg) || 2) * 1000),
        },
      });
      toast.success("Online store settings saved");
      await loadStore();
    } catch (err: any) {
      toast.error(err.message || "Failed to save settings");
    } finally {
      setSaving(false);
    }
  };

  const storeSlug = storeData?.slug || activeStore?.id || "";

  if (loading) {
    return (
      <div className="space-y-4">
        <div className="h-20 bg-white rounded-2xl border border-slate-200 animate-pulse" />
        <div className="h-64 bg-white rounded-2xl border border-slate-200 animate-pulse" />
      </div>
    );
  }

  return (
    <div className="space-y-6 max-w-4xl mx-auto pb-8">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-display font-extrabold text-slate-900 tracking-tight">
            Online Shop
          </h1>
          <p className="text-xs sm:text-sm text-slate-500">
            Control customer ordering status, delivery radius, buffer quantities, and live storefront.
          </p>
        </div>

        <div className="flex items-center gap-2">
          {storeSlug && (
            <a
              href={`/s/${storeSlug}`}
              target="_blank"
              rel="noreferrer"
              className="h-9 px-3.5 rounded-xl border border-slate-200 hover:bg-slate-50 text-slate-700 text-xs font-bold inline-flex items-center gap-1.5 shadow-sm"
            >
              <ExternalLink className="w-3.5 h-3.5" />
              View storefront
            </a>
          )}
          {isOwnerOrManager && (
            <Button
              onClick={handleSave}
              disabled={saving}
              className="h-9 px-4 rounded-xl bg-teal-700 hover:bg-teal-800 text-white text-xs font-bold gap-1.5 shadow-sm"
            >
              <Save className="w-3.5 h-3.5" />
              Save changes
            </Button>
          )}
        </div>
      </div>

      {/* 12.1 (1) Status Card: Open / Paused */}
      <Card className="border-slate-200 rounded-2xl shadow-sm">
        <CardHeader className="pb-3 border-b border-slate-100">
          <div className="flex items-center justify-between">
            <CardTitle className="text-base font-bold flex items-center gap-2">
              <Globe className="w-4 h-4 text-teal-700" />
              Ordering Status
            </CardTitle>
            <div className="flex items-center gap-2">
              <span
                className={`text-xs font-bold px-2.5 py-0.5 rounded-full ${
                  onlinePaused ? "bg-amber-100 text-amber-900" : "bg-emerald-100 text-emerald-900"
                }`}
              >
                {onlinePaused ? "Paused" : "Open for Orders"}
              </span>
              <Switch
                checked={!onlinePaused}
                disabled={!isOwnerOrManager}
                onCheckedChange={(checked) => setOnlinePaused(!checked)}
                className="data-[state=checked]:bg-teal-700"
              />
            </div>
          </div>
        </CardHeader>
        <CardContent className="pt-4 space-y-3">
          <p className="text-xs text-slate-500">
            Pause your online store during peak counter rush hours or when taking a break. Shoppers will see your note and cannot place new orders until you reopen.
          </p>
          {onlinePaused && (
            <div className="space-y-1.5 pt-1">
              <Label className="text-xs font-bold text-slate-700">Notice shown to shoppers</Label>
              <Input
                placeholder="e.g. Back at 5 pm, Rush hour at counter..."
                value={pausedNote}
                disabled={!isOwnerOrManager}
                onChange={(e) => setPausedNote(e.target.value)}
                className="text-xs"
              />
            </div>
          )}
        </CardContent>
      </Card>

      {/* 12.1 (2) Timings & Delivery */}
      <Card className="border-slate-200 rounded-2xl shadow-sm">
        <CardHeader className="pb-3 border-b border-slate-100">
          <CardTitle className="text-base font-bold flex items-center gap-2">
            <Truck className="w-4 h-4 text-teal-700" />
            Fulfillment & Delivery
          </CardTitle>
        </CardHeader>
        <CardContent className="pt-4 space-y-4 text-xs">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="flex items-center justify-between p-3 bg-slate-50 rounded-xl border border-slate-200">
              <div>
                <span className="font-bold text-slate-900 block">Store Pickup</span>
                <span className="text-slate-500 text-[11px]">Customers collect from shop counter</span>
              </div>
              <Switch
                checked={pickupEnabled}
                disabled={!isOwnerOrManager}
                onCheckedChange={setPickupEnabled}
                className="data-[state=checked]:bg-teal-700"
              />
            </div>

            <div className="flex items-center justify-between p-3 bg-slate-50 rounded-xl border border-slate-200">
              <div>
                <span className="font-bold text-slate-900 block">Home Delivery</span>
                <span className="text-slate-500 text-[11px]">Deliver directly to local doorstep</span>
              </div>
              <Switch
                checked={deliveryEnabled}
                disabled={!isOwnerOrManager}
                onCheckedChange={setDeliveryEnabled}
                className="data-[state=checked]:bg-teal-700"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-3 pt-2">
            <div className="space-y-1">
              <Label className="font-bold text-slate-700">Delivery radius (km)</Label>
              <Input
                type="number"
                value={deliveryRadiusKm}
                disabled={!isOwnerOrManager}
                onChange={(e) => setDeliveryRadiusKm(e.target.value)}
                className="h-8 text-xs font-mono"
              />
            </div>

            <div className="space-y-1">
              <Label className="font-bold text-slate-700">Delivery fee (₹)</Label>
              <Input
                type="number"
                value={deliveryFeeRupees}
                disabled={!isOwnerOrManager}
                onChange={(e) => setDeliveryFeeRupees(e.target.value)}
                className="h-8 text-xs font-mono"
              />
            </div>

            <div className="space-y-1">
              <Label className="font-bold text-slate-700">Free delivery above (₹)</Label>
              <Input
                type="number"
                placeholder="Optional"
                value={freeDeliveryAboveRupees}
                disabled={!isOwnerOrManager}
                onChange={(e) => setFreeDeliveryAboveRupees(e.target.value)}
                className="h-8 text-xs font-mono"
              />
            </div>

            <div className="space-y-1">
              <Label className="font-bold text-slate-700">Minimum order (₹)</Label>
              <Input
                type="number"
                value={minOrderRupees}
                disabled={!isOwnerOrManager}
                onChange={(e) => setMinOrderRupees(e.target.value)}
                className="h-8 text-xs font-mono"
              />
            </div>
          </div>
        </CardContent>
      </Card>

      {/* 12.1 (3) Keep Back for Counter (Safety Buffers) */}
      <Card className="border-slate-200 rounded-2xl shadow-sm">
        <CardHeader className="pb-3 border-b border-slate-100">
          <CardTitle className="text-base font-bold flex items-center gap-2">
            <ShoppingBag className="w-4 h-4 text-teal-700" />
            Keep Back for Counter
          </CardTitle>
        </CardHeader>
        <CardContent className="pt-4 space-y-4 text-xs">
          <p className="text-slate-500">
            Safety reserves to avoid selling out online while walk-in counter customers are standing in the shop.
          </p>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="space-y-1">
              <Label className="font-bold text-slate-700">Packaged items buffer (pcs)</Label>
              <Input
                type="number"
                value={defaultOnlineBuffer}
                disabled={!isOwnerOrManager}
                onChange={(e) => setDefaultOnlineBuffer(e.target.value)}
                className="h-8 text-xs font-mono"
              />
              <span className="text-[11px] text-slate-400">Keep back for walk-ins</span>
            </div>

            <div className="space-y-1">
              <Label className="font-bold text-slate-700">Loose goods buffer (kg)</Label>
              <Input
                type="number"
                step="0.1"
                value={defaultLooseBufferKg}
                disabled={!isOwnerOrManager}
                onChange={(e) => setDefaultLooseBufferKg(e.target.value)}
                className="h-8 text-xs font-mono"
              />
              <span className="text-[11px] text-slate-400">Atta, rice, dal buffer</span>
            </div>

            <div className="space-y-1">
              <Label className="font-bold text-slate-700">"Few left" threshold (kg)</Label>
              <Input
                type="number"
                step="0.1"
                value={fewLeftLooseKg}
                disabled={!isOwnerOrManager}
                onChange={(e) => setFewLeftLooseKg(e.target.value)}
                className="h-8 text-xs font-mono"
              />
              <span className="text-[11px] text-slate-400">Marked low when below</span>
            </div>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
