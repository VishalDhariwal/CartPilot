import React, { useState, useEffect } from "react";
import {
  Truck,
  Plus,
  Package,
  Calendar,
  CheckCircle2,
  Clock,
  Send,
  Download,
  AlertTriangle,
  Building2,
  Phone,
  Layers,
  FileText,
  BadgeAlert,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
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
import StoreAdminLayout from "./StoreAdminLayout";
import { platformApi } from "@/lib/api/platform";
import { formatQty } from "@/lib/pricing";

// Loose goods (unit g/ml) are typed in kg/L with cost per kg/L; the API stores grams/ml.
const isLooseUnit = (u?: string) => u === "g" || u === "ml";
const bigUnit = (u?: string) => (u === "ml" ? "L" : "kg");

export default function ProcurementPage() {
  const [storeId, setStoreId] = useState("");
  const [activeTab, setActiveTab] = useState("pos");
  const [purchaseOrders, setPurchaseOrders] = useState<any[]>([]);
  const [suppliers, setSuppliers] = useState<any[]>([]);
  const [batches, setBatches] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);

  // Modals
  const [newPoModalOpen, setNewPoModalOpen] = useState(false);
  const [newSupplierModalOpen, setNewSupplierModalOpen] = useState(false);
  const [grnModalPo, setGrnModalPo] = useState<any>(null);

  // New Supplier Form
  const [supplierForm, setSupplierForm] = useState({
    name: "",
    phone: "",
    contact_person: "",
    email: "",
    payment_terms_days: 30,
  });

  // New PO Form
  const [selectedSupplierId, setSelectedSupplierId] = useState("");
  const [poLines, setPoLines] = useState<Array<{ product_id: string; order_qty: number; unit_cost_paise: number }>>([
    { product_id: "", order_qty: 10, unit_cost_paise: 10000 },
  ]);
  const [storeProducts, setStoreProducts] = useState<any[]>([]);

  // GRN Form
  const [invoiceNo, setInvoiceNo] = useState("");
  const [grnItems, setGrnItems] = useState<any[]>([]);

  useEffect(() => {
    const saved = localStorage.getItem("cartpilot_active_store");
    if (saved) setStoreId(saved);
  }, []);

  const loadData = () => {
    if (!storeId) return;
    setLoading(true);

    Promise.all([
      platformApi.getPurchaseOrders(storeId),
      platformApi.getSuppliers(storeId),
      platformApi.getBatches(storeId),
      platformApi.getProducts(storeId, { page_size: 100 }),
    ])
      .then(([pos, sups, bats, prods]) => {
        setPurchaseOrders(pos.purchase_orders || []);
        setSuppliers(sups.suppliers || []);
        setBatches(bats.batches || []);
        setStoreProducts(prods.products || []);
      })
      .catch((err) => console.error("Failed to load procurement:", err))
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    loadData();
  }, [storeId]);

  const handleCreateSupplier = async () => {
    if (!supplierForm.name.trim() || !supplierForm.phone.trim()) {
      toast.error("Supplier name and phone are required");
      return;
    }
    try {
      await platformApi.createSupplier(storeId, supplierForm);
      toast.success("Supplier registered successfully");
      setNewSupplierModalOpen(false);
      setSupplierForm({ name: "", phone: "", contact_person: "", email: "", payment_terms_days: 30 });
      loadData();
    } catch (err: any) {
      toast.error(err.message || "Failed to create supplier");
    }
  };

  const handleCreatePO = async () => {
    if (!selectedSupplierId) {
      toast.error("Please select a vendor");
      return;
    }
    const validLines = poLines
      .filter((l) => l.product_id && l.order_qty > 0)
      .map((l) => {
        const unit = storeProducts.find((p) => p.product_id === l.product_id)?.unit;
        return { ...l, order_qty: isLooseUnit(unit) ? Math.round(l.order_qty * 1000) : Math.round(l.order_qty) };
      });
    if (validLines.length === 0) {
      toast.error("Add at least one product line");
      return;
    }

    try {
      await platformApi.createPurchaseOrder(storeId, {
        supplier_id: selectedSupplierId,
        items: validLines,
      });
      toast.success("Purchase Order drafted");
      setNewPoModalOpen(false);
      setPoLines([{ product_id: "", order_qty: 10, unit_cost_paise: 10000 }]);
      loadData();
    } catch (err: any) {
      toast.error(err.message || "Failed to draft purchase order");
    }
  };

  const handleIssuePO = async (poId: string) => {
    try {
      await platformApi.issuePurchaseOrder(storeId, poId);
      toast.success("Purchase Order issued to vendor!");
      loadData();
    } catch (err: any) {
      toast.error(err.message || "Failed to issue PO");
    }
  };

  const openGrnModal = (po: any) => {
    setGrnModalPo(po);
    setInvoiceNo("");
    setGrnItems(
      (po.items || []).map((it: any) => ({
        product_id: it.product_id,
        name: it.name,
        unit: it.unit,
        // shown in kg/L for loose goods
        received_qty: isLooseUnit(it.unit) ? (it.order_qty - it.received_qty) / 1000 : it.order_qty - it.received_qty,
        unit_cost_paise: it.unit_cost_paise,
        batch_number: "",
        expiry_date: "",
      }))
    );
  };

  const handleConfirmGrn = async () => {
    if (!grnModalPo) return;
    if (!invoiceNo.trim()) {
      toast.error("Supplier Invoice Number is required from physical invoice");
      return;
    }
    for (const it of grnItems) {
      // Loose goods from a bori usually have no batch/expiry printed; packed goods must have them.
      if (it.received_qty > 0 && !isLooseUnit(it.unit)) {
        if (!it.batch_number.trim()) {
          toast.error(`Batch number is required for ${it.name}`);
          return;
        }
        if (!it.expiry_date) {
          toast.error(`Expiry date is required for ${it.name}`);
          return;
        }
      }
    }
    try {
      await platformApi.receiveGoods(storeId, grnModalPo.id, {
        supplier_invoice_no: invoiceNo.trim(),
        received_items: grnItems
          .filter((it) => it.received_qty > 0)
          .map(({ unit, name, ...it }) => ({
            ...it,
            received_qty: isLooseUnit(unit) ? Math.round(it.received_qty * 1000) : Math.round(it.received_qty),
            batch_number: it.batch_number || undefined,
            expiry_date: it.expiry_date || undefined,
          })),
      });
      toast.success("Goods Receipt Note (GRN) created! Stock updated in ledger.");
      setGrnModalPo(null);
      loadData();
    } catch (err: any) {
      toast.error(err.message || "Failed to record GRN");
    }
  };

  return (
    <StoreAdminLayout>
      <div className="space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h1 className="text-xl font-bold text-slate-900 dark:text-slate-100 flex items-center gap-2">
              <Truck className="h-5 w-5 text-emerald-600" />
              Procurement & Vendor Receiving
            </h1>
            <p className="text-xs text-slate-500">
              Manage vendor catalog, draft and issue purchase orders, and receive GRNs with batch expiry tracking.
            </p>
          </div>

          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => setNewSupplierModalOpen(true)}
              className="gap-1.5 text-xs"
            >
              <Building2 className="h-3.5 w-3.5 text-slate-600" />
              Add Vendor
            </Button>
            <Button
              size="sm"
              onClick={() => setNewPoModalOpen(true)}
              className="bg-emerald-600 hover:bg-emerald-700 text-white gap-1.5 text-xs shadow-sm"
            >
              <Plus className="h-3.5 w-3.5" />
              Draft Purchase Order
            </Button>
          </div>
        </div>

        {/* Procurement Tabs */}
        <Tabs value={activeTab} onValueChange={setActiveTab} className="space-y-4">
          <TabsList className="bg-slate-100 dark:bg-slate-800">
            <TabsTrigger value="pos" className="text-xs">
              Purchase Orders ({purchaseOrders.length})
            </TabsTrigger>
            <TabsTrigger value="suppliers" className="text-xs">
              Suppliers & Vendors ({suppliers.length})
            </TabsTrigger>
            <TabsTrigger value="batches" className="text-xs">
              Batches & Expiry ({batches.length})
            </TabsTrigger>
          </TabsList>

          {/* TAB 1: PURCHASE ORDERS */}
          <TabsContent value="pos" className="space-y-3 mt-0">
            {purchaseOrders.length === 0 ? (
              <div className="text-center py-16 text-slate-400">
                <FileText className="h-10 w-10 mx-auto text-slate-300 stroke-1 mb-2" />
                <p className="font-semibold text-sm">No Purchase Orders yet</p>
                <p className="text-xs">Draft a PO above or let the Ops Agent generate one automatically.</p>
              </div>
            ) : (
              <div className="space-y-3">
                {purchaseOrders.map((po) => {
                  const isDraft = po.status === "draft";
                  const isIssued = po.status === "issued" || po.status === "partially_received";
                  const isReceived = po.status === "received";

                  return (
                    <Card key={po.id} className="rounded-2xl border-slate-200 dark:border-slate-800 p-4 shadow-sm bg-white dark:bg-slate-900">
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                        <div className="space-y-1">
                          <div className="flex items-center gap-2">
                            <span className="font-mono font-bold text-xs text-slate-900 dark:text-white">
                              {po.po_number}
                            </span>
                            <Badge
                              className={
                                isReceived
                                  ? "bg-emerald-100 text-emerald-800 text-[10px]"
                                  : isIssued
                                  ? "bg-indigo-100 text-indigo-800 text-[10px]"
                                  : "bg-slate-100 text-slate-700 text-[10px]"
                              }
                            >
                              {po.status.toUpperCase()}
                            </Badge>
                          </div>
                          <div className="text-xs text-slate-500">
                            Vendor: <strong>{po.supplier_name}</strong> • Total Cost: ₹{(po.total_cost_paise / 100).toFixed(2)}
                          </div>
                          {po.notes && <p className="text-[11px] text-slate-400 italic">{po.notes}</p>}
                        </div>

                        {/* Actions */}
                        <div className="flex items-center gap-2">
                          {isDraft && (
                            <Button
                              size="sm"
                              onClick={() => handleIssuePO(po.id)}
                              className="bg-indigo-600 hover:bg-indigo-700 text-white text-xs rounded-xl h-8 gap-1"
                            >
                              <Send className="h-3.5 w-3.5" />
                              Issue PO
                            </Button>
                          )}

                          {isIssued && (
                            <Button
                              size="sm"
                              onClick={() => openGrnModal(po)}
                              className="bg-emerald-600 hover:bg-emerald-700 text-white text-xs rounded-xl h-8 gap-1"
                            >
                              <Package className="h-3.5 w-3.5" />
                              Receive Goods (GRN)
                            </Button>
                          )}
                        </div>
                      </div>

                      {/* Line items preview */}
                      <div className="mt-3 pt-3 border-t border-slate-100 dark:border-slate-800 grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px]">
                        {po.items?.map((it: any, i: number) => (
                          <div key={i} className="p-2 rounded-lg bg-slate-50 dark:bg-slate-800/40">
                            <div className="font-semibold text-slate-800 dark:text-slate-200 line-clamp-1">
                              {it.name}
                            </div>
                            <div className="text-slate-400">
                              Got {formatQty(it.received_qty, it.unit || "piece")} of {formatQty(it.order_qty, it.unit || "piece")}
                              {isLooseUnit(it.unit) ? ` • ₹${(it.unit_cost_paise / 100).toFixed(2)}/${bigUnit(it.unit)}` : ""}
                            </div>
                          </div>
                        ))}
                      </div>
                    </Card>
                  );
                })}
              </div>
            )}
          </TabsContent>

          {/* TAB 2: SUPPLIERS */}
          <TabsContent value="suppliers" className="space-y-3 mt-0">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              {suppliers.map((sup) => (
                <Card key={sup.id} className="rounded-2xl border-slate-200 dark:border-slate-800 p-4 shadow-sm bg-white dark:bg-slate-900">
                  <div className="flex items-center justify-between mb-2">
                    <h3 className="font-bold text-sm text-slate-900 dark:text-slate-100">{sup.name}</h3>
                    <Badge variant="outline" className="text-[10px]">
                      {sup.mapped_product_count || 0} Products
                    </Badge>
                  </div>
                  <div className="space-y-1 text-xs text-slate-500">
                    <div>Contact: {sup.contact_person || "Manager"}</div>
                    <div>Phone: {sup.phone}</div>
                    <div>Payment Terms: {sup.payment_terms_days} days</div>
                  </div>
                </Card>
              ))}
            </div>
          </TabsContent>

          {/* TAB 3: BATCHES & EXPIRY */}
          <TabsContent value="batches" className="space-y-3 mt-0">
            {batches.length === 0 ? (
              <div className="text-center py-16 text-slate-400">
                <Clock className="h-10 w-10 mx-auto text-slate-300 stroke-1 mb-2" />
                <p className="font-semibold text-sm">No Batches Tracked Yet</p>
                <p className="text-xs">Goods received via GRN will appear here with expiry schedules.</p>
              </div>
            ) : (
              <div className="rounded-2xl border border-slate-200 dark:border-slate-800 overflow-x-auto bg-white dark:bg-slate-900 shadow-sm">
                <table className="w-full text-left text-xs min-w-[550px]">
                  <thead className="bg-slate-50 dark:bg-slate-800 border-b border-slate-200 dark:border-slate-700 font-semibold text-slate-600">
                    <tr>
                      <th className="p-3">Batch Number</th>
                      <th className="p-3">Product</th>
                      <th className="p-3">Qty Left</th>
                      <th className="p-3">Expiry Date</th>
                      <th className="p-3">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {batches.map((b) => {
                      const exp = new Date(b.expiry_date);
                      const daysLeft = Math.ceil((exp.getTime() - Date.now()) / 86400000);
                      const isExpiring = daysLeft <= 20;

                      return (
                        <tr key={b.id} className="hover:bg-slate-50/50">
                          <td className="p-3 font-mono font-bold text-slate-900 dark:text-white">{b.batch_number}</td>
                          <td className="p-3 font-semibold">{b.product_name}</td>
                          <td className="p-3">{formatQty(b.current_qty, b.unit || "piece")}</td>
                          <td className="p-3">{b.expiry_date}</td>
                          <td className="p-3">
                            <Badge
                              className={
                                isExpiring
                                  ? "bg-amber-100 text-amber-800 text-[10px]"
                                  : "bg-emerald-100 text-emerald-800 text-[10px]"
                              }
                            >
                              {daysLeft <= 0 ? "Expired" : `${daysLeft} days left`}
                            </Badge>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </TabsContent>
        </Tabs>
      </div>

      {/* New Supplier Modal */}
      <Dialog open={newSupplierModalOpen} onOpenChange={setNewSupplierModalOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Building2 className="h-5 w-5 text-emerald-600" />
              Add Vendor / Supplier
            </DialogTitle>
          </DialogHeader>

          <div className="space-y-3 py-2 text-xs">
            <div className="space-y-1">
              <Label className="text-xs">Vendor Business Name</Label>
              <Input
                value={supplierForm.name}
                onChange={(e) => setSupplierForm({ ...supplierForm, name: e.target.value })}
                placeholder="e.g. Metro Wholesale Bangalore"
                className="text-xs rounded-xl"
              />
            </div>
            <div className="space-y-1">
              <Label className="text-xs">Phone Number</Label>
              <Input
                value={supplierForm.phone}
                onChange={(e) => setSupplierForm({ ...supplierForm, phone: e.target.value })}
                placeholder="+918012345678"
                className="text-xs rounded-xl"
              />
            </div>
            <div className="space-y-1">
              <Label className="text-xs">Contact Person</Label>
              <Input
                value={supplierForm.contact_person}
                onChange={(e) => setSupplierForm({ ...supplierForm, contact_person: e.target.value })}
                placeholder="Manager Name"
                className="text-xs rounded-xl"
              />
            </div>
          </div>

          <DialogFooter className="gap-2 sm:gap-0">
            <Button variant="outline" onClick={() => setNewSupplierModalOpen(false)}>
              Cancel
            </Button>
            <Button onClick={handleCreateSupplier} className="bg-emerald-600 text-white">
              Save Vendor
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Draft PO Modal */}
      <Dialog open={newPoModalOpen} onOpenChange={setNewPoModalOpen}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-emerald-600">
              <FileText className="h-5 w-5" />
              Draft Purchase Order
            </DialogTitle>
            <DialogDescription className="text-xs">
              Select vendor and add product quantities to reorder stock.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-3 py-2 text-xs">
            <div className="space-y-1">
              <Label className="text-xs font-semibold">Vendor</Label>
              <select
                value={selectedSupplierId}
                onChange={(e) => setSelectedSupplierId(e.target.value)}
                className="w-full p-2 rounded-xl border bg-white dark:bg-slate-900 text-xs"
              >
                <option value="">Select Vendor...</option>
                {suppliers.map((s) => (
                  <option key={s.id} value={s.id}>{s.name}</option>
                ))}
              </select>
            </div>

            <div className="space-y-2 pt-2 border-t">
              <Label className="text-xs font-semibold">Order Line Items</Label>
              {poLines.map((line, idx) => (
                <div key={idx} className="flex gap-2 items-center">
                  <select
                    value={line.product_id}
                    onChange={(e) => {
                      const next = [...poLines];
                      next[idx].product_id = e.target.value;
                      setPoLines(next);
                    }}
                    className="flex-1 p-2 rounded-xl border bg-white dark:bg-slate-900 text-xs"
                  >
                    <option value="">Choose product...</option>
                    {storeProducts.map((p) => (
                      <option key={p.product_id} value={p.product_id}>{p.name}</option>
                    ))}
                  </select>

                  <Input
                    type="number"
                    min={0}
                    step={isLooseUnit(storeProducts.find((p) => p.product_id === line.product_id)?.unit) ? 0.5 : 1}
                    value={line.order_qty}
                    onChange={(e) => {
                      const next = [...poLines];
                      next[idx].order_qty = Number(e.target.value);
                      setPoLines(next);
                    }}
                    className="w-20 text-xs rounded-xl"
                    placeholder="Qty"
                  />
                  <span className="text-[10px] text-slate-500 w-14">
                    {(() => {
                      const u = storeProducts.find((p) => p.product_id === line.product_id)?.unit;
                      return isLooseUnit(u) ? `${bigUnit(u)}, ₹/${bigUnit(u)}` : "pcs, ₹/pc";
                    })()}
                  </span>

                  <Input
                    type="number"
                    min={100}
                    value={line.unit_cost_paise / 100}
                    onChange={(e) => {
                      const next = [...poLines];
                      next[idx].unit_cost_paise = Math.round(Number(e.target.value) * 100);
                      setPoLines(next);
                    }}
                    className="w-24 text-xs rounded-xl"
                    placeholder="Cost ₹"
                  />
                </div>
              ))}
            </div>
          </div>

          <DialogFooter className="gap-2 sm:gap-0">
            <Button variant="outline" onClick={() => setNewPoModalOpen(false)}>
              Cancel
            </Button>
            <Button onClick={handleCreatePO} className="bg-emerald-600 text-white">
              Save Draft PO
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* GRN Receiving Modal */}
      {grnModalPo && (
        <Dialog open={!!grnModalPo} onOpenChange={() => setGrnModalPo(null)}>
          <DialogContent className="sm:max-w-lg">
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2 text-emerald-600">
                <Package className="h-5 w-5" />
                Goods Receipt Note (GRN) — {grnModalPo.po_number}
              </DialogTitle>
              <DialogDescription className="text-xs">
                Confirm quantities received and assign batch numbers for expiry tracking.
              </DialogDescription>
            </DialogHeader>

            <div className="space-y-3 py-2 text-xs">
              <div className="space-y-1">
                <Label className="text-xs">Supplier Invoice Number</Label>
                <Input
                  value={invoiceNo}
                  onChange={(e) => setInvoiceNo(e.target.value)}
                  className="text-xs rounded-xl"
                />
              </div>

              <div className="space-y-2 pt-2 border-t">
                <Label className="text-xs font-semibold">Received Lines</Label>
                {grnItems.map((item, idx) => (
                  <div key={idx} className="p-3 rounded-xl border space-y-2 bg-slate-50 dark:bg-slate-800/40">
                    <div className="font-bold text-xs">{item.name}</div>
                    <div className="grid grid-cols-3 gap-2">
                      <div>
                        <Label className="text-[10px]">Received {isLooseUnit(item.unit) ? `(${bigUnit(item.unit)})` : "(pcs)"}</Label>
                        <Input
                          type="number"
                          value={item.received_qty}
                          onChange={(e) => {
                            const next = [...grnItems];
                            next[idx].received_qty = Number(e.target.value);
                            setGrnItems(next);
                          }}
                          className="text-xs h-7 rounded-lg"
                        />
                      </div>
                      <div>
                        <Label className="text-[10px]">Batch No.</Label>
                        <Input
                          value={item.batch_number}
                          onChange={(e) => {
                            const next = [...grnItems];
                            next[idx].batch_number = e.target.value;
                            setGrnItems(next);
                          }}
                          className="text-xs h-7 rounded-lg"
                        />
                      </div>
                      <div>
                        <Label className="text-[10px]">Expiry Date</Label>
                        <Input
                          type="date"
                          value={item.expiry_date}
                          onChange={(e) => {
                            const next = [...grnItems];
                            next[idx].expiry_date = e.target.value;
                            setGrnItems(next);
                          }}
                          className="text-xs h-7 rounded-lg"
                        />
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <DialogFooter className="gap-2 sm:gap-0">
              <Button variant="outline" onClick={() => setGrnModalPo(null)}>
                Cancel
              </Button>
              <Button onClick={handleConfirmGrn} className="bg-emerald-600 text-white">
                Confirm & Update Stock
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </StoreAdminLayout>
  );
}
