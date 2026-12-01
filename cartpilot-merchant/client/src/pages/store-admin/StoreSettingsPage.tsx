import React, { useState, useEffect, useCallback } from "react";
import {
  Settings,
  QrCode,
  Printer,
  Phone,
  Bell,
  Download,
  Save,
  CheckCircle2,
  Volume2,
  Share2,
  Tag,
  RefreshCw,
  Plus,
  Clock,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { platformApi, getAuthToken } from "@/lib/api/platform";
import { useActiveStoreId } from "@/lib/activeStore";
import { useStaffAuth, hasRole } from "@/contexts/AuthContext";
import { playOrderChime } from "@/hooks/useOrderInbox";
import {
  DAY_KEYS,
  DAY_LABELS,
  DayKey,
  WeekOpeningHours,
  createDefaultWeekHours,
  parseOpeningHours,
  serializeOpeningHours,
  validateWeekHours,
} from "@/lib/openingHours";
import { toast } from "sonner";

export default function StoreSettingsPage() {
  const storeId = useActiveStoreId();
  const { stores } = useStaffAuth();
  const activeStore = stores.find((s) => s.id === storeId);
  const role = activeStore?.role;
  const isOwner = hasRole(role, "owner");

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  // Shop Details
  const [storeName, setStoreName] = useState("");
  const [storePhone, setStorePhone] = useState("");
  const [storeAddress, setStoreAddress] = useState("");
  const [gstin, setGstin] = useState("");

  // Opening & Closing Hours
  const [openingHours, setOpeningHours] = useState<WeekOpeningHours>(() => createDefaultWeekHours());
  const [bulkOpenTime, setBulkOpenTime] = useState("08:00");
  const [bulkCloseTime, setBulkCloseTime] = useState("22:00");

  // UPI Payments
  const [upiVpa, setUpiVpa] = useState("");
  const [upiPayeeName, setUpiPayeeName] = useState("");

  // Receipt & Printer
  const [receiptFooter, setReceiptFooter] = useState("Thank you for shopping with us!");
  const [printSkuOnReceipt, setPrintSkuOnReceipt] = useState(false);

  // SKU Management State (Spec 15 §B)
  const [skuCategories, setSkuCategories] = useState<any[]>([]);
  const [newCatCode, setNewCatCode] = useState("");
  const [newCatLabel, setNewCatLabel] = useState("");
  const [savingCategory, setSavingCategory] = useState(false);
  const [regeneratingSkus, setRegeneratingSkus] = useState(false);

  // Owner WhatsApp & Notifications
  const [ownerWhatsapp, setOwnerWhatsapp] = useState("");
  const [eveningSummaryHour, setEveningSummaryHour] = useState("21");
  const [closeDayReminder, setCloseDayReminder] = useState(true);

  // Web Push Subscription state (Spec 13 §7.1)
  const [pushSubscribed, setPushSubscribed] = useState(false);
  const [pushLoading, setPushLoading] = useState(false);
  const [downloadingExport, setDownloadingExport] = useState<string | null>(null);

  useEffect(() => {
    if ("serviceWorker" in navigator && "PushManager" in window) {
      navigator.serviceWorker.getRegistration().then((reg) => {
        reg?.pushManager.getSubscription().then((sub) => {
          setPushSubscribed(Boolean(sub));
        });
      });
    }
  }, []);

  const urlBase64ToUint8Array = (base64String: string) => {
    const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
    const base64 = (base64String + padding).replace(/\-/g, "+").replace(/_/g, "/");
    const rawData = window.atob(base64);
    const outputArray = new Uint8Array(rawData.length);
    for (let i = 0; i < rawData.length; ++i) {
      outputArray[i] = rawData.charCodeAt(i);
    }
    return outputArray;
  };

  const handleTogglePush = async () => {
    if (!storeId) return;
    if (!("serviceWorker" in navigator && "PushManager" in window)) {
      toast.error("Web Push is not supported in this browser");
      return;
    }

    try {
      setPushLoading(true);
      const reg = await navigator.serviceWorker.register("/sw.js");
      await navigator.serviceWorker.ready;

      const existingSub = await reg.pushManager.getSubscription();
      if (existingSub) {
        // Unsubscribe
        await existingSub.unsubscribe();
        await platformApi.unsubscribePush(storeId, existingSub.endpoint);
        setPushSubscribed(false);
        toast.success("Web Push notifications disabled for this device");
      } else {
        // Subscribe
        const perm = await Notification.requestPermission();
        if (perm !== "granted") {
          toast.error("Notification permission was denied");
          return;
        }

        const vapidRes = await platformApi.getVapidPublicKey();
        const vapidKey = vapidRes.public_key;
        if (!vapidKey) {
          toast.error("VAPID public key not configured on server");
          return;
        }

        const convertedKey = urlBase64ToUint8Array(vapidKey);
        const newSub = await reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: convertedKey,
        });

        const subJson = newSub.toJSON();
        await platformApi.subscribePush(storeId, {
          endpoint: newSub.endpoint,
          p256dh: subJson.keys?.p256dh || "",
          auth: subJson.keys?.auth || "",
          user_agent: navigator.userAgent,
        });

        setPushSubscribed(true);
        toast.success("Web Push notifications enabled! You'll receive real-time alerts.");
      }
    } catch (err: any) {
      toast.error(err.message || "Failed to update push subscription");
    } finally {
      setPushLoading(false);
    }
  };

  const handleDownloadExport = async (type: "items" | "sales-daily" | "bills" | "supplier-dues", filename: string) => {
    if (!storeId) return;
    try {
      setDownloadingExport(type);
      const token = getAuthToken();
      const headers: Record<string, string> = {};
      if (token) headers["Authorization"] = `Bearer ${token}`;

      const res = await fetch(`/api/stores/${storeId}/export/${type}`, { headers });
      if (!res.ok) {
        const errText = await res.text();
        throw new Error(errText || `Export failed (${res.status})`);
      }

      const blob = await res.blob();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      window.URL.revokeObjectURL(url);
      document.body.removeChild(a);
      toast.success("CSV export downloaded successfully");
    } catch (err: any) {
      toast.error(err.message || "Failed to download export");
    } finally {
      setDownloadingExport(null);
    }
  };

  const loadSettings = useCallback(async () => {
    if (!storeId) return;
    setLoading(true);
    try {
      const res = await platformApi.getStore(storeId);
      const store = res.store || res;
      setStoreName(store.name || "");
      setStorePhone(store.phone || "");
      setStoreAddress(store.address_line || store.address || "");
      setGstin(store.gstin || "");
      setOpeningHours(parseOpeningHours(store.opening_hours));

      const s = store.settings || {};
      setUpiVpa(s.upi_vpa || "");
      setUpiPayeeName(s.upi_payee_name || "");
      setReceiptFooter(s.receipt_footer || "Thank you for shopping with us!");
      setPrintSkuOnReceipt(Boolean(s.print_sku_on_receipt));
      setOwnerWhatsapp(s.owner_whatsapp || "");
      setEveningSummaryHour((s.evening_summary_hour ?? 21).toString());
      setCloseDayReminder(s.close_day_reminder ?? true);

      try {
        const catRes = await platformApi.getSkuCategories(storeId);
        setSkuCategories(catRes.categories || []);
      } catch {}
    } catch (err: any) {
      toast.error(err.message || "Failed to load store settings");
    } finally {
      setLoading(false);
    }
  }, [storeId]);

  useEffect(() => {
    loadSettings();
  }, [loadSettings]);

  const handleSaveCategory = async () => {
    if (!storeId || !isOwner) return;
    const code = newCatCode.trim().toUpperCase();
    const label = newCatLabel.trim();
    if (!code || code.length !== 3) {
      toast.error("Category code must be exactly 3 uppercase letters");
      return;
    }
    if (!label) {
      toast.error("Category label cannot be empty");
      return;
    }
    setSavingCategory(true);
    try {
      await platformApi.upsertSkuCategory(storeId, { category_code: code, label });
      toast.success(`Category ${code} saved!`);
      setNewCatCode("");
      setNewCatLabel("");
      const catRes = await platformApi.getSkuCategories(storeId);
      setSkuCategories(catRes.categories || []);
    } catch (err: any) {
      toast.error(err.message || "Failed to save category");
    } finally {
      setSavingCategory(false);
    }
  };

  const handleRegenerateSkus = async () => {
    if (!storeId || !isOwner) return;
    setRegeneratingSkus(true);
    try {
      const res = await platformApi.regenerateMissingSkus(storeId);
      toast.success(`Generated SKUs for ${res.count || 0} products`);
    } catch (err: any) {
      toast.error(err.message || "Failed to regenerate SKUs");
    } finally {
      setRegeneratingSkus(false);
    }
  };

  const handleSave = async () => {
    if (!storeId || !isOwner) return;
    setSaving(true);
    try {
      const cleanOwnerWhatsapp = ownerWhatsapp.replace(/\D/g, "");
      if (cleanOwnerWhatsapp && cleanOwnerWhatsapp.length !== 10) {
        toast.error("Owner WhatsApp must be a 10-digit mobile number");
        setSaving(false);
        return;
      }

      const summaryHr = parseInt(eveningSummaryHour, 10);
      if (isNaN(summaryHr) || summaryHr < 0 || summaryHr > 23) {
        toast.error("Evening summary hour must be between 0 and 23");
        setSaving(false);
        return;
      }

      const hoursError = validateWeekHours(openingHours);
      if (hoursError) {
        toast.error(hoursError);
        setSaving(false);
        return;
      }

      await platformApi.updateStore(storeId, {
        name: storeName.trim(),
        phone: storePhone.trim(),
        address: storeAddress.trim(),
        gstin: gstin.trim(),
        opening_hours: serializeOpeningHours(openingHours),
        settings: {
          upi_vpa: upiVpa.trim(),
          upi_payee_name: upiPayeeName.trim(),
          receipt_footer: receiptFooter.trim(),
          print_sku_on_receipt: printSkuOnReceipt,
          owner_whatsapp: cleanOwnerWhatsapp,
          evening_summary_hour: summaryHr,
          close_day_reminder: closeDayReminder,
        },
      });

      toast.success("Settings saved successfully");
      await loadSettings();
    } catch (err: any) {
      toast.error(err.message || "Failed to update settings");
    } finally {
      setSaving(false);
    }
  };

  const handleRequestBrowserNotifications = async () => {
    if (!("Notification" in window)) {
      toast.error("Browser notifications are not supported on this device");
      return;
    }
    const perm = await Notification.requestPermission();
    if (perm === "granted") {
      toast.success("Browser notifications enabled!");
      new Notification("CartPilot Store", {
        body: "You will now receive desktop alerts for incoming online orders.",
      });
    } else {
      toast.error("Notification permission denied");
    }
  };

  const handleExportData = (type: "items" | "sales" | "expenses") => {
    if (!storeId) return;
    if (type === "items") {
      window.open(`/api/stores/${storeId}/catalog/export`, "_blank");
    } else if (type === "sales") {
      window.open(`/api/stores/${storeId}/money/sales?format=csv`, "_blank");
    } else {
      window.open(`/api/stores/${storeId}/money/expenses?format=csv`, "_blank");
    }
  };

  if (loading) {
    return (
      <div className="space-y-4 max-w-4xl mx-auto">
        <div className="h-48 bg-white rounded-2xl border border-slate-200 animate-pulse" />
        <div className="h-48 bg-white rounded-2xl border border-slate-200 animate-pulse" />
      </div>
    );
  }

  return (
    <div className="space-y-6 max-w-4xl mx-auto pb-8">
      {/* Page Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-display font-extrabold text-slate-900 tracking-tight">
            Store Settings
          </h1>
          <p className="text-xs sm:text-sm text-slate-500">
            Shop profile, UPI payments, receipt footer, order sound test, and data exports.
          </p>
        </div>

        {isOwner && (
          <Button
            onClick={handleSave}
            disabled={saving}
            className="h-9 px-4 rounded-xl bg-teal-700 hover:bg-teal-800 text-white text-xs font-bold gap-1.5 shadow-sm"
          >
            <Save className="w-3.5 h-3.5" />
            Save settings
          </Button>
        )}
      </div>

      {/* 1. Shop Details */}
      <Card className="border-slate-200 rounded-2xl shadow-sm">
        <CardHeader className="pb-3 border-b border-slate-100">
          <CardTitle className="text-base font-bold flex items-center gap-2">
            <Settings className="w-4 h-4 text-teal-700" />
            Shop Details
          </CardTitle>
        </CardHeader>
        <CardContent className="pt-4 space-y-4 text-xs">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-1">
              <Label className="font-bold text-slate-700">Shop Name</Label>
              <Input
                value={storeName}
                disabled={!isOwner}
                onChange={(e) => setStoreName(e.target.value)}
                className="text-xs"
              />
            </div>

            <div className="space-y-1">
              <Label className="font-bold text-slate-700">Shop Phone</Label>
              <Input
                value={storePhone}
                disabled={!isOwner}
                onChange={(e) => setStorePhone(e.target.value)}
                className="text-xs font-mono"
              />
            </div>
          </div>

          <div className="space-y-1">
            <Label className="font-bold text-slate-700">Address</Label>
            <Input
              value={storeAddress}
              disabled={!isOwner}
              onChange={(e) => setStoreAddress(e.target.value)}
              className="text-xs"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-1">
              <Label className="font-bold text-slate-700">GSTIN (optional)</Label>
              <Input
                placeholder="27AAAAA0000A1Z5"
                value={gstin}
                disabled={!isOwner}
                onChange={(e) => setGstin(e.target.value)}
                className="text-xs font-mono"
              />
            </div>
          </div>
        </CardContent>
      </Card>

      {/* 1b. Store Opening & Closing Timing */}
      <Card className="border-slate-200 rounded-2xl shadow-sm">
        <CardHeader className="pb-3 border-b border-slate-100">
          <CardTitle className="text-base font-bold flex items-center gap-2">
            <Clock className="w-4 h-4 text-teal-700" />
            Opening &amp; Closing Timing
          </CardTitle>
          <CardDescription className="text-xs text-slate-500">
            Set when your shop opens and closes each day for shoppers and scheduled delivery slots.
          </CardDescription>
        </CardHeader>
        <CardContent className="pt-4 space-y-4 text-xs">
          {isOwner && (
            <div className="flex flex-wrap items-center gap-2 p-3 bg-slate-50 border border-slate-200 rounded-xl">
              <span className="font-bold text-slate-700 mr-1">Set same for all days:</span>
              <Input
                type="time"
                value={bulkOpenTime}
                onChange={(e) => setBulkOpenTime(e.target.value)}
                className="w-32 h-8 text-xs font-mono"
              />
              <span className="text-slate-400 font-medium">to</span>
              <Input
                type="time"
                value={bulkCloseTime}
                onChange={(e) => setBulkCloseTime(e.target.value)}
                className="w-32 h-8 text-xs font-mono"
              />
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() =>
                  setOpeningHours(
                    DAY_KEYS.reduce((acc, day) => {
                      acc[day] = { closed: false, open: bulkOpenTime, close: bulkCloseTime };
                      return acc;
                    }, {} as WeekOpeningHours)
                  )
                }
                className="h-8 text-xs font-bold border-teal-200 text-teal-900 hover:bg-teal-50"
              >
                Apply to all days
              </Button>
            </div>
          )}

          <div className="divide-y divide-slate-100 border border-slate-200 rounded-xl overflow-hidden">
            {DAY_KEYS.map((day: DayKey) => {
              const row = openingHours[day];
              return (
                <div
                  key={day}
                  className="flex flex-wrap sm:flex-nowrap items-center justify-between gap-3 px-3.5 py-2.5 bg-white"
                >
                  <div className="flex items-center gap-3 min-w-[140px]">
                    <Switch
                      checked={!row.closed}
                      disabled={!isOwner}
                      onCheckedChange={(openChecked) =>
                        setOpeningHours((prev) => ({
                          ...prev,
                          [day]: { ...prev[day], closed: !openChecked },
                        }))
                      }
                      className="data-[state=checked]:bg-teal-700"
                    />
                    <span className="font-bold text-slate-800 w-24">{DAY_LABELS[day]}</span>
                  </div>

                  {row.closed ? (
                    <span className="text-xs font-semibold text-rose-600 bg-rose-50 px-2.5 py-1 rounded-md">
                      Closed all day
                    </span>
                  ) : (
                    <div className="flex items-center gap-2">
                      <Input
                        type="time"
                        value={row.open}
                        disabled={!isOwner}
                        onChange={(e) =>
                          setOpeningHours((prev) => ({
                            ...prev,
                            [day]: { ...prev[day], open: e.target.value },
                          }))
                        }
                        className="w-32 h-8 text-xs font-mono"
                      />
                      <span className="text-slate-400">to</span>
                      <Input
                        type="time"
                        value={row.close}
                        disabled={!isOwner}
                        onChange={(e) =>
                          setOpeningHours((prev) => ({
                            ...prev,
                            [day]: { ...prev[day], close: e.target.value },
                          }))
                        }
                        className="w-32 h-8 text-xs font-mono"
                      />
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </CardContent>
      </Card>

      {/* 2. Counter UPI Payments */}
      <Card className="border-slate-200 rounded-2xl shadow-sm">
        <CardHeader className="pb-3 border-b border-slate-100">
          <CardTitle className="text-base font-bold flex items-center gap-2">
            <QrCode className="w-4 h-4 text-teal-700" />
            Instant Counter UPI QR
          </CardTitle>
          <CardDescription className="text-xs text-slate-500">
            Payments scan straight to your merchant UPI ID without payment gateway charges.
          </CardDescription>
        </CardHeader>
        <CardContent className="pt-4 space-y-4 text-xs">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-1">
              <Label className="font-bold text-slate-700">UPI ID / VPA</Label>
              <Input
                placeholder="e.g. sharmakiran@okicici"
                value={upiVpa}
                disabled={!isOwner}
                onChange={(e) => setUpiVpa(e.target.value)}
                className="text-xs font-mono"
              />
            </div>

            <div className="space-y-1">
              <Label className="font-bold text-slate-700">Payee Name</Label>
              <Input
                placeholder="e.g. Sharma Kirana Store"
                value={upiPayeeName}
                disabled={!isOwner}
                onChange={(e) => setUpiPayeeName(e.target.value)}
                className="text-xs"
              />
            </div>
          </div>
        </CardContent>
      </Card>

      {/* 3. Receipts & Printer */}
      <Card className="border-slate-200 rounded-2xl shadow-sm">
        <CardHeader className="pb-3 border-b border-slate-100">
          <CardTitle className="text-base font-bold flex items-center gap-2">
            <Printer className="w-4 h-4 text-teal-700" />
            Receipts & Printing
          </CardTitle>
        </CardHeader>
        <CardContent className="pt-4 space-y-4 text-xs">
          <div className="space-y-1">
            <Label className="font-bold text-slate-700">Receipt Footer Text</Label>
            <Input
              value={receiptFooter}
              disabled={!isOwner}
              onChange={(e) => setReceiptFooter(e.target.value)}
              className="text-xs"
            />
          </div>

          <div className="flex items-center justify-between p-3 bg-slate-50 border border-slate-200 rounded-xl">
            <div>
              <span className="font-bold text-slate-900 block">Print SKU on customer receipts</span>
              <span className="text-slate-500 text-[11px]">
                Prints small item SKU code directly under each product name on the counter receipt.
              </span>
            </div>
            <Switch
              checked={printSkuOnReceipt}
              disabled={!isOwner}
              onCheckedChange={setPrintSkuOnReceipt}
              className="data-[state=checked]:bg-teal-700"
            />
          </div>
        </CardContent>
      </Card>

      {/* 4. SKU Codes & Categories (Spec 15 §B) */}
      <Card className="border-slate-200 rounded-2xl shadow-sm">
        <CardHeader className="pb-3 border-b border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <CardTitle className="text-base font-bold flex items-center gap-2">
              <Tag className="w-4 h-4 text-teal-700" />
              SKU Codes & Categories
            </CardTitle>
            <CardDescription className="text-xs text-slate-500">
              Manage 3-letter SKU prefix categories, edit category names, or generate missing SKUs across inventory.
            </CardDescription>
          </div>
          {isOwner && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={regeneratingSkus}
              onClick={handleRegenerateSkus}
              className="text-xs font-bold gap-1.5 self-start sm:self-auto border-teal-200 text-teal-900 hover:bg-teal-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${regeneratingSkus ? "animate-spin" : ""}`} />
              {regeneratingSkus ? "Generating..." : "Regenerate SKUs for items without one"}
            </Button>
          )}
        </CardHeader>
        <CardContent className="pt-4 space-y-4 text-xs">
          {/* Add / Edit Category Code */}
          {isOwner && (
            <div className="p-3 bg-slate-50 border border-slate-200 rounded-xl space-y-2">
              <span className="font-bold text-slate-800 block text-xs">Add or Update Category Prefix</span>
              <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                <Input
                  placeholder="CODE (e.g. SNK)"
                  maxLength={3}
                  value={newCatCode}
                  onChange={(e) => setNewCatCode(e.target.value.toUpperCase())}
                  className="font-mono uppercase text-xs sm:w-28"
                />
                <Input
                  placeholder="Category label (e.g. Snacks & Namkeen)"
                  value={newCatLabel}
                  onChange={(e) => setNewCatLabel(e.target.value)}
                  className="text-xs flex-1"
                />
                <Button
                  type="button"
                  size="sm"
                  disabled={savingCategory || !newCatCode.trim() || !newCatLabel.trim()}
                  onClick={handleSaveCategory}
                  className="bg-teal-700 hover:bg-teal-800 text-white font-bold text-xs shrink-0 gap-1"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Save Code
                </Button>
              </div>
            </div>
          )}

          {/* Categories Table */}
          <div className="border border-slate-200 rounded-xl overflow-x-auto">
            <table className="w-full text-xs min-w-[320px]">
              <thead className="bg-slate-50 text-[11px] uppercase tracking-wider text-slate-500 border-b border-slate-200">
                <tr>
                  <th className="text-left font-semibold px-3 py-2 w-24">Prefix</th>
                  <th className="text-left font-semibold px-3 py-2">Category Label</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {skuCategories.length === 0 ? (
                  <tr>
                    <td colSpan={2} className="px-3 py-4 text-center text-slate-400">
                      No SKU categories configured.
                    </td>
                  </tr>
                ) : (
                  skuCategories.map((c) => (
                    <tr key={c.category_code} className="hover:bg-slate-50/60">
                      <td className="px-3 py-2 font-mono font-bold text-teal-800">{c.category_code}</td>
                      <td className="px-3 py-2 text-slate-700 font-medium">{c.label}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>

      {/* 5. Owner WhatsApp & Alerts */}
      <Card className="border-slate-200 rounded-2xl shadow-sm">
        <CardHeader className="pb-3 border-b border-slate-100">
          <CardTitle className="text-base font-bold flex items-center gap-2">
            <Bell className="w-4 h-4 text-teal-700" />
            Notifications & WhatsApp Summary
          </CardTitle>
        </CardHeader>
        <CardContent className="pt-4 space-y-4 text-xs">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-1">
              <Label className="font-bold text-slate-700">Owner WhatsApp Mobile (10 digits)</Label>
              <Input
                type="tel"
                maxLength={10}
                placeholder="9812345678"
                value={ownerWhatsapp}
                disabled={!isOwner}
                onChange={(e) => setOwnerWhatsapp(e.target.value)}
                className="text-xs font-mono"
              />
              <span className="text-[11px] text-slate-400">
                Used to open prefilled daily WhatsApp evening business summaries.
              </span>
            </div>

            <div className="space-y-1">
              <Label className="font-bold text-slate-700">Evening summary hour (0–23)</Label>
              <Input
                type="number"
                min={0}
                max={23}
                value={eveningSummaryHour}
                disabled={!isOwner}
                onChange={(e) => setEveningSummaryHour(e.target.value)}
                className="text-xs font-mono"
              />
              <span className="text-[11px] text-slate-400">Default: 21 (9:00 pm store time)</span>
            </div>
          </div>

          <div className="flex items-center justify-between p-3 bg-slate-50 border border-slate-200 rounded-xl">
            <div>
              <span className="font-bold text-slate-900 block">Close day drawer reminder</span>
              <span className="text-slate-500 text-[11px]">
                Remind the cashier or manager to reconcile cash after evening closing.
              </span>
            </div>
            <Switch
              checked={closeDayReminder}
              disabled={!isOwner}
              onCheckedChange={setCloseDayReminder}
              className="data-[state=checked]:bg-teal-700"
            />
          </div>

          <div className="flex items-center justify-between p-3 bg-teal-50/50 border border-teal-200/80 rounded-xl">
            <div>
              <span className="font-bold text-slate-900 block flex items-center gap-1.5">
                <Bell className="w-3.5 h-3.5 text-teal-700" />
                Web Push Alerts for Orders (This Device)
              </span>
              <span className="text-slate-500 text-[11px]">
                Receive instant browser notifications for new orders even when this tab is minimized.
              </span>
            </div>
            <Switch
              checked={pushSubscribed}
              disabled={pushLoading}
              onCheckedChange={handleTogglePush}
              className="data-[state=checked]:bg-teal-700"
            />
          </div>

          <div className="flex flex-wrap items-center gap-3 pt-2 border-t border-slate-100">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => playOrderChime()}
              className="text-xs font-bold gap-1.5"
            >
              <Volume2 className="w-3.5 h-3.5 text-teal-600" />
              Test Order Chime
            </Button>
          </div>
        </CardContent>
      </Card>

      {/* 5. Data Export (Spec 13 §10.7) */}
      <Card className="border-slate-200 rounded-2xl shadow-sm">
        <CardHeader className="pb-3 border-b border-slate-100">
          <CardTitle className="text-base font-bold flex items-center gap-2">
            <Download className="w-4 h-4 text-teal-700" />
            Data Export & Reports
          </CardTitle>
          <CardDescription className="text-xs text-slate-500">
            Download raw CSV copies of your store data. Your data belongs to you.
          </CardDescription>
        </CardHeader>
        <CardContent className="pt-4 flex flex-wrap gap-3 text-xs">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={!isOwner || Boolean(downloadingExport)}
            onClick={() => handleDownloadExport("items", `products_stock_${storeId}.csv`)}
            className="text-xs font-bold gap-1.5"
          >
            <Download className="w-3.5 h-3.5" />
            {downloadingExport === "items" ? "Downloading..." : "Export Products & Stock CSV"}
          </Button>

          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={!isOwner || Boolean(downloadingExport)}
            onClick={() => handleDownloadExport("sales-daily", `sales_daily_${storeId}.csv`)}
            className="text-xs font-bold gap-1.5"
          >
            <Download className="w-3.5 h-3.5" />
            {downloadingExport === "sales-daily" ? "Downloading..." : "Export Daily Sales CSV"}
          </Button>

          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={!isOwner || Boolean(downloadingExport)}
            onClick={() => handleDownloadExport("bills", `bills_itemized_${storeId}.csv`)}
            className="text-xs font-bold gap-1.5"
          >
            <Download className="w-3.5 h-3.5" />
            {downloadingExport === "bills" ? "Downloading..." : "Export Detailed Bills CSV"}
          </Button>

          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={!isOwner || Boolean(downloadingExport)}
            onClick={() => handleDownloadExport("supplier-dues", `supplier_dues_${storeId}.csv`)}
            className="text-xs font-bold gap-1.5"
          >
            <Download className="w-3.5 h-3.5" />
            {downloadingExport === "supplier-dues" ? "Downloading..." : "Export Supplier Dues CSV"}
          </Button>
        </CardContent>
      </Card>
    </div>
  );
}
