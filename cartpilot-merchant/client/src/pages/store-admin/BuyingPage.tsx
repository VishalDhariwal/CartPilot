import React, { useState, useEffect, useCallback } from "react";
import { useLocation } from "wouter";
import {
  Truck,
  ShoppingCart,
  Users,
  Phone,
  MessageCircle,
  Plus,
  CheckCircle2,
  Clock,
  Package,
  Calendar,
  DollarSign,
  ArrowRight,
  TrendingDown,
  Layers,
  RotateCcw,
  Eye,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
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
import { useStaffAuth, hasRole } from "@/contexts/AuthContext";
import { rupees, formatQty } from "@/lib/pricing";
import { toast } from "sonner";

export default function BuyingPage() {
  const storeId = useActiveStoreId();
  const { stores } = useStaffAuth();
  const activeStore = stores.find((s) => s.id === storeId);
  const role = activeStore?.role;
  const isOwnerOrManager = hasRole(role, "manager");

  const [activeTab, setActiveTab] = useState("shopping_list");

  // Shopping List State
  const [shoppingGroups, setShoppingGroups] = useState<any[]>([]);
  const [loadingShopping, setLoadingShopping] = useState(false);
  const [customQuantities, setCustomQuantities] = useState<Record<string, number>>({});
  const [selectedShoppingGroup, setSelectedShoppingGroup] = useState<any | null>(null);

  const getGroupEstimatedCost = (grp: any) => {
    if (!grp) return 0;
    return (grp.items || []).reduce((sum: number, it: any) => {
      const qty = customQuantities[it.product_id] ?? it.suggested_qty;
      return sum + (qty * (it.last_cost_paise || 0));
    }, 0);
  };

  // Deliveries State
  const [expectedOrders, setExpectedOrders] = useState<any[]>([]);
  const [receivedGoods, setReceivedGoods] = useState<any[]>([]);
  const [loadingDeliveries, setLoadingDeliveries] = useState(false);

  // Receive Goods Modal State
  const [receiveModalOpen, setReceiveModalOpen] = useState(false);
  const [selectedPo, setSelectedPo] = useState<any | null>(null);
  const [receivedItemsPayload, setReceivedItemsPayload] = useState<any[]>([]);
  const [submittingReceive, setSubmittingReceive] = useState(false);

  // Suppliers Summary State
  const [suppliersList, setSuppliersList] = useState<any[]>([]);
  const [multiSupplierComparisons, setMultiSupplierComparisons] = useState<any[]>([]);
  const [loadingSuppliers, setLoadingSuppliers] = useState(false);

  // Supplier Return Modal State (Spec 13 §10.6)
  const [returnModalOpen, setReturnModalOpen] = useState(false);
  const [returnSupplierId, setReturnSupplierId] = useState("");
  const [returnProductId, setReturnProductId] = useState("");
  const [returnQty, setReturnQty] = useState("1");
  const [returnCostRupees, setReturnCostRupees] = useState("");
  const [returnNote, setReturnNote] = useState("Damaged / Defective stock on delivery");
  const [submittingReturn, setSubmittingReturn] = useState(false);
  const [stockItems, setStockItems] = useState<any[]>([]);

  const openReturnModal = async (initialSupplierId?: string) => {
    if (initialSupplierId) {
      setReturnSupplierId(initialSupplierId);
    } else if (suppliersList.length > 0) {
      setReturnSupplierId(suppliersList[0].id);
    }
    setReturnQty("1");
    setReturnNote("Damaged / expired goods returned to supplier");
    setReturnModalOpen(true);

    if (storeId && stockItems.length === 0) {
      try {
        const res = await platformApi.getStock(storeId);
        const items = res.items || [];
        setStockItems(items);
        if (items.length > 0) {
          setReturnProductId(items[0].product_id);
          const cost = items[0].cost_paise || items[0].unit_cost_paise || 0;
          setReturnCostRupees((cost / 100).toFixed(2));
        }
      } catch (e) {
        console.error("Failed to load stock items for return", e);
      }
    }
  };

  const handleProductSelectChange = (pid: string) => {
    setReturnProductId(pid);
    const sel = stockItems.find((s) => s.product_id === pid);
    if (sel) {
      const cost = sel.cost_paise || sel.unit_cost_paise || 0;
      setReturnCostRupees((cost / 100).toFixed(2));
    }
  };

  const handleConfirmReturn = async () => {
    if (!storeId || !returnSupplierId || !returnProductId) {
      toast.error("Please select a supplier and product to return.");
      return;
    }
    const q = parseInt(returnQty, 10);
    if (isNaN(q) || q <= 0) {
      toast.error("Return quantity must be greater than zero.");
      return;
    }
    const costRupees = parseFloat(returnCostRupees) || 0;
    const unitCostPaise = Math.round(costRupees * 100);

    setSubmittingReturn(true);
    try {
      await platformApi.recordSupplierReturn(storeId, returnSupplierId, {
        items: [
          {
            product_id: returnProductId,
            qty: q,
            unit_cost_paise: unitCostPaise,
            cost_unit_qty: 1,
          },
        ],
        note: returnNote.trim() || undefined,
      });

      const sup = suppliersList.find((s) => s.id === returnSupplierId);
      toast.success(
        `Return recorded! ₹${((q * unitCostPaise) / 100).toFixed(2)} subtracted from dues to ${
          sup?.name || "supplier"
        }.`
      );
      setReturnModalOpen(false);
      await Promise.all([loadDeliveries(), loadSuppliers()]);
    } catch (err: any) {
      toast.error(err.message || "Failed to record supplier return");
    } finally {
      setSubmittingReturn(false);
    }
  };

  // Load Shopping List
  const loadShoppingList = useCallback(async () => {
    if (!storeId) return;
    setLoadingShopping(true);
    try {
      const res = await platformApi.getShoppingList(storeId);
      setShoppingGroups(res.groups || []);
    } catch (err: any) {
      toast.error(err.message || "Failed to load shopping list");
    } finally {
      setLoadingShopping(false);
    }
  }, [storeId]);

  // Load Deliveries
  const loadDeliveries = useCallback(async () => {
    if (!storeId) return;
    setLoadingDeliveries(true);
    try {
      const res = await platformApi.getBuyingDeliveries(storeId);
      setExpectedOrders(res.expected || []);
      setReceivedGoods(res.received || []);
    } catch (err: any) {
      toast.error(err.message || "Failed to load deliveries");
    } finally {
      setLoadingDeliveries(false);
    }
  }, [storeId]);

  // Load Suppliers Summary
  const loadSuppliers = useCallback(async () => {
    if (!storeId) return;
    setLoadingSuppliers(true);
    try {
      const res = await platformApi.getBuyingSuppliersSummary(storeId);
      setSuppliersList(res.suppliers || []);
      setMultiSupplierComparisons(res.comparisons || []);
    } catch (err: any) {
      toast.error(err.message || "Failed to load suppliers summary");
    } finally {
      setLoadingSuppliers(false);
    }
  }, [storeId]);

  useEffect(() => {
    loadShoppingList();
    loadDeliveries();
    loadSuppliers();
  }, [loadShoppingList, loadDeliveries, loadSuppliers]);

  // 10.1 WhatsApp generator per supplier
  const sendSupplierWhatsApp = (group: any) => {
    const supplierName = group.supplier?.name || "Supplier";
    const phoneClean = group.supplier?.phone?.replace(/\D/g, "") || "";
    const storeName = activeStore?.name || "our shop";

    const itemLines = (group.items || []).map((it: any) => {
      const qty = customQuantities[it.product_id] ?? it.suggested_qty;
      if (it.purchase_unit_qty > 1 && it.purchase_unit_label) {
        const bags = Math.max(1, Math.round(qty / it.purchase_unit_qty));
        return `${it.name} – ${bags} ${it.purchase_unit_label} (${formatQty(qty, it.unit)})`;
      }
      return `${it.name} – ${formatQty(qty, it.unit)}`;
    });

    const text = encodeURIComponent(
      `Namaste ${supplierName}, please send:\n${itemLines.join("\n")}\n– ${storeName}`
    );

    const url = phoneClean
      ? `https://wa.me/91${phoneClean}?text=${text}`
      : `https://wa.me/?text=${text}`;
    window.open(url, "_blank");
  };

  const saveGroupAsOrder = async (group: any) => {
    if (!storeId || !group.supplier?.id) {
      toast.error("A supplier must be assigned to create a formal order.");
      return;
    }
    try {
      const itemsPayload = (group.items || []).map((it: any) => ({
        product_id: it.product_id,
        ordered_qty: customQuantities[it.product_id] ?? it.suggested_qty,
        unit_cost_paise: it.last_cost_paise || 0,
      }));

      await platformApi.createPurchaseOrder(storeId, {
        supplier_id: group.supplier.id,
        items: itemsPayload,
      });

      toast.success(`Draft order created for ${group.supplier.name}`);
      await Promise.all([loadShoppingList(), loadDeliveries()]);
    } catch (err: any) {
      toast.error(err.message || "Failed to create supplier order");
    }
  };

  const openReceiveModal = (po: any) => {
    setSelectedPo(po);
    setReceivedItemsPayload(
      (po.items || []).map((it: any) => ({
        product_id: it.product_id,
        product_name: it.product_name,
        ordered_qty: it.ordered_qty,
        received_qty: it.ordered_qty,
        unit: it.unit || "piece",
        unit_cost_paise: it.unit_cost_paise || 0,
        batch_number: "",
        expiry_date: "",
      }))
    );
    setReceiveModalOpen(true);
  };

  const handleConfirmReceive = async () => {
    if (!storeId || !selectedPo) return;
    setSubmittingReceive(true);
    try {
      await platformApi.receiveGoods(storeId, selectedPo.id, {
        items: receivedItemsPayload.map((it) => ({
          product_id: it.product_id,
          received_qty: it.received_qty,
          unit_cost_paise: it.unit_cost_paise,
          batch_number: it.batch_number.trim() || undefined,
          expiry_date: it.expiry_date.trim() || undefined,
        })),
      });

      toast.success("Goods received and added to active inventory");
      setReceiveModalOpen(false);
      await Promise.all([loadDeliveries(), loadShoppingList(), loadSuppliers()]);
    } catch (err: any) {
      toast.error(err.message || "Failed to receive goods");
    } finally {
      setSubmittingReceive(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* Page Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-display font-extrabold text-slate-900 tracking-tight">
            Buying & Procurement
          </h1>
          <p className="text-xs sm:text-sm text-slate-500">
            Smart supplier reorders grouped by vendor, incoming delivery tracking, and purchase rates.
          </p>
        </div>
      </div>

      {/* Tabs */}
      <Tabs value={activeTab} onValueChange={setActiveTab} className="w-full">
        <TabsList className="grid grid-cols-3 max-w-md h-auto p-1 bg-slate-200/70 rounded-xl gap-1">
          <TabsTrigger value="shopping_list" className="h-9 text-xs sm:text-sm font-bold">
            Shopping list
          </TabsTrigger>
          <TabsTrigger value="deliveries" className="h-9 text-xs sm:text-sm font-bold">
            Deliveries
          </TabsTrigger>
          <TabsTrigger value="suppliers" className="h-9 text-xs sm:text-sm font-bold">
            Suppliers
          </TabsTrigger>
        </TabsList>

        {/* ============================================================== */}
        {/* TAB 10.1: Shopping List                                        */}
        {/* ============================================================== */}
        <TabsContent value="shopping_list" className="space-y-5 pt-3">
          {loadingShopping ? (
            <div className="space-y-4">
              {[1, 2].map((n) => (
                <div key={n} className="h-44 bg-white rounded-2xl border border-slate-200 animate-pulse" />
              ))}
            </div>
          ) : shoppingGroups.length === 0 ? (
            <div className="bg-white border border-slate-200 rounded-2xl p-12 text-center max-w-md mx-auto my-6 space-y-2">
              <CheckCircle2 className="w-10 h-10 text-emerald-500 mx-auto" />
              <h3 className="font-bold text-slate-900">Your shopping list is clear</h3>
              <p className="text-xs text-slate-500">
                All fast-selling items have sufficient stock. Check back when items run low.
              </p>
            </div>
          ) : (
            <div className="border border-slate-200 rounded-2xl bg-white shadow-sm overflow-hidden">
              <div className="p-4 border-b border-slate-100 flex items-center justify-between">
                <div>
                  <h3 className="font-bold text-sm text-slate-900">Supplier Reorder Summary</h3>
                  <p className="text-xs text-slate-500">
                    {shoppingGroups.length} supplier reorder groups. Click any row or "View items" to review suggested quantities in detail.
                  </p>
                </div>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-xs text-left min-w-[760px]">
                  <thead className="bg-slate-50/80 text-slate-500 uppercase tracking-wider text-[11px] font-bold border-b border-slate-100">
                    <tr>
                      <th className="py-3 px-4">Supplier</th>
                      <th className="py-3 px-4">Items to Reorder</th>
                      <th className="py-3 px-4 text-right">Est. Order Cost</th>
                      <th className="py-3 px-4 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {shoppingGroups.map((grp: any, gIdx: number) => {
                      const estCost = getGroupEstimatedCost(grp);
                      const itemsPreview = (grp.items || [])
                        .slice(0, 3)
                        .map((it: any) => it.name)
                        .join(", ");
                      const remainingCount = Math.max(0, (grp.items || []).length - 3);

                      return (
                        <tr
                          key={gIdx}
                          onClick={() => setSelectedShoppingGroup(grp)}
                          className="hover:bg-slate-50/80 cursor-pointer transition-colors"
                        >
                          <td className="py-3.5 px-4">
                            <div className="font-bold text-slate-900 text-sm">
                              {grp.supplier?.name || "General / No preferred supplier set"}
                            </div>
                            <div className="text-[11px] text-slate-500 flex items-center gap-2 mt-0.5 font-mono">
                              {grp.supplier?.phone || "No phone"}
                            </div>
                          </td>
                          <td className="py-3.5 px-4 max-w-[340px]">
                            <div className="flex items-center gap-2 mb-1">
                              <span className="font-bold text-xs bg-teal-50 text-teal-800 border border-teal-200 px-2 py-0.5 rounded-full">
                                {grp.items?.length || 0} items
                              </span>
                            </div>
                            <p className="text-[11px] text-slate-600 truncate">
                              {itemsPreview}
                              {remainingCount > 0 ? ` +${remainingCount} more` : ""}
                            </p>
                          </td>
                          <td className="py-3.5 px-4 text-right">
                            <span className="font-mono font-bold text-slate-900 text-sm">
                              {rupees(estCost)}
                            </span>
                            <span className="block text-[10px] text-slate-400">estimated</span>
                          </td>
                          <td className="py-3.5 px-4 text-right" onClick={(e) => e.stopPropagation()}>
                            <div className="flex items-center justify-end gap-1.5">
                              <Button
                                size="sm"
                                variant="outline"
                                onClick={() => setSelectedShoppingGroup(grp)}
                                className="h-8 text-xs font-bold gap-1 text-slate-700 hover:text-teal-700"
                              >
                                <Eye className="w-3.5 h-3.5" />
                                View items
                              </Button>
                              <Button
                                size="sm"
                                onClick={() => sendSupplierWhatsApp(grp)}
                                className="h-8 bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs gap-1.5 shadow-sm"
                              >
                                <MessageCircle className="w-3.5 h-3.5" />
                                WhatsApp
                              </Button>
                              {grp.supplier?.id && (
                                <Button
                                  size="sm"
                                  variant="outline"
                                  onClick={() => saveGroupAsOrder(grp)}
                                  className="h-8 text-xs font-bold gap-1"
                                >
                                  <Truck className="w-3.5 h-3.5" />
                                  Order
                                </Button>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </TabsContent>

        {/* ============================================================== */}
        {/* TAB 10.2: Deliveries                                           */}
        {/* ============================================================== */}
        <TabsContent value="deliveries" className="space-y-5 pt-3">
          {/* Expected Orders */}
          <div className="bg-white border border-slate-200 rounded-2xl p-5 shadow-sm space-y-3">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="font-bold text-base text-slate-900">Expected Deliveries (Open POs)</h3>
                <p className="text-xs text-slate-500">Pending purchase orders awaiting warehouse or store delivery.</p>
              </div>
              <Button
                size="sm"
                variant="outline"
                onClick={() => openReturnModal()}
                className="border-rose-300 text-rose-700 hover:bg-rose-50 font-bold text-xs h-8 gap-1.5"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                Return to Supplier
              </Button>
            </div>
            {expectedOrders.length === 0 ? (
              <p className="text-xs text-slate-400 py-6 text-center">No open purchase orders pending delivery.</p>
            ) : (
              <div className="overflow-x-auto border border-slate-200 rounded-xl">
                <table className="w-full text-xs text-left min-w-[700px]">
                  <thead className="bg-slate-50 text-slate-500 uppercase tracking-wider text-[11px] font-bold border-b border-slate-200">
                    <tr>
                      <th className="py-2.5 px-3">PO Number</th>
                      <th className="py-2.5 px-3">Supplier</th>
                      <th className="py-2.5 px-3">Items & Order Date</th>
                      <th className="py-2.5 px-3">Expected Delivery</th>
                      <th className="py-2.5 px-3 text-right">Total Cost</th>
                      <th className="py-2.5 px-3 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {expectedOrders.map((po: any) => (
                      <tr key={po.id} className="hover:bg-slate-50/50">
                        <td className="py-3 px-3 font-mono font-bold text-slate-900">
                          PO #{po.po_number || po.id.slice(0, 8)}
                        </td>
                        <td className="py-3 px-3">
                          <span className="text-xs font-bold text-purple-700 bg-purple-50 px-2 py-0.5 rounded-full inline-block">
                            {po.supplier_name || "Supplier"}
                          </span>
                        </td>
                        <td className="py-3 px-3 text-slate-600">
                          {po.items?.length || 0} items · Ordered {po.created_at?.slice(0, 10)}
                        </td>
                        <td className="py-3 px-3 text-slate-600">
                          {po.expected_delivery_date || "Not set"}
                        </td>
                        <td className="py-3 px-3 text-right font-mono font-bold text-slate-900">
                          {rupees(po.total_cost_paise || 0)}
                        </td>
                        <td className="py-3 px-3 text-right">
                          <Button
                            size="sm"
                            onClick={() => openReceiveModal(po)}
                            className="bg-teal-700 hover:bg-teal-800 text-white font-bold text-xs h-8"
                          >
                            Receive Goods
                          </Button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* Received History (GRNs) */}
          <div className="bg-white border border-slate-200 rounded-2xl p-5 shadow-sm space-y-3">
            <h3 className="font-bold text-base text-slate-900">Received Goods (Last 30 Days)</h3>
            {receivedGoods.length === 0 ? (
              <p className="text-xs text-slate-400 py-6 text-center">No goods receipt records found in the last 30 days.</p>
            ) : (
              <div className="overflow-x-auto border border-slate-200 rounded-xl">
                <table className="w-full text-xs text-left min-w-[540px]">
                  <thead className="bg-slate-50 text-slate-500 uppercase tracking-wider text-[11px] font-bold border-b border-slate-200">
                    <tr>
                      <th className="py-2.5 px-3">Supplier</th>
                      <th className="py-2.5 px-3">Received Date</th>
                      <th className="py-2.5 px-3">Items Received</th>
                      <th className="py-2.5 px-3 text-right">Total Value</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {receivedGoods.map((grn: any) => (
                      <tr key={grn.id} className="hover:bg-slate-50/50">
                        <td className="py-3 px-3 font-bold text-slate-900">
                          {grn.supplier_name || "Supplier"}
                        </td>
                        <td className="py-3 px-3 text-slate-600">
                          {grn.received_at?.slice(0, 10)}
                        </td>
                        <td className="py-3 px-3 text-slate-600">
                          {grn.items_count || 1} items received
                        </td>
                        <td className="py-3 px-3 text-right font-mono font-bold text-slate-900">
                          {rupees(grn.total_value_paise || 0)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </TabsContent>

        {/* ============================================================== */}
        {/* TAB 10.3: Suppliers & Price Comparison                         */}
        {/* ============================================================== */}
        <TabsContent value="suppliers" className="space-y-5 pt-3">
          {/* Multi-Supplier Price Comparisons */}
          {multiSupplierComparisons.length > 0 && (
            <div className="bg-white border border-slate-200 rounded-2xl p-5 shadow-sm space-y-3">
              <h3 className="font-bold text-base text-slate-900 flex items-center gap-1.5">
                <TrendingDown className="w-4 h-4 text-teal-700" />
                Purchase Rate Comparisons (2+ Suppliers)
              </h3>
              <p className="text-xs text-slate-500">
                Compare supplier purchase costs on common items. Cheapest supplier listed first.
              </p>

              <div className="overflow-x-auto">
                <div className="divide-y divide-slate-100 text-xs min-w-[500px]">
                  {multiSupplierComparisons.map((comp: any, idx: number) => (
                    <div key={idx} className="py-3 space-y-1.5">
                      <span className="font-bold text-slate-900 block">{comp.product_name}</span>
                      <div className="flex flex-wrap gap-2">
                        {comp.rates.map((r: any, rIdx: number) => (
                          <div
                            key={rIdx}
                            className={`p-2 rounded-xl border text-[11px] ${
                              rIdx === 0
                                ? "bg-emerald-50 border-emerald-300 text-emerald-900 font-bold"
                                : "bg-slate-50 border-slate-200 text-slate-700"
                            }`}
                          >
                            <span>{r.supplier_name}: </span>
                            <span className="font-mono">{rupees(r.cost_paise)}</span>
                            {rIdx === 0 && <span className="ml-1 text-[10px] text-emerald-700">★ Best rate</span>}
                          </div>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}

          {/* Suppliers List */}
          <div className="bg-white border border-slate-200 rounded-2xl shadow-sm overflow-hidden text-xs">
            <div className="p-4 border-b border-slate-100">
              <h3 className="font-bold text-sm text-slate-900">Registered Suppliers</h3>
              <p className="text-xs text-slate-500">Direct distributor contacts, payment terms, and pending accounts payable.</p>
            </div>
            {suppliersList.length === 0 ? (
              <p className="text-slate-400 py-8 text-center">No suppliers configured yet.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-left min-w-[650px]">
                  <thead className="bg-slate-50 text-slate-500 uppercase tracking-wider text-[11px] font-bold border-b border-slate-200">
                    <tr>
                      <th className="py-2.5 px-4">Supplier</th>
                      <th className="py-2.5 px-4">Phone / Contact</th>
                      <th className="py-2.5 px-4">Payment Terms</th>
                      <th className="py-2.5 px-4">Delivery Schedule</th>
                      <th className="py-2.5 px-4 text-right">Current Due</th>
                      <th className="py-2.5 px-4 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {suppliersList.map((sup: any) => {
                      const phoneClean = sup.phone?.replace(/\D/g, "") || "";
                      return (
                        <tr key={sup.id} className="hover:bg-slate-50/50">
                          <td className="py-3 px-4 font-bold text-slate-900 text-sm">
                            {sup.name}
                          </td>
                          <td className="py-3 px-4 text-slate-600 font-mono">
                            {sup.phone || "—"}
                          </td>
                          <td className="py-3 px-4 text-slate-600">
                            {sup.payment_terms_days ? `${sup.payment_terms_days} days net` : "15 days net"}
                          </td>
                          <td className="py-3 px-4 text-slate-600">
                            {sup.usual_delivery_days || "Standard"}
                          </td>
                          <td className="py-3 px-4 text-right">
                            {sup.current_due_paise > 0 ? (
                              <span className="font-mono font-bold text-rose-700 bg-rose-50 border border-rose-200 px-2 py-0.5 rounded">
                                {rupees(sup.current_due_paise)}
                              </span>
                            ) : (
                              <span className="text-slate-400 font-mono">₹0.00</span>
                            )}
                          </td>
                          <td className="py-3 px-4 text-right">
                            <div className="flex items-center justify-end gap-1.5">
                              {phoneClean && (
                                <>
                                  <a
                                    href={`tel:${phoneClean}`}
                                    className="p-1.5 rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-50"
                                    title="Call"
                                  >
                                    <Phone className="w-3.5 h-3.5" />
                                  </a>
                                  <a
                                    href={`https://wa.me/91${phoneClean}`}
                                    target="_blank"
                                    rel="noreferrer"
                                    className="p-1.5 rounded-lg border border-slate-200 text-emerald-600 hover:bg-slate-50"
                                    title="WhatsApp"
                                  >
                                    <MessageCircle className="w-3.5 h-3.5" />
                                  </a>
                                </>
                              )}
                              <Button
                                size="sm"
                                variant="outline"
                                onClick={() => openReturnModal(sup.id)}
                                className="h-7 text-[11px] font-semibold text-rose-700 border-rose-200 hover:bg-rose-50"
                              >
                                Return
                              </Button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </TabsContent>
      </Tabs>

      {/* Receive Goods Dialog */}
      <Dialog open={receiveModalOpen} onOpenChange={setReceiveModalOpen}>
        <DialogContent className="sm:max-w-xl max-h-[85vh] flex flex-col">
          <DialogHeader>
            <DialogTitle>Receive Goods · {selectedPo?.supplier_name}</DialogTitle>
            <DialogDescription>
              Confirm received quantities and purchase costs to update stock levels.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-3 py-2 overflow-y-auto flex-1 text-xs">
            {receivedItemsPayload.map((it, idx) => (
              <div key={idx} className="p-3 bg-slate-50 border border-slate-200 rounded-xl space-y-2">
                <div className="flex justify-between font-bold text-slate-900">
                  <span>{it.product_name}</span>
                  <span className="text-slate-500">Ordered: {formatQty(it.ordered_qty, it.unit)}</span>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  <div>
                    <Label className="text-[10px] font-bold text-slate-600">Received Qty</Label>
                    <Input
                      type="number"
                      value={it.received_qty}
                      onChange={(e) => {
                        const val = parseFloat(e.target.value) || 0;
                        setReceivedItemsPayload((prev) =>
                          prev.map((item, i) => (i === idx ? { ...item, received_qty: val } : item))
                        );
                      }}
                      className="h-8 text-xs font-mono"
                    />
                  </div>

                  <div>
                    <Label className="text-[10px] font-bold text-slate-600">Unit Cost (₹)</Label>
                    <Input
                      type="number"
                      step="0.01"
                      value={(it.unit_cost_paise / 100).toString()}
                      onChange={(e) => {
                        const val = Math.round((parseFloat(e.target.value) || 0) * 100);
                        setReceivedItemsPayload((prev) =>
                          prev.map((item, i) => (i === idx ? { ...item, unit_cost_paise: val } : item))
                        );
                      }}
                      className="h-8 text-xs font-mono"
                    />
                  </div>

                  <div>
                    <Label className="text-[10px] font-bold text-slate-600">Batch #</Label>
                    <Input
                      placeholder="Optional"
                      value={it.batch_number}
                      onChange={(e) => {
                        const val = e.target.value;
                        setReceivedItemsPayload((prev) =>
                          prev.map((item, i) => (i === idx ? { ...item, batch_number: val } : item))
                        );
                      }}
                      className="h-8 text-xs font-mono"
                    />
                  </div>

                  <div>
                    <Label className="text-[10px] font-bold text-slate-600">Expiry Date</Label>
                    <Input
                      type="date"
                      value={it.expiry_date}
                      onChange={(e) => {
                        const val = e.target.value;
                        setReceivedItemsPayload((prev) =>
                          prev.map((item, i) => (i === idx ? { ...item, expiry_date: val } : item))
                        );
                      }}
                      className="h-8 text-xs"
                    />
                  </div>
                </div>
              </div>
            ))}
          </div>

          <DialogFooter className="gap-2 sm:gap-0">
            <Button variant="outline" onClick={() => setReceiveModalOpen(false)} disabled={submittingReceive}>
              Cancel
            </Button>
            <Button
              onClick={handleConfirmReceive}
              disabled={submittingReceive}
              className="bg-teal-700 hover:bg-teal-800 text-white font-bold"
            >
              Confirm Goods Receipt
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Return to Supplier Modal (Spec 13 §10.6) */}
      <Dialog open={returnModalOpen} onOpenChange={setReturnModalOpen}>
        <DialogContent className="max-w-md bg-white rounded-2xl">
          <DialogHeader>
            <DialogTitle className="text-base font-bold text-slate-900 flex items-center gap-2">
              <RotateCcw className="w-4 h-4 text-rose-600" />
              Return Goods to Supplier
            </DialogTitle>
            <DialogDescription className="text-xs text-slate-500">
              Record returned or defective goods. The credit value will be deducted from your supplier dues.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4 pt-2 text-xs">
            {/* Supplier Select */}
            <div className="space-y-1.5">
              <Label className="font-bold text-slate-700">Supplier *</Label>
              <select
                value={returnSupplierId}
                onChange={(e) => setReturnSupplierId(e.target.value)}
                className="w-full h-9 rounded-xl border border-slate-200 bg-white px-3 text-xs"
              >
                {suppliersList.map((sup: any) => (
                  <option key={sup.id} value={sup.id}>
                    {sup.name} {sup.phone ? `(${sup.phone})` : ""}
                  </option>
                ))}
              </select>
            </div>

            {/* Product Select */}
            <div className="space-y-1.5">
              <Label className="font-bold text-slate-700">Product to Return *</Label>
              <select
                value={returnProductId}
                onChange={(e) => handleProductSelectChange(e.target.value)}
                className="w-full h-9 rounded-xl border border-slate-200 bg-white px-3 text-xs"
              >
                {stockItems.map((st: any) => (
                  <option key={st.product_id} value={st.product_id}>
                    {st.name} {st.brand ? `[${st.brand}]` : ""} (Stock: {formatQty(st.on_hand || 0, st.unit)})
                  </option>
                ))}
              </select>
            </div>

            {/* Qty & Cost */}
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label className="font-bold text-slate-700">Return Qty *</Label>
                <Input
                  type="number"
                  min="1"
                  value={returnQty}
                  onChange={(e) => setReturnQty(e.target.value)}
                  className="h-9 text-xs font-mono rounded-xl"
                />
              </div>

              <div className="space-y-1.5">
                <Label className="font-bold text-slate-700">Unit Cost (₹) *</Label>
                <Input
                  type="number"
                  step="0.01"
                  min="0"
                  value={returnCostRupees}
                  onChange={(e) => setReturnCostRupees(e.target.value)}
                  className="h-9 text-xs font-mono rounded-xl"
                />
              </div>
            </div>

            {/* Reason / Note */}
            <div className="space-y-1.5">
              <Label className="font-bold text-slate-700">Return Reason / Note</Label>
              <Input
                value={returnNote}
                onChange={(e) => setReturnNote(e.target.value)}
                placeholder="e.g. Broken seal, expired batch, quality dispute"
                className="h-9 text-xs rounded-xl"
              />
            </div>

            {/* Credit Value Preview */}
            <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 flex items-center justify-between">
              <span className="font-bold text-rose-900">Total Credit Value:</span>
              <span className="font-mono font-black text-rose-700 text-sm">
                ₹{((parseInt(returnQty, 10) || 0) * (parseFloat(returnCostRupees) || 0)).toFixed(2)}
              </span>
            </div>
          </div>

          <DialogFooter className="gap-2 sm:gap-0 pt-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setReturnModalOpen(false)}
              disabled={submittingReturn}
              className="rounded-xl text-xs"
            >
              Cancel
            </Button>
            <Button
              type="button"
              size="sm"
              onClick={handleConfirmReturn}
              disabled={submittingReturn || !returnSupplierId || !returnProductId}
              className="rounded-xl text-xs bg-rose-600 hover:bg-rose-700 text-white font-bold"
            >
              {submittingReturn ? "Recording Return..." : "Confirm Return & Credit"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Shopping Group Details Modal Popup */}
      <Dialog
        open={Boolean(selectedShoppingGroup)}
        onOpenChange={(open) => {
          if (!open) setSelectedShoppingGroup(null);
        }}
      >
        <DialogContent className="sm:max-w-3xl max-h-[90vh] flex flex-col p-0 overflow-hidden bg-white rounded-2xl shadow-xl">
          <DialogHeader className="p-5 border-b border-slate-100 bg-slate-50/70">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pr-6">
              <div>
                <DialogTitle className="text-base font-bold text-slate-900 flex items-center gap-2">
                  <ShoppingCart className="w-5 h-5 text-teal-700" />
                  {selectedShoppingGroup?.supplier?.name || "General Shopping List"}
                </DialogTitle>
                <DialogDescription className="text-xs text-slate-500 mt-0.5">
                  {selectedShoppingGroup?.supplier?.phone || "No phone registered"} · {selectedShoppingGroup?.items?.length || 0} suggested reorder items
                </DialogDescription>
              </div>

              <div className="text-left sm:text-right">
                <span className="text-[11px] font-semibold text-slate-500 block">Est. Group Total</span>
                <span className="font-mono font-black text-lg text-teal-800">
                  {rupees(getGroupEstimatedCost(selectedShoppingGroup))}
                </span>
              </div>
            </div>
          </DialogHeader>

          {/* Scrollable table of reorder items */}
          <div className="flex-1 overflow-y-auto p-4 space-y-3">
            <div className="overflow-x-auto border border-slate-200 rounded-xl">
              <table className="w-full text-xs text-left min-w-[620px]">
                <thead className="bg-slate-50 text-slate-500 uppercase tracking-wider text-[10px] font-bold border-b border-slate-200">
                  <tr>
                    <th className="py-2.5 px-3">Item & Stock</th>
                    <th className="py-2.5 px-3 text-right">Last Purchase Cost</th>
                    <th className="py-2.5 px-3 text-center">Suggested Qty</th>
                    <th className="py-2.5 px-3">Unit Pack</th>
                    <th className="py-2.5 px-3 text-right">Est. Line Cost</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {(selectedShoppingGroup?.items || []).map((it: any) => {
                    const currentVal = customQuantities[it.product_id] ?? it.suggested_qty;
                    const lineCost = currentVal * (it.last_cost_paise || 0);

                    return (
                      <tr key={it.product_id} className="hover:bg-slate-50/50">
                        <td className="py-3 px-3">
                          <span className="font-bold text-slate-900 block">{it.name}</span>
                          <span className="text-[11px] text-slate-500">
                            In stock:{" "}
                            <strong className={it.on_hand <= 0 ? "text-rose-600" : "text-slate-700"}>
                              {formatQty(it.on_hand, it.unit)}
                            </strong>
                          </span>
                        </td>
                        <td className="py-3 px-3 text-right font-mono font-medium text-slate-600">
                          {it.last_cost_paise != null ? rupees(it.last_cost_paise) : "—"}
                        </td>
                        <td className="py-3 px-3 text-center">
                          <Input
                            type="number"
                            min="0"
                            value={currentVal}
                            onChange={(e) =>
                              setCustomQuantities((prev) => ({
                                ...prev,
                                [it.product_id]: parseFloat(e.target.value) || 0,
                              }))
                            }
                            className="w-24 h-7 text-xs font-mono font-bold text-right mx-auto"
                          />
                        </td>
                        <td className="py-3 px-3 text-slate-600 font-medium">
                          {it.purchase_unit_label || it.unit}
                        </td>
                        <td className="py-3 px-3 text-right font-mono font-bold text-slate-900">
                          {rupees(lineCost)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          <DialogFooter className="p-4 border-t border-slate-100 bg-slate-50/60 flex flex-col sm:flex-row items-center justify-between gap-3">
            <div className="flex items-center gap-2 text-xs text-slate-500">
              {selectedShoppingGroup?.supplier?.phone && (
                <a
                  href={`tel:${selectedShoppingGroup.supplier.phone.replace(/\D/g, "")}`}
                  className="h-8 px-3 rounded-lg border border-slate-200 bg-white text-slate-700 hover:bg-slate-100 font-bold inline-flex items-center gap-1.5"
                >
                  <Phone className="w-3.5 h-3.5" />
                  Call Supplier
                </a>
              )}
            </div>

            <div className="flex items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                onClick={() => setSelectedShoppingGroup(null)}
                className="h-8 text-xs font-semibold"
              >
                Close
              </Button>

              <Button
                size="sm"
                onClick={() => {
                  sendSupplierWhatsApp(selectedShoppingGroup);
                }}
                className="h-8 bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs gap-1.5 shadow-sm"
              >
                <MessageCircle className="w-3.5 h-3.5" />
                Send on WhatsApp
              </Button>

              {selectedShoppingGroup?.supplier?.id && (
                <Button
                  size="sm"
                  onClick={() => {
                    saveGroupAsOrder(selectedShoppingGroup);
                    setSelectedShoppingGroup(null);
                  }}
                  className="h-8 bg-teal-700 hover:bg-teal-800 text-white font-bold text-xs gap-1.5"
                >
                  <Truck className="w-3.5 h-3.5" />
                  Save as Order
                </Button>
              )}
            </div>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
