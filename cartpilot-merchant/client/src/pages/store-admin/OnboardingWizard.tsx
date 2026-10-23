import React, { useState, useEffect } from "react";
import {
  Building2,
  MapPin,
  Upload,
  Layers,
  CheckCircle2,
  ArrowRight,
  ArrowLeft,
  Download,
  AlertTriangle,
  Lock,
  Globe,
  Sparkles,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import { Checkbox } from "@/components/ui/checkbox";
import { toast } from "sonner";
import StoreAdminLayout from "./StoreAdminLayout";
import { getActiveStoreId, setActiveStoreId } from "@/lib/activeStore";
import { useStaffAuth } from "@/contexts/AuthContext";
import { platformApi } from "@/lib/api/platform";

export default function OnboardingWizard() {
  const [step, setStep] = useState<number>(1);
  const [storeId, setStoreId] = useState<string>("");
  const [storeSlug, setStoreSlug] = useState<string>("");

  // Step 1: Business Details
  const [businessName, setBusinessName] = useState("");
  const [legalName, setLegalName] = useState("");
  const [gstin, setGstin] = useState("");

  // Step 2: Store Details
  const [storeName, setStoreName] = useState("");
  const [storePhone, setStorePhone] = useState("");
  const [addressLine, setAddressLine] = useState("");
  const [city, setCity] = useState("");
  const [state, setState] = useState("");
  const [pincode, setPincode] = useState("");
  const [lat, setLat] = useState("");
  const [lng, setLng] = useState("");
  const [fulfillmentModes, setFulfillmentModes] = useState<string[]>(["pickup", "delivery"]);
  const [deliveryRadiusKm, setDeliveryRadiusKm] = useState<string>("");
  const [deliveryFeeRupees, setDeliveryFeeRupees] = useState<string>("");
  const [minOrderRupees, setMinOrderRupees] = useState<string>("");

  // Step 3: Catalog Import
  const [importJob, setImportJob] = useState<any>(null);
  const [importRows, setImportRows] = useState<any[]>([]);
  const [resolutions, setResolutions] = useState<Record<string, string>>({});
  const [uploading, setUploading] = useState(false);

  // Step 4: Listing Review
  const [products, setProducts] = useState<any[]>([]);
  const [loadingProducts, setLoadingProducts] = useState(false);

  // Step 5: Go-Live Checklist
  const [isLive, setIsLive] = useState(false);
  const [checklist, setChecklist] = useState({
    location: false,
    hours: false,
    fulfillment: false,
    listedProducts: false,
  });

  const { refresh: refreshStaff } = useStaffAuth();

  // Continue setup of the active store, unless the owner chose "Add another store" (?new=1).
  // Loads the store's saved details so "update" never overwrites them with blanks.
  useEffect(() => {
    const creatingNew = new URLSearchParams(window.location.search).get("new") === "1";
    const savedStoreId = getActiveStoreId();
    if (savedStoreId && !creatingNew) {
      setStoreId(savedStoreId);
      platformApi.getStore(savedStoreId).then((res) => {
        const st = res.store;
        if (!st) return;
        setStoreSlug(st.slug);
        setIsLive(st.status === "live");
        setStoreName(st.name || "");
        setStorePhone(st.phone || "");
        setAddressLine(st.address_line || "");
        setCity(st.city || "");
        setState(st.state || "");
        setPincode(st.pincode || "");
        setLat(st.lat != null ? String(st.lat) : "");
        setLng(st.lng != null ? String(st.lng) : "");
        if (Array.isArray(st.fulfillment_modes)) setFulfillmentModes(st.fulfillment_modes);
        setDeliveryRadiusKm(st.delivery_radius_km != null ? String(st.delivery_radius_km) : "");
        setDeliveryFeeRupees(st.delivery_fee_paise != null ? String(st.delivery_fee_paise / 100) : "");
        setMinOrderRupees(st.min_order_paise ? String(st.min_order_paise / 100) : "");
      }).catch(() => {});
    }
  }, []);

  // Step 2 Save / Create Store
  const handleCreateOrUpdateStore = async () => {
    try {
      if (!storeName.trim() || storeName.trim().length < 2) {
        toast.error("Please enter a valid store branch name (at least 2 characters).");
        return;
      }

      const cleanPhone = storePhone.trim().replace(/[\s\-\(\)]/g, "");
      if (!cleanPhone || !/^\+?[0-9]{10,14}$/.test(cleanPhone)) {
        toast.error("Store phone number must be at least 10 digits (e.g. 9876543210 or +919876543210).");
        return;
      }

      if (!addressLine.trim()) {
        toast.error("Please enter street address.");
        return;
      }
      if (!city.trim()) {
        toast.error("Please enter city.");
        return;
      }
      if (!state.trim()) {
        toast.error("Please enter state.");
        return;
      }
      if (!pincode.trim()) {
        toast.error("Please enter pincode.");
        return;
      }

      const parsedLat = lat.trim() !== "" && !isNaN(parseFloat(lat)) ? parseFloat(lat) : null;
      const parsedLng = lng.trim() !== "" && !isNaN(parseFloat(lng)) ? parseFloat(lng) : null;

      if (fulfillmentModes.length === 0) {
        toast.error("Please select at least one fulfillment option (Store Pickup or Home Delivery).");
        return;
      }

      if (fulfillmentModes.includes("delivery")) {
        if (deliveryRadiusKm.trim() === "" || deliveryFeeRupees.trim() === "") {
          toast.error("Please enter delivery radius and delivery fee (enter 0 for free delivery).");
          return;
        }
      }
      const radiusNum = deliveryRadiusKm.trim() !== "" ? parseFloat(deliveryRadiusKm) : null;
      const feePaise = deliveryFeeRupees.trim() !== "" ? Math.round(parseFloat(deliveryFeeRupees) * 100) : null;
      const minOrderPaise = minOrderRupees.trim() !== "" ? Math.round(parseFloat(minOrderRupees) * 100) : 0;

      if (!storeId) {
        const res = await platformApi.createStore({
          name: storeName.trim(),
          phone: cleanPhone,
          address_line: addressLine.trim(),
          city: city.trim(),
          state: state.trim(),
          pincode: pincode.trim(),
          lat: parsedLat,
          lng: parsedLng,
          fulfillment_modes: fulfillmentModes,
          opening_hours: {
            mon: [["08:00", "22:00"]],
            tue: [["08:00", "22:00"]],
            wed: [["08:00", "22:00"]],
            thu: [["08:00", "22:00"]],
            fri: [["08:00", "22:00"]],
            sat: [["08:00", "22:00"]],
            sun: [["09:00", "21:00"]],
          },
          delivery_radius_km: radiusNum,
          delivery_fee_paise: feePaise,
          min_order_paise: minOrderPaise,
        });
        setStoreId(res.store.id);
        setStoreSlug(res.store.slug);
        // Make the new store the active one and reload this person's stores/roles for the sidebar.
        setActiveStoreId(res.store.id);
        refreshStaff().catch(() => {});
        toast.success("Store profile initialized!");
      } else {
        await platformApi.updateStore(storeId, {
          name: storeName.trim(),
          phone: cleanPhone,
          address_line: addressLine.trim(),
          city: city.trim(),
          state: state.trim(),
          pincode: pincode.trim(),
          lat: parsedLat,
          lng: parsedLng,
          fulfillment_modes: fulfillmentModes,
          delivery_radius_km: radiusNum,
          delivery_fee_paise: feePaise,
          min_order_paise: minOrderPaise,
        });
        toast.success("Store details updated!");
      }
      setStep(3);
    } catch (err: any) {
      const msg = typeof err?.message === "string" ? err.message : "Failed to save store";
      toast.error(msg);
    }
  };

  // Step 3: Handle CSV upload
  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !storeId) return;

    setUploading(true);
    try {
      const res = await platformApi.uploadCsv(storeId, file);
      setImportJob(res.job);
      toast.success("CSV analyzed!");

      // If review is required, load suggested rows
      if (res.job.status === "review_required" || res.job.summary?.suggested > 0) {
        const rowsRes = await platformApi.getImportRows(storeId, res.job.id, "suggested");
        setImportRows(rowsRes.rows || []);
      }
    } catch (err: any) {
      toast.error(err.message || "Failed to upload CSV");
    } finally {
      setUploading(false);
    }
  };

  const handleResolveAndCommit = async () => {
    if (!storeId || !importJob) return;

    try {
      if (importRows.length > 0) {
        const resolutionList = importRows.map((r) => ({
          row_id: r.id,
          action: resolutions[r.id] || "create_new",
          product_id: r.matched_product_id,
        }));
        await platformApi.resolveImportRows(storeId, importJob.id, resolutionList);
      }

      await platformApi.commitImport(storeId, importJob.id);
      toast.success("Catalog import committed!");
      loadProductsAndProceed();
    } catch (err: any) {
      toast.error(err.message || "Commit failed");
    }
  };

  const loadProductsAndProceed = async () => {
    if (!storeId) return;
    setLoadingProducts(true);
    try {
      const res = await platformApi.getProducts(storeId, { limit: 100 });
      setProducts(res.products || []);
      setStep(4);
    } catch (err: any) {
      toast.error("Failed to load products");
    } finally {
      setLoadingProducts(false);
    }
  };

  const toggleListing = async (productId: string, currentListed: boolean) => {
    try {
      await platformApi.updateProduct(storeId, productId, { listed: !currentListed });
      setProducts((prev) =>
        prev.map((p) => (p.product_id === productId ? { ...p, listed: !currentListed } : p))
      );
    } catch (err: any) {
      toast.error(err.message || "Failed to update listing");
    }
  };

  const handleBulkListAll = async () => {
    try {
      await platformApi.bulkListing(storeId, { listed: true });
      toast.success("All products listed online!");
      setProducts((prev) => prev.map((p) => ({ ...p, listed: true })));
    } catch (err: any) {
      toast.error("Bulk listing failed");
    }
  };

  const checkReadinessAndProceed = async () => {
    if (!storeId) return;
    try {
      const res = await platformApi.getStore(storeId);
      const store = res.store;
      const hasLocation = Boolean(store.lat && store.lng);
      const hasHours = Boolean(store.opening_hours && Object.keys(store.opening_hours).length > 0);
      const hasFulfillment = Boolean(store.fulfillment_modes && store.fulfillment_modes.length > 0);
      const hasListed = products.some((p) => p.listed);

      setChecklist({
        location: hasLocation,
        hours: hasHours,
        fulfillment: hasFulfillment,
        listedProducts: hasListed,
      });

      setStep(5);
    } catch {
      toast.error("Failed to inspect store readiness");
    }
  };

  const handleGoLive = async () => {
    if (!storeId) return;
    try {
      await platformApi.goLive(storeId);
      setIsLive(true);
      toast.success("🎉 Store is now LIVE on CartPilot Marketplace!");
    } catch (err: any) {
      toast.error(err.message || "Failed to launch store");
    }
  };

  return (
    <StoreAdminLayout>
      <div className="max-w-4xl mx-auto space-y-6">
        {/* Wizard Stepper Header */}
        <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-4">
          <div>
            <h1 className="text-2xl font-bold text-slate-900 dark:text-white tracking-tight flex items-center gap-2">
              <Sparkles className="h-6 w-6 text-emerald-500" /> Store Onboarding Wizard
            </h1>
            <p className="text-sm text-slate-500">Launch your physical retail store on the online marketplace</p>
          </div>
          <Badge variant="outline" className="text-emerald-600 font-mono">Step {step} of 5</Badge>
        </div>

        {/* Step Progress Indicators */}
        <div className="grid grid-cols-5 gap-2 text-xs font-medium text-center">
          {["1. Business", "2. Branch", "3. Import CSV", "4. Listings", "5. Go Live"].map((label, idx) => (
            <div
              key={label}
              className={`py-1.5 rounded border transition-all ${
                step === idx + 1
                  ? "bg-emerald-50 dark:bg-emerald-950/60 border-emerald-500 text-emerald-700 dark:text-emerald-400 font-bold"
                  : step > idx + 1
                  ? "bg-slate-100 dark:bg-slate-900 border-slate-200 text-slate-400"
                  : "bg-transparent border-slate-200 text-slate-400"
              }`}
            >
              {label}
            </div>
          ))}
        </div>

        {/* STEP 1: Business Details */}
        {step === 1 && (
          <Card>
            <CardHeader>
              <CardTitle className="text-lg flex items-center gap-2">
                <Building2 className="h-5 w-5 text-emerald-600" /> Business Information
              </CardTitle>
              <CardDescription>Legal entity details for your retail business tenant.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="space-y-1">
                <label className="text-sm font-medium">Business Trade Name</label>
                <Input value={businessName} onChange={(e) => setBusinessName(e.target.value)} />
              </div>
              <div className="space-y-1">
                <label className="text-sm font-medium">Legal Registered Name</label>
                <Input value={legalName} onChange={(e) => setLegalName(e.target.value)} />
              </div>
              <div className="space-y-1">
                <label className="text-sm font-medium">GSTIN (Optional)</label>
                <Input value={gstin} onChange={(e) => setGstin(e.target.value)} />
              </div>
              <div className="flex justify-end pt-4">
                <Button onClick={() => setStep(2)} className="bg-emerald-600 hover:bg-emerald-700 gap-1.5">
                  Continue to Store Branch <ArrowRight className="h-4 w-4" />
                </Button>
              </div>
            </CardContent>
          </Card>
        )}

        {/* STEP 2: Store Details */}
        {step === 2 && (
          <Card>
            <CardHeader>
              <CardTitle className="text-lg flex items-center gap-2">
                <MapPin className="h-5 w-5 text-emerald-600" /> Store Branch Details
              </CardTitle>
              <CardDescription>Branch location, address, coordinates, and fulfillment modes.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="space-y-1">
                  <label className="text-sm font-medium">Store Branch Name</label>
                  <Input value={storeName} onChange={(e) => setStoreName(e.target.value)} />
                </div>
                <div className="space-y-1">
                  <label className="text-sm font-medium">Store Phone Number</label>
                  <Input value={storePhone} onChange={(e) => setStorePhone(e.target.value)} />
                </div>
              </div>
              <div className="space-y-1">
                <label className="text-sm font-medium">Street Address Line</label>
                <Input value={addressLine} onChange={(e) => setAddressLine(e.target.value)} />
              </div>
              <div className="grid grid-cols-3 gap-3">
                <div className="space-y-1">
                  <label className="text-sm font-medium">City</label>
                  <Input value={city} onChange={(e) => setCity(e.target.value)} />
                </div>
                <div className="space-y-1">
                  <label className="text-sm font-medium">State</label>
                  <Input value={state} onChange={(e) => setState(e.target.value)} />
                </div>
                <div className="space-y-1">
                  <label className="text-sm font-medium">Pincode</label>
                  <Input value={pincode} onChange={(e) => setPincode(e.target.value)} />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-4 pt-2">
                <div className="space-y-1">
                  <label className="text-sm font-medium">Latitude</label>
                  <Input value={lat} onChange={(e) => setLat(e.target.value)} />
                </div>
                <div className="space-y-1">
                  <label className="text-sm font-medium">Longitude</label>
                  <Input value={lng} onChange={(e) => setLng(e.target.value)} />
                </div>
              </div>

              {/* Fulfillment & Delivery Settings */}
              <div className="space-y-3 pt-3 border-t border-slate-100">
                <label className="text-sm font-semibold text-slate-800">Fulfillment Options</label>
                <div className="flex gap-4">
                  <label className="flex items-center gap-2 cursor-pointer text-sm">
                    <Checkbox
                      checked={fulfillmentModes.includes("pickup")}
                      onCheckedChange={(checked) => {
                        if (checked) {
                          setFulfillmentModes((prev) => [...prev, "pickup"]);
                        } else {
                          setFulfillmentModes((prev) => prev.filter((m) => m !== "pickup"));
                        }
                      }}
                    />
                    <span>Store Pickup</span>
                  </label>
                  <label className="flex items-center gap-2 cursor-pointer text-sm">
                    <Checkbox
                      checked={fulfillmentModes.includes("delivery")}
                      onCheckedChange={(checked) => {
                        if (checked) {
                          setFulfillmentModes((prev) => [...prev, "delivery"]);
                        } else {
                          setFulfillmentModes((prev) => prev.filter((m) => m !== "delivery"));
                        }
                      }}
                    />
                    <span>Home Delivery</span>
                  </label>
                </div>

                {fulfillmentModes.includes("delivery") && (
                  <div className="p-3 bg-slate-50 dark:bg-slate-900 border rounded-xl space-y-3 mt-2">
                    <div className="text-xs font-medium text-slate-700 dark:text-slate-300">
                      Delivery Configuration (required for accepting delivery orders)
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                      <div className="space-y-1">
                        <label className="text-xs font-medium">Delivery Radius (km)</label>
                        <Input
                          placeholder="e.g. 5"
                          value={deliveryRadiusKm}
                          onChange={(e) => setDeliveryRadiusKm(e.target.value)}
                        />
                      </div>
                      <div className="space-y-1">
                        <label className="text-xs font-medium">Delivery Fee (₹)</label>
                        <Input
                          placeholder="0 for free delivery"
                          value={deliveryFeeRupees}
                          onChange={(e) => setDeliveryFeeRupees(e.target.value)}
                        />
                      </div>
                      <div className="space-y-1">
                        <label className="text-xs font-medium">Min Order Amount (₹)</label>
                        <Input
                          placeholder="0 for no minimum"
                          value={minOrderRupees}
                          onChange={(e) => setMinOrderRupees(e.target.value)}
                        />
                      </div>
                    </div>
                  </div>
                )}
              </div>
              <div className="flex justify-between pt-4">
                <Button variant="outline" onClick={() => setStep(1)}>
                  <ArrowLeft className="h-4 w-4 mr-1" /> Back
                </Button>
                <Button onClick={handleCreateOrUpdateStore} className="bg-emerald-600 hover:bg-emerald-700 gap-1.5">
                  Save Store & Proceed to Import <ArrowRight className="h-4 w-4" />
                </Button>
              </div>
            </CardContent>
          </Card>
        )}

        {/* STEP 3: Catalog Import */}
        {step === 3 && (
          <Card>
            <CardHeader>
              <CardTitle className="text-lg flex items-center gap-2">
                <Upload className="h-5 w-5 text-emerald-600" /> Catalog Inventory Import
              </CardTitle>
              <CardDescription>Upload CSV containing your inventory or download standard template.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-6">
              <div className="flex items-center justify-between p-4 bg-slate-50 dark:bg-slate-900 border rounded-lg">
                <div>
                  <div className="font-semibold text-sm">Download Catalog Template</div>
                  <div className="text-xs text-slate-500">Pre-formatted CSV with headers: ean, name, price, stock, category...</div>
                </div>
                <a href={`/api/stores/${storeId}/import/template`} download>
                  <Button variant="outline" size="sm" className="gap-1.5">
                    <Download className="h-4 w-4" /> Download Template
                  </Button>
                </a>
              </div>

              <div className="border-2 border-dashed border-slate-300 dark:border-slate-700 rounded-xl p-8 text-center space-y-3">
                <Upload className="h-10 w-10 text-emerald-500 mx-auto" />
                <div className="text-sm font-medium">Select your inventory CSV file to upload</div>
                <Input type="file" accept=".csv" onChange={handleFileUpload} className="max-w-xs mx-auto" disabled={uploading} />
                {uploading && <div className="text-xs text-emerald-600 animate-pulse">Analyzing catalog data...</div>}
              </div>

              {importJob && (
                <div className="p-4 bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 rounded-lg space-y-3">
                  <div className="font-semibold text-sm text-emerald-900 dark:text-emerald-200 flex items-center justify-between">
                    <span>Import Analysis Summary</span>
                    <Badge variant="outline">{importJob.status}</Badge>
                  </div>
                  <div className="grid grid-cols-5 gap-2 text-center text-xs">
                    <div className="p-2 bg-white dark:bg-slate-900 rounded border">
                      <div className="font-bold text-base">{importJob.summary?.total || 0}</div>
                      <div className="text-slate-500">Total</div>
                    </div>
                    <div className="p-2 bg-white dark:bg-slate-900 rounded border">
                      <div className="font-bold text-base text-emerald-600">{importJob.summary?.ean || 0}</div>
                      <div className="text-slate-500">EAN Match</div>
                    </div>
                    <div className="p-2 bg-white dark:bg-slate-900 rounded border">
                      <div className="font-bold text-base text-teal-600">{importJob.summary?.exact_key || 0}</div>
                      <div className="text-slate-500">Exact Key</div>
                    </div>
                    <div className="p-2 bg-white dark:bg-slate-900 rounded border">
                      <div className="font-bold text-base text-amber-600">{importJob.summary?.suggested || 0}</div>
                      <div className="text-slate-500">Suggested</div>
                    </div>
                    <div className="p-2 bg-white dark:bg-slate-900 rounded border">
                      <div className="font-bold text-base text-blue-600">{importJob.summary?.new || 0}</div>
                      <div className="text-slate-500">New Items</div>
                    </div>
                  </div>

                  {/* Review suggested items */}
                  {importRows.length > 0 && (
                    <div className="space-y-2 pt-2">
                      <div className="text-xs font-bold uppercase tracking-wider text-amber-800 dark:text-amber-300">
                        Review Suggested Matches ({importRows.length})
                      </div>
                      <div className="max-h-48 overflow-y-auto space-y-2">
                        {importRows.map((r) => (
                          <div key={r.id} className="p-2.5 bg-white dark:bg-slate-900 rounded border flex items-center justify-between text-xs">
                            <div>
                              <div className="font-bold">{r.raw?.name}</div>
                              <div className="text-slate-500">Suggested: {r.suggestions?.[0]?.name} ({r.suggestions?.[0]?.confidence * 100}%)</div>
                            </div>
                            <div className="flex gap-1.5">
                              <Button
                                size="sm"
                                variant={resolutions[r.id] === "accept_suggestion" ? "default" : "outline"}
                                className="h-7 text-xs"
                                onClick={() => setResolutions({ ...resolutions, [r.id]: "accept_suggestion" })}
                              >
                                Match
                              </Button>
                              <Button
                                size="sm"
                                variant={resolutions[r.id] === "create_new" ? "default" : "outline"}
                                className="h-7 text-xs"
                                onClick={() => setResolutions({ ...resolutions, [r.id]: "create_new" })}
                              >
                                Create New
                              </Button>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}

              <div className="flex justify-between pt-4">
                <Button variant="outline" onClick={() => setStep(2)}>
                  <ArrowLeft className="h-4 w-4 mr-1" /> Back
                </Button>
                <Button
                  onClick={handleResolveAndCommit}
                  disabled={!importJob}
                  className="bg-emerald-600 hover:bg-emerald-700 gap-1.5"
                >
                  Commit Import & Review Listings <ArrowRight className="h-4 w-4" />
                </Button>
              </div>
            </CardContent>
          </Card>
        )}

        {/* STEP 4: Listings Review */}
        {step === 4 && (
          <Card>
            <CardHeader>
              <CardTitle className="text-lg flex items-center justify-between">
                <span className="flex items-center gap-2">
                  <Layers className="h-5 w-5 text-emerald-600" /> Marketplace Listings Review
                </span>
                <Button size="sm" variant="outline" onClick={handleBulkListAll}>
                  List All Online
                </Button>
              </CardTitle>
              <CardDescription>
                Decide which products appear on the public customer marketplace.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="max-h-96 overflow-y-auto border rounded-lg divide-y divide-slate-100 dark:divide-slate-800">
                {products.length === 0 ? (
                  <div className="p-8 text-center text-slate-500 text-sm">No products found in store.</div>
                ) : (
                  products.map((p) => (
                    <div key={p.product_id} className="p-3 flex items-center justify-between text-sm">
                      <div className="flex-1 mr-4">
                        <div className="font-semibold text-slate-900 dark:text-slate-100">{p.name}</div>
                        <div className="text-xs text-slate-500">
                          {p.category_name} • ₹{(p.price_paise / 100).toFixed(2)} • Stock: {p.on_hand}
                        </div>
                      </div>
                      <div className="flex items-center gap-3">
                        {p.restricted && (
                          <span title="Restricted Category">
                            <Lock className="h-4 w-4 text-amber-500" />
                          </span>
                        )}
                        <Badge variant={p.listed ? "default" : "secondary"} className={p.listed ? "bg-emerald-600" : ""}>
                          {p.listed ? "Listed Online" : "In-Store Only"}
                        </Badge>
                        <Switch
                          checked={p.listed}
                          onCheckedChange={() => toggleListing(p.product_id, p.listed)}
                        />
                      </div>
                    </div>
                  ))
                )}
              </div>

              <div className="flex justify-between pt-4">
                <Button variant="outline" onClick={() => setStep(3)}>
                  <ArrowLeft className="h-4 w-4 mr-1" /> Back
                </Button>
                <Button onClick={checkReadinessAndProceed} className="bg-emerald-600 hover:bg-emerald-700 gap-1.5">
                  Check Go-Live Readiness <ArrowRight className="h-4 w-4" />
                </Button>
              </div>
            </CardContent>
          </Card>
        )}

        {/* STEP 5: Go Live Checklist */}
        {step === 5 && (
          <Card>
            <CardHeader>
              <CardTitle className="text-lg flex items-center gap-2">
                <Globe className="h-5 w-5 text-emerald-600" /> Pre-Launch Verification & Go-Live
              </CardTitle>
              <CardDescription>Ensure all requirements are satisfied before opening to customers.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-6">
              <div className="space-y-3">
                <div className="flex items-center justify-between p-3 rounded-lg border bg-slate-50 dark:bg-slate-900">
                  <span className="text-sm font-medium">1. Store Geolocation Coordinates</span>
                  {checklist.location ? (
                    <Badge variant="outline" className="text-emerald-600 border-emerald-300">Ready</Badge>
                  ) : (
                    <Badge variant="destructive">Missing</Badge>
                  )}
                </div>
                <div className="flex items-center justify-between p-3 rounded-lg border bg-slate-50 dark:bg-slate-900">
                  <span className="text-sm font-medium">2. Operating Hours Configured</span>
                  {checklist.hours ? (
                    <Badge variant="outline" className="text-emerald-600 border-emerald-300">Ready</Badge>
                  ) : (
                    <Badge variant="destructive">Missing</Badge>
                  )}
                </div>
                <div className="flex items-center justify-between p-3 rounded-lg border bg-slate-50 dark:bg-slate-900">
                  <span className="text-sm font-medium">3. At Least One Fulfillment Mode</span>
                  {checklist.fulfillment ? (
                    <Badge variant="outline" className="text-emerald-600 border-emerald-300">Ready</Badge>
                  ) : (
                    <Badge variant="destructive">Missing</Badge>
                  )}
                </div>
                <div className="flex items-center justify-between p-3 rounded-lg border bg-slate-50 dark:bg-slate-900">
                  <span className="text-sm font-medium">4. Products Listed Online</span>
                  {checklist.listedProducts ? (
                    <Badge variant="outline" className="text-emerald-600 border-emerald-300">Ready</Badge>
                  ) : (
                    <Badge variant="destructive">No products listed</Badge>
                  )}
                </div>
              </div>

              {isLive ? (
                <div className="p-6 bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-300 dark:border-emerald-800 rounded-xl text-center space-y-2">
                  <CheckCircle2 className="h-12 w-12 text-emerald-600 mx-auto" />
                  <div className="text-xl font-bold text-slate-900 dark:text-white">Your Store is LIVE!</div>
                  <div className="text-sm text-slate-600 dark:text-slate-300">
                    Customer marketplace link: <span className="font-mono font-bold text-emerald-600">/s/{storeSlug}</span>
                  </div>
                </div>
              ) : (
                <Button
                  onClick={handleGoLive}
                  className="w-full h-12 text-lg font-bold bg-emerald-600 hover:bg-emerald-700 shadow-lg shadow-emerald-600/20"
                >
                  🚀 Launch Store on CartPilot Marketplace
                </Button>
              )}

              <div className="flex justify-start pt-2">
                <Button variant="outline" onClick={() => setStep(4)}>
                  <ArrowLeft className="h-4 w-4 mr-1" /> Back
                </Button>
              </div>
            </CardContent>
          </Card>
        )}
      </div>
    </StoreAdminLayout>
  );
}
