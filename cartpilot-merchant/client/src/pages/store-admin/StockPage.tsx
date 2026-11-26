import React, { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { useLocation } from "wouter";
import {
  Package,
  AlertTriangle,
  Search,
  Filter,
  CheckCircle2,
  XCircle,
  Plus,
  Edit,
  History,
  Layers,
  Sparkles,
  ArrowUpDown,
  Calendar,
  DollarSign,
  TrendingDown,
  Info,
  Archive,
  RotateCcw,
  Upload,
  Copy,
  Tag,
  Barcode,
  FolderInput,
  LayoutList,
  LayoutGrid,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  ShoppingCart,
  ExternalLink,
  MessageSquare,
  Camera,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Checkbox } from "@/components/ui/checkbox";
import { Badge } from "@/components/ui/badge";
import { AddItemSheet } from "@/components/store-admin/stock/AddItemSheet";
import { CsvImportSheet } from "@/components/store-admin/stock/CsvImportSheet";
import { VisionEnrollPanel } from "@/components/store-admin/VisionEnrollPanel";

import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { platformApi } from "@/lib/api/platform";
import { useActiveStoreId } from "@/lib/activeStore";
import { useStaffAuth, hasRole } from "@/contexts/AuthContext";
import { rupees, formatQty } from "@/lib/pricing";
import { toast } from "sonner";

type StockFilter = "all" | "in_stock" | "low" | "out" | "not_selling" | "expiring" | "online_off" | "archived";

export default function StockPage() {
  const storeId = useActiveStoreId();
  const { stores } = useStaffAuth();
  const activeStore = stores.find((s) => s.id === storeId);
  const role = activeStore?.role;
  const isOwnerOrManager = hasRole(role, "manager");

  // Read initial filter from URL if present
  const initialFilter = useMemo<StockFilter>(() => {
    try {
      const p = new URLSearchParams(window.location.search);
      const f = p.get("filter");
      if (f === "low" || f === "out" || f === "not_selling" || f === "expiring" || f === "online_off") {
        return f as StockFilter;
      }
    } catch { }
    return "all";
  }, []);

  const [activeFilter, setActiveFilter] = useState<StockFilter>(initialFilter);
  const [searchQuery, setSearchQuery] = useState("");
  const [items, setItems] = useState<any[]>([]);
  const [tiles, setTiles] = useState<any>({
    in_stock: 0,
    low: 0,
    out: 0,
    not_selling: 0,
    expiring: 0,
    online_off: 0,
    archived: 0,
  });
  const [loading, setLoading] = useState(true);

  // View Mode & Pagination
  const [viewMode, setViewMode] = useState<"table" | "cards">("table");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);
  const [totalItems, setTotalItems] = useState(0);
  const tableContainerRef = useRef<HTMLDivElement>(null);

  // Item Panel Drawer
  const [selectedItem, setSelectedItem] = useState<any | null>(null);
  const [panelOpen, setPanelOpen] = useState(false);
  const [panelTab, setPanelTab] = useState<"prices" | "purchase" | "photos">("prices");
  const [visionRefCounts, setVisionRefCounts] = useState<Record<string, number>>({});
  const [movements, setMovements] = useState<any[]>([]);
  const [batches, setBatches] = useState<any[]>([]);
  const [loadingMovements, setLoadingMovements] = useState(false);

  // Suppliers & Direct Purchase Order Creation from Item Popup
  const [suppliersList, setSuppliersList] = useState<any[]>([]);
  const [loadingSuppliers, setLoadingSuppliers] = useState(false);
  const [poSupplierId, setPoSupplierId] = useState("");
  const [poQty, setPoQty] = useState("10");
  const [poUnitCostRupees, setPoUnitCostRupees] = useState("");
  const [poNotes, setPoNotes] = useState("");
  const [submittingPo, setSubmittingPo] = useState(false);
  const [poSuccessOrder, setPoSuccessOrder] = useState<any | null>(null);

  // Quick inline supplier addition
  const [showAddSupplierInline, setShowAddSupplierInline] = useState(false);
  const [inlineSupName, setInlineSupName] = useState("");
  const [inlineSupPhone, setInlineSupPhone] = useState("");
  const [submittingInlineSup, setSubmittingInlineSup] = useState(false);

  // Fix Stock State
  const [fixMode, setFixMode] = useState<"counted" | "remove">("counted");
  const [fixQty, setFixQty] = useState("");
  const [fixReason, setFixReason] = useState("Damaged");
  const [submittingFix, setSubmittingFix] = useState(false);

  // Bulk Price Dialog State
  const [bulkPriceOpen, setBulkPriceOpen] = useState(false);
  const [bulkOp, setBulkOp] = useState<"set" | "add" | "pct">("set");
  const [bulkValue, setBulkValue] = useState("");
  const [bulkApplyTo, setBulkApplyTo] = useState<"both" | "counter" | "online">("both");
  const [selectedProductIds, setSelectedProductIds] = useState<string[]>([]);
  const [submittingBulk, setSubmittingBulk] = useState(false);

  // Selection helpers
  const isAllSelected = items.length > 0 && items.every((it) => selectedProductIds.includes(it.product_id));
  const toggleSelectAll = () => {
    if (isAllSelected) {
      setSelectedProductIds([]);
    } else {
      setSelectedProductIds(items.map((it) => it.product_id));
    }
  };
  const toggleSelectItem = (productId: string, e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    setSelectedProductIds((prev) =>
      prev.includes(productId) ? prev.filter((id) => id !== productId) : [...prev, productId]
    );
  };

  // Add Item & Import Sheets
  const [addItemOpen, setAddItemOpen] = useState(false);
  const [csvImportOpen, setCsvImportOpen] = useState(false);

  // Archive Confirm Dialog
  const [archiveDialogOpen, setArchiveDialogOpen] = useState(false);
  const [archivingItem, setArchivingItem] = useState<any | null>(null);
  const [submittingArchive, setSubmittingArchive] = useState(false);

  // Details Edit State
  const [editPriceRupees, setEditPriceRupees] = useState("");
  const [editOnlinePriceRupees, setEditOnlinePriceRupees] = useState("");
  const [editMrpRupees, setEditMrpRupees] = useState("");
  const [editCostRupees, setEditCostRupees] = useState("");
  const [editListed, setEditListed] = useState(true);
  // Online selling rules (loose items: kg/L in the UI, grams/ml in the API)
  const [editPacksKg, setEditPacksKg] = useState("");
  const [editQuickKg, setEditQuickKg] = useState("");
  const [editBuffer, setEditBuffer] = useState("");
  const [editMaxOnline, setEditMaxOnline] = useState("");
  const [savingDetails, setSavingDetails] = useState(false);

  // SKU Management State (Spec 15 §B)
  const [itemSkuInfo, setItemSkuInfo] = useState<any | null>(null);
  const [editSkuOpen, setEditSkuOpen] = useState(false);
  const [newSkuInput, setNewSkuInput] = useState("");
  const [skuEditReason, setSkuEditReason] = useState("");
  const [submittingSkuEdit, setSubmittingSkuEdit] = useState(false);

  const [moveFamilyOpen, setMoveFamilyOpen] = useState(false);
  const [targetFamilyInput, setTargetFamilyInput] = useState("");
  const [submittingMoveFamily, setSubmittingMoveFamily] = useState(false);

  const loadStock = useCallback(async () => {
    if (!storeId) return;
    setLoading(true);
    try {
      const res = await platformApi.getStockOverview(storeId, {
        filter: activeFilter,
        q: searchQuery.trim() || undefined,
        page,
        limit: pageSize,
      });
      setItems(res.items || []);
      setTotalItems(res.total || 0);
      if (res.tiles) setTiles(res.tiles);
    } catch (err: any) {
      toast.error(err.message || "Failed to load stock overview");
    } finally {
      setLoading(false);
    }
  }, [storeId, activeFilter, searchQuery, page, pageSize]);

  useEffect(() => {
    loadStock();
  }, [loadStock]);

  const loadSuppliers = useCallback(async () => {
    if (!storeId) return;
    setLoadingSuppliers(true);
    try {
      const res = await platformApi.getSuppliers(storeId);
      const list = res?.suppliers || res || [];
      const arr = Array.isArray(list) ? list : [];
      setSuppliersList(arr);
      if (arr.length > 0 && !poSupplierId) {
        setPoSupplierId(arr[0].id);
      }
    } catch {
      /* ignore */
    } finally {
      setLoadingSuppliers(false);
    }
  }, [storeId, poSupplierId]);

  useEffect(() => {
    loadSuppliers();
  }, [loadSuppliers]);

  // Reset page when filter or search changes
  useEffect(() => {
    setPage(1);
  }, [activeFilter, searchQuery]);

  const openItemPanel = async (item: any) => {
    setSelectedItem(item);
    setPanelTab("prices");
    setFixQty("");
    setFixReason("Damaged");
    setEditPriceRupees(((item.price_paise || 0) / 100).toString());
    setEditOnlinePriceRupees(((item.online_price_paise || item.price_paise || 0) / 100).toString());
    setEditMrpRupees(((item.mrp_paise || 0) / 100).toString());
    setEditCostRupees(item.cost_paise != null ? ((item.cost_paise || 0) / 100).toString() : "");
    setEditListed(Boolean(item.listed));
    {
      const loose = item.unit === "g" || item.unit === "ml";
      const f = loose ? 1000 : 1;
      const list = (v: any) => (Array.isArray(v) ? v.map((g: number) => g / 1000).join(", ") : "");
      setEditPacksKg(list(item.pack_options));
      setEditQuickKg(list(item.quick_weights));
      setEditBuffer(item.online_buffer != null ? String(item.online_buffer / f) : "");
      setEditMaxOnline(item.max_online_qty != null ? String(item.max_online_qty / f) : "");
    }
    setItemSkuInfo(null);
    setPoSuccessOrder(null);
    setShowAddSupplierInline(false);
    setPoQty("10");
    const defaultCost = item.cost_paise != null
      ? ((item.cost_paise || 0) / 100).toFixed(2)
      : item.price_paise
        ? (((item.price_paise || 0) * 0.8) / 100).toFixed(2)
        : "100.00";
    setPoUnitCostRupees(defaultCost);
    setPoNotes("");
    if (suppliersList.length > 0 && !poSupplierId) {
      setPoSupplierId(suppliersList[0].id);
    }
    setPanelOpen(true);

    if (storeId) {
      setLoadingMovements(true);
      try {
        const [movRes, batchRes, skuRes] = await Promise.allSettled([
          platformApi.getStockMovements(storeId, item.product_id),
          platformApi.getStockBatches(storeId, item.product_id),
          platformApi.getProductSku(storeId, item.product_id),
        ]);
        if (movRes.status === "fulfilled") setMovements(movRes.value.movements || []);
        if (batchRes.status === "fulfilled") setBatches(batchRes.value.batches || []);
        if (skuRes.status === "fulfilled") setItemSkuInfo(skuRes.value || null);
      } finally {
        setLoadingMovements(false);
      }
    }
  };

  const handleUpdateSku = async () => {
    if (!storeId || !selectedItem || !isOwnerOrManager) return;
    const sku = newSkuInput.trim().toUpperCase();
    if (!sku) {
      toast.error("SKU cannot be empty");
      return;
    }
    setSubmittingSkuEdit(true);
    try {
      const res = await platformApi.updateProductSku(storeId, selectedItem.product_id, {
        sku,
        reason: skuEditReason.trim() || undefined,
      });
      toast.success(`SKU updated to ${res.sku}`);
      setItemSkuInfo((prev: any) => ({ ...prev, sku: res.sku, status: res.status }));
      setItems((prev) =>
        prev.map((it) => (it.product_id === selectedItem.product_id ? { ...it, sku: res.sku } : it))
      );
      setEditSkuOpen(false);
    } catch (err: any) {
      toast.error(err.message || "Failed to update SKU");
    } finally {
      setSubmittingSkuEdit(false);
    }
  };

  const handleMoveFamily = async () => {
    if (!storeId || !selectedItem || !isOwnerOrManager) return;
    const fam = targetFamilyInput.trim();
    if (!fam) {
      toast.error("Target Family ID or Name is required");
      return;
    }
    setSubmittingMoveFamily(true);
    try {
      const res = await platformApi.moveProductFamily(storeId, {
        product_id: selectedItem.product_id,
        target_family_id: fam,
      });
      toast.success(`Moved to family! New SKU: ${res.new_sku}`);
      setItemSkuInfo((prev: any) => ({
        ...prev,
        sku: res.new_sku,
        family_id: res.family_id,
        family_name: res.family_name,
      }));
      setItems((prev) =>
        prev.map((it) => (it.product_id === selectedItem.product_id ? { ...it, sku: res.new_sku } : it))
      );
      setMoveFamilyOpen(false);
    } catch (err: any) {
      toast.error(err.message || "Failed to move family");
    } finally {
      setSubmittingMoveFamily(false);
    }
  };

  const handleToggleOnline = async (item: any, e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    if (!storeId || !isOwnerOrManager) return;
    try {
      const nextListed = !item.listed;
      await platformApi.updateProduct(storeId, item.product_id, { listed: nextListed });
      toast.success(`${item.name} is now ${nextListed ? "online" : "hidden online"}`);
      setItems((prev) =>
        prev.map((it) => (it.product_id === item.product_id ? { ...it, listed: nextListed } : it))
      );
      if (selectedItem?.product_id === item.product_id) {
        setSelectedItem((prev: any) => (prev ? { ...prev, listed: nextListed } : null));
        setEditListed(nextListed);
      }
    } catch (err: any) {
      toast.error(err.message || "Failed to update online listing");
    }
  };

  const handleSaveDetails = async () => {
    if (!storeId || !selectedItem || !isOwnerOrManager) return;
    setSavingDetails(true);
    try {
      const pricePaise = Math.round(parseFloat(editPriceRupees || "0") * 100);
      const onlinePricePaise = Math.round(parseFloat(editOnlinePriceRupees || "0") * 100);
      const mrpPaise = Math.round(parseFloat(editMrpRupees || "0") * 100);
      const costPaise = editCostRupees ? Math.round(parseFloat(editCostRupees) * 100) : undefined;

      if (pricePaise > mrpPaise && mrpPaise > 0) {
        toast.error("Counter price cannot be higher than MRP");
        return;
      }
      if (onlinePricePaise > mrpPaise && mrpPaise > 0) {
        toast.error("Online price cannot be higher than MRP");
        return;
      }

      const loose = selectedItem.unit === "g" || selectedItem.unit === "ml";
      const f = loose ? 1000 : 1;
      const kgList = (v: string) =>
        v
          .split(/[,\s]+/)
          .map((x) => Math.round(parseFloat(x) * 1000))
          .filter((g) => Number.isFinite(g) && g > 0);
      const optQty = (v: string) => (v.trim() ? Math.round(parseFloat(v) * f) : null);

      await platformApi.updateProduct(storeId, selectedItem.product_id, {
        price_paise: pricePaise,
        // same as counter (or empty) = no separate online price, so it follows counter price changes
        online_price_paise: onlinePricePaise > 0 && onlinePricePaise !== pricePaise ? onlinePricePaise : null,
        ...(mrpPaise > 0 ? { mrp_paise: mrpPaise } : {}),
        ...(costPaise ? { cost_paise: costPaise } : {}),
        listed: editListed,
        online_buffer: optQty(editBuffer),
        max_online_qty: optQty(editMaxOnline),
        ...(loose ? { pack_options: kgList(editPacksKg), quick_weights: kgList(editQuickKg) } : {}),
      });

      toast.success("Product details saved");
      await loadStock();
      setPanelOpen(false);
    } catch (err: any) {
      toast.error(err.message || "Failed to save product details");
    } finally {
      setSavingDetails(false);
    }
  };

  const handleCreatePurchaseOrder = async (sendWhatsApp: boolean = false) => {
    if (!storeId || !selectedItem) return;
    if (!poSupplierId) {
      toast.error("Please choose a supplier to order from");
      return;
    }
    const qty = parseFloat(poQty);
    if (isNaN(qty) || qty <= 0) {
      toast.error("Please enter a valid order quantity");
      return;
    }
    const unitCost = parseFloat(poUnitCostRupees);
    if (isNaN(unitCost) || unitCost < 0) {
      toast.error("Please enter a valid unit purchase cost");
      return;
    }

    setSubmittingPo(true);
    try {
      const supplier = suppliersList.find((s) => s.id === poSupplierId);
      const unitCostPaise = Math.round(unitCost * 100);

      // 1. Create Purchase Order in platform
      const poRes = await platformApi.createPurchaseOrder(storeId, {
        supplier_id: poSupplierId,
        items: [
          {
            product_id: selectedItem.product_id,
            order_qty: qty,
            unit_cost_paise: unitCostPaise,
          },
        ],
        notes: poNotes.trim() || `Restock order for ${selectedItem.name}`,
      });

      const poId = poRes?.po?.id || poRes?.id;
      if (poId) {
        try {
          await platformApi.issuePurchaseOrder(storeId, poId);
        } catch {
          /* ignore */
        }
      }

      const totalVal = Math.round(qty * unitCost);
      toast.success(`Purchase order placed for ${formatQty(qty, selectedItem.unit)}`);
      setPoSuccessOrder({
        id: poId || `PO-${Date.now().toString().slice(-6)}`,
        supplierName: supplier?.name || "Supplier",
        qty,
        unit: selectedItem.unit,
        totalAmount: totalVal,
      });

      // 2. Open WhatsApp if requested
      if (sendWhatsApp && supplier) {
        const phoneClean = supplier.phone?.replace(/\D/g, "") || "";
        const storeName = activeStore?.name || "Our Store";
        const supplierName = supplier.name || "Supplier";
        const itemLine = `• ${selectedItem.name}${selectedItem.sku ? ` (${selectedItem.sku})` : ""} – ${formatQty(qty, selectedItem.unit)} @ ₹${unitCost}`;
        const msg = `Namaste ${supplierName},\nPlease send the following stock order for ${storeName}:\n\n${itemLine}\n\nTotal Estimated: ₹${totalVal}\nPlease confirm availability and delivery time.\n– ${storeName}`;

        const url = phoneClean
          ? `https://wa.me/${phoneClean.startsWith("91") ? phoneClean : "91" + phoneClean}?text=${encodeURIComponent(msg)}`
          : `https://wa.me/?text=${encodeURIComponent(msg)}`;
        window.open(url, "_blank");
      }
    } catch (err: any) {
      toast.error(err.message || "Failed to create purchase order");
    } finally {
      setSubmittingPo(false);
    }
  };

  const handleAddInlineSupplier = async () => {
    if (!storeId) return;
    if (!inlineSupName.trim()) {
      toast.error("Supplier name is required");
      return;
    }
    if (!inlineSupPhone.trim()) {
      toast.error("Supplier phone number is required");
      return;
    }
    setSubmittingInlineSup(true);
    try {
      const res = await platformApi.createSupplier(storeId, {
        name: inlineSupName.trim(),
        phone: inlineSupPhone.trim(),
        active: true,
      });
      toast.success(`Supplier "${inlineSupName.trim()}" added`);
      const newId = res?.id || res?.supplier?.id;
      await loadSuppliers();
      if (newId) {
        setPoSupplierId(newId);
      }
      setShowAddSupplierInline(false);
      setInlineSupName("");
      setInlineSupPhone("");
    } catch (err: any) {
      toast.error(err.message || "Failed to add supplier");
    } finally {
      setSubmittingInlineSup(false);
    }
  };

  const handleApplyFix = async () => {
    if (!storeId || !selectedItem) return;
    const qtyVal = parseFloat(fixQty);
    if (isNaN(qtyVal) || qtyVal <= 0) {
      toast.error("Please enter a valid quantity");
      return;
    }

    setSubmittingFix(true);
    try {
      // In CartPilot, loose goods are stored in grams/ml on backend
      const unitFactor = selectedItem.unit === "g" || selectedItem.unit === "ml" ? 1000 : 1;
      const parsedQty = Math.round(qtyVal * unitFactor);

      await platformApi.fixStock(storeId, {
        product_id: selectedItem.product_id,
        mode: fixMode,
        qty: parsedQty,
        reason: fixMode === "counted" ? "Stock count correction" : fixReason,
      });

      toast.success(`Stock fixed for ${selectedItem.name}`);
      await loadStock();
      setPanelOpen(false);
    } catch (err: any) {
      toast.error(err.message || "Failed to fix stock");
    } finally {
      setSubmittingFix(false);
    }
  };

  const handleBulkPriceSubmit = async () => {
    if (!storeId || selectedProductIds.length === 0) {
      toast.error("No items selected");
      return;
    }
    const val = parseFloat(bulkValue);
    if (isNaN(val) || val <= 0) {
      toast.error("Please enter a valid price/adjustment value");
      return;
    }

    setSubmittingBulk(true);
    try {
      await platformApi.bulkPriceChange(storeId, {
        product_ids: selectedProductIds,
        op: bulkOp,
        value: bulkOp === "pct" ? val : Math.round(val * 100),
        apply_to: bulkApplyTo,
      });
      toast.success(`Updated prices for ${selectedProductIds.length} items`);
      setBulkPriceOpen(false);
      setSelectedProductIds([]);
      await loadStock();
    } catch (err: any) {
      toast.error(err.message || "Bulk price update failed");
    } finally {
      setSubmittingBulk(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-display font-extrabold text-slate-900 tracking-tight">
            Stock & Inventory
          </h1>
          {/* <p className="text-xs sm:text-sm text-slate-500">
            Track quantities, fix discrepancies, manage prices, and control online visibility.
          </p> */}
        </div>

        {isOwnerOrManager && (
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              onClick={() => setAddItemOpen(true)}
              className="h-9 px-3.5 text-xs font-semibold gap-1.5 bg-slate-900 hover:bg-slate-800 text-white rounded-xl shadow-2xs transition-colors"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Add item</span>
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => setCsvImportOpen(true)}
              className="h-9 px-3.5 text-xs font-semibold gap-1.5 bg-white border-slate-200 text-slate-700 hover:bg-slate-50 hover:text-slate-900 rounded-xl shadow-2xs transition-colors"
            >
              <Upload className="w-3.5 h-3.5 text-slate-500" />
              <span>Import Excel/CSV</span>
            </Button>
          </div>
        )}
      </div>

      {/* 9.1 (1) 4 Filter Tiles + Filter Chips */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
        {/* In stock */}
        <button
          type="button"
          onClick={() => setActiveFilter(activeFilter === "in_stock" ? "all" : "in_stock")}
          className={`p-4 rounded-2xl border text-left transition-all ${activeFilter === "in_stock"
              ? "bg-teal-50 border-teal-500 shadow-sm"
              : "bg-white border-slate-200 hover:border-slate-300"
            }`}
        >
          <span className="text-xs font-semibold text-slate-500 block">In stock</span>
          <div className="text-2xl sm:text-3xl font-extrabold text-slate-900 mt-1">
            {tiles.in_stock}
          </div>
          <p className="text-[11px] text-slate-400 mt-0.5">Healthy supply</p>
        </button>

        {/* Running low */}
        <button
          type="button"
          onClick={() => setActiveFilter(activeFilter === "low" ? "all" : "low")}
          className={`p-4 rounded-2xl border text-left transition-all ${activeFilter === "low"
              ? "bg-amber-50 border-amber-500 shadow-sm"
              : "bg-white border-slate-200 hover:border-slate-300"
            }`}
        >
          <span className="text-xs font-semibold text-amber-700 block">Running low</span>
          <div className="text-2xl sm:text-3xl font-extrabold text-amber-900 mt-1">
            {tiles.low}
          </div>
          <p className="text-[11px] text-amber-600/80 mt-0.5">Below reorder point</p>
        </button>

        {/* Out of stock */}
        <button
          type="button"
          onClick={() => setActiveFilter(activeFilter === "out" ? "all" : "out")}
          className={`p-4 rounded-2xl border text-left transition-all ${activeFilter === "out"
              ? "bg-rose-50 border-rose-500 shadow-sm"
              : "bg-white border-slate-200 hover:border-slate-300"
            }`}
        >
          <span className="text-xs font-semibold text-rose-700 block">Out of stock</span>
          <div className="text-2xl sm:text-3xl font-extrabold text-rose-900 mt-1">
            {tiles.out}
          </div>
          <p className="text-[11px] text-rose-600/80 mt-0.5">Zero or negative</p>
        </button>

        {/* Not selling */}
        <button
          type="button"
          onClick={() => setActiveFilter(activeFilter === "not_selling" ? "all" : "not_selling")}
          className={`p-4 rounded-2xl border text-left transition-all ${activeFilter === "not_selling"
              ? "bg-slate-100 border-slate-500 shadow-sm"
              : "bg-white border-slate-200 hover:border-slate-300"
            }`}
        >
          <span className="text-xs font-semibold text-slate-600 block">Not selling</span>
          <div className="text-2xl sm:text-3xl font-extrabold text-slate-900 mt-1">
            {tiles.not_selling}
          </div>
          <p className="text-[11px] text-slate-500 mt-0.5">No sales in 30+ days</p>
        </button>
      </div>

      {/* Filter Chips & Search Bar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setActiveFilter("all")}
            className={`px-3 py-1 rounded-full text-xs font-bold border transition-colors ${activeFilter === "all"
                ? "bg-teal-700 !text-white border-teal-700 shadow-xs"
                : "bg-white text-slate-600 border-slate-200 hover:bg-slate-50"
              }`}
          >
            All items
          </button>
          <button
            type="button"
            onClick={() => setActiveFilter("expiring")}
            className={`px-3 py-1 rounded-full text-xs font-bold border transition-colors ${activeFilter === "expiring"
                ? "bg-amber-600 !text-white border-amber-600 shadow-xs"
                : "bg-white text-slate-600 border-slate-200 hover:bg-slate-50"
              }`}
          >
            Expiring soon ({tiles.expiring || 0})
          </button>
          <button
            type="button"
            onClick={() => setActiveFilter("online_off")}
            className={`px-3 py-1 rounded-full text-xs font-bold border transition-colors ${activeFilter === "online_off"
                ? "bg-slate-700 !text-white border-slate-700 shadow-xs"
                : "bg-white text-slate-600 border-slate-200 hover:bg-slate-50"
              }`}
          >
            Online off
          </button>
          <button
            type="button"
            onClick={() => setActiveFilter("archived")}
            className={`px-3 py-1 rounded-full text-xs font-bold border transition-colors ${activeFilter === "archived"
                ? "bg-slate-700 !text-white border-slate-700 shadow-xs"
                : "bg-white text-slate-600 border-slate-200 hover:bg-slate-50"
              }`}
          >
            Archived {tiles.archived ? `(${tiles.archived})` : ""}
          </button>
        </div>

        <div className="flex items-center gap-2 w-full sm:w-auto">
          <div className="relative flex-1 sm:w-72">
            <Search className="w-4 h-4 absolute left-2.5 top-2.5 text-slate-400" />
            <Input
              placeholder="Search item, brand, barcode..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="pl-8 text-xs h-9 bg-white"
            />
          </div>
          <div className="flex items-center rounded-lg border border-slate-200 bg-white p-0.5 shrink-0 shadow-xs">
            <button
              type="button"
              title="Table View"
              onClick={() => setViewMode("table")}
              className={`p-1.5 rounded-md text-xs transition-colors ${viewMode === "table" ? "bg-teal-700 !text-white shadow-xs" : "text-slate-500 hover:text-slate-900"
                }`}
            >
              <LayoutList className="w-4 h-4" />
            </button>
            <button
              type="button"
              title="Cards View"
              onClick={() => setViewMode("cards")}
              className={`p-1.5 rounded-md text-xs transition-colors ${viewMode === "cards" ? "bg-teal-700 !text-white shadow-xs" : "text-slate-500 hover:text-slate-900"
                }`}
            >
              <LayoutGrid className="w-4 h-4" />
            </button>
          </div>
        </div>
      </div>

      {/* 9.1 (3) Items Section (Table View by Default) */}
      {loading ? (
        <div className="space-y-2">
          {[1, 2, 3, 4, 5, 6, 7].map((n) => (
            <div key={n} className="h-14 bg-white rounded-xl border border-slate-200 animate-pulse" />
          ))}
        </div>
      ) : items.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-2xl p-12 text-center max-w-md mx-auto my-6 space-y-2 shadow-sm">
          <Package className="w-10 h-10 text-slate-300 mx-auto" />
          <h3 className="font-bold text-slate-900">No items match your filter</h3>
          <p className="text-xs text-slate-500">
            Try clearing the search query or selecting "All items".
          </p>
        </div>
      ) : viewMode === "table" ? (
        <div className="space-y-3">
          {/* Desktop Table View (Scrollable with Sticky Header) */}
          <div className="hidden md:block bg-white border border-slate-200 rounded-2xl shadow-sm overflow-hidden">
            <div ref={tableContainerRef} className="overflow-x-auto max-h-[580px] overflow-y-auto relative scrollbar-thin">
              <table className="w-full text-sm text-left border-collapse min-w-[620px]">
                <thead className="sticky top-0 z-20 bg-slate-50/95 backdrop-blur-xs text-[11px] font-semibold uppercase tracking-wider text-slate-500 border-b border-slate-200 shadow-2xs">
                  <tr>
                    <th className="py-3 px-3 w-10 text-center">
                      <Checkbox
                        checked={isAllSelected}
                        onCheckedChange={toggleSelectAll}
                        aria-label="Select all items"
                      />
                    </th>
                    <th className="py-3 px-4 font-semibold">Item & Brand</th>
                    <th className="py-3 px-3 font-semibold">SKU</th>
                    <th className="py-3 px-3 font-semibold text-right">In Stock</th>
                    <th className="py-3 px-3 font-semibold text-right">Counter Price</th>
                    <th className="py-3 px-3 font-semibold text-center">Online</th>
                    <th className="py-3 px-4 font-semibold text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {items.map((it) => {
                    const isSelected = selectedProductIds.includes(it.product_id);
                    const isLoose = it.unit === "g" || it.unit === "ml";
                    const unitLabel = isLoose ? (it.unit === "g" ? "kg" : "L") : "pc";

                    return (
                      <tr
                        key={it.product_id}
                        onClick={() => openItemPanel(it)}
                        className={`group hover:bg-slate-50/80 cursor-pointer transition-colors ${isSelected ? "bg-teal-50/40" : ""
                          }`}
                      >
                        <td className="py-3 px-3 text-center" onClick={(e) => e.stopPropagation()}>
                          <Checkbox
                            checked={isSelected}
                            onCheckedChange={() => toggleSelectItem(it.product_id)}
                            aria-label={`Select ${it.name}`}
                          />
                        </td>
                        <td className="py-3 px-4 min-w-[200px]">
                          <div className="font-bold text-slate-900 group-hover:text-teal-700 transition-colors line-clamp-1">
                            {it.name}
                          </div>
                          <div className="flex items-center gap-1.5 mt-0.5">
                            {it.brand && (
                              <span className="text-xs text-slate-400 font-medium">
                                {it.brand}
                              </span>
                            )}
                            {it.ean && (
                              <span className="text-[10px] text-slate-400 font-mono">
                                · EAN: {it.ean}
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="py-3 px-3 whitespace-nowrap">
                          {it.sku ? (
                            <span className="inline-flex items-center font-mono text-xs font-semibold text-teal-900 bg-teal-50 border border-teal-200/80 px-2 py-0.5 rounded shadow-xs">
                              {it.sku}
                            </span>
                          ) : (
                            <span className="text-slate-300 text-xs">—</span>
                          )}
                        </td>
                        <td className="py-3 px-3 text-right whitespace-nowrap">
                          <div className="font-extrabold font-mono text-sm text-slate-900">
                            {formatQty(it.on_hand, it.unit)}
                          </div>
                        </td>
                        <td className="py-3 px-3 text-right whitespace-nowrap">
                          <div className="font-mono font-bold text-slate-900">
                            {rupees(it.price_paise)} / {unitLabel}
                          </div>
                        </td>
                        <td className="py-3 px-3 text-center whitespace-nowrap">
                          <div
                            onClick={(e) => e.stopPropagation()}
                            className="inline-flex items-center gap-1.5"
                          >
                            <Switch
                              checked={Boolean(it.listed)}
                              disabled={!isOwnerOrManager}
                              onCheckedChange={() => handleToggleOnline(it)}
                              className="data-[state=checked]:bg-teal-700"
                            />
                            <span className="text-[11px] font-semibold text-slate-600">
                              {it.listed ? "Online" : "Off"}
                            </span>
                          </div>
                        </td>
                        <td className="py-3 px-4 text-right whitespace-nowrap">
                          <Button
                            variant="ghost"
                            size="sm"
                            className="h-7 px-2.5 text-xs font-semibold text-slate-600 hover:text-slate-900 gap-1"
                            onClick={(e) => {
                              e.stopPropagation();
                              openItemPanel(it);
                            }}
                          >
                            <Edit className="w-3.5 h-3.5" />
                            Edit
                          </Button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {/* Mobile Fallback Card Rows (Scrollable on small screens) */}
          <div className="md:hidden bg-white border border-slate-200 rounded-2xl shadow-sm divide-y divide-slate-100 max-h-[540px] overflow-y-auto">
            {items.map((it) => {
              const isOutOfStock = it.on_hand <= 0;
              const isLow =
                it.availability_state === "few_left" ||
                (it.on_hand > 0 &&
                  it.on_hand < (it.unit === "g" || it.unit === "ml" ? 5000 : 10));
              return (
                <div
                  key={it.product_id}
                  onClick={() => openItemPanel(it)}
                  className="p-3.5 hover:bg-slate-50/80 cursor-pointer flex flex-col justify-between gap-2.5 transition-colors"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="font-bold text-sm text-slate-900 truncate">
                          {it.name}
                        </span>
                        {it.brand && (
                          <span className="text-[11px] text-slate-400 font-medium shrink-0">
                            ({it.brand})
                          </span>
                        )}
                      </div>
                      {it.sku && (
                        <div className="mt-0.5">
                          <span className="inline-flex items-center font-mono text-[11px] font-semibold text-teal-850 bg-teal-50 border border-teal-200/60 px-1.5 py-0.2 rounded">
                            {it.sku}
                          </span>
                        </div>
                      )}
                    </div>
                    <div className="text-right shrink-0">
                      <div className="text-sm font-extrabold font-mono text-slate-900">
                        {formatQty(it.on_hand, it.unit)}
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center justify-between pt-1 border-t border-slate-50 text-xs">
                    <div className="flex flex-wrap items-center gap-2 text-slate-500">
                      <span className="font-mono font-bold text-slate-700">
                        {it.unit === "g" || it.unit === "ml"
                          ? `${rupees(it.price_paise)} / ${it.unit === "g" ? "kg" : "L"}`
                          : `${rupees(it.price_paise)} / pc`}
                      </span>
                    </div>

                    <div
                      onClick={(e) => e.stopPropagation()}
                      className="flex items-center gap-1.5"
                    >
                      <Switch
                        checked={Boolean(it.listed)}
                        disabled={!isOwnerOrManager}
                        onCheckedChange={() => handleToggleOnline(it)}
                        className="data-[state=checked]:bg-teal-700"
                      />
                      <span className="text-xs font-semibold text-slate-600">
                        {it.listed ? "Online" : "Off"}
                      </span>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      ) : (
        /* Cards View (Scrollable) */
        <div className="bg-white border border-slate-200 rounded-2xl shadow-sm divide-y divide-slate-100 max-h-[580px] overflow-y-auto">
          {items.map((it) => {
            return (
              <div
                key={it.product_id}
                onClick={() => openItemPanel(it)}
                className="p-3.5 sm:px-5 hover:bg-slate-50/80 cursor-pointer flex flex-col sm:flex-row sm:items-center justify-between gap-3 transition-colors"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="font-bold text-sm text-slate-900 truncate">{it.name}</span>
                    {it.brand && (
                      <span className="text-[11px] text-slate-400 font-medium shrink-0">
                        ({it.brand})
                      </span>
                    )}
                  </div>
                  {it.sku && (
                    <div className="mt-0.5">
                      <span className="inline-flex items-center font-mono text-[11px] font-semibold text-teal-850 bg-teal-50 border border-teal-200/60 px-1.5 py-0.2 rounded">
                        {it.sku}
                      </span>
                    </div>
                  )}
                  <div className="flex flex-wrap items-center gap-2 mt-1 text-xs text-slate-500">
                    <span className="font-mono font-bold text-slate-700">
                      {it.unit === "g" || it.unit === "ml"
                        ? `${rupees(it.price_paise)} / ${it.unit === "g" ? "kg" : "L"}`
                        : `${rupees(it.price_paise)} / pc`}
                    </span>
                  </div>
                </div>

                <div className="flex items-center justify-between sm:justify-end gap-4 shrink-0">
                  <div className="text-right">
                    <div className="text-sm font-extrabold font-mono text-slate-900">
                      {formatQty(it.on_hand, it.unit)}
                    </div>
                  </div>

                  <div
                    onClick={(e) => e.stopPropagation()}
                    className="flex items-center gap-2 pl-3 border-l border-slate-100"
                    title={isOwnerOrManager ? "Toggle online shop visibility" : "Requires manager access"}
                  >
                    <Switch
                      checked={Boolean(it.listed)}
                      disabled={!isOwnerOrManager}
                      onCheckedChange={() => handleToggleOnline(it)}
                      className="data-[state=checked]:bg-teal-700"
                    />
                    <span className="text-xs font-semibold text-slate-600 hidden sm:inline">
                      {it.listed ? "Online" : "Off"}
                    </span>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Pagination & Count Controls */}
      {!loading && totalItems > 0 && (() => {
        const totalPages = Math.max(1, Math.ceil(totalItems / pageSize));
        const handlePageChange = (newPage: number) => {
          const target = Math.max(1, Math.min(newPage, totalPages));
          setPage(target);
          tableContainerRef.current?.scrollTo({ top: 0, behavior: "smooth" });
        };

        const getPageNumbers = () => {
          const pages: (number | string)[] = [];
          if (totalPages <= 7) {
            for (let i = 1; i <= totalPages; i++) pages.push(i);
          } else {
            pages.push(1);
            if (page > 3) pages.push("...");
            const start = Math.max(2, page - 1);
            const end = Math.min(totalPages - 1, page + 1);
            for (let i = start; i <= end; i++) {
              if (!pages.includes(i)) pages.push(i);
            }
            if (page < totalPages - 2) pages.push("...");
            if (!pages.includes(totalPages)) pages.push(totalPages);
          }
          return pages;
        };

        return (
          <div className="flex flex-col sm:flex-row items-center justify-between gap-3 px-4 py-3 bg-white border border-slate-200 rounded-2xl shadow-xs text-xs text-slate-600">
            <div className="flex flex-wrap items-center gap-3">
              <span>
                Showing{" "}
                <span className="font-bold text-slate-900">
                  {(page - 1) * pageSize + 1}–{Math.min(page * pageSize, totalItems)}
                </span>{" "}
                of <span className="font-bold text-slate-900">{totalItems}</span> items
              </span>
              <div className="flex items-center gap-1.5 pl-3 border-l border-slate-200">
                <span className="text-slate-400">Rows:</span>
                <select
                  value={pageSize}
                  onChange={(e) => {
                    setPageSize(Number(e.target.value));
                    setPage(1);
                    tableContainerRef.current?.scrollTo({ top: 0, behavior: "smooth" });
                  }}
                  className="h-7 rounded-md border border-slate-200 bg-white px-2 py-0 text-xs font-semibold text-slate-700 cursor-pointer hover:border-slate-300"
                >
                  <option value={20}>20</option>
                  <option value={50}>50</option>
                  <option value={100}>100</option>
                  <option value={200}>200</option>
                </select>
              </div>
            </div>

            <div className="flex items-center gap-1">
              <Button
                variant="outline"
                size="sm"
                className="h-8 w-8 p-0 text-xs font-semibold"
                title="First Page"
                disabled={page <= 1 || loading}
                onClick={() => handlePageChange(1)}
              >
                <ChevronsLeft className="w-3.5 h-3.5" />
              </Button>

              <Button
                variant="outline"
                size="sm"
                className="h-8 px-2 text-xs font-semibold gap-1"
                disabled={page <= 1 || loading}
                onClick={() => handlePageChange(page - 1)}
              >
                <ChevronLeft className="w-3.5 h-3.5" />
                Prev
              </Button>

              <div className="hidden sm:flex items-center gap-1 mx-1">
                {getPageNumbers().map((pNum, idx) => {
                  if (pNum === "...") {
                    return (
                      <span key={`ellipsis-${idx}`} className="px-1 text-slate-400 font-bold">
                        …
                      </span>
                    );
                  }
                  const num = pNum as number;
                  const isActive = num === page;
                  return (
                    <Button
                      key={num}
                      variant={isActive ? "default" : "outline"}
                      size="sm"
                      onClick={() => handlePageChange(num)}
                      className={`h-8 w-8 p-0 text-xs font-bold rounded-lg transition-all ${isActive
                          ? "bg-teal-700 !text-white shadow-xs"
                          : "text-slate-700 hover:bg-slate-100"
                        }`}
                    >
                      {num}
                    </Button>
                  );
                })}
              </div>

              <span className="sm:hidden px-2 text-xs font-bold text-slate-700">
                {page} / {totalPages}
              </span>

              <Button
                variant="outline"
                size="sm"
                className="h-8 px-2 text-xs font-semibold gap-1"
                disabled={page >= totalPages || loading}
                onClick={() => handlePageChange(page + 1)}
              >
                Next
                <ChevronRight className="w-3.5 h-3.5" />
              </Button>

              <Button
                variant="outline"
                size="sm"
                className="h-8 w-8 p-0 text-xs font-semibold"
                title="Last Page"
                disabled={page >= totalPages || loading}
                onClick={() => handlePageChange(totalPages)}
              >
                <ChevronsRight className="w-3.5 h-3.5" />
              </Button>
            </div>
          </div>
        );
      })()}

      {/* Floating Bulk Selection Action Bar */}
      {selectedProductIds.length > 0 && (
        <div className="sticky bottom-4 z-20 flex items-center justify-between gap-3 px-4 py-2.5 bg-slate-900 text-white rounded-xl shadow-xl animate-in fade-in slide-in-from-bottom-2">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-emerald-400" />
            <span className="text-xs font-semibold">
              {selectedProductIds.length} item{selectedProductIds.length === 1 ? "" : "s"} selected
            </span>
          </div>
          <div className="flex items-center gap-2">
            <Button
              size="sm"
              variant="ghost"
              className="h-7 text-xs text-slate-300 hover:text-white"
              onClick={() => setSelectedProductIds([])}
            >
              Clear selection
            </Button>
            {isOwnerOrManager && (
              <Button
                size="sm"
                className="h-7 text-xs font-bold bg-emerald-500 hover:bg-emerald-600 text-white gap-1"
                onClick={() => setBulkPriceOpen(true)}
              >
                <DollarSign className="w-3.5 h-3.5" />
                Change prices ({selectedProductIds.length})
              </Button>
            )}
          </div>
        </div>
      )}

      {/* 9.1 (4) Item Panel Dialog Modal */}
      <Dialog open={panelOpen} onOpenChange={setPanelOpen}>
        <DialogContent className="w-full sm:max-w-2xl max-h-[88vh] p-0 flex flex-col overflow-hidden">
          <DialogHeader className="p-4 sm:p-5 border-b border-slate-200 bg-slate-50/80 shrink-0">
            <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3 pr-8">
              <div className="min-w-0">
                <DialogTitle className="text-base sm:text-lg font-bold text-slate-900 truncate">
                  {selectedItem?.name}
                </DialogTitle>
                <div className="flex flex-wrap items-center gap-2 pt-1 text-xs text-slate-500">
                  {selectedItem?.brand && (
                    <span className="font-semibold text-slate-700">{selectedItem.brand}</span>
                  )}
                  {selectedItem?.category_name && (
                    <>
                      <span>·</span>
                      <span className="bg-slate-100 text-slate-700 px-2 py-0.5 rounded-md font-semibold border border-slate-200">
                        {selectedItem.category_name}
                      </span>
                    </>
                  )}
                  {selectedItem?.sku && (
                    <>
                      <span>·</span>
                      <span className="font-mono text-teal-900 bg-teal-50 border border-teal-200/80 px-2 py-0.5 rounded font-bold">
                        {selectedItem.sku}
                      </span>
                    </>
                  )}
                </div>
              </div>
            </div>

            {/* Summary Highlights Strip (Category, In Stock & Expiry, Counter & MRP, Online Price, Cost Price) */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-3 border-t border-slate-200/80 mt-3 text-xs">
              {/* Category */}
              <div className="bg-white p-2.5 rounded-xl border border-slate-200">
                <span className="text-[10px] text-slate-400 font-bold uppercase tracking-wider block">Category</span>
                <span className="font-bold text-slate-800 text-xs block truncate mt-0.5">
                  {selectedItem?.category_name || "General"}
                </span>
                <span className="text-[10px] text-slate-400 font-medium block mt-0.5">
                  {selectedItem?.brand || "Brand: —"}
                </span>
              </div>

              {/* In Stock & Expiry */}
              <div className="bg-white p-2.5 rounded-xl border border-slate-200">
                <span className="text-[10px] text-slate-400 font-bold uppercase tracking-wider block">In Stock</span>
                <div className="flex items-center gap-1.5 mt-0.5">
                  <span className="font-extrabold font-mono text-slate-900 text-sm">
                    {selectedItem ? formatQty(selectedItem.on_hand, selectedItem.unit) : "—"}
                  </span>
                  <span
                    className={`text-[9px] font-bold px-1.5 py-0.5 rounded-full ${(selectedItem?.on_hand || 0) <= 0
                        ? "bg-rose-100 text-rose-800"
                        : (selectedItem?.on_hand || 0) < 10
                          ? "bg-amber-100 text-amber-900"
                          : "bg-emerald-100 text-emerald-800"
                      }`}
                  >
                    {(selectedItem?.on_hand || 0) <= 0 ? "Out" : (selectedItem?.on_hand || 0) < 10 ? "Low" : "In stock"}
                  </span>
                </div>
                {selectedItem?.nearest_expiry && (
                  <span className="text-[10px] font-semibold text-amber-800 bg-amber-50 border border-amber-200/70 px-1 py-0.2 rounded inline-block mt-1">
                    Exp: {String(selectedItem.nearest_expiry).slice(0, 10)}
                  </span>
                )}
              </div>

              {/* Counter Price & MRP */}
              <div className="bg-white p-2.5 rounded-xl border border-slate-200">
                <span className="text-[10px] text-slate-400 font-bold uppercase block tracking-wider">Counter Price</span>
                <span className="font-extrabold font-mono text-slate-900 text-sm block mt-0.5">
                  {selectedItem ? rupees(selectedItem.price_paise) : "—"}
                </span>
                {selectedItem?.mrp_paise > 0 && (
                  <span className="text-[10px] text-slate-400 line-through block mt-0.5">
                    MRP {rupees(selectedItem.mrp_paise)}
                  </span>
                )}
              </div>

              {/* Online Price & Cost Price */}
              <div className="bg-white p-2.5 rounded-xl border border-slate-200">
                <span className="text-[10px] text-slate-400 font-bold uppercase block tracking-wider">Online & Cost</span>
                <div className="flex items-center justify-between mt-0.5">
                  <span className="text-[11px] text-slate-500">Online:</span>
                  <span className="font-bold font-mono text-slate-900 text-xs">
                    {selectedItem?.online_price_paise ? rupees(selectedItem.online_price_paise) : (selectedItem ? rupees(selectedItem.price_paise) : "—")}
                  </span>
                </div>
                {isOwnerOrManager && (
                  <div className="flex items-center justify-between mt-0.5">
                    <span className="text-[11px] text-slate-500">Cost:</span>
                    <span className="font-bold font-mono text-slate-700 text-xs">
                      {selectedItem?.cost_paise != null ? rupees(selectedItem.cost_paise) : "—"}
                    </span>
                  </div>
                )}
              </div>
            </div>
          </DialogHeader>

          <Tabs value={panelTab} onValueChange={(v) => setPanelTab(v as any)} className="flex-1 flex flex-col overflow-hidden">
            <TabsList className="grid grid-cols-3 mx-4 mt-3 bg-slate-100 rounded-xl p-1">
              <TabsTrigger
                value="prices"
                className="text-xs font-bold gap-1.5 data-[state=active]:bg-white data-[state=active]:text-slate-900 data-[state=active]:shadow-xs"
              >
                <Tag className="w-3.5 h-3.5 text-slate-500" />
                <span>Prices</span>
              </TabsTrigger>
              <TabsTrigger
                value="purchase"
                className="text-xs font-bold gap-1.5 data-[state=active]:bg-white data-[state=active]:text-slate-900 data-[state=active]:shadow-xs"
              >
                <ShoppingCart className="w-3.5 h-3.5 text-slate-500" />
                <span>Restock</span>
              </TabsTrigger>
              <TabsTrigger
                value="photos"
                onClick={() => {
                  if (storeId) {
                    platformApi
                      .posVisionStatus(storeId)
                      .then((r) => setVisionRefCounts(r?.by_product || {}))
                      .catch(() => {});
                  }
                }}
                className="text-xs font-bold gap-1.5 data-[state=active]:bg-white data-[state=active]:text-slate-900 data-[state=active]:shadow-xs"
              >
                <Camera className="w-3.5 h-3.5 text-slate-500" />
                <span>Photos ({selectedItem ? visionRefCounts[selectedItem.product_id] ?? 0 : 0})</span>
              </TabsTrigger>
            </TabsList>

            {/* TAB: Change Prices */}
            <TabsContent value="prices" className="flex-1 overflow-y-auto p-4 space-y-4">
              {itemSkuInfo && (
                <div className="p-3 bg-slate-50 border border-slate-200 rounded-xl space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold text-slate-800 flex items-center gap-1.5">
                      <Barcode className="w-3.5 h-3.5 text-slate-700" />
                      Product Family & SKU
                    </span>
                    {itemSkuInfo.status && (
                      <span className="text-[10px] uppercase font-bold tracking-wider px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-800">
                        {itemSkuInfo.status}
                      </span>
                    )}
                  </div>
                  <div className="grid grid-cols-2 gap-2 text-xs">
                    <div>
                      <span className="text-[10px] text-slate-400 block">Family Name</span>
                      <span className="font-medium text-slate-800">{itemSkuInfo.family_name || "—"}</span>
                    </div>
                    <div>
                      <span className="text-[10px] text-slate-400 block">Category Code & Variant</span>
                      <span className="font-mono text-slate-800">
                        {itemSkuInfo.category_code || "—"} / {itemSkuInfo.variant || "—"}
                      </span>
                    </div>
                  </div>
                </div>
              )}

              <div className="space-y-3">
                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <Label className="text-xs font-bold text-slate-700">Counter price (₹)</Label>
                    <Input
                      type="number"
                      step="0.01"
                      disabled={!isOwnerOrManager}
                      value={editPriceRupees}
                      onChange={(e) => setEditPriceRupees(e.target.value)}
                      className="text-xs font-mono font-bold"
                    />
                  </div>
                  <div className="space-y-1">
                    <Label className="text-xs font-bold text-slate-700">Online price (₹)</Label>
                    <Input
                      type="number"
                      step="0.01"
                      disabled={!isOwnerOrManager}
                      value={editOnlinePriceRupees}
                      onChange={(e) => setEditOnlinePriceRupees(e.target.value)}
                      className="text-xs font-mono"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <Label className="text-xs font-bold text-slate-700">MRP (₹)</Label>
                    <Input
                      type="number"
                      step="0.01"
                      disabled={!isOwnerOrManager}
                      value={editMrpRupees}
                      onChange={(e) => setEditMrpRupees(e.target.value)}
                      className="text-xs font-mono"
                    />
                  </div>
                  {isOwnerOrManager && (
                    <div className="space-y-1">
                      <Label className="text-xs font-bold text-slate-700">
                        Cost price (₹{selectedItem?.unit === "ml" ? "/L" : selectedItem?.unit === "g" ? "/kg" : ""})
                      </Label>
                      <Input
                        type="number"
                        step="0.01"
                        value={editCostRupees}
                        onChange={(e) => setEditCostRupees(e.target.value)}
                        placeholder="Wholesale cost"
                        className="text-xs font-mono"
                      />
                    </div>
                  )}
                </div>

                {/* Profit Margin Indicator */}
                {(() => {
                  const counter = parseFloat(editPriceRupees || "0");
                  const cost = parseFloat(editCostRupees || "0");
                  if (counter > 0 && cost > 0) {
                    const marginAmt = counter - cost;
                    const marginPct = ((marginAmt / counter) * 100).toFixed(1);
                    return (
                      <div className="flex items-center justify-between text-xs px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl">
                        <span className="text-slate-500 font-medium">Estimated Gross Margin:</span>
                        <span className={`font-mono font-bold ${marginAmt >= 0 ? "text-emerald-700" : "text-rose-600"}`}>
                          ₹{marginAmt.toFixed(2)} ({marginPct}%)
                        </span>
                      </div>
                    );
                  }
                  return null;
                })()}

                <div className="flex items-center justify-between p-3 bg-slate-50 border border-slate-200 rounded-xl">
                  <div>
                    <span className="text-xs font-bold text-slate-900 block">Show in online shop</span>
                    <span className="text-[11px] text-slate-500">Allow shoppers to buy online</span>
                  </div>
                  <Switch
                    checked={editListed}
                    disabled={!isOwnerOrManager}
                    onCheckedChange={setEditListed}
                    className="data-[state=checked]:bg-slate-900"
                  />
                </div>

                {isOwnerOrManager && (
                  <div className="space-y-3 p-3 border border-slate-200 rounded-xl">
                    <div className="grid grid-cols-2 gap-3">
                      <div className="space-y-1">
                        <Label className="text-xs font-bold text-slate-700">
                          Keep back for counter ({selectedItem?.unit === "g" ? "kg" : selectedItem?.unit === "ml" ? "L" : "pcs"})
                        </Label>
                        <Input
                          type="number"
                          step="0.5"
                          placeholder="Shop default"
                          value={editBuffer}
                          onChange={(e) => setEditBuffer(e.target.value)}
                          className="text-xs font-mono"
                        />
                      </div>
                      <div className="space-y-1">
                        <Label className="text-xs font-bold text-slate-700">
                          Max sold online ({selectedItem?.unit === "g" ? "kg" : selectedItem?.unit === "ml" ? "L" : "pcs"})
                        </Label>
                        <Input
                          type="number"
                          placeholder="No limit"
                          value={editMaxOnline}
                          onChange={(e) => setEditMaxOnline(e.target.value)}
                          className="text-xs font-mono"
                        />
                      </div>
                    </div>
                    {(selectedItem?.unit === "g" || selectedItem?.unit === "ml") && (
                      <>
                        <div className="space-y-1">
                          <Label className="text-xs font-bold text-slate-700">Pack sizes sold online (kg, comma separated)</Label>
                          <Input
                            placeholder="e.g. 0.5, 1, 5"
                            value={editPacksKg}
                            onChange={(e) => setEditPacksKg(e.target.value)}
                            className="text-xs font-mono"
                          />
                        </div>
                        <div className="space-y-1">
                          <Label className="text-xs font-bold text-slate-700">Counter quick-weight buttons (kg)</Label>
                          <Input
                            placeholder="e.g. 0.25, 0.5, 1, 2"
                            value={editQuickKg}
                            onChange={(e) => setEditQuickKg(e.target.value)}
                            className="text-xs font-mono"
                          />
                        </div>
                      </>
                    )}
                  </div>
                )}

                {isOwnerOrManager && (
                  <Button
                    onClick={handleSaveDetails}
                    disabled={savingDetails}
                    className="w-full bg-slate-900 hover:bg-slate-800 text-white font-bold text-xs h-9.5 mt-2 rounded-xl transition-colors"
                  >
                    Save Changes
                  </Button>
                )}

                {/* Quick Restock Link */}
                <div className="pt-2 text-center">
                  <button
                    type="button"
                    onClick={() => setPanelTab("purchase")}
                    className="text-xs text-slate-500 hover:text-slate-900 font-semibold underline underline-offset-4 transition-colors"
                  >
                    Need to restock this item? Create a Purchase Order →
                  </button>
                </div>

                {isOwnerOrManager && selectedItem && (
                  <div className="pt-3 border-t mt-3">
                    {selectedItem.active === false ? (
                      <Button
                        type="button"
                        variant="outline"
                        onClick={async () => {
                          try {
                            await platformApi.restoreProduct(storeId, selectedItem.product_id);
                            toast.success(`Restored "${selectedItem.name}" to active stock`);
                            setPanelOpen(false);
                            loadStock();
                          } catch (err: any) {
                            toast.error(err.message || "Failed to restore");
                          }
                        }}
                        className="w-full text-xs font-semibold text-emerald-700 border-emerald-300 hover:bg-emerald-50 rounded-xl"
                      >
                        <RotateCcw className="w-3.5 h-3.5 mr-1.5" /> Restore to Active Stock
                      </Button>
                    ) : (
                      <Button
                        type="button"
                        variant="outline"
                        onClick={() => {
                          setArchivingItem(selectedItem);
                          setArchiveDialogOpen(true);
                        }}
                        className="w-full text-xs font-semibold text-rose-700 border-rose-200 hover:bg-rose-50 rounded-xl"
                      >
                        <Archive className="w-3.5 h-3.5 mr-1.5" /> Stop selling (archive)
                      </Button>
                    )}
                  </div>
                )}
              </div>
            </TabsContent>

            {/* TAB: Create Purchase Order */}
            <TabsContent value="purchase" className="flex-1 overflow-y-auto p-4 space-y-4">
              {poSuccessOrder ? (
                <div className="p-6 text-center space-y-3 bg-emerald-50/70 border border-emerald-200 rounded-2xl">
                  <div className="w-12 h-12 bg-emerald-100 text-emerald-700 rounded-full flex items-center justify-center mx-auto shadow-xs">
                    <CheckCircle2 className="w-6 h-6" />
                  </div>
                  <div>
                    <h4 className="font-bold text-slate-900 text-base">Purchase Order Placed!</h4>
                    <p className="text-xs text-slate-600 mt-1">
                      Ordered <strong>{formatQty(poSuccessOrder.qty, poSuccessOrder.unit)}</strong> of{" "}
                      <strong>{selectedItem?.name}</strong> from <strong>{poSuccessOrder.supplierName}</strong>.
                    </p>
                    <div className="inline-block mt-2 font-mono font-bold text-sm text-emerald-800 bg-emerald-100/60 px-3 py-1 rounded-lg">
                      Total Order Value: {rupees(poSuccessOrder.totalAmount * 100)}
                    </div>
                  </div>
                  <div className="flex items-center justify-center gap-2 pt-2">
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => setPoSuccessOrder(null)}
                      className="text-xs font-semibold bg-white border-slate-200 rounded-xl"
                    >
                      Place Another Order
                    </Button>
                    <Button
                      size="sm"
                      onClick={() => {
                        setPanelOpen(false);
                        window.location.href = "/store-admin/buying";
                      }}
                      className="text-xs font-semibold bg-slate-900 hover:bg-slate-800 text-white gap-1.5 rounded-xl"
                    >
                      <span>View in Buying & Orders</span>
                      <ExternalLink className="w-3.5 h-3.5" />
                    </Button>
                  </div>
                </div>
              ) : (
                <div className="space-y-4">
                  {/* Item Restock Context Banner */}
                  <div className="p-3 bg-slate-50 border border-slate-200 rounded-xl flex items-center justify-between text-xs">
                    <div>
                      <span className="text-[10px] uppercase font-bold text-slate-400 block tracking-wider">
                        Ordering Item
                      </span>
                      <span className="font-bold text-slate-900 text-sm block">
                        {selectedItem?.name}
                      </span>
                      {selectedItem?.sku && (
                        <span className="font-mono text-[10px] text-teal-800 bg-teal-50 border border-teal-200/60 px-1.5 py-0.2 rounded inline-block mt-0.5">
                          {selectedItem.sku}
                        </span>
                      )}
                    </div>
                    <div className="text-right">
                      <span className="text-[10px] uppercase font-bold text-slate-400 block tracking-wider">
                        Current Stock
                      </span>
                      <span className="font-extrabold font-mono text-slate-900 text-sm">
                        {selectedItem ? formatQty(selectedItem.on_hand, selectedItem.unit) : "—"}
                      </span>
                    </div>
                  </div>

                  {/* Choose Supplier */}
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between">
                      <Label className="text-xs font-bold text-slate-700">Select Supplier</Label>
                      <button
                        type="button"
                        onClick={() => setShowAddSupplierInline((v) => !v)}
                        className="text-[11px] font-semibold text-slate-600 hover:text-slate-900 underline"
                      >
                        {showAddSupplierInline ? "Cancel Add Supplier" : "+ Add new supplier"}
                      </button>
                    </div>

                    {showAddSupplierInline ? (
                      <div className="p-3 bg-slate-50 border border-slate-200 rounded-xl space-y-2">
                        <span className="text-[11px] font-bold text-slate-800 block">Quick Add Supplier</span>
                        <div className="grid grid-cols-2 gap-2">
                          <Input
                            placeholder="Supplier / Agency Name"
                            value={inlineSupName}
                            onChange={(e) => setInlineSupName(e.target.value)}
                            className="text-xs bg-white"
                          />
                          <Input
                            placeholder="Phone (e.g. 9811234501)"
                            value={inlineSupPhone}
                            onChange={(e) => setInlineSupPhone(e.target.value)}
                            className="text-xs bg-white"
                          />
                        </div>
                        <Button
                          size="sm"
                          type="button"
                          onClick={handleAddInlineSupplier}
                          disabled={submittingInlineSup}
                          className="h-8 text-xs bg-slate-900 hover:bg-slate-800 text-white font-semibold rounded-lg w-full"
                        >
                          Save & Select Supplier
                        </Button>
                      </div>
                    ) : (
                      <select
                        value={poSupplierId}
                        onChange={(e) => setPoSupplierId(e.target.value)}
                        className="w-full h-9 rounded-xl border border-slate-200 px-3 text-xs bg-white font-medium text-slate-800 focus:outline-none focus:ring-1 focus:ring-slate-400"
                      >
                        <option value="">-- Choose Supplier --</option>
                        {suppliersList.map((s) => (
                          <option key={s.id} value={s.id}>
                            {s.name} {s.phone ? `(${s.phone})` : ""}
                          </option>
                        ))}
                      </select>
                    )}
                  </div>

                  {/* Quantity to Order */}
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between">
                      <Label className="text-xs font-bold text-slate-700">
                        Order Quantity ({selectedItem?.unit === "g" ? "kg" : selectedItem?.unit === "ml" ? "L" : "pcs"})
                      </Label>
                      <div className="flex items-center gap-1">
                        {[10, 25, 50, 100].map((preset) => (
                          <button
                            key={preset}
                            type="button"
                            onClick={() => setPoQty(String(preset))}
                            className={`px-2 py-0.5 text-[10px] font-semibold rounded border transition-colors ${poQty === String(preset)
                                ? "bg-teal-700 !text-white border-teal-700"
                                : "bg-white text-slate-600 border-slate-200 hover:bg-slate-50"
                              }`}
                          >
                            +{preset}
                          </button>
                        ))}
                      </div>
                    </div>
                    <Input
                      type="number"
                      step="any"
                      value={poQty}
                      onChange={(e) => setPoQty(e.target.value)}
                      placeholder="e.g. 20"
                      className="text-xs font-mono font-bold"
                    />
                  </div>

                  {/* Unit Cost Price (₹) */}
                  <div className="space-y-1.5">
                    <Label className="text-xs font-bold text-slate-700">
                      Agreed Unit Purchase Price (₹{selectedItem?.unit === "g" ? "/kg" : selectedItem?.unit === "ml" ? "/L" : "/pc"})
                    </Label>
                    <Input
                      type="number"
                      step="0.01"
                      value={poUnitCostRupees}
                      onChange={(e) => setPoUnitCostRupees(e.target.value)}
                      placeholder="e.g. 150"
                      className="text-xs font-mono font-bold"
                    />
                  </div>

                  {/* Order Total Highlight */}
                  {(() => {
                    const q = parseFloat(poQty || "0");
                    const u = parseFloat(poUnitCostRupees || "0");
                    const totalVal = q > 0 && u > 0 ? q * u : 0;
                    return (
                      <div className="p-3 bg-slate-50 border border-slate-200 rounded-xl flex items-center justify-between text-xs">
                        <span className="font-semibold text-slate-600">Total Purchase Value:</span>
                        <span className="font-extrabold font-mono text-slate-900 text-sm">
                          {rupees(Math.round(totalVal * 100))}
                        </span>
                      </div>
                    );
                  })()}

                  {/* Notes */}
                  <div className="space-y-1.5">
                    <Label className="text-xs font-bold text-slate-700">Notes / Remarks (Optional)</Label>
                    <Input
                      value={poNotes}
                      onChange={(e) => setPoNotes(e.target.value)}
                      placeholder="e.g. Urgent restock, deliver tomorrow morning"
                      className="text-xs"
                    />
                  </div>

                  {/* Action Buttons */}
                  <div className="grid grid-cols-2 gap-2 pt-2">
                    <Button
                      type="button"
                      onClick={() => handleCreatePurchaseOrder(false)}
                      disabled={submittingPo || !poSupplierId}
                      className="bg-slate-900 hover:bg-slate-800 text-white font-bold text-xs h-9.5 rounded-xl transition-colors"
                    >
                      Create Purchase Order
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => handleCreatePurchaseOrder(true)}
                      disabled={submittingPo || !poSupplierId}
                      className="bg-emerald-600 hover:bg-emerald-700 text-white border-transparent font-bold text-xs h-9.5 rounded-xl gap-1.5 transition-colors"
                    >
                      <MessageSquare className="w-3.5 h-3.5" />
                      <span>Order via WhatsApp</span>
                    </Button>
                  </div>
                </div>
              )}
            </TabsContent>

            {/* TAB: Vision Training Photos (5-6 per product) */}
            <TabsContent value="photos" className="flex-1 overflow-y-auto p-4">
              {selectedItem && storeId ? (
                <VisionEnrollPanel
                  storeId={storeId}
                  productId={selectedItem.product_id}
                  productName={selectedItem.name}
                  existingCount={visionRefCounts[selectedItem.product_id] ?? 0}
                  onEnrolled={() => {
                    platformApi
                      .posVisionStatus(storeId)
                      .then((r) => setVisionRefCounts(r?.by_product || {}))
                      .catch(() => {});
                  }}
                />
              ) : null}
            </TabsContent>
          </Tabs>
        </DialogContent>
      </Dialog>

      {/* Bulk Price Change Dialog */}
      <Dialog open={bulkPriceOpen} onOpenChange={setBulkPriceOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Bulk Change Prices</DialogTitle>
            <DialogDescription>
              Update counter and online prices across {selectedProductIds.length} items. Cannot exceed MRP.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4 py-2 text-xs">
            <div className="space-y-1.5">
              <Label className="font-bold text-slate-700">Operation</Label>
              <div className="grid grid-cols-3 gap-2">
                <Button
                  type="button"
                  variant={bulkOp === "set" ? "default" : "outline"}
                  onClick={() => setBulkOp("set")}
                  className="h-8 text-xs font-bold"
                >
                  Set to ₹
                </Button>
                <Button
                  type="button"
                  variant={bulkOp === "add" ? "default" : "outline"}
                  onClick={() => setBulkOp("add")}
                  className="h-8 text-xs font-bold"
                >
                  Add / Subtract ₹
                </Button>
                <Button
                  type="button"
                  variant={bulkOp === "pct" ? "default" : "outline"}
                  onClick={() => setBulkOp("pct")}
                  className="h-8 text-xs font-bold"
                >
                  Percentage %
                </Button>
              </div>
            </div>

            <div className="space-y-1.5">
              <Label className="font-bold text-slate-700">
                {bulkOp === "set" ? "New price (₹)" : bulkOp === "add" ? "Change by (₹, can be negative)" : "Change by (%)"}
              </Label>
              <Input
                type="number"
                step="any"
                placeholder={bulkOp === "pct" ? "e.g. 5 or -5" : "e.g. 48"}
                value={bulkValue}
                onChange={(e) => setBulkValue(e.target.value)}
                className="text-sm font-mono"
              />
            </div>

            <div className="space-y-1.5">
              <Label className="font-bold text-slate-700">Apply to</Label>
              <select
                value={bulkApplyTo}
                onChange={(e) => setBulkApplyTo(e.target.value as any)}
                className="w-full h-9 rounded-md border border-slate-200 text-xs px-2.5 bg-white"
              >
                <option value="both">Both counter and online</option>
                <option value="counter">Counter price only</option>
                <option value="online">Online price only</option>
              </select>
            </div>
          </div>

          <DialogFooter className="gap-2 sm:gap-0">
            <Button variant="outline" onClick={() => setBulkPriceOpen(false)} disabled={submittingBulk}>
              Cancel
            </Button>
            <Button
              onClick={handleBulkPriceSubmit}
              disabled={submittingBulk || !bulkValue}
              className="bg-teal-700 hover:bg-teal-800 text-white font-bold"
            >
              Apply to {selectedProductIds.length} items
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Add Item Sheet (Spec 13 §1) */}
      <AddItemSheet
        open={addItemOpen}
        onOpenChange={setAddItemOpen}
        storeId={storeId}
        onItemAdded={(productId) => {
          loadStock();
          // Open newly added item in panel
          const it = items.find((i) => i.product_id === productId);
          if (it) openItemPanel(it);
        }}
        onOpenExistingItem={(productId) => {
          const it = items.find((i) => i.product_id === productId);
          if (it) openItemPanel(it);
        }}
      />

      {/* CSV Import Sheet (Spec 13 §1.2) */}
      <CsvImportSheet
        open={csvImportOpen}
        onOpenChange={setCsvImportOpen}
        storeId={storeId}
        onImportCompleted={() => loadStock()}
      />

      {/* Edit SKU Dialog (Spec 15 §B) */}
      <Dialog open={editSkuOpen} onOpenChange={setEditSkuOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="text-base font-bold text-slate-900 flex items-center gap-2">
              <Tag className="w-4 h-4 text-teal-700" /> Edit Canonical SKU
            </DialogTitle>
            <DialogDescription className="text-xs text-slate-600">
              Update the unique SKU code for <strong>{selectedItem?.name}</strong>. The old code will be preserved as a scannable alias.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 py-2 text-xs">
            <div className="space-y-1">
              <Label className="font-bold text-slate-700">Canonical SKU Code</Label>
              <Input
                value={newSkuInput}
                onChange={(e) => setNewSkuInput(e.target.value.toUpperCase())}
                placeholder="e.g. FLO-001-5KG"
                className="font-mono uppercase text-xs"
              />
              <span className="text-[11px] text-slate-400">Format: 3 letters - 3 digits - variant (e.g. FLO-001-5KG, GRO-002-LOOSE)</span>
            </div>
            <div className="space-y-1">
              <Label className="font-bold text-slate-700">Reason for change (optional)</Label>
              <Input
                value={skuEditReason}
                onChange={(e) => setSkuEditReason(e.target.value)}
                placeholder="e.g. Rebranding, size correction, manufacturer code update"
                className="text-xs"
              />
            </div>
          </div>
          <DialogFooter className="gap-2 sm:gap-0">
            <Button
              variant="outline"
              onClick={() => setEditSkuOpen(false)}
              disabled={submittingSkuEdit}
            >
              Cancel
            </Button>
            <Button
              onClick={handleUpdateSku}
              disabled={submittingSkuEdit}
              className="bg-teal-700 hover:bg-teal-800 text-white font-bold"
            >
              {submittingSkuEdit ? "Saving..." : "Update SKU"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Move Family Dialog (Spec 15 §B) */}
      <Dialog open={moveFamilyOpen} onOpenChange={setMoveFamilyOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="text-base font-bold text-slate-900 flex items-center gap-2">
              <FolderInput className="w-4 h-4 text-teal-700" /> Move to Product Family
            </DialogTitle>
            <DialogDescription className="text-xs text-slate-600">
              Reassign <strong>{selectedItem?.name}</strong> to share a product code with other pack sizes of the same family.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 py-2 text-xs">
            <div className="space-y-1">
              <Label className="font-bold text-slate-700">Target Family ID or Name</Label>
              <Input
                value={targetFamilyInput}
                onChange={(e) => setTargetFamilyInput(e.target.value)}
                placeholder="e.g. fml_123abc or aashirvaad atta"
                className="text-xs"
              />
              <span className="text-[11px] text-slate-400">
                Enter the Family ID or the normalized family name of the target group.
              </span>
            </div>
          </div>
          <DialogFooter className="gap-2 sm:gap-0">
            <Button
              variant="outline"
              onClick={() => setMoveFamilyOpen(false)}
              disabled={submittingMoveFamily}
            >
              Cancel
            </Button>
            <Button
              onClick={handleMoveFamily}
              disabled={submittingMoveFamily}
              className="bg-teal-700 hover:bg-teal-800 text-white font-bold"
            >
              {submittingMoveFamily ? "Moving..." : "Move Family"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Archive Item Confirmation Dialog (Spec 13 §2) */}
      <Dialog open={archiveDialogOpen} onOpenChange={setArchiveDialogOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="text-base font-bold text-slate-900 flex items-center gap-2">
              <Archive className="w-5 h-5 text-rose-600" /> Stop Selling Item?
            </DialogTitle>
            <DialogDescription className="text-xs text-slate-600 space-y-2 pt-2">
              <div>
                <strong>{archivingItem?.name}</strong> will disappear from billing and the online shop.
              </div>
              <div className="p-3 bg-amber-50 border border-amber-200 rounded-lg text-amber-900 font-semibold">
                Stock left: {archivingItem ? formatQty(archivingItem.on_hand, archivingItem.unit) : "0"}.
              </div>
              <div>You can restore it anytime from the <strong>Archived</strong> filter.</div>
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="gap-2 sm:gap-0">
            <Button
              variant="outline"
              onClick={() => setArchiveDialogOpen(false)}
              disabled={submittingArchive}
            >
              Cancel
            </Button>
            <Button
              onClick={async () => {
                if (!archivingItem) return;
                setSubmittingArchive(true);
                try {
                  await platformApi.archiveProduct(storeId, archivingItem.product_id);
                  toast.success(`Archived "${archivingItem.name}"`);
                  setArchiveDialogOpen(false);
                  setPanelOpen(false);
                  loadStock();
                } catch (err: any) {
                  toast.error(err.message || "Failed to archive item");
                } finally {
                  setSubmittingArchive(false);
                }
              }}
              disabled={submittingArchive}
              className="bg-rose-600 hover:bg-rose-700 text-white font-bold"
            >
              {submittingArchive ? "Archiving..." : "Stop Selling"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
