import React, { useState, useEffect } from "react";
import {
  Layers,
  Search,
  History,
  PlusCircle,
  Hash,
  AlertTriangle,
  ArrowDownRight,
  ArrowUpRight,
  Clock,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetDescription,
} from "@/components/ui/sheet";
import { toast } from "sonner";
import StoreAdminLayout from "./StoreAdminLayout";
import { platformApi } from "@/lib/api/platform";

export default function InventoryPage() {
  const [storeId, setStoreId] = useState("");
  const [stock, setStock] = useState<any[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");

  // Movement Ledger Drawer
  const [selectedProduct, setSelectedProduct] = useState<any>(null);
  const [movements, setMovements] = useState<any[]>([]);
  const [loadingMovements, setLoadingMovements] = useState(false);

  // Manual Adjustment Modal
  const [adjustingProduct, setAdjustingProduct] = useState<any>(null);
  const [adjType, setAdjType] = useState<"DAMAGE" | "EXPIRED" | "RETURN" | "RECEIPT">("DAMAGE");
  const [adjQty, setAdjQty] = useState("");
  const [adjReason, setAdjReason] = useState("");
  const [submittingAdj, setSubmittingAdj] = useState(false);

  const loadStock = async () => {
    const sId = localStorage.getItem("cartpilot_active_store") || "";
    setStoreId(sId);
    if (!sId) {
      setStock([]);
      setTotal(0);
      return;
    }
    setLoading(true);
    try {
      const res = await platformApi.getStock(sId, { q: search });
      setStock(res.stock || []);
      setTotal(res.total || 0);
    } catch (err: any) {
      toast.error(err.message || "Failed to load stock");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadStock();
  }, [search]);

  const openMovementsDrawer = async (p: any) => {
    setSelectedProduct(p);
    setLoadingMovements(true);
    try {
      const res = await platformApi.getMovements(storeId, {
        product_id: p.product_id,
        limit: 50,
      });
      setMovements(res.movements || []);
    } catch (err: any) {
      toast.error("Failed to load movement ledger");
    } finally {
      setLoadingMovements(false);
    }
  };

  const handleCreateAdjustment = async () => {
    if (!adjustingProduct || !adjQty.trim()) return;

    setSubmittingAdj(true);
    try {
      const qtyNum = parseInt(adjQty.trim());
      const delta = adjType === "DAMAGE" || adjType === "EXPIRED" ? -Math.abs(qtyNum) : Math.abs(qtyNum);

      await platformApi.createAdjustment(storeId, {
        product_id: adjustingProduct.product_id,
        qty_delta: delta,
        type: adjType,
        reason: adjReason.trim() || undefined,
        idempotency_key: `adj:${crypto.randomUUID()}`,
      });

      toast.success("Stock adjustment recorded!");
      setAdjustingProduct(null);
      setAdjQty("");
      setAdjReason("");
      loadStock();
    } catch (err: any) {
      toast.error(err.message || "Adjustment failed");
    } finally {
      setSubmittingAdj(false);
    }
  };

  return (
    <StoreAdminLayout>
      <div className="space-y-6">
        {/* Header */}
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white flex items-center gap-2">
              <Layers className="h-6 w-6 text-emerald-600" /> Stock & Movement Ledger
            </h1>
            <p className="text-sm text-slate-500">
              Authoritative on-hand stock balances and cryptographically verified append-only movement audit trails.
            </p>
          </div>
        </div>

        {/* Search */}
        <Card className="border-slate-200 dark:border-slate-800">
          <CardContent className="p-4 flex gap-3">
            <div className="relative flex-1">
              <Search className="absolute left-3 top-3 h-4 w-4 text-slate-400" />
              <Input
                placeholder="Search inventory by product name, brand, or barcode..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="pl-9"
              />
            </div>
          </CardContent>
        </Card>

        {/* Inventory Stock Table */}
        <Card className="border-slate-200 dark:border-slate-800">
          <CardHeader className="py-3 px-4 border-b border-slate-100 dark:border-slate-800">
            <CardTitle className="text-xs font-semibold uppercase tracking-wider text-slate-500">
              {stock.length} Products in Inventory
            </CardTitle>
          </CardHeader>
          <CardContent className="p-0">
            <div className="overflow-x-auto">
              <table className="w-full text-sm text-left">
                <thead className="bg-slate-50 dark:bg-slate-900/50 text-slate-500 text-xs font-semibold uppercase tracking-wider border-b border-slate-200 dark:border-slate-800">
                  <tr>
                    <th className="py-3 px-4">Product Name</th>
                    <th className="py-3 px-3">Barcode</th>
                    <th className="py-3 px-3 text-right">Counter Price</th>
                    <th className="py-3 px-3 text-center">On Hand (Physical)</th>
                    <th className="py-3 px-3 text-center">Reserved</th>
                    <th className="py-3 px-3 text-center">Available Online</th>
                    <th className="py-3 px-3">Status</th>
                    <th className="py-3 px-4 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {loading ? (
                    <tr>
                      <td colSpan={8} className="py-8 text-center text-slate-400">Loading stock levels...</td>
                    </tr>
                  ) : stock.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="py-8 text-center text-slate-400">No products found.</td>
                    </tr>
                  ) : (
                    stock.map((p) => (
                      <tr key={p.product_id} className="hover:bg-slate-50/50 dark:hover:bg-slate-900/50">
                        <td className="py-3 px-4 font-semibold text-slate-900 dark:text-slate-100">{p.name}</td>
                        <td className="py-3 px-3 font-mono text-xs text-slate-500">{p.ean || "N/A"}</td>
                        <td className="py-3 px-3 text-right font-medium">₹{(p.price_paise / 100).toFixed(2)}</td>
                        <td className="py-3 px-3 text-center font-bold text-base">
                          <span className={p.on_hand < 0 ? "text-rose-600 font-black" : ""}>
                            {p.on_hand}
                          </span>
                        </td>
                        <td className="py-3 px-3 text-center font-medium text-amber-600">{p.reserved}</td>
                        <td className="py-3 px-3 text-center font-bold text-emerald-600">{p.available_qty}</td>
                        <td className="py-3 px-3">
                          <Badge
                            variant={
                              p.availability_state === "in_stock"
                                ? "default"
                                : p.availability_state === "few_left"
                                ? "secondary"
                                : "destructive"
                            }
                            className={`text-xs ${p.availability_state === "in_stock" ? "bg-emerald-600" : ""}`}
                          >
                            {p.availability_state.replace("_", " ")}
                          </Badge>
                        </td>
                        <td className="py-3 px-4 text-right space-x-1">
                          <Button
                            size="sm"
                            variant="outline"
                            className="h-8 text-xs gap-1"
                            onClick={() => openMovementsDrawer(p)}
                          >
                            <History className="h-3.5 w-3.5" /> Ledger
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            className="h-8 text-xs text-slate-500 hover:text-emerald-600"
                            onClick={() => setAdjustingProduct(p)}
                          >
                            Adjust
                          </Button>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>

        {/* Movement History Ledger Drawer */}
        <Sheet open={Boolean(selectedProduct)} onOpenChange={() => setSelectedProduct(null)}>
          <SheetContent className="sm:max-w-xl overflow-y-auto">
            <SheetHeader className="pb-4 border-b">
              <SheetTitle className="text-base font-bold flex items-center gap-2">
                <History className="h-4 w-4 text-emerald-600" /> Movement Audit Ledger
              </SheetTitle>
              <SheetDescription>
                {selectedProduct?.name} (Current On Hand: {selectedProduct?.on_hand})
              </SheetDescription>
            </SheetHeader>

            <div className="py-4 space-y-3">
              {loadingMovements ? (
                <div className="py-12 text-center text-slate-400">Loading ledger chain...</div>
              ) : movements.length === 0 ? (
                <div className="py-12 text-center text-slate-400">No movements recorded yet for this product.</div>
              ) : (
                movements.map((m) => (
                  <div
                    key={m.id}
                    className="p-3 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/60 text-xs space-y-1.5"
                  >
                    <div className="flex items-center justify-between font-semibold">
                      <span className="flex items-center gap-1.5">
                        {m.qty_delta > 0 ? (
                          <ArrowUpRight className="h-3.5 w-3.5 text-emerald-500" />
                        ) : (
                          <ArrowDownRight className="h-3.5 w-3.5 text-rose-500" />
                        )}
                        <span className="text-sm font-bold font-mono">
                          {m.qty_delta > 0 ? `+${m.qty_delta}` : m.qty_delta} units
                        </span>
                        <Badge variant="outline" className="text-[10px] font-mono uppercase ml-1">
                          {m.type}
                        </Badge>
                      </span>
                      <span className="text-slate-400 font-mono text-[10px]">
                        {new Date(m.created_at).toLocaleString()}
                      </span>
                    </div>

                    {m.reason && <div className="text-slate-600 dark:text-slate-300 italic">{m.reason}</div>}

                    <div className="pt-1.5 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between text-[10px] text-slate-400 font-mono">
                      <span>Hash: {m.hash.slice(0, 12)}...</span>
                      <span>Prev: {m.prev_hash.slice(0, 12)}...</span>
                    </div>
                  </div>
                ))
              )}
            </div>
          </SheetContent>
        </Sheet>

        {/* Manual Stock Adjustment Dialog */}
        {adjustingProduct && (
          <Dialog open={Boolean(adjustingProduct)} onOpenChange={() => setAdjustingProduct(null)}>
            <DialogContent className="max-w-md">
              <DialogHeader>
                <DialogTitle className="text-base font-bold flex items-center gap-2">
                  <PlusCircle className="h-4 w-4 text-emerald-600" /> Record Stock Adjustment
                </DialogTitle>
              </DialogHeader>
              <div className="space-y-4 py-2">
                <div className="font-semibold text-sm">{adjustingProduct.name}</div>

                <div>
                  <label className="text-xs font-semibold text-slate-500 uppercase tracking-wider mb-1.5 block">Adjustment Type</label>
                  <div className="grid grid-cols-2 gap-2">
                    <Button
                      type="button"
                      variant={adjType === "DAMAGE" ? "default" : "outline"}
                      className={adjType === "DAMAGE" ? "bg-rose-600" : ""}
                      onClick={() => setAdjType("DAMAGE")}
                    >
                      Damage (-qty)
                    </Button>
                    <Button
                      type="button"
                      variant={adjType === "EXPIRED" ? "default" : "outline"}
                      className={adjType === "EXPIRED" ? "bg-amber-600" : ""}
                      onClick={() => setAdjType("EXPIRED")}
                    >
                      Expired (-qty)
                    </Button>
                    <Button
                      type="button"
                      variant={adjType === "RECEIPT" ? "default" : "outline"}
                      className={adjType === "RECEIPT" ? "bg-emerald-600" : ""}
                      onClick={() => setAdjType("RECEIPT")}
                    >
                      Receipt (+qty)
                    </Button>
                    <Button
                      type="button"
                      variant={adjType === "RETURN" ? "default" : "outline"}
                      className={adjType === "RETURN" ? "bg-blue-600" : ""}
                      onClick={() => setAdjType("RETURN")}
                    >
                      Return (+qty)
                    </Button>
                  </div>
                </div>

                <div className="space-y-1">
                  <label className="text-xs font-medium text-slate-500">Quantity</label>
                  <Input type="number" min="1" placeholder="e.g. 5" value={adjQty} onChange={(e) => setAdjQty(e.target.value)} />
                </div>

                <div className="space-y-1">
                  <label className="text-xs font-medium text-slate-500">Reason / Notes</label>
                  <Input placeholder="e.g. Broken packaging during shelf restocking" value={adjReason} onChange={(e) => setAdjReason(e.target.value)} />
                </div>
              </div>
              <DialogFooter>
                <Button variant="outline" onClick={() => setAdjustingProduct(null)}>Cancel</Button>
                <Button onClick={handleCreateAdjustment} disabled={submittingAdj} className="bg-emerald-600 hover:bg-emerald-700">
                  {submittingAdj ? "Recording..." : "Save Adjustment"}
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        )}
      </div>
    </StoreAdminLayout>
  );
}
