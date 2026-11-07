import React, { useState, useEffect, useCallback, useMemo } from "react";
import {
  Truck,
  Plus,
  Search,
  Check,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  X,
  Phone,
  MessageCircle,
  AlertCircle,
  Calendar,
  FileText,
  Clock,
  CheckCircle2,
  Users,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { platformApi } from "@/lib/api/platform";
import { useActiveStoreId } from "@/lib/activeStore";
import { useStaffAuth } from "@/contexts/AuthContext";
import { rupees, formatQty } from "@/lib/pricing";
import { toast } from "sonner";

// ---------------------------------------------------------------------------
// Canonical SKU Generator & Category Mapping (Spec 15 §B1 / §B7)
// Regex: ^[A-Z]{3}-[0-9]{3,4}-(LOOSE|[0-9]+(G|KG|ML|L|PC)|[0-9]+X[0-9]+(G|KG|ML|L|PC))(-[A-Z0-9]{1,8})?$
// ---------------------------------------------------------------------------
const CATEGORY_MAP: Array<{ code: string; id: string; name: string; keywords: string[] }> = [
  { code: "FLO", id: "cat_atta_flour", name: "Atta, Flours & Sooji", keywords: ["atta", "aata", "flour", "maida", "besan", "suji", "sooji", "rava", "wheat"] },
  { code: "DAL", id: "cat_dals", name: "Dals & Pulses", keywords: ["dal", "daal", "dhal", "pulses", "toor", "moong", "chana", "masoor", "urad", "rajma", "choole"] },
  { code: "RIC", id: "cat_rice", name: "Rice & Poha", keywords: ["rice", "chawal", "basmati", "poha", "murmura"] },
  { code: "GRO", id: "cat_grocery", name: "General Grocery & Staples", keywords: ["sugar", "chini", "salt", "namak", "grocery", "staple", "jaggery", "gur"] },
  { code: "OIL", id: "cat_oils_ghee", name: "Oils & Ghee", keywords: ["oil", "tel", "mustard", "sunflower", "refined", "ghee", "vanaspati"] },
  { code: "SPI", id: "cat_spices", name: "Masala & Spices", keywords: ["spice", "masala", "haldi", "mirch", "jeera", "dhaniya", "turmeric", "cumin", "pepper"] },
  { code: "DAI", id: "cat_dairy", name: "Dairy & Milk", keywords: ["dairy", "milk", "butter", "paneer", "cheese", "curd", "dahi", "cream"] },
  { code: "SNK", id: "cat_snacks", name: "Snacks & Namkeen", keywords: ["snack", "chips", "namkeen", "bhujia", "popcorn", "kurkure", "lays"] },
  { code: "BIS", id: "cat_biscuits", name: "Biscuits & Bakery", keywords: ["biscuit", "cookie", "rusk", "parle", "britannia", "oreo", "bread"] },
  { code: "BEV", id: "cat_beverages", name: "Beverages & Tea", keywords: ["beverage", "tea", "coffee", "juice", "drink", "soda", "cola", "water", "chai"] },
  { code: "CLN", id: "cat_household", name: "Cleaning & Household", keywords: ["clean", "detergent", "soap", "dishwash", "surf", "vim", "harpic"] },
  { code: "PER", id: "cat_personal_care", name: "Personal Care", keywords: ["personal", "shampoo", "toothpaste", "colgate", "cream", "lotion", "hair", "body"] },
  { code: "DRY", id: "cat_dry_fruits", name: "Dry Fruits & Nuts", keywords: ["dry fruit", "badam", "kaju", "kishmish", "almond", "cashew", "walnut"] },
  { code: "INS", id: "cat_instant", name: "Instant Noodles & Food", keywords: ["instant", "noodle", "maggi", "pasta", "yippee", "ready"] },
];

function generateCanonicalSku(name: string, unit: string = "piece", packSize?: string): { sku: string; categoryId: string; catCode: string } {
  const n = (name || "").toLowerCase().trim();

  // 1. Category code
  let matched = CATEGORY_MAP[3]; // default GRO
  for (const item of CATEGORY_MAP) {
    if (item.keywords.some((kw) => n.includes(kw))) {
      matched = item;
      break;
    }
  }

  // 2. Hash to 3 digits (100-999)
  let hash = 0;
  for (let i = 0; i < n.length; i++) {
    hash = (hash * 31 + n.charCodeAt(i)) % 900;
  }
  const codeNum = String((Math.abs(hash) % 900) + 100).padStart(3, "0");

  // 3. Variant
  let variant = "1PC";
  const searchStr = `${packSize || ""} ${n}`;

  if (searchStr.includes("loose") || searchStr.includes("khula")) {
    variant = "LOOSE";
  } else {
    const mKg = searchStr.match(/(\d+(?:\.\d+)?)\s*kg/i);
    if (mKg) {
      variant = `${parseInt(mKg[1], 10) || 1}KG`;
    } else {
      const mG = searchStr.match(/(\d+)\s*(?:g|gm|gram)/i);
      if (mG) {
        variant = `${mG[1]}G`;
      } else {
        const mL = searchStr.match(/(\d+(?:\.\d+)?)\s*(?:l|ltr|litre)/i);
        if (mL) {
          variant = `${parseInt(mL[1], 10) || 1}L`;
        } else {
          const mMl = searchStr.match(/(\d+)\s*ml/i);
          if (mMl) {
            variant = `${mMl[1]}ML`;
          } else {
            const mPc = searchStr.match(/(\d+)\s*(?:pc|pcs|piece)/i);
            if (mPc) {
              variant = `${mPc[1]}PC`;
            } else if (unit === "kg") {
              variant = "1KG";
            } else if (unit === "litre") {
              variant = "1L";
            } else {
              variant = "1PC";
            }
          }
        }
      }
    }
  }

  return {
    sku: `${matched.code}-${codeNum}-${variant}`,
    categoryId: matched.id,
    catCode: matched.code,
  };
}

const PAGE_SIZE = 8;

export default function BuyingPage() {
  const storeId = useActiveStoreId();
  const { stores } = useStaffAuth();
  const activeStore = stores.find((s) => s.id === storeId);

  // ---------------------------------------------------------------------------
  // Data States
  // ---------------------------------------------------------------------------
  const [expectedOrders, setExpectedOrders] = useState<any[]>([]);
  const [receivedGoods, setReceivedGoods] = useState<any[]>([]);
  const [suppliersList, setSuppliersList] = useState<any[]>([]);
  const [catalogItems, setCatalogItems] = useState<any[]>([]);

  const [loadingOrders, setLoadingOrders] = useState(false);
  const [loadingSuppliers, setLoadingSuppliers] = useState(false);

  // Search filters & Pagination / Load More
  const [placedSearch, setPlacedSearch] = useState("");
  const [historySearch, setHistorySearch] = useState("");
  const [placedVisibleCount, setPlacedVisibleCount] = useState(PAGE_SIZE);
  const [historyVisibleCount, setHistoryVisibleCount] = useState(PAGE_SIZE);

  // ---------------------------------------------------------------------------
  // Modal 1: Mark as Purchased & Save Unit Prices
  // ---------------------------------------------------------------------------
  const [markPurchasedModalOpen, setMarkPurchasedModalOpen] = useState(false);
  const [selectedPo, setSelectedPo] = useState<any | null>(null);
  const [invoiceNumber, setInvoiceNumber] = useState("");
  const [receivedItemsPayload, setReceivedItemsPayload] = useState<
    Array<{
      product_id: string;
      product_name: string;
      unit: string;
      ordered_qty: number;
      received_qty: number;
      unit_cost_rupees: number;
    }>
  >([]);
  const [submittingReceive, setSubmittingReceive] = useState(false);

  // ---------------------------------------------------------------------------
  // Modal 2: Create Purchase Plan / New Order
  // ---------------------------------------------------------------------------
  const [createOrderModalOpen, setCreateOrderModalOpen] = useState(false);
  const [selectedSupplierId, setSelectedSupplierId] = useState("");
  const [orderItems, setOrderItems] = useState<
    Array<{
      product_id: string;
      name: string;
      unit: string;
      order_qty: number;
      unit_cost_rupees: number;
      sku?: string;
    }>
  >([]);
  const [catalogSearch, setCatalogSearch] = useState("");
  const [submittingCreateOrder, setSubmittingCreateOrder] = useState(false);

  // Inline "Add New Product" form inside Order Modal
  const [showAddProductForm, setShowAddProductForm] = useState(false);
  const [newProdName, setNewProdName] = useState("");
  const [newProdCategory, setNewProdCategory] = useState("cat_grocery");
  const [newProdUnit, setNewProdUnit] = useState("piece");
  const [newProdPackSize, setNewProdPackSize] = useState("");
  const [newProdSellPrice, setNewProdSellPrice] = useState("");
  const [newProdCostPrice, setNewProdCostPrice] = useState("");
  const [newProdCustomSku, setNewProdCustomSku] = useState("");
  const [submittingNewProd, setSubmittingNewProd] = useState(false);

  // ---------------------------------------------------------------------------
  // Modal 3: Add Supplier
  // ---------------------------------------------------------------------------
  const [addSupplierModalOpen, setAddSupplierModalOpen] = useState(false);
  const [newSupName, setNewSupName] = useState("");
  const [newSupPhone, setNewSupPhone] = useState("");
  const [newSupContact, setNewSupContact] = useState("");
  const [submittingSupplier, setSubmittingSupplier] = useState(false);

  // ---------------------------------------------------------------------------
  // Data Loading
  // ---------------------------------------------------------------------------
  const loadDeliveries = useCallback(async () => {
    if (!storeId) return;
    setLoadingOrders(true);
    try {
      const res = await platformApi.getBuyingDeliveries(storeId);
      setExpectedOrders(res.expected || []);
      setReceivedGoods(res.received || []);
    } catch (err: any) {
      toast.error(err.message || "Failed to load orders");
    } finally {
      setLoadingOrders(false);
    }
  }, [storeId]);

  const loadSuppliers = useCallback(async () => {
    if (!storeId) return;
    setLoadingSuppliers(true);
    try {
      const res = await platformApi.getSuppliers(storeId);
      setSuppliersList(res?.suppliers || res || []);
    } catch {
      /* ignore */
    } finally {
      setLoadingSuppliers(false);
    }
  }, [storeId]);

  const loadCatalog = useCallback(async () => {
    if (!storeId) return;
    try {
      const res = await platformApi.getStock(storeId);
      setCatalogItems(res?.items || []);
    } catch {
      /* ignore */
    }
  }, [storeId]);

  useEffect(() => {
    loadDeliveries();
    loadSuppliers();
    loadCatalog();
  }, [loadDeliveries, loadSuppliers, loadCatalog]);

  // ---------------------------------------------------------------------------
  // Auto-Update SKU when Product Name or Unit changes
  // ---------------------------------------------------------------------------
  useEffect(() => {
    if (newProdName.trim()) {
      const { sku, categoryId } = generateCanonicalSku(newProdName, newProdUnit, newProdPackSize);
      setNewProdCustomSku(sku);
      setNewProdCategory(categoryId);
    } else {
      setNewProdCustomSku("");
    }
  }, [newProdName, newProdUnit, newProdPackSize]);

  // ---------------------------------------------------------------------------
  // Action: Add New Product directly to catalog and order
  // ---------------------------------------------------------------------------
  const handleAddNewProduct = async () => {
    if (!storeId) return;
    if (!newProdName.trim()) {
      toast.error("Product name is required");
      return;
    }
    const sellPrice = parseFloat(newProdSellPrice);
    if (isNaN(sellPrice) || sellPrice <= 0) {
      toast.error("Please enter a valid selling price");
      return;
    }
    const costPrice = parseFloat(newProdCostPrice) || 0;
    const finalSku = newProdCustomSku.trim() || generateCanonicalSku(newProdName, newProdUnit, newProdPackSize).sku;

    setSubmittingNewProd(true);
    try {
      const res = await platformApi.createProduct(storeId, {
        name: newProdName.trim(),
        unit: newProdUnit,
        category_id: newProdCategory,
        pack_size: newProdPackSize.trim() || undefined,
        price_rupees: sellPrice.toString(),
        cost_rupees: costPrice > 0 ? costPrice.toString() : undefined,
        opening_stock: "0",
        sku: finalSku,
        list_online: false,
      });

      const newId = res?.id || res?.product?.id || `prod_${Date.now()}`;
      toast.success(`Product added with SKU: ${finalSku}`);

      // Add directly to current order items
      setOrderItems((prev) => [
        ...prev,
        {
          product_id: newId,
          name: newProdName.trim(),
          unit: newProdUnit,
          order_qty: 10,
          unit_cost_rupees: costPrice > 0 ? costPrice : Math.round(sellPrice * 0.8),
          sku: finalSku,
        },
      ]);

      // Reset inline form
      setNewProdName("");
      setNewProdPackSize("");
      setNewProdSellPrice("");
      setNewProdCostPrice("");
      setNewProdCustomSku("");
      setShowAddProductForm(false);

      // Refresh catalog list
      loadCatalog();
    } catch (err: any) {
      toast.error(err.message || "Failed to add product");
    } finally {
      setSubmittingNewProd(false);
    }
  };

  // ---------------------------------------------------------------------------
  // Action: Place Order & Send WhatsApp
  // ---------------------------------------------------------------------------
  const handlePlaceOrder = async (sendWhatsApp: boolean) => {
    if (!storeId) return;
    if (!selectedSupplierId) {
      toast.error("Please choose a supplier");
      return;
    }
    if (orderItems.length === 0) {
      toast.error("Please add at least one item to order");
      return;
    }

    setSubmittingCreateOrder(true);
    try {
      const supplier = suppliersList.find((s) => s.id === selectedSupplierId);

      // 1. Create Purchase Order
      const poRes = await platformApi.createPurchaseOrder(storeId, {
        supplier_id: selectedSupplierId,
        items: orderItems.map((it) => ({
          product_id: it.product_id,
          order_qty: it.order_qty,
          unit_cost_paise: Math.round(it.unit_cost_rupees * 100),
        })),
        notes: `Purchase Plan (${new Date().toLocaleDateString("en-IN")})`,
      });

      // 2. Issue the PO to mark it placed/incoming
      const poId = poRes?.po?.id || poRes?.id;
      if (poId) {
        try {
          await platformApi.issuePurchaseOrder(storeId, poId);
        } catch {
          /* ignore */
        }
      }

      toast.success("Purchase order placed and added to Placed Orders table");

      // 3. Send WhatsApp
      if (sendWhatsApp && supplier) {
        const supplierName = supplier.name || "Supplier";
        const phoneClean = supplier.phone?.replace(/\D/g, "") || "";
        const storeName = activeStore?.name || "our store";

        const lines = orderItems.map(
          (it, i) => `${i + 1}. ${it.name} – ${formatQty(it.order_qty, it.unit)}`
        );

        const msg = `Namaste ${supplierName},\nPlease send the following stock order for ${storeName}:\n\n${lines.join(
          "\n"
        )}\n\nTotal Items: ${orderItems.length}\nPlease confirm delivery time.\n– ${storeName}`;

        const url = phoneClean
          ? `https://wa.me/91${phoneClean}?text=${encodeURIComponent(msg)}`
          : `https://wa.me/?text=${encodeURIComponent(msg)}`;
        window.open(url, "_blank");
      }

      setCreateOrderModalOpen(false);
      setOrderItems([]);
      setSelectedSupplierId("");
      await loadDeliveries();
    } catch (err: any) {
      toast.error(err.message || "Failed to place order");
    } finally {
      setSubmittingCreateOrder(false);
    }
  };

  // ---------------------------------------------------------------------------
  // Action: Open "Mark as Purchased" Modal
  // ---------------------------------------------------------------------------
  const openMarkPurchasedModal = (po: any) => {
    setSelectedPo(po);
    setInvoiceNumber("");
    setReceivedItemsPayload(
      (po.items || []).map((it: any) => ({
        product_id: it.product_id,
        product_name: it.name || it.product_name,
        unit: it.unit || "piece",
        ordered_qty: it.order_qty || it.ordered_qty || 1,
        received_qty: it.order_qty || it.ordered_qty || 1,
        unit_cost_rupees: (it.unit_cost_paise || 0) / 100,
      }))
    );
    setMarkPurchasedModalOpen(true);
  };

  // ---------------------------------------------------------------------------
  // Action: Confirm Purchase & Save Unit Prices into Inventory
  // ---------------------------------------------------------------------------
  const handleConfirmReceive = async () => {
    if (!storeId || !selectedPo) return;

    for (const it of receivedItemsPayload) {
      if (it.received_qty <= 0) {
        toast.error(`Invalid quantity for ${it.product_name}`);
        return;
      }
      if (it.unit_cost_rupees < 0 || isNaN(it.unit_cost_rupees)) {
        toast.error(`Invalid unit price for ${it.product_name}`);
        return;
      }
    }

    setSubmittingReceive(true);
    try {
      if (selectedPo.status === "draft") {
        try {
          await platformApi.issuePurchaseOrder(storeId, selectedPo.id);
        } catch {
          /* ignore */
        }
      }

      await platformApi.receiveGoods(storeId, selectedPo.id, {
        supplier_invoice_no: invoiceNumber.trim() || undefined,
        received_items: receivedItemsPayload.map((it) => ({
          product_id: it.product_id,
          received_qty: it.received_qty,
          unit_cost_paise: Math.round(it.unit_cost_rupees * 100),
        })),
      });

      toast.success("Order marked as purchased. Stock and unit prices updated in inventory.");
      setMarkPurchasedModalOpen(false);
      await Promise.all([loadDeliveries(), loadCatalog()]);
    } catch (err: any) {
      toast.error(err.message || "Failed to mark as purchased");
    } finally {
      setSubmittingReceive(false);
    }
  };

  // ---------------------------------------------------------------------------
  // Action: Add Supplier
  // ---------------------------------------------------------------------------
  const handleAddSupplier = async () => {
    if (!storeId) return;
    if (!newSupName.trim()) {
      toast.error("Supplier name is required");
      return;
    }
    setSubmittingSupplier(true);
    try {
      const res = await platformApi.createSupplier(storeId, {
        name: newSupName.trim(),
        phone: newSupPhone.trim() || undefined,
        contact_person: newSupContact.trim() || undefined,
      });
      toast.success(`Supplier "${newSupName}" added`);
      setAddSupplierModalOpen(false);
      setNewSupName("");
      setNewSupPhone("");
      setNewSupContact("");
      await loadSuppliers();
      if (res?.id) setSelectedSupplierId(res.id);
    } catch (err: any) {
      toast.error(err.message || "Failed to add supplier");
    } finally {
      setSubmittingSupplier(false);
    }
  };

  // Filter & Pagination for Table 1 (Placed Orders)
  const filteredPlacedOrders = useMemo(() => {
    if (!placedSearch.trim()) return expectedOrders;
    const q = placedSearch.toLowerCase().trim();
    return expectedOrders.filter(
      (po) =>
        (po.po_number || "").toLowerCase().includes(q) ||
        (po.supplier_name || "").toLowerCase().includes(q) ||
        (po.items || []).some((it: any) => (it.name || "").toLowerCase().includes(q))
    );
  }, [expectedOrders, placedSearch]);

  const placedTotalPages = Math.max(1, Math.ceil(filteredPlacedOrders.length / PAGE_SIZE));
  const placedCurrentPage = Math.min(
    placedTotalPages,
    Math.max(1, Math.ceil(Math.min(placedVisibleCount, filteredPlacedOrders.length) / PAGE_SIZE))
  );
  const paginatedPlacedOrders = useMemo(() => {
    return filteredPlacedOrders.slice(0, placedVisibleCount);
  }, [filteredPlacedOrders, placedVisibleCount]);

  // Filter & Pagination for Table 2 (History Orders)
  const filteredHistoryOrders = useMemo(() => {
    if (!historySearch.trim()) return receivedGoods;
    const q = historySearch.toLowerCase().trim();
    return receivedGoods.filter(
      (grn) =>
        (grn.grn_number || "").toLowerCase().includes(q) ||
        (grn.supplier_name || "").toLowerCase().includes(q)
    );
  }, [receivedGoods, historySearch]);

  const historyTotalPages = Math.max(1, Math.ceil(filteredHistoryOrders.length / PAGE_SIZE));
  const historyCurrentPage = Math.min(
    historyTotalPages,
    Math.max(1, Math.ceil(Math.min(historyVisibleCount, filteredHistoryOrders.length) / PAGE_SIZE))
  );
  const paginatedHistoryOrders = useMemo(() => {
    return filteredHistoryOrders.slice(0, historyVisibleCount);
  }, [filteredHistoryOrders, historyVisibleCount]);

  // Catalog filtered items for order picker
  const filteredCatalogForPicker = useMemo(() => {
    if (!catalogSearch.trim()) return catalogItems.slice(0, 10);
    const q = catalogSearch.toLowerCase().trim();
    return catalogItems.filter((it) => (it.name || "").toLowerCase().includes(q)).slice(0, 15);
  }, [catalogItems, catalogSearch]);

  // Total for the receive goods modal
  const totalReceivePaise = useMemo(() => {
    return receivedItemsPayload.reduce((sum, it) => {
      return sum + (it.received_qty || 0) * (it.unit_cost_rupees || 0) * 100;
    }, 0);
  }, [receivedItemsPayload]);

  return (
    <div className="space-y-6 max-w-7xl mx-auto pb-12">
      {/* ------------------------------------------------------------- */}
      {/* HEADER SECTION                                                */}
      {/* ------------------------------------------------------------- */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-200 pb-4">
        <div>
          <h1 className="text-xl sm:text-2xl font-display font-bold text-slate-900 tracking-tight">
            Purchase Planning
          </h1>
          {/* <p className="text-xs text-slate-500 mt-0.5">
            Order goods from suppliers via WhatsApp and mark orders as purchased to directly update inventory.
          </p> */}
        </div>

        <div className="flex items-center gap-2">
          <Button
            size="sm"
            variant="outline"
            onClick={() => setAddSupplierModalOpen(true)}
            className="h-8.5 text-xs font-semibold border-slate-300 text-slate-700 hover:bg-slate-50"
          >
            + Add Supplier
          </Button>

          <Button
            size="sm"
            onClick={() => {
              if (suppliersList.length > 0 && !selectedSupplierId) {
                setSelectedSupplierId(suppliersList[0].id);
              }
              setCreateOrderModalOpen(true);
            }}
            className="h-8.5 bg-teal-700 hover:bg-teal-800 !text-white font-semibold text-xs gap-1.5 shadow-xs transition-all active:scale-95"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Create Purchase Plan</span>
          </Button>
        </div>
      </div>

      {/* ------------------------------------------------------------- */}
      {/* TABLE 1: PLACED ORDERS (AWAITING DELIVERY)                     */}
      {/* ------------------------------------------------------------- */}
      <div className="bg-white border border-slate-200 rounded-xl shadow-xs overflow-hidden">
        {/* Table 1 Header Bar */}
        <div className="p-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <h2 className="font-bold text-sm text-slate-900">Placed Orders (Awaiting Delivery)</h2>
              <span className="text-xs font-medium text-slate-500 bg-slate-100 border border-slate-200 px-2 py-0.2 rounded-md">
                {expectedOrders.length}
              </span>
            </div>
            {/* <p className="text-xs text-slate-500 mt-0.5">
              Orders placed with suppliers. When received, click "Mark as Purchased" to confirm unit prices and stock in.
            </p> */}
          </div>

          <div className="w-full sm:w-64">
            <div className="relative">
              <Search className="w-3.5 h-3.5 absolute left-2.5 top-2.5 text-slate-400" />
              <Input
                placeholder="Search orders, suppliers..."
                value={placedSearch}
                onChange={(e) => {
                  setPlacedSearch(e.target.value);
                  setPlacedVisibleCount(PAGE_SIZE);
                }}
                className="h-8 pl-8 text-xs bg-slate-50 border-slate-200"
              />
            </div>
          </div>
        </div>

        {/* Scrollable Table Content with Sticky Header */}
        <div className="overflow-x-auto max-h-[380px] overflow-y-auto relative scrollbar-thin">
          <table className="w-full text-xs text-left min-w-[760px] border-collapse">
            <thead className="sticky top-0 z-10 bg-slate-50/95 backdrop-blur-xs text-slate-600 font-semibold border-b border-slate-200 shadow-2xs">
              <tr>
                <th className="py-2.5 px-4">Order # & Date</th>
                <th className="py-2.5 px-4">Supplier</th>
                <th className="py-2.5 px-4">Items Summary</th>
                <th className="py-2.5 px-4 text-right">Est. Amount</th>
                <th className="py-2.5 px-4 text-center">Status</th>
                <th className="py-2.5 px-4 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loadingOrders ? (
                <tr>
                  <td colSpan={6} className="py-8 text-center text-slate-400">
                    Loading orders...
                  </td>
                </tr>
              ) : paginatedPlacedOrders.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-10 text-center text-slate-400">
                    {placedSearch ? "No matching orders found" : "No orders awaiting delivery right now"}
                  </td>
                </tr>
              ) : (
                paginatedPlacedOrders.map((po) => {
                  const itemsCount = po.items?.length || 0;
                  const preview = (po.items || [])
                    .slice(0, 3)
                    .map((it: any) => `${it.name} (${formatQty(it.order_qty || it.ordered_qty, it.unit)})`)
                    .join(", ");
                  const remaining = Math.max(0, itemsCount - 3);

                  return (
                    <tr key={po.id} className="hover:bg-slate-50/70 transition-colors">
                      <td className="py-3 px-4">
                        <span className="font-mono font-bold text-slate-900 block">
                          {po.po_number || `PO-${po.id.slice(0, 8)}`}
                        </span>
                        <span className="text-[11px] text-slate-500">
                          {po.created_at ? new Date(po.created_at).toLocaleDateString("en-IN") : "Today"}
                        </span>
                      </td>

                      <td className="py-3 px-4">
                        <span className="font-semibold text-slate-900 block">{po.supplier_name}</span>
                        {po.supplier_phone && (
                          <span className="text-[11px] text-slate-500 font-mono">
                            {po.supplier_phone}
                          </span>
                        )}
                      </td>

                      <td className="py-3 px-4 max-w-xs">
                        <span className="text-slate-700 block truncate" title={preview}>
                          {preview}
                          {remaining > 0 ? ` +${remaining} more` : ""}
                        </span>
                        <span className="text-[11px] text-slate-400">
                          {itemsCount} item{itemsCount === 1 ? "" : "s"}
                        </span>
                      </td>

                      <td className="py-3 px-4 text-right font-mono font-bold text-slate-900">
                        {rupees(po.total_cost_paise || 0)}
                      </td>

                      <td className="py-3 px-4 text-center">
                        <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded text-[11px] font-medium text-slate-700 bg-slate-100 border border-slate-200">
                          <span className="w-1.5 h-1.5 rounded-full bg-slate-400" />
                          Awaiting Delivery
                        </span>
                      </td>

                      <td className="py-3 px-4 text-right">
                        <Button
                          size="sm"
                          onClick={() => openMarkPurchasedModal(po)}
                          className="h-8 px-3.5 bg-teal-700 hover:bg-teal-800 !text-white font-semibold text-xs rounded-lg transition-colors shadow-2xs"
                        >
                          Mark as Purchased
                        </Button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* Table 1 Pagination & Load More */}
        {filteredPlacedOrders.length > 0 && (
          <div className="p-3 border-t border-slate-200 bg-slate-50 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs text-slate-500">
            <div>
              Showing {Math.min(placedVisibleCount, filteredPlacedOrders.length)} of {filteredPlacedOrders.length} orders
            </div>

            <div className="flex items-center gap-3">
              {placedVisibleCount < filteredPlacedOrders.length ? (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => setPlacedVisibleCount((prev) => prev + PAGE_SIZE)}
                  className="h-7.5 px-3.5 text-xs font-semibold bg-white border-slate-300 text-slate-800 hover:bg-slate-100 shadow-2xs gap-1.5 rounded-lg"
                >
                  <ChevronDown className="w-3.5 h-3.5 text-slate-500" />
                  <span>Load more</span>
                </Button>
              ) : (
                <span className="text-[11px] text-slate-400 font-medium">All orders loaded</span>
              )}

              <div className="flex items-center gap-1 border-l border-slate-200 pl-3">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={placedVisibleCount <= PAGE_SIZE}
                  onClick={() => setPlacedVisibleCount((prev) => Math.max(PAGE_SIZE, prev - PAGE_SIZE))}
                  className="h-7 w-7 p-0 text-xs border-slate-200"
                  title="Show fewer"
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                </Button>
                <span className="px-1.5 font-medium text-slate-600">
                  {placedCurrentPage} / {placedTotalPages}
                </span>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={placedVisibleCount >= filteredPlacedOrders.length}
                  onClick={() => setPlacedVisibleCount((prev) => prev + PAGE_SIZE)}
                  className="h-7 w-7 p-0 text-xs border-slate-200"
                  title="Load next page"
                >
                  <ChevronRight className="w-3.5 h-3.5" />
                </Button>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* ------------------------------------------------------------- */}
      {/* TABLE 2: ORDER HISTORY (RECEIVED & PURCHASED)                  */}
      {/* ------------------------------------------------------------- */}
      <div className="bg-white border border-slate-200 rounded-xl shadow-xs overflow-hidden">
        {/* Table 2 Header Bar */}
        <div className="p-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <h2 className="font-bold text-sm text-slate-900">Order History (Received)</h2>
              <span className="text-xs font-medium text-slate-500 bg-slate-100 border border-slate-200 px-2 py-0.2 rounded-md">
                {receivedGoods.length}
              </span>
            </div>
            {/* <p className="text-xs text-slate-500 mt-0.5">
              Completed purchase orders that have been received and stocked into inventory.
            </p> */}
          </div>

          <div className="w-full sm:w-64">
            <div className="relative">
              <Search className="w-3.5 h-3.5 absolute left-2.5 top-2.5 text-slate-400" />
              <Input
                placeholder="Search history..."
                value={historySearch}
                onChange={(e) => {
                  setHistorySearch(e.target.value);
                  setHistoryVisibleCount(PAGE_SIZE);
                }}
                className="h-8 pl-8 text-xs bg-slate-50 border-slate-200"
              />
            </div>
          </div>
        </div>

        {/* Scrollable Table Content with Sticky Header */}
        <div className="overflow-x-auto max-h-[380px] overflow-y-auto relative scrollbar-thin">
          <table className="w-full text-xs text-left min-w-[700px] border-collapse">
            <thead className="sticky top-0 z-10 bg-slate-50/95 backdrop-blur-xs text-slate-600 font-semibold border-b border-slate-200 shadow-2xs">
              <tr>
                <th className="py-2.5 px-4">GRN # & Date</th>
                <th className="py-2.5 px-4">Supplier</th>
                <th className="py-2.5 px-4">Items Received</th>
                <th className="py-2.5 px-4 text-right">Total Purchased Value</th>
                <th className="py-2.5 px-4 text-center">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {paginatedHistoryOrders.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-8 text-center text-slate-400">
                    {historySearch ? "No matching history records" : "No purchase history yet"}
                  </td>
                </tr>
              ) : (
                paginatedHistoryOrders.map((grn) => (
                  <tr key={grn.id} className="hover:bg-slate-50/70 transition-colors">
                    <td className="py-3 px-4">
                      <span className="font-mono font-bold text-slate-900 block">
                        {grn.grn_number || `GRN-${grn.id.slice(0, 8)}`}
                      </span>
                      <span className="text-[11px] text-slate-500">
                        {grn.received_at ? new Date(grn.received_at).toLocaleDateString("en-IN") : "Recent"}
                      </span>
                    </td>

                    <td className="py-3 px-4 font-semibold text-slate-900">
                      {grn.supplier_name || "Supplier"}
                    </td>

                    <td className="py-3 px-4 text-slate-600">
                      {grn.items?.length || grn.items_count || 1} items added to inventory
                    </td>

                    <td className="py-3 px-4 text-right font-mono font-bold text-slate-900">
                      {rupees(grn.total_value_paise || 0)}
                    </td>

                    <td className="py-3 px-4 text-center">
                      <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded text-[11px] font-medium text-slate-700 bg-slate-100 border border-slate-200">
                        <span className="w-1.5 h-1.5 rounded-full bg-slate-900" />
                        Received
                      </span>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        {/* Table 2 Pagination & Load More */}
        {filteredHistoryOrders.length > 0 && (
          <div className="p-3 border-t border-slate-200 bg-slate-50 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs text-slate-500">
            <div>
              Showing {Math.min(historyVisibleCount, filteredHistoryOrders.length)} of {filteredHistoryOrders.length} orders
            </div>

            <div className="flex items-center gap-3">
              {historyVisibleCount < filteredHistoryOrders.length ? (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => setHistoryVisibleCount((prev) => prev + PAGE_SIZE)}
                  className="h-7.5 px-3.5 text-xs font-semibold bg-white border-slate-300 text-slate-800 hover:bg-slate-100 shadow-2xs gap-1.5 rounded-lg"
                >
                  <ChevronDown className="w-3.5 h-3.5 text-slate-500" />
                  <span>Load more</span>
                </Button>
              ) : (
                <span className="text-[11px] text-slate-400 font-medium">All orders loaded</span>
              )}

              <div className="flex items-center gap-1 border-l border-slate-200 pl-3">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={historyVisibleCount <= PAGE_SIZE}
                  onClick={() => setHistoryVisibleCount((prev) => Math.max(PAGE_SIZE, prev - PAGE_SIZE))}
                  className="h-7 w-7 p-0 text-xs border-slate-200"
                  title="Show fewer"
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                </Button>
                <span className="px-1.5 font-medium text-slate-600">
                  {historyCurrentPage} / {historyTotalPages}
                </span>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={historyVisibleCount >= filteredHistoryOrders.length}
                  onClick={() => setHistoryVisibleCount((prev) => prev + PAGE_SIZE)}
                  className="h-7 w-7 p-0 text-xs border-slate-200"
                  title="Load next page"
                >
                  <ChevronRight className="w-3.5 h-3.5" />
                </Button>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* ============================================================== */}
      {/* POPUP: MARK AS PURCHASED & VERIFY UNIT PRICES                  */}
      {/* ============================================================== */}
      <Dialog open={markPurchasedModalOpen} onOpenChange={setMarkPurchasedModalOpen}>
        <DialogContent className="sm:max-w-xl max-h-[88vh] flex flex-col p-0 overflow-hidden">
          <DialogHeader className="p-4 border-b border-slate-200 bg-slate-50 shrink-0">
            <DialogTitle className="text-base font-bold text-slate-900">
              Confirm Purchase & Unit Prices
            </DialogTitle>
            <DialogDescription className="text-xs text-slate-500 mt-0.5">
              PO #{selectedPo?.po_number || selectedPo?.id?.slice(0, 8)} · {selectedPo?.supplier_name}
            </DialogDescription>
          </DialogHeader>

          <div className="p-4 overflow-y-auto space-y-3 flex-1 text-xs">
            <div className="p-3 rounded-lg border border-slate-200 bg-slate-50 text-slate-700 leading-relaxed text-[11px]">
              Verify received quantities and the unit purchase price for each item. These unit prices will be saved to your product records as your latest cost price, and quantities will directly increment your active inventory.
            </div>

            <div>
              <Label className="text-xs font-semibold text-slate-700 block mb-1">
                Supplier Invoice / Bill No. (Optional)
              </Label>
              <Input
                placeholder="e.g. INV-9842"
                value={invoiceNumber}
                onChange={(e) => setInvoiceNumber(e.target.value)}
                className="h-8 text-xs font-mono bg-white"
              />
            </div>

            {/* Items Verification Table */}
            <div className="border border-slate-200 rounded-lg overflow-hidden">
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-50 text-slate-600 font-semibold border-b border-slate-200">
                  <tr>
                    <th className="py-2 px-3">Product</th>
                    <th className="py-2 px-3 w-24">Recv Qty</th>
                    <th className="py-2 px-3 w-32">Unit Price (₹)</th>
                    <th className="py-2 px-3 text-right">Subtotal</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {receivedItemsPayload.map((it, idx) => {
                    const subtotal = (it.received_qty || 0) * (it.unit_cost_rupees || 0);
                    return (
                      <tr key={idx} className="hover:bg-slate-50/50">
                        <td className="py-2.5 px-3">
                          <span className="font-semibold text-slate-900 block">{it.product_name}</span>
                          <span className="text-[10px] text-slate-400">
                            Ordered: {formatQty(it.ordered_qty, it.unit)}
                          </span>
                        </td>

                        <td className="py-2.5 px-3">
                          <Input
                            type="number"
                            min={1}
                            value={it.received_qty}
                            onChange={(e) => {
                              const val = parseFloat(e.target.value) || 0;
                              setReceivedItemsPayload((prev) =>
                                prev.map((item, i) =>
                                  i === idx ? { ...item, received_qty: val } : item
                                )
                              );
                            }}
                            className="h-7 text-xs font-mono text-center"
                          />
                        </td>

                        <td className="py-2.5 px-3">
                          <div className="relative">
                            <span className="absolute left-2 top-1.5 text-slate-400 font-medium">₹</span>
                            <Input
                              type="number"
                              step="0.01"
                              min={0}
                              value={it.unit_cost_rupees}
                              onChange={(e) => {
                                const val = parseFloat(e.target.value) || 0;
                                setReceivedItemsPayload((prev) =>
                                  prev.map((item, i) =>
                                    i === idx ? { ...item, unit_cost_rupees: val } : item
                                  )
                                );
                              }}
                              className="h-7 pl-5 text-xs font-mono font-semibold"
                            />
                          </div>
                        </td>

                        <td className="py-2.5 px-3 text-right font-mono font-bold text-slate-900">
                          {rupees(Math.round(subtotal * 100))}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <div className="p-3 bg-slate-50 border border-slate-200 rounded-lg flex items-center justify-between font-bold">
              <span className="text-slate-700 text-xs">Total Purchase Amount:</span>
              <span className="font-mono text-sm text-slate-900">{rupees(totalReceivePaise)}</span>
            </div>
          </div>

          <DialogFooter className="p-3 border-t border-slate-200 bg-slate-50 shrink-0 gap-2 sm:gap-0">
            <Button
              variant="outline"
              size="sm"
              onClick={() => setMarkPurchasedModalOpen(false)}
              disabled={submittingReceive}
              className="text-xs"
            >
              Cancel
            </Button>
            <Button
              size="sm"
              onClick={handleConfirmReceive}
              disabled={submittingReceive || receivedItemsPayload.length === 0}
              className="bg-teal-700 hover:bg-teal-800 !text-white font-semibold text-xs shadow-xs"
            >
              Confirm & Add to Inventory
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ============================================================== */}
      {/* POPUP: CREATE PURCHASE PLAN / ORDER (WITH ADD NEW PRODUCT)     */}
      {/* ============================================================== */}
      <Dialog open={createOrderModalOpen} onOpenChange={setCreateOrderModalOpen}>
        <DialogContent className="sm:max-w-2xl max-h-[90vh] flex flex-col p-0 overflow-hidden">
          <DialogHeader className="p-4 border-b border-slate-200 bg-slate-50 shrink-0">
            <DialogTitle className="text-base font-bold text-slate-900">
              Create Purchase Order
            </DialogTitle>
            <DialogDescription className="text-xs text-slate-500">
              Select supplier and products. You can also add new products with auto-generated SKU-IDs.
            </DialogDescription>
          </DialogHeader>

          <div className="p-4 overflow-y-auto space-y-4 flex-1 text-xs">
            {/* Choose Supplier */}
            <div className="space-y-1">
              <Label className="text-xs font-semibold text-slate-700">Select Supplier</Label>
              {suppliersList.length === 0 ? (
                <div className="p-2 border border-slate-200 bg-slate-50 rounded-md text-slate-600">
                  No suppliers found. Please add a supplier first.
                </div>
              ) : (
                <select
                  value={selectedSupplierId}
                  onChange={(e) => setSelectedSupplierId(e.target.value)}
                  className="w-full h-8.5 rounded-lg border border-slate-300 px-2.5 text-xs bg-white font-medium"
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

            {/* Product Section Header & Add New Product Toggle */}
            <div className="border-t border-slate-200 pt-3 space-y-2">
              <div className="flex items-center justify-between">
                <Label className="text-xs font-semibold text-slate-700">Add Items to Order</Label>
                <Button
                  size="sm"
                  variant="outline"
                  type="button"
                  onClick={() => setShowAddProductForm((v) => !v)}
                  className="h-7 text-xs border-slate-300 text-slate-700 font-semibold"
                >
                  {showAddProductForm ? "Cancel New Product" : "+ Add New Product (Auto SKU)"}
                </Button>
              </div>

              {/* INLINE FORM: ADD NEW PRODUCT FIRST WITH AUTO SKU-ID */}
              {showAddProductForm && (
                <div className="p-3.5 border border-slate-300 rounded-lg bg-slate-50 space-y-3 animate-in fade-in">
                  <div className="font-bold text-xs text-slate-900 flex items-center justify-between">
                    <span>New Product Information</span>
                    <span className="text-[10px] text-slate-500 font-mono">
                      Syntax: [CAT]-[NUM]-[SIZE]
                    </span>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <div>
                      <Label className="text-[11px] text-slate-600">Product Name *</Label>
                      <Input
                        placeholder="e.g. Aashirvaad Atta 5kg"
                        value={newProdName}
                        onChange={(e) => setNewProdName(e.target.value)}
                        className="h-8 text-xs bg-white mt-0.5"
                      />
                    </div>

                    <div>
                      <Label className="text-[11px] text-slate-600">Unit</Label>
                      <select
                        value={newProdUnit}
                        onChange={(e) => setNewProdUnit(e.target.value)}
                        className="w-full h-8 rounded-md border border-slate-300 px-2 text-xs bg-white mt-0.5"
                      >
                        <option value="piece">Piece (pc / packet)</option>
                        <option value="kg">Kilogram (kg / loose)</option>
                        <option value="litre">Litre (L / bottle)</option>
                      </select>
                    </div>

                    <div>
                      <Label className="text-[11px] text-slate-600">Selling Price (₹) *</Label>
                      <Input
                        type="number"
                        placeholder="e.g. 250"
                        value={newProdSellPrice}
                        onChange={(e) => setNewProdSellPrice(e.target.value)}
                        className="h-8 text-xs bg-white mt-0.5 font-mono"
                      />
                    </div>

                    <div>
                      <Label className="text-[11px] text-slate-600">Expected Purchase Cost (₹)</Label>
                      <Input
                        type="number"
                        placeholder="e.g. 210"
                        value={newProdCostPrice}
                        onChange={(e) => setNewProdCostPrice(e.target.value)}
                        className="h-8 text-xs bg-white mt-0.5 font-mono"
                      />
                    </div>
                  </div>

                  {/* Auto-Generated SKU-ID Display */}
                  <div className="p-2.5 bg-white border border-slate-200 rounded-md flex items-center justify-between">
                    <div>
                      <span className="text-[10px] font-semibold text-slate-500 uppercase block">
                        Auto-Generated Canonical SKU-ID
                      </span>
                      <span className="font-mono font-bold text-xs text-slate-900">
                        {newProdCustomSku || "Enter product name above"}
                      </span>
                    </div>

                    <Button
                      size="sm"
                      type="button"
                      disabled={submittingNewProd || !newProdName.trim() || !newProdSellPrice}
                      onClick={handleAddNewProduct}
                      className="h-7 text-xs bg-teal-700 hover:bg-teal-800 !text-white font-semibold shadow-xs"
                    >
                      Save Product & Add to Order
                    </Button>
                  </div>
                </div>
              )}

              {/* Search Existing Catalog Products */}
              {!showAddProductForm && (
                <div className="space-y-1.5">
                  <div className="relative">
                    <Search className="w-3.5 h-3.5 absolute left-2.5 top-2.5 text-slate-400" />
                    <Input
                      placeholder="Search existing products from catalog..."
                      value={catalogSearch}
                      onChange={(e) => setCatalogSearch(e.target.value)}
                      className="pl-8 h-8 text-xs bg-white"
                    />
                  </div>

                  {catalogSearch.trim() && (
                    <div className="border border-slate-200 rounded-md p-1.5 bg-slate-50 max-h-36 overflow-y-auto space-y-1">
                      {filteredCatalogForPicker.length === 0 ? (
                        <p className="text-[11px] text-slate-400 p-2 text-center">
                          No matching catalog items. Click "+ Add New Product" to register it.
                        </p>
                      ) : (
                        filteredCatalogForPicker.map((prod) => {
                          const alreadyIn = orderItems.some((it) => it.product_id === prod.product_id);
                          return (
                            <div
                              key={prod.product_id}
                              className="flex items-center justify-between p-1.5 hover:bg-white rounded transition-colors text-xs"
                            >
                              <div>
                                <span className="font-medium text-slate-900">{prod.name}</span>
                                <span className="text-slate-400 text-[10px] ml-2">
                                  Stock: {formatQty(prod.on_hand, prod.unit)}
                                </span>
                              </div>
                              <Button
                                size="sm"
                                disabled={alreadyIn}
                                onClick={() => {
                                  setOrderItems((prev) => [
                                    ...prev,
                                    {
                                      product_id: prod.product_id,
                                      name: prod.name,
                                      unit: prod.unit || "piece",
                                      order_qty: 10,
                                      unit_cost_rupees: (prod.cost_paise || 0) / 100,
                                      sku: prod.sku,
                                    },
                                  ]);
                                  setCatalogSearch("");
                                }}
                                className="h-6 px-2 text-[10px] bg-teal-700 hover:bg-teal-800 !text-white font-semibold"
                              >
                                {alreadyIn ? "Added" : "+ Add"}
                              </Button>
                            </div>
                          );
                        })
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Items in Current Order */}
            <div className="space-y-1.5 border-t border-slate-200 pt-3">
              <div className="flex items-center justify-between">
                <Label className="text-xs font-semibold text-slate-700">
                  Order Items ({orderItems.length})
                </Label>
              </div>

              {orderItems.length === 0 ? (
                <div className="p-6 border border-dashed border-slate-200 rounded-lg text-center text-slate-400 text-xs">
                  No items added yet. Search above or click "+ Add New Product".
                </div>
              ) : (
                <div className="border border-slate-200 rounded-lg divide-y divide-slate-100 overflow-hidden">
                  {orderItems.map((it, idx) => (
                    <div
                      key={idx}
                      className="p-2.5 bg-white flex items-center justify-between gap-2 text-xs"
                    >
                      <div className="flex-1 min-w-0">
                        <span className="font-semibold text-slate-900 block truncate">{it.name}</span>
                        {it.sku && <span className="text-[10px] font-mono text-slate-400">{it.sku}</span>}
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        <div className="w-20">
                          <Input
                            type="number"
                            min={1}
                            value={it.order_qty}
                            onChange={(e) => {
                              const q = Math.max(1, parseInt(e.target.value, 10) || 1);
                              setOrderItems((prev) =>
                                prev.map((item, i) => (i === idx ? { ...item, order_qty: q } : item))
                              );
                            }}
                            className="h-7 text-xs font-mono text-center"
                          />
                        </div>

                        <div className="w-24">
                          <Input
                            type="number"
                            step="0.01"
                            value={it.unit_cost_rupees}
                            onChange={(e) => {
                              const c = parseFloat(e.target.value) || 0;
                              setOrderItems((prev) =>
                                prev.map((item, i) =>
                                  i === idx ? { ...item, unit_cost_rupees: c } : item
                                )
                              );
                            }}
                            className="h-7 text-xs font-mono"
                          />
                        </div>

                        <button
                          type="button"
                          onClick={() => setOrderItems((prev) => prev.filter((_, i) => i !== idx))}
                          className="w-6 h-6 rounded grid place-items-center text-slate-400 hover:text-slate-700"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          <DialogFooter className="p-3 border-t border-slate-200 bg-slate-50 shrink-0 gap-2 sm:gap-0">
            <Button
              variant="outline"
              size="sm"
              onClick={() => setCreateOrderModalOpen(false)}
              disabled={submittingCreateOrder}
              className="text-xs"
            >
              Cancel
            </Button>
            <Button
              size="sm"
              onClick={() => handlePlaceOrder(true)}
              disabled={submittingCreateOrder || orderItems.length === 0 || !selectedSupplierId}
              className="bg-teal-700 hover:bg-teal-800 !text-white font-semibold text-xs shadow-xs"
            >
              Place Order & Send WhatsApp
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ============================================================== */}
      {/* POPUP: ADD SUPPLIER                                            */}
      {/* ============================================================== */}
      <Dialog open={addSupplierModalOpen} onOpenChange={setAddSupplierModalOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="text-base font-bold text-slate-900">Add Supplier</DialogTitle>
            <DialogDescription className="text-xs text-slate-500">
              Register a distributor or vendor contact for sending WhatsApp orders.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-3 py-2 text-xs">
            <div>
              <Label className="text-xs font-semibold text-slate-700">Supplier Name *</Label>
              <Input
                placeholder="e.g. Sri Lakshmi Wholesalers"
                value={newSupName}
                onChange={(e) => setNewSupName(e.target.value)}
                className="text-xs h-8.5 mt-1"
              />
            </div>

            <div>
              <Label className="text-xs font-semibold text-slate-700">
                WhatsApp Phone Number (10 digits)
              </Label>
              <Input
                placeholder="e.g. 9876543210"
                value={newSupPhone}
                onChange={(e) => setNewSupPhone(e.target.value)}
                className="text-xs font-mono h-8.5 mt-1"
              />
            </div>

            <div>
              <Label className="text-xs font-semibold text-slate-700">Contact Person (Optional)</Label>
              <Input
                placeholder="e.g. Rajesh Kumar"
                value={newSupContact}
                onChange={(e) => setNewSupContact(e.target.value)}
                className="text-xs h-8.5 mt-1"
              />
            </div>
          </div>

          <DialogFooter className="gap-2 sm:gap-0">
            <Button
              variant="outline"
              size="sm"
              onClick={() => setAddSupplierModalOpen(false)}
              disabled={submittingSupplier}
              className="text-xs"
            >
              Cancel
            </Button>
            <Button
              size="sm"
              onClick={handleAddSupplier}
              disabled={submittingSupplier || !newSupName.trim()}
              className="bg-teal-700 hover:bg-teal-800 !text-white font-semibold text-xs shadow-xs"
            >
              Save Supplier
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
