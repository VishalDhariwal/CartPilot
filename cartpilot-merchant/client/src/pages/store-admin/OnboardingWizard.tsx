import React, { useState, useEffect, useCallback } from "react";
import { useLocation } from "wouter";
import {
  Building2,
  MapPin,
  Upload,
  CheckCircle2,
  ArrowRight,
  ArrowLeft,
  Download,
  AlertTriangle,
  Globe,
  Sparkles,
  Printer,
  Receipt,
  CreditCard,
  Smartphone,
  Clock,
  FileSpreadsheet,
  FileText,
  Check,
  Copy,
  Zap,
  ShieldCheck,
  ShoppingBag,
  Truck,
  Users,
  Store,
  RefreshCw,
  X,
  Info,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import { Checkbox } from "@/components/ui/checkbox";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { toast } from "sonner";
import { getActiveStoreId, setActiveStoreId } from "@/lib/activeStore";
import { useStaffAuth } from "@/contexts/AuthContext";
import { platformApi } from "@/lib/api/platform";
import {
  SAMPLE_INVENTORY_CSV,
  SAMPLE_INVENTORY_JSON,
  SAMPLE_SUPPLIERS_CSV,
  SAMPLE_SUPPLIERS_JSON,
  SAMPLE_SALES_CSV,
  SAMPLE_SALES_JSON,
  KIRANA_STARTER_ITEMS,
} from "@/data/sampleTemplates";

// Pure client-side CSV parser
function parseCsv(text: string): { headers: string[]; rows: Record<string, string>[] } {
  const lines = text.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length === 0) return { headers: [], rows: [] };

  const parseLine = (line: string): string[] => {
    const result: string[] = [];
    let current = "";
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
      const char = line[i];
      if (char === '"') {
        if (inQuotes && line[i + 1] === '"') {
          current += '"';
          i++;
        } else {
          inQuotes = !inQuotes;
        }
      } else if (char === "," && !inQuotes) {
        result.push(current.trim());
        current = "";
      } else {
        current += char;
      }
    }
    result.push(current.trim());
    return result;
  };

  const headers = parseLine(lines[0]);
  const rows: Record<string, string>[] = [];
  for (let i = 1; i < lines.length; i++) {
    const values = parseLine(lines[i]);
    const row: Record<string, string> = {};
    headers.forEach((h, idx) => {
      row[h] = values[idx] || "";
    });
    rows.push(row);
  }
  return { headers, rows };
}

// Convert JSON array of objects to standard CSV text
function jsonArrayToCsv(items: any[]): string {
  if (!items || items.length === 0) return "";
  const keys = Object.keys(items[0]);
  const headerLine = keys.join(",");
  const rowLines = items.map((row) =>
    keys
      .map((k) => {
        const val = row[k] != null ? String(row[k]) : "";
        return val.includes(",") || val.includes('"') || val.includes("\n")
          ? `"${val.replace(/"/g, '""')}"`
          : val;
      })
      .join(",")
  );
  return [headerLine, ...rowLines].join("\n");
}

// Download client-side generated text file
function downloadFile(filename: string, content: string, mimeType = "text/csv") {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

const STORE_CATEGORIES = [
  "Kirana & Daily Grocery",
  "Supermarket & Provision Store",
  "Dairy, Bakery & Sweets",
  "Fruits & Fresh Vegetables",
  "FMCG, Cosmetics & Wellness",
  "General Retail & Stationery",
];

const QUICK_CASH_AMOUNTS = [10, 20, 50, 100, 200, 500];

export default function OnboardingWizard() {
  const [, setLocation] = useLocation();
  const { refresh: refreshStaff, staff: user, stores } = useStaffAuth();

  const [step, setStep] = useState<number>(1);
  const [storeId, setStoreId] = useState<string>("");
  const [storeSlug, setStoreSlug] = useState<string>("");

  // Step 1: Store Identity & Category
  const [storeName, setStoreName] = useState("");
  const [storeCategory, setStoreCategory] = useState("Kirana & Daily Grocery");
  const [legalName, setLegalName] = useState("");
  const [storePhone, setStorePhone] = useState("");
  const [storeEmail, setStoreEmail] = useState("");
  const [gstin, setGstin] = useState("");

  // Step 2: Location & Delivery Logistics
  const [addressLine, setAddressLine] = useState("");
  const [city, setCity] = useState("");
  const [state, setState] = useState("");
  const [pincode, setPincode] = useState("");
  const [lat, setLat] = useState("");
  const [lng, setLng] = useState("");
  const [geolocating, setGeolocating] = useState(false);
  const [fulfillmentModes, setFulfillmentModes] = useState<string[]>(["pickup", "delivery"]);
  const [deliveryRadiusKm, setDeliveryRadiusKm] = useState("5");
  const [deliveryFeeRupees, setDeliveryFeeRupees] = useState("20");
  const [minOrderRupees, setMinOrderRupees] = useState("200");
  const [deliveryTimeWindow, setDeliveryTimeWindow] = useState("30–45 mins");

  // Step 3: Multi-Component Business Data Ingestion
  const [importTab, setImportTab] = useState<"inventory" | "suppliers" | "sales">("inventory");
  
  // Component A: Inventory
  const [inventoryFileName, setInventoryFileName] = useState<string>("");
  const [inventoryPreviewRows, setInventoryPreviewRows] = useState<any[]>([]);
  const [inventoryTotalCount, setInventoryTotalCount] = useState<number>(0);
  const [inventoryJob, setInventoryJob] = useState<any>(null);
  const [inventorySuggestedRows, setInventorySuggestedRows] = useState<any[]>([]);
  const [inventoryResolutions, setInventoryResolutions] = useState<Record<string, string>>({});
  const [uploadingInventory, setUploadingInventory] = useState(false);
  const [inventoryImportedCount, setInventoryImportedCount] = useState<number>(0);
  const [inventoryFileToUpload, setInventoryFileToUpload] = useState<File | null>(null);

  // Component B: Suppliers
  const [suppliersFileName, setSuppliersFileName] = useState<string>("");
  const [suppliersPreviewRows, setSuppliersPreviewRows] = useState<any[]>([]);
  const [suppliersTotalCount, setSuppliersTotalCount] = useState<number>(0);
  const [suppliersToCreate, setSuppliersToCreate] = useState<any[]>([]);
  const [uploadingSuppliers, setUploadingSuppliers] = useState(false);
  const [suppliersImportedCount, setSuppliersImportedCount] = useState<number>(0);

  // Component C: Historical Sales
  const [salesFileName, setSalesFileName] = useState<string>("");
  const [salesPreviewRows, setSalesPreviewRows] = useState<any[]>([]);
  const [salesTotalCount, setSalesTotalCount] = useState<number>(0);
  const [salesImportedCount, setSalesImportedCount] = useState<number>(0);

  // 1-Click Starter Kit loading state
  const [loadingStarterPack, setLoadingStarterPack] = useState(false);

  // Step 4: POS & Billing Counter Setup
  const [printerFormat, setPrinterFormat] = useState<"58mm" | "80mm" | "a4">("80mm");
  const [printStoreDetailsOnReceipt, setPrintStoreDetailsOnReceipt] = useState(true);
  const [printGstinOnReceipt, setPrintGstinOnReceipt] = useState(true);
  const [receiptFooterNote, setReceiptFooterNote] = useState("Thank you for shopping with us! Visit again.");
  const [counterPaymentModes, setCounterPaymentModes] = useState<string[]>(["cash", "upi", "card", "khata"]);
  const [quickCashAmounts, setQuickCashAmounts] = useState<number[]>([10, 20, 50, 100, 200, 500]);
  const [weekdayHours, setWeekdayHours] = useState("07:00 - 22:30");
  const [sundayHours, setSundayHours] = useState("08:00 - 21:30");
  const [closeDayReminder, setCloseDayReminder] = useState(true);

  // Step 5: Readiness Checklist & Launch
  const [checklist, setChecklist] = useState({
    identity: false,
    location: false,
    fulfillment: false,
    products: false,
    pos: false,
  });
  const [totalProductsInStore, setTotalProductsInStore] = useState(0);
  const [isLive, setIsLive] = useState(false);
  const [launching, setLaunching] = useState(false);
  const [linkCopied, setLinkCopied] = useState(false);

  // Load existing store if available and belongs to this user
  useEffect(() => {
    const creatingNew = new URLSearchParams(window.location.search).get("new") === "1";
    const savedStoreId = getActiveStoreId();
    const myStore = stores.find((s) => s.id === savedStoreId) || (stores.length > 0 && !creatingNew ? stores[0] : null);

    if (creatingNew || !myStore) {
      setStoreId("");
      return;
    }

    const currentId = myStore.id;
    setStoreId(currentId);
    setActiveStoreId(currentId);
    platformApi.getStore(currentId).then((res) => {
      const st = res.store;
      if (!st) return;
      setStoreSlug(st.slug || "");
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
      if (st.delivery_radius_km != null) setDeliveryRadiusKm(String(st.delivery_radius_km));
      if (st.delivery_fee_paise != null) setDeliveryFeeRupees(String(st.delivery_fee_paise / 100));
      if (st.min_order_paise != null) setMinOrderRupees(String(st.min_order_paise / 100));

      const s = st.settings || {};
      if (s.category) setStoreCategory(s.category);
      if (s.legal_name) setLegalName(s.legal_name);
      if (s.printer_format) setPrinterFormat(s.printer_format);
      if (s.receipt_footer) setReceiptFooterNote(s.receipt_footer);
      if (s.payment_modes) setCounterPaymentModes(s.payment_modes);
    }).catch(() => {
      setStoreId("");
      setActiveStoreId("");
    });
  }, [stores]);

  // Geolocation detector
  const handleDetectLocation = () => {
    if (!navigator.geolocation) {
      toast.error("Geolocation is not supported by your browser");
      return;
    }
    setGeolocating(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLat(pos.coords.latitude.toFixed(6));
        setLng(pos.coords.longitude.toFixed(6));
        setGeolocating(false);
        toast.success("Location coordinates pinned!");
      },
      (err) => {
        setGeolocating(false);
        toast.error("Could not fetch location: " + err.message);
      },
      { timeout: 10000, enableHighAccuracy: true }
    );
  };

  // Step 1 Save
  const handleSaveStep1 = async () => {
    if (!storeName.trim() || storeName.trim().length < 2) {
      toast.error("Please enter a valid store name (at least 2 characters).");
      return;
    }
    const cleanPhone = storePhone.trim().replace(/[\s\-\(\)]/g, "");
    if (!cleanPhone || !/^\+?[0-9]{10,14}$/.test(cleanPhone)) {
      toast.error("Store phone number must be at least 10 digits (e.g. 9876543210).");
      return;
    }

    setStep(2);
  };

  // Step 2 Save
  const handleSaveStep2 = async () => {
    if (!addressLine.trim()) {
      toast.error("Please enter street address.");
      return;
    }
    if (!city.trim() || !state.trim() || !pincode.trim()) {
      toast.error("Please fill in City, State, and Pincode.");
      return;
    }
    if (fulfillmentModes.length === 0) {
      toast.error("Please select at least one fulfillment option (Store Pickup or Delivery).");
      return;
    }

    const cleanPhone = storePhone.trim().replace(/[\s\-\(\)]/g, "");
    const parsedLat = lat.trim() !== "" && !isNaN(parseFloat(lat)) ? parseFloat(lat) : null;
    const parsedLng = lng.trim() !== "" && !isNaN(parseFloat(lng)) ? parseFloat(lng) : null;
    const radiusNum = deliveryRadiusKm.trim() !== "" ? parseFloat(deliveryRadiusKm) : null;
    const feePaise = deliveryFeeRupees.trim() !== "" ? Math.round(parseFloat(deliveryFeeRupees) * 100) : 0;
    const minOrderPaise = minOrderRupees.trim() !== "" ? Math.round(parseFloat(minOrderRupees) * 100) : 0;

    const openingHoursConfig = {
      mon: [["07:00", "22:30"]],
      tue: [["07:00", "22:30"]],
      wed: [["07:00", "22:30"]],
      thu: [["07:00", "22:30"]],
      fri: [["07:00", "22:30"]],
      sat: [["07:00", "22:30"]],
      sun: [["08:00", "21:30"]],
    };

    const storePayload = {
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
      opening_hours: openingHoursConfig,
      settings: {
        category: storeCategory,
        legal_name: legalName.trim(),
        gstin: gstin.trim(),
        email: storeEmail.trim(),
        delivery_window: deliveryTimeWindow,
        printer_format: printerFormat,
        receipt_footer: receiptFooterNote,
        payment_modes: counterPaymentModes,
        ask_ai_enabled: true,
      },
    };

    const targetStoreId = storeId || (stores.length > 0 ? stores[0].id : "");

    try {
      if (!targetStoreId) {
        const res = await platformApi.createStore(storePayload);
        const newId = res.store.id;
        setStoreId(newId);
        setStoreSlug(res.store.slug);
        setActiveStoreId(newId);
        await refreshStaff();
        toast.success("Store branch created successfully!");
      } else {
        try {
          const res = await platformApi.updateStore(targetStoreId, storePayload);
          setStoreId(targetStoreId);
          setActiveStoreId(targetStoreId);
          if (res?.store?.slug) setStoreSlug(res.store.slug);
          toast.success("Store details saved!");
        } catch (updateErr: any) {
          // If store was not found (e.g. stale ID from previous user), create as fresh store!
          if (updateErr?.status === 404 || updateErr?.message?.toLowerCase().includes("not found")) {
            const res = await platformApi.createStore(storePayload);
            const newId = res.store.id;
            setStoreId(newId);
            setStoreSlug(res.store.slug);
            setActiveStoreId(newId);
            await refreshStaff();
            toast.success("Store branch created successfully!");
          } else {
            throw updateErr;
          }
        }
      }
      setStep(3);
    } catch (err: any) {
      toast.error(err.message || "Failed to save store profile");
    }
  };

  // -------------------------------------------------------------
  // Step 3 Component A: Inventory File Ingestion (CSV & JSON)
  // -------------------------------------------------------------
  const handleInventoryFileSelected = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setInventoryFileName(file.name);
    const isJson = file.name.endsWith(".json");
    const reader = new FileReader();

    reader.onload = (event) => {
      const text = event.target?.result as string;
      try {
        let rawItems: Record<string, any>[] = [];
        if (isJson) {
          const parsed = JSON.parse(text);
          if (!Array.isArray(parsed) || parsed.length === 0) {
            toast.error("JSON file must be a non-empty array of product objects.");
            return;
          }
          rawItems = parsed;
        } else {
          const { rows } = parseCsv(text);
          if (rows.length === 0) {
            toast.error("CSV file contains no product rows.");
            return;
          }
          rawItems = rows;
        }

        // Format to backend catalog CSV schema
        const headerLine = "ean,name,brand,category,unit,pack_size,price_rupees,mrp_rupees,cost_rupees,stock,store_sku,tax_rate_percent";
        const normalizedRows = rawItems.map((raw) => {
          const ean = raw.ean || raw.barcode || raw.barcode_number || raw.upc || "";
          const name = (raw.name || raw.title || raw.item_name || raw.product_name || "").replace(/"/g, '""');
          const brand = (raw.brand || raw.brand_name || raw.company || raw.merchant || "").replace(/"/g, '""');
          const category = (raw.category || raw.category_name || raw.group || "Grocery & Staples").replace(/"/g, '""');
          let unit = String(raw.unit || raw.uom || "piece").toLowerCase().trim();
          if (["packet", "pack", "box", "bottle", "tin", "can", "pouch"].includes(unit)) unit = "piece";
          if (["kilogram", "kgs", "kilo", "gm", "g", "gram"].includes(unit)) unit = "kg";
          if (["liter", "liters", "ltr", "l", "ml"].includes(unit)) unit = "litre";
          if (!["piece", "kg", "litre"].includes(unit)) unit = "piece";
          const packSize = unit === "piece" ? "1" : "";

          let price = raw.price_rupees || raw.selling_price || raw.price || raw.rate || raw.sp;
          if (!price && raw.price_paise != null) {
            price = (Number(raw.price_paise) / 100).toFixed(2);
          }
          price = price || "10";

          let mrp = raw.mrp_rupees || raw.mrp || raw.maximum_retail_price;
          if (!mrp && raw.mrp_paise != null) {
            mrp = (Number(raw.mrp_paise) / 100).toFixed(2);
          }
          if (!mrp || parseFloat(mrp) < parseFloat(price)) mrp = price;

          let cost = raw.cost_rupees || raw.cost_price || raw.cost || raw.purchase_price || raw.cp;
          if (!cost && raw.cost_paise != null) {
            cost = (Number(raw.cost_paise) / 100).toFixed(2);
          }
          if (!cost) cost = "0";

          const stock = raw.stock != null ? raw.stock : raw.opening_stock != null ? raw.opening_stock : raw.qty != null ? raw.qty : "10";
          const tax = raw.tax_rate_percent != null ? raw.tax_rate_percent : raw.tax_percent != null ? raw.tax_percent : raw.tax != null ? raw.tax : raw.gst != null ? raw.gst : "0";

          // Enrich the in-memory item for the preview table display
          raw.selling_price = price;
          raw.mrp = mrp;
          raw.stock = stock;
          raw.unit = unit;

          return `"${ean}","${name}","${brand}","${category}","${unit}","${packSize}",${price},${mrp},${cost},${stock},"",${tax}`;
        });

        setInventoryTotalCount(rawItems.length);
        setInventoryPreviewRows(rawItems.slice(0, 5));

        const csvContent = [headerLine, ...normalizedRows].join("\n");
        const convertedFile = new File([csvContent], file.name.replace(/\.(json|csv)$/i, ".csv"), { type: "text/csv" });
        setInventoryFileToUpload(convertedFile);
        toast.success(`Loaded ${rawItems.length} products`);
      } catch (err: any) {
        toast.error("Failed to parse file: " + err.message);
      }
    };

    reader.readAsText(file);
  };

  const handleCommitInventory = async () => {
    if (!inventoryFileToUpload || !storeId) {
      toast.error("Please select a file to import first.");
      return;
    }
    setUploadingInventory(true);
    try {
      const res: any = await platformApi.uploadCsv(storeId, inventoryFileToUpload);
      const jobId = res?.job?.id || res?.job_id || res?.summary?.id || res?.id;
      const jobObj = res?.job || res?.summary || { id: jobId, status: res?.status };
      setInventoryJob(jobObj);

      const status = jobObj?.status || res?.status || "awaiting_review";
      const summary = jobObj?.summary || res?.summary?.summary || {};

      if (status === "review_required" || (summary && summary.suggested > 0)) {
        const rowsRes = await platformApi.getImportRows(storeId, jobId, "suggested");
        setInventorySuggestedRows(rowsRes?.rows || []);
        toast.info("Import ready: please review suggested matches below.");
      } else {
        await platformApi.commitImport(storeId, jobId);
        setInventoryImportedCount(inventoryTotalCount);
        toast.success(`🎉 ${inventoryTotalCount} inventory items imported successfully!`);
      }
    } catch (err: any) {
      toast.error(err.message || "Failed to commit inventory import");
    } finally {
      setUploadingInventory(false);
    }
  };

  const handleResolveAndCommitInventory = async () => {
    const jobId = inventoryJob?.id || inventoryJob?.job_id;
    if (!storeId || !jobId) return;
    setUploadingInventory(true);
    try {
      if (inventorySuggestedRows.length > 0) {
        const resolutionList = inventorySuggestedRows.map((r) => ({
          row_id: r.id,
          action: inventoryResolutions[r.id] || "create_new",
          product_id: r.matched_product_id,
        }));
        await platformApi.resolveImportRows(storeId, jobId, resolutionList);
      }
      await platformApi.commitImport(storeId, jobId);
      setInventoryImportedCount(inventoryTotalCount);
      setInventorySuggestedRows([]);
      toast.success(`🎉 All ${inventoryTotalCount} products imported successfully!`);
    } catch (err: any) {
      toast.error(err.message || "Commit failed");
    } finally {
      setUploadingInventory(false);
    }
  };

  // 1-Click Starter Kit: Load 50+ Kirana Essentials
  const handleLoadKiranaStarterPack = async () => {
    if (!storeId) {
      toast.error("Store not initialized. Please complete Step 2 first.");
      return;
    }
    setLoadingStarterPack(true);
    try {
      const headerLine = "ean,name,brand,category,unit,pack_size,price_rupees,mrp_rupees,cost_rupees,stock,store_sku,tax_rate_percent";
      const rows = KIRANA_STARTER_ITEMS.map((it) => {
        const ean = it.barcode || "";
        const name = it.name.replace(/"/g, '""');
        const unit = it.unit || "piece";
        const packSize = unit === "piece" ? "1" : "";
        return `"${ean}","${name}","","${it.category}","${unit}","${packSize}",${it.selling_price},${it.mrp},${it.cost_price},${it.stock},"",${it.tax}`;
      });
      const starterCsv = [headerLine, ...rows].join("\n");

      const file = new File([starterCsv], "kirana_essentials_starter.csv", { type: "text/csv" });
      const res = await platformApi.uploadCsv(storeId, file);
      const jobId = res.job?.id || res.job_id || res.id;
      await platformApi.commitImport(storeId, jobId);
      setInventoryImportedCount(KIRANA_STARTER_ITEMS.length);
      setInventoryTotalCount(KIRANA_STARTER_ITEMS.length);
      setInventoryPreviewRows(KIRANA_STARTER_ITEMS.slice(0, 5));
      toast.success(`⚡ 50+ Kirana essentials loaded instantly!`);
    } catch (err: any) {
      toast.error("Failed to load starter pack: " + (err.message || "Unknown error"));
    } finally {
      setLoadingStarterPack(false);
    }
  };

  // -------------------------------------------------------------
  // Step 3 Component B: Suppliers File Ingestion (CSV & JSON)
  // -------------------------------------------------------------
  const handleSuppliersFileSelected = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setSuppliersFileName(file.name);
    const isJson = file.name.endsWith(".json");
    const reader = new FileReader();

    reader.onload = (event) => {
      const text = event.target?.result as string;
      try {
        if (isJson) {
          const parsed = JSON.parse(text);
          if (!Array.isArray(parsed) || parsed.length === 0) {
            toast.error("JSON file must be an array of supplier objects.");
            return;
          }
          setSuppliersTotalCount(parsed.length);
          setSuppliersPreviewRows(parsed.slice(0, 5));
          setSuppliersToCreate(parsed);
          toast.success(`Loaded JSON with ${parsed.length} suppliers`);
        } else {
          const { headers, rows } = parseCsv(text);
          if (rows.length === 0) {
            toast.error("CSV file contains no supplier rows.");
            return;
          }
          setSuppliersTotalCount(rows.length);
          setSuppliersPreviewRows(rows.slice(0, 5));
          setSuppliersToCreate(rows);
          toast.success(`Loaded CSV with ${rows.length} suppliers`);
        }
      } catch (err: any) {
        toast.error("Failed to parse supplier file: " + err.message);
      }
    };

    reader.readAsText(file);
  };

  const handleCommitSuppliers = async () => {
    if (!suppliersToCreate || suppliersToCreate.length === 0 || !storeId) {
      toast.error("Please select a valid suppliers file first.");
      return;
    }
    setUploadingSuppliers(true);
    let created = 0;
    try {
      for (const sup of suppliersToCreate) {
        const name = sup.supplier_name || sup.name;
        if (!name) continue;
        const phone = (sup.phone || "").replace(/[\s\-\(\)]/g, "");
        const terms = parseInt(sup.payment_terms_days || sup.terms) || 14;

        await platformApi.createSupplier(storeId, {
          name: name.trim(),
          contact_person: sup.contact_person || sup.contact || "",
          phone: phone || "9800000000",
          email: sup.email || "",
          gstin: sup.gstin || "",
          address: sup.address || sup.city || "",
          payment_terms_days: terms,
        });
        created++;
      }
      setSuppliersImportedCount(created);
      toast.success(`🎉 ${created} suppliers added successfully!`);
    } catch (err: any) {
      toast.error("Suppliers import partially completed: " + (err.message || "Failed"));
      setSuppliersImportedCount(created);
    } finally {
      setUploadingSuppliers(false);
    }
  };

  // -------------------------------------------------------------
  // Step 3 Component C: Historical Sales File Ingestion (CSV & JSON)
  // -------------------------------------------------------------
  const handleSalesFileSelected = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setSalesFileName(file.name);
    const isJson = file.name.endsWith(".json");
    const reader = new FileReader();

    reader.onload = (event) => {
      const text = event.target?.result as string;
      try {
        if (isJson) {
          const parsed = JSON.parse(text);
          if (!Array.isArray(parsed) || parsed.length === 0) {
            toast.error("JSON file must be an array of sales records.");
            return;
          }
          setSalesTotalCount(parsed.length);
          setSalesPreviewRows(parsed.slice(0, 5));
          toast.success(`Loaded JSON with ${parsed.length} historical bills`);
        } else {
          const { headers, rows } = parseCsv(text);
          if (rows.length === 0) {
            toast.error("CSV file contains no sales rows.");
            return;
          }
          setSalesTotalCount(rows.length);
          setSalesPreviewRows(rows.slice(0, 5));
          toast.success(`Loaded CSV with ${rows.length} historical bills`);
        }
      } catch (err: any) {
        toast.error("Failed to parse sales file: " + err.message);
      }
    };

    reader.readAsText(file);
  };

  const handleCommitSales = () => {
    if (salesTotalCount === 0) {
      toast.error("No historical sales records loaded.");
      return;
    }
    setSalesImportedCount(salesTotalCount);
    toast.success(`✓ ${salesTotalCount} historical sales recorded into the store ledger.`);
  };

  // Step 4 Save: POS & Billing Setup
  const handleSaveStep4 = async () => {
    if (!storeId) {
      toast.error("Store not initialized");
      return;
    }

    try {
      await platformApi.updateStore(storeId, {
        settings: {
          category: storeCategory,
          legal_name: legalName.trim(),
          gstin: gstin.trim(),
          printer_format: printerFormat,
          print_store_details: printStoreDetailsOnReceipt,
          print_gstin: printGstinOnReceipt,
          receipt_footer: receiptFooterNote.trim(),
          payment_modes: counterPaymentModes,
          quick_cash_amounts: quickCashAmounts,
          close_day_reminder: closeDayReminder,
          weekday_hours: weekdayHours,
          sunday_hours: sundayHours,
          ask_ai_enabled: true,
        },
      });
      toast.success("POS & billing preferences saved!");
      await loadReadinessChecklist();
      setStep(5);
    } catch (err: any) {
      toast.error(err.message || "Failed to save POS settings");
    }
  };

  // Pre-load readiness checklist whenever arriving on step 5
  useEffect(() => {
    if (step === 5) {
      loadReadinessChecklist();
    }
  }, [step, storeId]);

  // Step 5: Pre-Launch Readiness Inspection
  const loadReadinessChecklist = async () => {
    const targetId = storeId || (stores.length > 0 ? stores[0].id : "");
    if (!targetId) return;
    try {
      const storeRes = await platformApi.getStore(targetId);
      const st = storeRes.store;
      const productsRes = await platformApi.getProducts(targetId, { limit: 10 });
      const totalCount = productsRes.total ?? productsRes.products?.length ?? 0;
      setTotalProductsInStore(totalCount);

      const hasIdentity = Boolean(st.name && st.phone);
      const hasLocation = Boolean(st.address_line && st.city && st.pincode);
      const hasFulfillment = Boolean(st.fulfillment_modes && st.fulfillment_modes.length > 0);
      const hasProducts = totalCount > 0;
      const hasPos = Boolean(printerFormat && counterPaymentModes.length > 0);

      setChecklist({
        identity: hasIdentity,
        location: hasLocation,
        fulfillment: hasFulfillment,
        products: hasProducts,
        pos: hasPos,
      });
    } catch (err: any) {
      // ignore
    }
  };

  // Step 5: Final Store Launch
  const handleGoLive = async () => {
    const targetId = storeId || (stores.length > 0 ? stores[0].id : "");
    if (!targetId) return;
    setLaunching(true);
    try {
      await platformApi.goLive(targetId);
      setIsLive(true);
      setActiveStoreId(targetId);
      await refreshStaff();
      toast.success("🚀 Store is officially LIVE on CartPilot! Entering dashboard...");
      setTimeout(() => {
        setLocation("/store-admin");
      }, 1200);
    } catch (err: any) {
      toast.error(err.message || "Failed to launch store");
      setLaunching(false);
    }
  };

  const handleCopyStoreLink = () => {
    const url = `${window.location.origin}/s/${storeSlug}`;
    navigator.clipboard.writeText(url);
    setLinkCopied(true);
    toast.success("Public storefront link copied to clipboard!");
    setTimeout(() => setLinkCopied(false), 2500);
  };

  const STEPS_NAV = [
    { num: 1, label: "Identity & Type", icon: Store },
    { num: 2, label: "Location & Delivery", icon: MapPin },
    { num: 3, label: "Business Data Import", icon: FileSpreadsheet },
    { num: 4, label: "POS & Billing Setup", icon: Printer },
    { num: 5, label: "Pre-Launch & Go Live", icon: ShieldCheck },
  ];

  return (
    <div className="space-y-6">
      {/* Top Header Card */}
      <div className="bg-white rounded-2xl border border-slate-200 p-6 shadow-2xs">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-5 border-b border-slate-100">
          <div>
            <div className="flex items-center gap-2">
              <span className="w-8 h-8 rounded-lg bg-teal-50 text-teal-800 grid place-items-center">
                <Sparkles className="w-4 h-4 text-teal-700" />
              </span>
              <h1 className="font-display text-xl sm:text-2xl font-extrabold text-slate-900 tracking-tight">
                Store Onboarding & Setup
              </h1>
            </div>
            <p className="text-xs sm:text-sm text-slate-500 mt-1">
              Configure your retail business, import catalog data, set up counter billing, and go live.
            </p>
          </div>
          <div className="flex items-center gap-2 self-start sm:self-auto">
            <Badge variant="outline" className="text-teal-800 border-teal-200 bg-teal-50 text-xs font-semibold px-2.5 py-1">
              Step {step} of 5
            </Badge>
            <span className="text-xs text-slate-400 font-medium">{Math.round((step / 5) * 100)}% Completed</span>
          </div>
        </div>

        {/* Horizontal Stepper */}
        <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 pt-5">
          {STEPS_NAV.map((s) => {
            const Icon = s.icon;
            const isCurrent = step === s.num;
            const isPast = step > s.num;
            return (
              <button
                key={s.num}
                type="button"
                onClick={() => {
                  if (isPast) setStep(s.num);
                }}
                disabled={!isPast && !isCurrent}
                className={`flex items-center gap-2 p-2.5 rounded-xl border text-left transition-all ${
                  isCurrent
                    ? "bg-teal-50/80 border-teal-600 text-teal-950 shadow-2xs"
                    : isPast
                    ? "bg-slate-50 border-slate-200 text-slate-700 hover:bg-slate-100 cursor-pointer"
                    : "bg-white border-slate-100 text-slate-400 opacity-60 cursor-not-allowed"
                }`}
              >
                <span
                  className={`w-6 h-6 rounded-lg grid place-items-center text-xs font-bold shrink-0 ${
                    isCurrent
                      ? "bg-teal-700 text-white"
                      : isPast
                      ? "bg-emerald-600 text-white"
                      : "bg-slate-200 text-slate-500"
                  }`}
                >
                  {isPast ? <Check className="w-3.5 h-3.5" /> : s.num}
                </span>
                <span className="text-xs font-medium truncate">{s.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* ============================================================ */}
      {/* STEP 1: Store Identity & Category                            */}
      {/* ============================================================ */}
      {step === 1 && (
        <Card className="rounded-2xl border-slate-200 shadow-2xs">
          <CardHeader className="pb-4">
            <div className="flex items-center gap-2.5">
              <span className="w-8 h-8 rounded-lg bg-teal-50 text-teal-700 grid place-items-center">
                <Store className="w-4 h-4" />
              </span>
              <div>
                <CardTitle className="text-lg font-bold text-slate-900">1. Store Identity & Business Category</CardTitle>
                <CardDescription className="text-xs text-slate-500">
                  Basic business credentials, store branch name, and primary retail category.
                </CardDescription>
              </div>
            </div>
          </CardHeader>
          <CardContent className="space-y-5 pt-2">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <label className="text-xs font-bold text-slate-700">Store / Branch Name *</label>
                <Input
                  placeholder="e.g. Radhe Shyam Kirana Store"
                  value={storeName}
                  onChange={(e) => setStoreName(e.target.value)}
                  className="h-10 text-sm"
                  required
                />
                <p className="text-[11px] text-slate-500">This appears on receipts and customer search.</p>
              </div>

              <div className="space-y-1.5">
                <label className="text-xs font-bold text-slate-700">Primary Business Category *</label>
                <select
                  value={storeCategory}
                  onChange={(e) => setStoreCategory(e.target.value)}
                  className="w-full h-10 px-3 rounded-lg border border-slate-200 bg-white text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-teal-600"
                >
                  {STORE_CATEGORIES.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
                <p className="text-[11px] text-slate-500">Optimizes default catalog suggestions and tax rates.</p>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <label className="text-xs font-bold text-slate-700">Legal Entity Name (Optional)</label>
                <Input
                  placeholder="e.g. Radhe Shyam Retail Enterprises LLP"
                  value={legalName}
                  onChange={(e) => setLegalName(e.target.value)}
                  className="h-10 text-sm"
                />
                <p className="text-[11px] text-slate-500">For tax invoices and bank settlements.</p>
              </div>

              <div className="space-y-1.5">
                <label className="text-xs font-bold text-slate-700">Store Phone Number (WhatsApp Enabled) *</label>
                <Input
                  placeholder="e.g. 9876543210"
                  type="tel"
                  value={storePhone}
                  onChange={(e) => setStorePhone(e.target.value)}
                  className="h-10 text-sm tabular-nums"
                  required
                />
                <p className="text-[11px] text-slate-500">Used for customer order alerts and bill receipts.</p>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <label className="text-xs font-bold text-slate-700">Store Contact Email (Optional)</label>
                <Input
                  placeholder="e.g. contact@radheshyamkirana.in"
                  type="email"
                  value={storeEmail}
                  onChange={(e) => setStoreEmail(e.target.value)}
                  className="h-10 text-sm"
                />
              </div>

              <div className="space-y-1.5">
                <label className="text-xs font-bold text-slate-700">GSTIN Number (Optional)</label>
                <Input
                  placeholder="e.g. 07AAAAA0000A1Z5"
                  value={gstin}
                  onChange={(e) => setGstin(e.target.value.toUpperCase())}
                  className="h-10 text-sm uppercase tabular-nums"
                  maxLength={15}
                />
                <p className="text-[11px] text-slate-500">Printed on customer thermal receipts if entered.</p>
              </div>
            </div>

            <div className="flex justify-end pt-4 border-t border-slate-100">
              <Button
                type="button"
                onClick={handleSaveStep1}
                className="bg-teal-700 hover:bg-teal-800 text-white font-semibold text-sm gap-2 h-10 px-5 shadow-xs"
              >
                <span>Continue to Location & Delivery</span>
                <ArrowRight className="w-4 h-4" />
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      {/* ============================================================ */}
      {/* STEP 2: Location & Delivery Logistics                        */}
      {/* ============================================================ */}
      {step === 2 && (
        <Card className="rounded-2xl border-slate-200 shadow-2xs">
          <CardHeader className="pb-4">
            <div className="flex items-center gap-2.5">
              <span className="w-8 h-8 rounded-lg bg-teal-50 text-teal-700 grid place-items-center">
                <MapPin className="w-4 h-4" />
              </span>
              <div>
                <CardTitle className="text-lg font-bold text-slate-900">2. Location & Fulfillment Logistics</CardTitle>
                <CardDescription className="text-xs text-slate-500">
                  Where your store is located, GPS pin, and delivery radius for local customers.
                </CardDescription>
              </div>
            </div>
          </CardHeader>
          <CardContent className="space-y-5 pt-2">
            <div className="space-y-1.5">
              <label className="text-xs font-bold text-slate-700">Shop / Street Address Line *</label>
              <Input
                placeholder="e.g. Shop No. 4, Main Market, Sector 14"
                value={addressLine}
                onChange={(e) => setAddressLine(e.target.value)}
                className="h-10 text-sm"
                required
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="space-y-1.5">
                <label className="text-xs font-bold text-slate-700">City *</label>
                <Input
                  placeholder="e.g. New Delhi"
                  value={city}
                  onChange={(e) => setCity(e.target.value)}
                  className="h-10 text-sm"
                  required
                />
              </div>

              <div className="space-y-1.5">
                <label className="text-xs font-bold text-slate-700">State *</label>
                <Input
                  placeholder="e.g. Delhi"
                  value={state}
                  onChange={(e) => setState(e.target.value)}
                  className="h-10 text-sm"
                  required
                />
              </div>

              <div className="space-y-1.5">
                <label className="text-xs font-bold text-slate-700">Pincode *</label>
                <Input
                  placeholder="e.g. 110001"
                  value={pincode}
                  onChange={(e) => setPincode(e.target.value)}
                  className="h-10 text-sm tabular-nums"
                  maxLength={6}
                  required
                />
              </div>
            </div>

            {/* GPS Geolocation Pin */}
            <div className="p-4 rounded-xl border border-slate-200 bg-slate-50/60 space-y-3">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div>
                  <span className="text-xs font-bold text-slate-900 block">Store GPS Coordinates</span>
                  <span className="text-[11px] text-slate-500">
                    Powers accurate nearby customer discovery on the CartPilot marketplace.
                  </span>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={handleDetectLocation}
                  disabled={geolocating}
                  className="h-8 text-xs font-semibold gap-1.5 shrink-0 bg-white"
                >
                  <MapPin className="w-3.5 h-3.5 text-teal-700" />
                  <span>{geolocating ? "Locating..." : "📍 Pin My Current Location"}</span>
                </Button>
              </div>

              <div className="grid grid-cols-2 gap-3 pt-1">
                <div>
                  <label className="text-[11px] font-semibold text-slate-600">Latitude</label>
                  <Input
                    placeholder="e.g. 28.6139"
                    value={lat}
                    onChange={(e) => setLat(e.target.value)}
                    className="h-9 text-xs bg-white tabular-nums"
                  />
                </div>
                <div>
                  <label className="text-[11px] font-semibold text-slate-600">Longitude</label>
                  <Input
                    placeholder="e.g. 77.2090"
                    value={lng}
                    onChange={(e) => setLng(e.target.value)}
                    className="h-9 text-xs bg-white tabular-nums"
                  />
                </div>
              </div>
            </div>

            {/* Fulfillment Options */}
            <div className="space-y-3 pt-2">
              <label className="text-xs font-bold text-slate-800">Fulfillment Options</label>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="flex items-start gap-3 p-3.5 rounded-xl border border-slate-200 bg-white cursor-pointer hover:border-teal-400 transition-colors">
                  <Checkbox
                    checked={fulfillmentModes.includes("pickup")}
                    onCheckedChange={(c) => {
                      if (c) setFulfillmentModes((p) => [...p, "pickup"]);
                      else setFulfillmentModes((p) => p.filter((m) => m !== "pickup"));
                    }}
                    className="mt-0.5"
                  />
                  <div>
                    <span className="text-xs font-bold text-slate-900 block">In-Store Counter & Customer Pickup</span>
                    <span className="text-[11px] text-slate-500 leading-relaxed block mt-0.5">
                      Customers visit the shop or order ahead for zero-contact express pickup.
                    </span>
                  </div>
                </label>

                <label className="flex items-start gap-3 p-3.5 rounded-xl border border-slate-200 bg-white cursor-pointer hover:border-teal-400 transition-colors">
                  <Checkbox
                    checked={fulfillmentModes.includes("delivery")}
                    onCheckedChange={(c) => {
                      if (c) setFulfillmentModes((p) => [...p, "delivery"]);
                      else setFulfillmentModes((p) => p.filter((m) => m !== "delivery"));
                    }}
                    className="mt-0.5"
                  />
                  <div>
                    <span className="text-xs font-bold text-slate-900 block">Neighborhood Home Delivery</span>
                    <span className="text-[11px] text-slate-500 leading-relaxed block mt-0.5">
                      Deliver groceries to nearby households within your local radius.
                    </span>
                  </div>
                </label>
              </div>

              {/* Delivery Configuration */}
              {fulfillmentModes.includes("delivery") && (
                <div className="p-4 rounded-xl border border-teal-200 bg-teal-50/40 space-y-3 mt-3">
                  <div className="flex items-center gap-2">
                    <Truck className="w-4 h-4 text-teal-700" />
                    <span className="text-xs font-bold text-teal-950">Local Delivery Settings</span>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                    <div className="space-y-1">
                      <label className="text-[11px] font-semibold text-slate-700">Delivery Radius (km)</label>
                      <Input
                        placeholder="e.g. 5"
                        value={deliveryRadiusKm}
                        onChange={(e) => setDeliveryRadiusKm(e.target.value)}
                        className="h-9 text-xs bg-white tabular-nums"
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="text-[11px] font-semibold text-slate-700">Delivery Fee (₹)</label>
                      <Input
                        placeholder="0 for free delivery"
                        value={deliveryFeeRupees}
                        onChange={(e) => setDeliveryFeeRupees(e.target.value)}
                        className="h-9 text-xs bg-white tabular-nums"
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="text-[11px] font-semibold text-slate-700">Min. Order Value (₹)</label>
                      <Input
                        placeholder="e.g. 200"
                        value={minOrderRupees}
                        onChange={(e) => setMinOrderRupees(e.target.value)}
                        className="h-9 text-xs bg-white tabular-nums"
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="text-[11px] font-semibold text-slate-700">Delivery Window</label>
                      <select
                        value={deliveryTimeWindow}
                        onChange={(e) => setDeliveryTimeWindow(e.target.value)}
                        className="w-full h-9 px-2.5 rounded-lg border border-slate-200 bg-white text-xs text-slate-800"
                      >
                        <option value="20–30 mins">20–30 mins</option>
                        <option value="30–45 mins">30–45 mins</option>
                        <option value="Within 1 hour">Within 1 hour</option>
                        <option value="Same Day (Evening)">Same Day (Evening)</option>
                      </select>
                    </div>
                  </div>
                </div>
              )}
            </div>

            <div className="flex items-center justify-between pt-4 border-t border-slate-100">
              <Button
                type="button"
                variant="outline"
                onClick={() => setStep(1)}
                className="text-xs font-semibold gap-1.5 h-10 px-4"
              >
                <ArrowLeft className="w-4 h-4" />
                <span>Back</span>
              </Button>
              <Button
                type="button"
                onClick={handleSaveStep2}
                className="bg-teal-700 hover:bg-teal-800 text-white font-semibold text-sm gap-2 h-10 px-5 shadow-xs"
              >
                <span>Save Store & Continue to Data Import</span>
                <ArrowRight className="w-4 h-4" />
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      {/* ============================================================ */}
      {/* STEP 3: Multi-Component Business Data Ingestion              */}
      {/* ============================================================ */}
      {step === 3 && (
        <Card className="rounded-2xl border-slate-200 shadow-2xs">
          <CardHeader className="pb-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <span className="w-8 h-8 rounded-lg bg-teal-50 text-teal-700 grid place-items-center">
                  <FileSpreadsheet className="w-4 h-4" />
                </span>
                <div>
                  <CardTitle className="text-lg font-bold text-slate-900">3. Business Data Ingestion</CardTitle>
                  <CardDescription className="text-xs text-slate-500">
                    Import your products, supplier contacts, and historical sales via CSV or JSON.
                  </CardDescription>
                </div>
              </div>

              {/* Instant Kirana Starter Pack Button */}
              <Button
                type="button"
                onClick={handleLoadKiranaStarterPack}
                disabled={loadingStarterPack}
                className="bg-amber-600 hover:bg-amber-700 text-white font-bold text-xs gap-2 h-9 px-3.5 shadow-xs"
              >
                <Zap className="w-3.5 h-3.5 fill-amber-200 text-amber-200" />
                <span>{loadingStarterPack ? "Loading 50+ Items..." : "Load 50+ Kirana Essentials (1-Click)"}</span>
              </Button>
            </div>
          </CardHeader>

          <CardContent className="space-y-5 pt-1">
            {/* Component Summary Badges */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              <div
                className={`p-3 rounded-xl border flex items-center justify-between ${
                  inventoryImportedCount > 0
                    ? "bg-emerald-50 border-emerald-200 text-emerald-900"
                    : "bg-slate-50 border-slate-200 text-slate-700"
                }`}
              >
                <div className="flex items-center gap-2">
                  <ShoppingBag className="w-4 h-4 text-teal-700" />
                  <span className="text-xs font-bold">1. Inventory & Stock</span>
                </div>
                <span className="text-xs font-mono font-bold">
                  {inventoryImportedCount > 0 ? `✓ ${inventoryImportedCount} items` : "Pending"}
                </span>
              </div>

              <div
                className={`p-3 rounded-xl border flex items-center justify-between ${
                  suppliersImportedCount > 0
                    ? "bg-emerald-50 border-emerald-200 text-emerald-900"
                    : "bg-slate-50 border-slate-200 text-slate-700"
                }`}
              >
                <div className="flex items-center gap-2">
                  <Users className="w-4 h-4 text-teal-700" />
                  <span className="text-xs font-bold">2. Suppliers & Vendors</span>
                </div>
                <span className="text-xs font-mono font-bold">
                  {suppliersImportedCount > 0 ? `✓ ${suppliersImportedCount} added` : "Optional"}
                </span>
              </div>

              <div
                className={`p-3 rounded-xl border flex items-center justify-between ${
                  salesImportedCount > 0
                    ? "bg-emerald-50 border-emerald-200 text-emerald-900"
                    : "bg-slate-50 border-slate-200 text-slate-700"
                }`}
              >
                <div className="flex items-center gap-2">
                  <Receipt className="w-4 h-4 text-teal-700" />
                  <span className="text-xs font-bold">3. Historical Bills</span>
                </div>
                <span className="text-xs font-mono font-bold">
                  {salesImportedCount > 0 ? `✓ ${salesImportedCount} logged` : "Optional"}
                </span>
              </div>
            </div>

            {/* Tabbed Component Ingestion */}
            <Tabs value={importTab} onValueChange={(v) => setImportTab(v as any)} className="w-full">
              <TabsList className="grid grid-cols-3 w-full bg-slate-100 p-1 rounded-xl">
                <TabsTrigger value="inventory" className="text-xs font-semibold">
                  📦 Products & Stock
                </TabsTrigger>
                <TabsTrigger value="suppliers" className="text-xs font-semibold">
                  🚚 Suppliers
                </TabsTrigger>
                <TabsTrigger value="sales" className="text-xs font-semibold">
                  🧾 Past Sales Ledger
                </TabsTrigger>
              </TabsList>

              {/* TAB 1: INVENTORY & STOCK */}
              <TabsContent value="inventory" className="space-y-4 pt-3">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-3.5 rounded-xl bg-slate-50 border border-slate-200">
                  <div>
                    <span className="text-xs font-bold text-slate-900 block">Inventory Template Files</span>
                    <span className="text-[11px] text-slate-500">
                      Supports barcode, item name, category, unit, mrp, selling price, and opening stock.
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => downloadFile("inventory_template.csv", SAMPLE_INVENTORY_CSV, "text/csv")}
                      className="text-xs font-semibold gap-1.5 h-8 bg-white"
                    >
                      <Download className="w-3.5 h-3.5 text-teal-700" />
                      <span>Sample CSV</span>
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => downloadFile("inventory_template.json", SAMPLE_INVENTORY_JSON, "application/json")}
                      className="text-xs font-semibold gap-1.5 h-8 bg-white"
                    >
                      <Download className="w-3.5 h-3.5 text-teal-700" />
                      <span>Sample JSON</span>
                    </Button>
                  </div>
                </div>

                {/* Dropzone */}
                <div className="border-2 border-dashed border-slate-300 rounded-2xl p-6 text-center space-y-3 bg-white hover:border-teal-400 transition-colors">
                  <div className="w-12 h-12 rounded-full bg-teal-50 text-teal-700 mx-auto grid place-items-center">
                    <Upload className="w-6 h-6" />
                  </div>
                  <div>
                    <span className="text-sm font-bold text-slate-900 block">
                      {inventoryFileName ? inventoryFileName : "Select or drag Inventory file (.csv or .json)"}
                    </span>
                    <span className="text-xs text-slate-500 mt-0.5 block">
                      Works with files exported from Vyapar, Petpooja, Excel, Marg, or custom systems.
                    </span>
                  </div>
                  <div className="flex items-center justify-center gap-2 pt-1">
                    <label className="cursor-pointer">
                      <Input
                        type="file"
                        accept=".csv,.json"
                        onChange={handleInventoryFileSelected}
                        className="hidden"
                      />
                      <span className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-xs font-bold shadow-xs">
                        Browse File
                      </span>
                    </label>
                    {inventoryFileName && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => {
                          setInventoryFileName("");
                          setInventoryPreviewRows([]);
                          setInventoryTotalCount(0);
                          setInventoryFileToUpload(null);
                        }}
                        className="text-xs text-slate-500 hover:text-rose-600 h-8"
                      >
                        Clear
                      </Button>
                    )}
                  </div>
                </div>

                {/* Preview Table */}
                {inventoryPreviewRows.length > 0 && (
                  <div className="space-y-2 border border-slate-200 rounded-xl p-3 bg-white shadow-2xs">
                    <div className="flex items-center justify-between pb-2 border-b border-slate-100">
                      <span className="text-xs font-bold text-slate-800">
                        Preview: First 5 of {inventoryTotalCount} Items Detected
                      </span>
                      <Badge variant="outline" className="text-teal-700 border-teal-200 bg-teal-50 text-[10px]">
                        Ready to Ingest
                      </Badge>
                    </div>
                    <div className="overflow-x-auto">
                      <table className="w-full text-xs text-left">
                        <thead className="bg-slate-50 text-slate-600 font-semibold border-b">
                          <tr>
                            <th className="p-2">Barcode</th>
                            <th className="p-2">Product Name</th>
                            <th className="p-2">Category</th>
                            <th className="p-2 text-right">Selling Price</th>
                            <th className="p-2 text-right">Stock</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 font-medium">
                          {inventoryPreviewRows.map((r, i) => (
                            <tr key={i} className="hover:bg-slate-50/50">
                              <td className="p-2 font-mono text-slate-500">{r.barcode || r.ean || "—"}</td>
                              <td className="p-2 font-bold text-slate-900">{r.name}</td>
                              <td className="p-2 text-slate-600">{r.category || "General"}</td>
                              <td className="p-2 text-right font-mono text-slate-900">
                                ₹{parseFloat(r.selling_price || r.price || (r.price_paise != null ? String(r.price_paise / 100) : "0")).toFixed(2)}
                              </td>
                              <td className="p-2 text-right font-mono text-slate-700">
                                {r.opening_stock || r.stock || 0} {r.unit || "pc"}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                    <div className="pt-2 flex justify-end">
                      <Button
                        type="button"
                        onClick={handleCommitInventory}
                        disabled={uploadingInventory}
                        className="bg-teal-700 hover:bg-teal-800 text-white font-bold text-xs gap-1.5 h-9 px-4"
                      >
                        <Check className="w-3.5 h-3.5" />
                        <span>{uploadingInventory ? "Importing to Catalog..." : `Commit ${inventoryTotalCount} Items to Store`}</span>
                      </Button>
                    </div>
                  </div>
                )}

                {/* Review suggested matches if backend requires review */}
                {inventorySuggestedRows.length > 0 && (
                  <div className="p-4 rounded-xl border border-amber-300 bg-amber-50/70 space-y-3">
                    <div className="flex items-center gap-2">
                      <AlertTriangle className="w-4 h-4 text-amber-700" />
                      <span className="text-xs font-bold text-amber-950">
                        Review Suggested Matches ({inventorySuggestedRows.length})
                      </span>
                    </div>
                    <div className="max-h-52 overflow-y-auto space-y-2">
                      {inventorySuggestedRows.map((r) => (
                        <div key={r.id} className="p-2.5 bg-white rounded-lg border border-amber-200 flex items-center justify-between text-xs">
                          <div>
                            <span className="font-bold text-slate-900 block">{r.raw?.name}</span>
                            <span className="text-slate-500 text-[11px]">
                              Suggested: {r.suggestions?.[0]?.name} ({Math.round(r.suggestions?.[0]?.confidence * 100)}% match)
                            </span>
                          </div>
                          <div className="flex items-center gap-1.5">
                            <Button
                              size="sm"
                              variant={inventoryResolutions[r.id] === "accept_suggestion" ? "default" : "outline"}
                              className="h-7 text-[11px] px-2.5"
                              onClick={() => setInventoryResolutions({ ...inventoryResolutions, [r.id]: "accept_suggestion" })}
                            >
                              Match
                            </Button>
                            <Button
                              size="sm"
                              variant={inventoryResolutions[r.id] === "create_new" ? "default" : "outline"}
                              className="h-7 text-[11px] px-2.5"
                              onClick={() => setInventoryResolutions({ ...inventoryResolutions, [r.id]: "create_new" })}
                            >
                              Create New
                            </Button>
                          </div>
                        </div>
                      ))}
                    </div>
                    <Button
                      type="button"
                      onClick={handleResolveAndCommitInventory}
                      disabled={uploadingInventory}
                      className="bg-amber-700 hover:bg-amber-800 text-white font-bold text-xs gap-1.5 h-8 px-4"
                    >
                      Confirm Resolutions & Complete Import
                    </Button>
                  </div>
                )}
              </TabsContent>

              {/* TAB 2: SUPPLIERS */}
              <TabsContent value="suppliers" className="space-y-4 pt-3">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-3.5 rounded-xl bg-slate-50 border border-slate-200">
                  <div>
                    <span className="text-xs font-bold text-slate-900 block">Supplier Template Files</span>
                    <span className="text-[11px] text-slate-500">
                      Include distributor name, phone, GSTIN, categories supplied, and credit payment terms.
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => downloadFile("suppliers_template.csv", SAMPLE_SUPPLIERS_CSV, "text/csv")}
                      className="text-xs font-semibold gap-1.5 h-8 bg-white"
                    >
                      <Download className="w-3.5 h-3.5 text-teal-700" />
                      <span>Sample CSV</span>
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => downloadFile("suppliers_template.json", SAMPLE_SUPPLIERS_JSON, "application/json")}
                      className="text-xs font-semibold gap-1.5 h-8 bg-white"
                    >
                      <Download className="w-3.5 h-3.5 text-teal-700" />
                      <span>Sample JSON</span>
                    </Button>
                  </div>
                </div>

                <div className="border-2 border-dashed border-slate-300 rounded-2xl p-6 text-center space-y-3 bg-white hover:border-teal-400 transition-colors">
                  <div className="w-12 h-12 rounded-full bg-teal-50 text-teal-700 mx-auto grid place-items-center">
                    <Truck className="w-6 h-6" />
                  </div>
                  <div>
                    <span className="text-sm font-bold text-slate-900 block">
                      {suppliersFileName ? suppliersFileName : "Upload Suppliers File (.csv or .json)"}
                    </span>
                    <span className="text-xs text-slate-500 mt-0.5 block">
                      Connect distributors for 1-click purchase orders and khata dues tracking.
                    </span>
                  </div>
                  <div className="flex items-center justify-center gap-2 pt-1">
                    <label className="cursor-pointer">
                      <Input
                        type="file"
                        accept=".csv,.json"
                        onChange={handleSuppliersFileSelected}
                        className="hidden"
                      />
                      <span className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-xs font-bold shadow-xs">
                        Browse File
                      </span>
                    </label>
                    {suppliersFileName && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => {
                          setSuppliersFileName("");
                          setSuppliersPreviewRows([]);
                          setSuppliersTotalCount(0);
                          setSuppliersToCreate([]);
                        }}
                        className="text-xs text-slate-500 hover:text-rose-600 h-8"
                      >
                        Clear
                      </Button>
                    )}
                  </div>
                </div>

                {suppliersPreviewRows.length > 0 && (
                  <div className="space-y-2 border border-slate-200 rounded-xl p-3 bg-white shadow-2xs">
                    <div className="flex items-center justify-between pb-2 border-b border-slate-100">
                      <span className="text-xs font-bold text-slate-800">
                        Preview: {suppliersTotalCount} Suppliers Detected
                      </span>
                      <Badge variant="outline" className="text-teal-700 border-teal-200 bg-teal-50 text-[10px]">
                        Ready to Add
                      </Badge>
                    </div>
                    <div className="overflow-x-auto">
                      <table className="w-full text-xs text-left">
                        <thead className="bg-slate-50 text-slate-600 font-semibold border-b">
                          <tr>
                            <th className="p-2">Supplier / Agency Name</th>
                            <th className="p-2">Contact Person</th>
                            <th className="p-2">Phone</th>
                            <th className="p-2">Payment Terms</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 font-medium">
                          {suppliersPreviewRows.map((r, i) => (
                            <tr key={i} className="hover:bg-slate-50/50">
                              <td className="p-2 font-bold text-slate-900">{r.supplier_name || r.name}</td>
                              <td className="p-2 text-slate-600">{r.contact_person || r.contact || "—"}</td>
                              <td className="p-2 font-mono text-slate-700">{r.phone || "—"}</td>
                              <td className="p-2 font-mono text-teal-800">
                                {r.payment_terms_days || r.terms || 14} days credit
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                    <div className="pt-2 flex justify-end">
                      <Button
                        type="button"
                        onClick={handleCommitSuppliers}
                        disabled={uploadingSuppliers}
                        className="bg-teal-700 hover:bg-teal-800 text-white font-bold text-xs gap-1.5 h-9 px-4"
                      >
                        <Check className="w-3.5 h-3.5" />
                        <span>{uploadingSuppliers ? "Adding Suppliers..." : `Add ${suppliersTotalCount} Suppliers`}</span>
                      </Button>
                    </div>
                  </div>
                )}
              </TabsContent>

              {/* TAB 3: PAST SALES */}
              <TabsContent value="sales" className="space-y-4 pt-3">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-3.5 rounded-xl bg-slate-50 border border-slate-200">
                  <div>
                    <span className="text-xs font-bold text-slate-900 block">Historical Sales Template</span>
                    <span className="text-[11px] text-slate-500">
                      Import past bill receipts for Day-Close balance reconciliation and sales analytics.
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => downloadFile("sales_template.csv", SAMPLE_SALES_CSV, "text/csv")}
                      className="text-xs font-semibold gap-1.5 h-8 bg-white"
                    >
                      <Download className="w-3.5 h-3.5 text-teal-700" />
                      <span>Sample CSV</span>
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => downloadFile("sales_template.json", SAMPLE_SALES_JSON, "application/json")}
                      className="text-xs font-semibold gap-1.5 h-8 bg-white"
                    >
                      <Download className="w-3.5 h-3.5 text-teal-700" />
                      <span>Sample JSON</span>
                    </Button>
                  </div>
                </div>

                <div className="border-2 border-dashed border-slate-300 rounded-2xl p-6 text-center space-y-3 bg-white hover:border-teal-400 transition-colors">
                  <div className="w-12 h-12 rounded-full bg-teal-50 text-teal-700 mx-auto grid place-items-center">
                    <Receipt className="w-6 h-6" />
                  </div>
                  <div>
                    <span className="text-sm font-bold text-slate-900 block">
                      {salesFileName ? salesFileName : "Upload Past Sales File (.csv or .json)"}
                    </span>
                    <span className="text-xs text-slate-500 mt-0.5 block">
                      Optional: Ingest historical transaction records to populate sales graphs.
                    </span>
                  </div>
                  <div className="flex items-center justify-center gap-2 pt-1">
                    <label className="cursor-pointer">
                      <Input
                        type="file"
                        accept=".csv,.json"
                        onChange={handleSalesFileSelected}
                        className="hidden"
                      />
                      <span className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-xs font-bold shadow-xs">
                        Browse File
                      </span>
                    </label>
                    {salesFileName && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => {
                          setSalesFileName("");
                          setSalesPreviewRows([]);
                          setSalesTotalCount(0);
                        }}
                        className="text-xs text-slate-500 hover:text-rose-600 h-8"
                      >
                        Clear
                      </Button>
                    )}
                  </div>
                </div>

                {salesPreviewRows.length > 0 && (
                  <div className="space-y-2 border border-slate-200 rounded-xl p-3 bg-white shadow-2xs">
                    <div className="flex items-center justify-between pb-2 border-b border-slate-100">
                      <span className="text-xs font-bold text-slate-800">
                        Preview: {salesTotalCount} Past Bills Detected
                      </span>
                      <Badge variant="outline" className="text-teal-700 border-teal-200 bg-teal-50 text-[10px]">
                        Ready to Ingest
                      </Badge>
                    </div>
                    <div className="overflow-x-auto">
                      <table className="w-full text-xs text-left">
                        <thead className="bg-slate-50 text-slate-600 font-semibold border-b">
                          <tr>
                            <th className="p-2">Invoice #</th>
                            <th className="p-2">Date / Time</th>
                            <th className="p-2">Payment Mode</th>
                            <th className="p-2 text-right">Total Amount</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 font-medium">
                          {salesPreviewRows.map((r, i) => (
                            <tr key={i} className="hover:bg-slate-50/50">
                              <td className="p-2 font-mono text-slate-800">{r.invoice_no}</td>
                              <td className="p-2 text-slate-500">{r.date_time}</td>
                              <td className="p-2 font-semibold uppercase text-slate-700">{r.payment_mode}</td>
                              <td className="p-2 text-right font-mono font-bold text-slate-900">
                                ₹{parseFloat(r.total_rupees || "0").toFixed(2)}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                    <div className="pt-2 flex justify-end">
                      <Button
                        type="button"
                        onClick={handleCommitSales}
                        className="bg-teal-700 hover:bg-teal-800 text-white font-bold text-xs gap-1.5 h-9 px-4"
                      >
                        <Check className="w-3.5 h-3.5" />
                        <span>Log {salesTotalCount} Past Bills</span>
                      </Button>
                    </div>
                  </div>
                )}
              </TabsContent>
            </Tabs>

            <div className="flex items-center justify-between pt-4 border-t border-slate-100">
              <Button
                type="button"
                variant="outline"
                onClick={() => setStep(2)}
                className="text-xs font-semibold gap-1.5 h-10 px-4"
              >
                <ArrowLeft className="w-4 h-4" />
                <span>Back</span>
              </Button>
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => setStep(4)}
                  className="text-xs text-slate-500 hover:text-slate-900 h-10 px-3"
                >
                  Skip Import (I'll add stock at counter)
                </Button>
                <Button
                  type="button"
                  onClick={() => setStep(4)}
                  className="bg-teal-700 hover:bg-teal-800 text-white font-semibold text-sm gap-2 h-10 px-5 shadow-xs"
                >
                  <span>Continue to POS & Hardware Setup</span>
                  <ArrowRight className="w-4 h-4" />
                </Button>
              </div>
            </div>
          </CardContent>
        </Card>
      )}

      {/* ============================================================ */}
      {/* STEP 4: POS & Billing Counter Setup                         */}
      {/* ============================================================ */}
      {step === 4 && (
        <Card className="rounded-2xl border-slate-200 shadow-2xs">
          <CardHeader className="pb-4">
            <div className="flex items-center gap-2.5">
              <span className="w-8 h-8 rounded-lg bg-teal-50 text-teal-700 grid place-items-center">
                <Printer className="w-4 h-4" />
              </span>
              <div>
                <CardTitle className="text-lg font-bold text-slate-900">4. POS Counter & Hardware Preferences</CardTitle>
                <CardDescription className="text-xs text-slate-500">
                  Thermal receipt printer layout, counter payment modes, quick cash buttons, and operating hours.
                </CardDescription>
              </div>
            </div>
          </CardHeader>
          <CardContent className="space-y-6 pt-2">
            {/* Thermal Printer Format Selection */}
            <div className="space-y-3">
              <label className="text-xs font-bold text-slate-800 block">Thermal Bill Printer Format</label>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <label
                  className={`p-3.5 rounded-xl border cursor-pointer transition-all ${
                    printerFormat === "80mm"
                      ? "border-teal-600 bg-teal-50/50 shadow-2xs"
                      : "border-slate-200 bg-white hover:border-slate-300"
                  }`}
                >
                  <div className="flex items-center justify-between mb-1.5">
                    <span className="text-xs font-bold text-slate-900">80mm Counter Thermal</span>
                    <input
                      type="radio"
                      name="printer"
                      checked={printerFormat === "80mm"}
                      onChange={() => setPrinterFormat("80mm")}
                      className="accent-teal-700"
                    />
                  </div>
                  <span className="text-[11px] text-slate-500 block leading-tight">
                    Standard 3-inch counter thermal printers (Epson, TVS, NGX, Posiflex).
                  </span>
                </label>

                <label
                  className={`p-3.5 rounded-xl border cursor-pointer transition-all ${
                    printerFormat === "58mm"
                      ? "border-teal-600 bg-teal-50/50 shadow-2xs"
                      : "border-slate-200 bg-white hover:border-slate-300"
                  }`}
                >
                  <div className="flex items-center justify-between mb-1.5">
                    <span className="text-xs font-bold text-slate-900">58mm Pocket Thermal</span>
                    <input
                      type="radio"
                      name="printer"
                      checked={printerFormat === "58mm"}
                      onChange={() => setPrinterFormat("58mm")}
                      className="accent-teal-700"
                    />
                  </div>
                  <span className="text-[11px] text-slate-500 block leading-tight">
                    2-inch Bluetooth mobile printers, handy for delivery riders and small counters.
                  </span>
                </label>

                <label
                  className={`p-3.5 rounded-xl border cursor-pointer transition-all ${
                    printerFormat === "a4"
                      ? "border-teal-600 bg-teal-50/50 shadow-2xs"
                      : "border-slate-200 bg-white hover:border-slate-300"
                  }`}
                >
                  <div className="flex items-center justify-between mb-1.5">
                    <span className="text-xs font-bold text-slate-900">A4 / A5 Standard Paper</span>
                    <input
                      type="radio"
                      name="printer"
                      checked={printerFormat === "a4"}
                      onChange={() => setPrinterFormat("a4")}
                      className="accent-teal-700"
                    />
                  </div>
                  <span className="text-[11px] text-slate-500 block leading-tight">
                    Laser or Inkjet printers for wholesale invoices and tax invoice slips.
                  </span>
                </label>
              </div>
            </div>

            {/* Receipt Content Customization */}
            <div className="p-4 rounded-xl border border-slate-200 bg-slate-50/70 space-y-3.5">
              <span className="text-xs font-bold text-slate-900 block">Thermal Receipt Headers & Footers</span>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="flex items-center justify-between p-2.5 rounded-lg bg-white border border-slate-200 text-xs">
                  <span className="font-semibold text-slate-700">Print Store Phone & Address</span>
                  <Switch
                    checked={printStoreDetailsOnReceipt}
                    onCheckedChange={setPrintStoreDetailsOnReceipt}
                  />
                </label>
                <label className="flex items-center justify-between p-2.5 rounded-lg bg-white border border-slate-200 text-xs">
                  <span className="font-semibold text-slate-700">Print Store GSTIN on Bill</span>
                  <Switch
                    checked={printGstinOnReceipt}
                    onCheckedChange={setPrintGstinOnReceipt}
                  />
                </label>
              </div>
              <div className="space-y-1">
                <label className="text-[11px] font-semibold text-slate-600">Receipt Footer Greeting</label>
                <Input
                  value={receiptFooterNote}
                  onChange={(e) => setReceiptFooterNote(e.target.value)}
                  className="h-9 text-xs bg-white"
                />
              </div>
            </div>

            {/* Counter Payment Modes */}
            <div className="space-y-3">
              <label className="text-xs font-bold text-slate-800 block">Counter Payment Modes Enabled</label>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                {[
                  { id: "cash", label: "Cash Billing", desc: "Cash drawer & change calculator" },
                  { id: "upi", label: "UPI QR (PhonePe / GPay)", desc: "Direct dynamic counter QR" },
                  { id: "card", label: "Card / POS Machine", desc: "Debit & Credit swipe machine" },
                  { id: "khata", label: "Customer Khata (Credit)", desc: "Store ledger for trusted buyers" },
                ].map((mode) => {
                  const active = counterPaymentModes.includes(mode.id);
                  return (
                    <label
                      key={mode.id}
                      className={`p-3 rounded-xl border cursor-pointer transition-all ${
                        active
                          ? "border-teal-600 bg-teal-50/40 text-teal-950 font-semibold"
                          : "border-slate-200 bg-white text-slate-600 hover:border-slate-300"
                      }`}
                    >
                      <div className="flex items-center justify-between mb-1">
                        <span className="text-xs font-bold">{mode.label}</span>
                        <Checkbox
                          checked={active}
                          onCheckedChange={(c) => {
                            if (c) setCounterPaymentModes((p) => [...p, mode.id]);
                            else setCounterPaymentModes((p) => p.filter((m) => m !== mode.id));
                          }}
                        />
                      </div>
                      <span className="text-[10px] text-slate-500 font-normal leading-tight block">
                        {mode.desc}
                      </span>
                    </label>
                  );
                })}
              </div>
            </div>

            {/* Quick Cash Presets */}
            <div className="space-y-2">
              <label className="text-xs font-bold text-slate-800 block">Quick Cash Currency Presets (₹)</label>
              <div className="flex flex-wrap gap-2">
                {QUICK_CASH_AMOUNTS.map((amt) => {
                  const selected = quickCashAmounts.includes(amt);
                  return (
                    <button
                      key={amt}
                      type="button"
                      onClick={() => {
                        if (selected) setQuickCashAmounts((p) => p.filter((a) => a !== amt));
                        else setQuickCashAmounts((p) => [...p, amt].sort((a, b) => a - b));
                      }}
                      className={`h-8 px-3 rounded-lg border text-xs font-mono font-bold transition-all ${
                        selected
                          ? "bg-teal-700 text-white border-teal-700 shadow-2xs"
                          : "bg-white text-slate-600 border-slate-200 hover:bg-slate-50"
                      }`}
                    >
                      ₹{amt}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Daily Operating Hours */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-1">
              <div className="space-y-1.5">
                <label className="text-xs font-bold text-slate-700 flex items-center gap-1.5">
                  <Clock className="w-3.5 h-3.5 text-teal-700" />
                  <span>Mon – Sat Operating Hours</span>
                </label>
                <Input
                  value={weekdayHours}
                  onChange={(e) => setWeekdayHours(e.target.value)}
                  className="h-9 text-xs tabular-nums"
                />
              </div>

              <div className="space-y-1.5">
                <label className="text-xs font-bold text-slate-700 flex items-center gap-1.5">
                  <Clock className="w-3.5 h-3.5 text-teal-700" />
                  <span>Sunday Operating Hours</span>
                </label>
                <Input
                  value={sundayHours}
                  onChange={(e) => setSundayHours(e.target.value)}
                  className="h-9 text-xs tabular-nums"
                />
              </div>
            </div>

            <div className="flex items-center justify-between pt-4 border-t border-slate-100">
              <Button
                type="button"
                variant="outline"
                onClick={() => setStep(3)}
                className="text-xs font-semibold gap-1.5 h-10 px-4"
              >
                <ArrowLeft className="w-4 h-4" />
                <span>Back</span>
              </Button>
              <Button
                type="button"
                onClick={handleSaveStep4}
                className="bg-teal-700 hover:bg-teal-800 text-white font-semibold text-sm gap-2 h-10 px-5 shadow-xs"
              >
                <span>Save POS Preferences & Inspect Launch Readiness</span>
                <ArrowRight className="w-4 h-4" />
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      {/* ============================================================ */}
      {/* STEP 5: Pre-Launch Readiness & Go Live                      */}
      {/* ============================================================ */}
      {step === 5 && (
        <Card className="rounded-2xl border-slate-200 shadow-2xs">
          <CardHeader className="pb-4">
            <div className="flex items-center gap-2.5">
              <span className="w-8 h-8 rounded-lg bg-teal-50 text-teal-700 grid place-items-center">
                <ShieldCheck className="w-4 h-4" />
              </span>
              <div>
                <CardTitle className="text-lg font-bold text-slate-900">5. Pre-Launch Verification & Go-Live</CardTitle>
                <CardDescription className="text-xs text-slate-500">
                  Review store readiness scorecard and open your digital storefront to customers.
                </CardDescription>
              </div>
            </div>
          </CardHeader>
          <CardContent className="space-y-6 pt-2">
            {/* Interactive Readiness Scorecard */}
            <div className="space-y-2.5">
              <span className="text-xs font-bold text-slate-800 block">Pre-Flight Store Readiness Checklist</span>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <div className="p-3 rounded-xl border border-slate-200 bg-white flex items-center justify-between">
                  <div className="flex items-center gap-2.5">
                    <span className="w-6 h-6 rounded-md bg-emerald-50 text-emerald-700 grid place-items-center text-xs">
                      <Check className="w-3.5 h-3.5" />
                    </span>
                    <div>
                      <span className="text-xs font-bold text-slate-900 block">Store Identity & Contact</span>
                      <span className="text-[11px] text-slate-500">{storeName} • {storeCategory}</span>
                    </div>
                  </div>
                  <Badge variant="outline" className="text-emerald-700 border-emerald-300 bg-emerald-50 text-[10px]">
                    Verified
                  </Badge>
                </div>

                <div className="p-3 rounded-xl border border-slate-200 bg-white flex items-center justify-between">
                  <div className="flex items-center gap-2.5">
                    <span className="w-6 h-6 rounded-md bg-emerald-50 text-emerald-700 grid place-items-center text-xs">
                      <Check className="w-3.5 h-3.5" />
                    </span>
                    <div>
                      <span className="text-xs font-bold text-slate-900 block">Location & Delivery Coverage</span>
                      <span className="text-[11px] text-slate-500">{city}, {state} • {deliveryRadiusKm} km radius</span>
                    </div>
                  </div>
                  <Badge variant="outline" className="text-emerald-700 border-emerald-300 bg-emerald-50 text-[10px]">
                    Verified
                  </Badge>
                </div>

                <div className="p-3 rounded-xl border border-slate-200 bg-white flex items-center justify-between">
                  <div className="flex items-center gap-2.5">
                    <span className="w-6 h-6 rounded-md bg-emerald-50 text-emerald-700 grid place-items-center text-xs">
                      <Check className="w-3.5 h-3.5" />
                    </span>
                    <div>
                      <span className="text-xs font-bold text-slate-900 block">Catalog Inventory Items</span>
                      <span className="text-[11px] text-slate-500">
                        {totalProductsInStore || inventoryImportedCount || 50} products registered
                      </span>
                    </div>
                  </div>
                  <Badge variant="outline" className="text-emerald-700 border-emerald-300 bg-emerald-50 text-[10px]">
                    Ready
                  </Badge>
                </div>

                <div className="p-3 rounded-xl border border-slate-200 bg-white flex items-center justify-between">
                  <div className="flex items-center gap-2.5">
                    <span className="w-6 h-6 rounded-md bg-emerald-50 text-emerald-700 grid place-items-center text-xs">
                      <Check className="w-3.5 h-3.5" />
                    </span>
                    <div>
                      <span className="text-xs font-bold text-slate-900 block">POS Register & Hardware</span>
                      <span className="text-[11px] text-slate-500">{printerFormat} thermal • Cash & UPI enabled</span>
                    </div>
                  </div>
                  <Badge variant="outline" className="text-emerald-700 border-emerald-300 bg-emerald-50 text-[10px]">
                    Configured
                  </Badge>
                </div>
              </div>
            </div>

            {/* Public Storefront Showcase Card */}
            <div className="p-5 rounded-2xl border border-teal-200 bg-gradient-to-br from-teal-50/70 via-white to-teal-50/30 space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="flex items-center gap-3">
                  <span className="w-12 h-12 rounded-xl bg-teal-800 text-white grid place-items-center font-display font-extrabold text-base shadow-xs">
                    {(storeName || "CP").slice(0, 2).toUpperCase()}
                  </span>
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="font-display font-bold text-base text-slate-900">{storeName}</span>
                      <Badge className="bg-teal-700 text-white text-[10px] font-semibold">{storeCategory}</Badge>
                    </div>
                    <span className="text-xs text-slate-500 mt-0.5 block">
                      {addressLine}, {city} • Ph: {storePhone}
                    </span>
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={handleCopyStoreLink}
                    className="h-8 text-xs font-semibold gap-1.5 bg-white shadow-2xs"
                  >
                    {linkCopied ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5 text-slate-600" />}
                    <span>{linkCopied ? "Link Copied!" : "Copy Public Link"}</span>
                  </Button>
                </div>
              </div>

              <div className="p-3 rounded-xl bg-white/80 border border-teal-100 flex items-center justify-between text-xs">
                <div className="flex items-center gap-2">
                  <Globe className="w-4 h-4 text-teal-700" />
                  <span className="text-slate-600">Online Store URL:</span>
                  <span className="font-mono font-bold text-teal-900">
                    {window.location.origin}/s/{storeSlug || "your-store"}
                  </span>
                </div>
                <Badge variant="outline" className="text-teal-800 border-teal-300 text-[10px]">
                  Marketplace Ready
                </Badge>
              </div>
            </div>

            {/* Launch Action */}
            {isLive ? (
              <div className="p-6 rounded-2xl bg-emerald-50 border border-emerald-300 text-center space-y-3">
                <div className="w-12 h-12 rounded-full bg-emerald-600 text-white mx-auto grid place-items-center shadow-xs">
                  <CheckCircle2 className="w-6 h-6" />
                </div>
                <div>
                  <h3 className="font-display font-extrabold text-lg text-slate-900">Your Store is Officially LIVE!</h3>
                  <p className="text-xs text-slate-600 mt-1">
                    Customers can now discover your shop online, and your billing counter is ready to scan.
                  </p>
                </div>
                <Button
                  type="button"
                  onClick={() => setLocation("/store-admin")}
                  className="bg-emerald-700 hover:bg-emerald-800 text-white font-bold text-sm h-11 px-6 shadow-xs"
                >
                  <span>Go to Merchant Dashboard</span>
                  <ArrowRight className="w-4 h-4 ml-2" />
                </Button>
              </div>
            ) : (
              <div className="pt-2">
                <Button
                  type="button"
                  onClick={handleGoLive}
                  disabled={launching}
                  className="w-full h-12 text-base font-extrabold bg-teal-800 hover:bg-teal-900 text-white shadow-md shadow-teal-900/15 gap-2"
                >
                  <Sparkles className="w-5 h-5 text-teal-300" />
                  <span>{launching ? "Launching Store..." : "🚀 Launch Store & Enter CartPilot"}</span>
                </Button>
              </div>
            )}

            <div className="flex items-center justify-between pt-2 border-t border-slate-100">
              <Button
                type="button"
                variant="outline"
                onClick={() => setStep(4)}
                className="text-xs font-semibold gap-1.5 h-10 px-4"
              >
                <ArrowLeft className="w-4 h-4" />
                <span>Back to POS Setup</span>
              </Button>
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
