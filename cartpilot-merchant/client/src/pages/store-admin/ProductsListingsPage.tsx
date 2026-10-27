import React, { useState, useEffect } from "react";
import {
  Package,
  Search,
  Filter,
  Layers,
  Edit2,
  Check,
  X,
  AlertCircle,
  Lock,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import { toast } from "sonner";
import StoreAdminLayout from "./StoreAdminLayout";
import { platformApi } from "@/lib/api/platform";
import { formatQty } from "@/lib/pricing";

const isLooseUnit = (u?: string) => u === "g" || u === "ml";

export default function ProductsListingsPage() {
  const [storeId, setStoreId] = useState("");
  const [products, setProducts] = useState<any[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [availabilityFilter, setAvailabilityFilter] = useState<string>("");

  // Edit Product Modal
  const [editingProduct, setEditingProduct] = useState<any>(null);
  const [editPriceRupees, setEditPriceRupees] = useState("");
  const [editOnlinePriceRupees, setEditOnlinePriceRupees] = useState("");
  const [editOnlineBuffer, setEditOnlineBuffer] = useState("");
  const [editMaxOnlineQty, setEditMaxOnlineQty] = useState("");
  const [editPacksKg, setEditPacksKg] = useState("");
  const [editQuickKg, setEditQuickKg] = useState("");

  const loadProducts = async () => {
    const sId = localStorage.getItem("cartpilot_active_store") || "";
    setStoreId(sId);
    if (!sId) {
      setProducts([]);
      setTotal(0);
      return;
    }
    setLoading(true);
    try {
      const res = await platformApi.getProducts(sId, {
        q: search,
        availability: availabilityFilter || undefined,
        limit: 100,
      });
      setProducts(res.products || []);
      setTotal(res.total || 0);
    } catch (err: any) {
      toast.error(err.message || "Failed to load products");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadProducts();
  }, [search, availabilityFilter]);

  const handleToggleListed = async (product: any) => {
    try {
      const newStatus = !product.listed;
      await platformApi.updateProduct(storeId, product.product_id, { listed: newStatus });
      setProducts((prev) =>
        prev.map((p) => (p.product_id === product.product_id ? { ...p, listed: newStatus } : p))
      );
      toast.success(newStatus ? "Product listed online" : "Product delisted from online");
    } catch (err: any) {
      toast.error(err.message || "Failed to update listing");
    }
  };

  const openEditModal = (p: any) => {
    setEditingProduct(p);
    setEditPriceRupees((p.price_paise / 100).toFixed(2));
    setEditOnlinePriceRupees(p.online_price_paise ? (p.online_price_paise / 100).toFixed(2) : "");
    // Loose items: buffer/cap/packs are typed in kg (or L) and stored in grams (ml)
    const f = isLooseUnit(p.unit) ? 1000 : 1;
    setEditOnlineBuffer(p.online_buffer != null ? String(p.online_buffer / f) : "");
    setEditMaxOnlineQty(p.max_online_qty != null ? String(p.max_online_qty / f) : "");
    setEditPacksKg(Array.isArray(p.pack_options) ? p.pack_options.map((g: number) => g / 1000).join(", ") : "");
    setEditQuickKg(Array.isArray(p.quick_weights) ? p.quick_weights.map((g: number) => g / 1000).join(", ") : "");
  };

  const handleSaveProductEdit = async () => {
    if (!editingProduct) return;
    try {
      const pricePaise = Math.round(parseFloat(editPriceRupees) * 100);
      const onlinePricePaise = editOnlinePriceRupees.trim()
        ? Math.round(parseFloat(editOnlinePriceRupees) * 100)
        : null;
      const loose = isLooseUnit(editingProduct.unit);
      const f = loose ? 1000 : 1;
      const onlineBuffer = editOnlineBuffer.trim() ? Math.round(parseFloat(editOnlineBuffer) * f) : null;
      const maxOnlineQty = editMaxOnlineQty.trim() ? Math.round(parseFloat(editMaxOnlineQty) * f) : null;
      const kgList = (v: string) =>
        v
          .split(/[,\s]+/)
          .map((x) => Math.round(parseFloat(x) * 1000))
          .filter((g) => Number.isFinite(g) && g > 0);

      await platformApi.updateProduct(storeId, editingProduct.product_id, {
        price_paise: pricePaise,
        online_price_paise: onlinePricePaise,
        online_buffer: onlineBuffer,
        max_online_qty: maxOnlineQty,
        ...(loose ? { pack_options: kgList(editPacksKg), quick_weights: kgList(editQuickKg) } : {}),
      });

      toast.success("Product settings saved!");
      setEditingProduct(null);
      loadProducts();
    } catch (err: any) {
      toast.error(err.message || "Failed to save product");
    }
  };

  const handleBulkList = async (listed: boolean) => {
    try {
      const res = await platformApi.bulkListing(storeId, {
        filter: { q: search || undefined },
        listed,
      });
      toast.success(`Updated ${res.count} products to ${listed ? "listed" : "unlisted"}`);
      loadProducts();
    } catch (err: any) {
      toast.error(err.message || "Bulk action failed");
    }
  };

  return (
    <StoreAdminLayout>
      <div className="space-y-6">
        {/* Header */}
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white flex items-center gap-2">
              <Package className="h-6 w-6 text-emerald-600" /> Products & Listings
            </h1>
            <p className="text-sm text-slate-500">
              Manage store pricing, online listing toggles, and channel availability caps.
            </p>
          </div>

          <div className="flex items-center gap-2">
            <Button size="sm" variant="outline" onClick={() => handleBulkList(true)}>
              List Filtered Online
            </Button>
            <Button size="sm" variant="outline" onClick={() => handleBulkList(false)}>
              Delist Filtered
            </Button>
          </div>
        </div>

        {/* Filters */}
        <Card className="border-slate-200 dark:border-slate-800">
          <CardContent className="p-4 flex flex-col md:flex-row gap-3">
            <div className="relative flex-1">
              <Search className="absolute left-3 top-3 h-4 w-4 text-slate-400" />
              <Input
                placeholder="Search products by title, brand, or barcode..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="pl-9"
              />
            </div>
            <div className="flex items-center gap-2">
              <Button
                size="sm"
                variant={availabilityFilter === "" ? "default" : "outline"}
                className={availabilityFilter === "" ? "bg-slate-900" : ""}
                onClick={() => setAvailabilityFilter("")}
              >
                All
              </Button>
              <Button
                size="sm"
                variant={availabilityFilter === "in_stock" ? "default" : "outline"}
                className={availabilityFilter === "in_stock" ? "bg-emerald-600" : ""}
                onClick={() => setAvailabilityFilter("in_stock")}
              >
                In Stock
              </Button>
              <Button
                size="sm"
                variant={availabilityFilter === "few_left" ? "default" : "outline"}
                className={availabilityFilter === "few_left" ? "bg-amber-600" : ""}
                onClick={() => setAvailabilityFilter("few_left")}
              >
                Few Left
              </Button>
              <Button
                size="sm"
                variant={availabilityFilter === "out_of_stock" ? "default" : "outline"}
                className={availabilityFilter === "out_of_stock" ? "bg-rose-600" : ""}
                onClick={() => setAvailabilityFilter("out_of_stock")}
              >
                Out of Stock
              </Button>
            </div>
          </CardContent>
        </Card>

        {/* Products Table */}
        <Card className="border-slate-200 dark:border-slate-800">
          <CardHeader className="py-3 px-4 border-b border-slate-100 dark:border-slate-800 flex flex-row items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-wider text-slate-500">
              Showing {products.length} of {total} products
            </span>
          </CardHeader>
          <CardContent className="p-0">
            <div className="overflow-x-auto">
              <table className="w-full text-sm text-left min-w-[800px]">
                <thead className="bg-slate-50 dark:bg-slate-900/50 text-slate-500 text-xs font-semibold uppercase tracking-wider border-b border-slate-200 dark:border-slate-800">
                  <tr>
                    <th className="py-3 px-4">Product</th>
                    <th className="py-3 px-3">Category</th>
                    <th className="py-3 px-3">Counter Price</th>
                    <th className="py-3 px-3">Online Price</th>
                    <th className="py-3 px-3">On Hand</th>
                    <th className="py-3 px-3">Available</th>
                    <th className="py-3 px-3">State</th>
                    <th className="py-3 px-4 text-center">Listed Online</th>
                    <th className="py-3 px-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {loading ? (
                    <tr>
                      <td colSpan={9} className="py-8 text-center text-slate-400">Loading products...</td>
                    </tr>
                  ) : products.length === 0 ? (
                    <tr>
                      <td colSpan={9} className="py-8 text-center text-slate-400">No products found matching filters.</td>
                    </tr>
                  ) : (
                    products.map((p) => (
                      <tr key={p.product_id} className="hover:bg-slate-50/50 dark:hover:bg-slate-900/50 transition-colors">
                        <td className="py-3 px-4">
                          <div className="font-semibold text-slate-900 dark:text-slate-100 line-clamp-1">{p.name}</div>
                          <div className="text-xs text-slate-400 font-mono">EAN: {p.ean || "N/A"}</div>
                        </td>
                        <td className="py-3 px-3">
                          <Badge variant="outline" className="text-xs">{p.category_name}</Badge>
                        </td>
                        <td className="py-3 px-3 font-semibold">₹{(p.price_paise / 100).toFixed(2)}{isLooseUnit(p.unit) ? (p.unit === "ml" ? "/L" : "/kg") : ""}</td>
                        <td className="py-3 px-3">
                          {p.online_price_paise ? (
                            <span className="font-semibold text-emerald-600">₹{(p.online_price_paise / 100).toFixed(2)}</span>
                          ) : (
                            <span className="text-slate-400 text-xs">Same as counter</span>
                          )}
                        </td>
                        <td className="py-3 px-3 font-bold">{formatQty(p.on_hand, p.unit || "piece")}</td>
                        <td className="py-3 px-3 font-medium text-emerald-600">{formatQty(p.available_qty, p.unit || "piece")}</td>
                        <td className="py-3 px-3">
                          <Badge
                            variant={
                              p.availability_state === "in_stock"
                                ? "default"
                                : p.availability_state === "few_left"
                                ? "secondary"
                                : "destructive"
                            }
                            className={`text-xs ${p.availability_state === "in_stock" ? "bg-emerald-600" : p.availability_state === "few_left" ? "bg-amber-600 text-white" : ""}`}
                          >
                            {p.availability_state.replace("_", " ")}
                          </Badge>
                        </td>
                        <td className="py-3 px-4 text-center">
                          <Switch
                            checked={p.listed}
                            onCheckedChange={() => handleToggleListed(p)}
                          />
                        </td>
                        <td className="py-3 px-3 text-right">
                          <Button size="sm" variant="ghost" className="h-8 w-8 p-0" onClick={() => openEditModal(p)}>
                            <Edit2 className="h-4 w-4" />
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

        {/* Edit Product Dialog */}
        {editingProduct && (
          <Dialog open={Boolean(editingProduct)} onOpenChange={() => setEditingProduct(null)}>
            <DialogContent className="max-w-md">
              <DialogHeader>
                <DialogTitle className="text-base font-bold">Edit Product Listing</DialogTitle>
              </DialogHeader>
              <div className="space-y-4 py-2">
                <div className="font-semibold text-sm">{editingProduct.name}</div>
                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <label className="text-xs font-medium text-slate-500">Counter Price (₹{isLooseUnit(editingProduct.unit) ? (editingProduct.unit === "ml" ? "/L" : "/kg") : ""})</label>
                    <Input value={editPriceRupees} onChange={(e) => setEditPriceRupees(e.target.value)} />
                  </div>
                  <div className="space-y-1">
                    <label className="text-xs font-medium text-slate-500">Online Price Override (₹)</label>
                    <Input placeholder="Leave empty for same" value={editOnlinePriceRupees} onChange={(e) => setEditOnlinePriceRupees(e.target.value)} />
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <label className="text-xs font-medium text-slate-500">
                      Keep back for counter {isLooseUnit(editingProduct.unit) ? "(kg)" : "(pcs)"}
                    </label>
                    <Input
                      placeholder={isLooseUnit(editingProduct.unit) ? "Store default (1 kg)" : "Default: 1"}
                      value={editOnlineBuffer}
                      onChange={(e) => setEditOnlineBuffer(e.target.value)}
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-xs font-medium text-slate-500">
                      Max sold online {isLooseUnit(editingProduct.unit) ? "(kg)" : "(pcs)"}
                    </label>
                    <Input placeholder="No limit" value={editMaxOnlineQty} onChange={(e) => setEditMaxOnlineQty(e.target.value)} />
                  </div>
                </div>

                {isLooseUnit(editingProduct.unit) && (
                  <div className="space-y-3 rounded-lg border border-amber-200 bg-amber-50/50 p-3">
                    <div className="space-y-1">
                      <label className="text-xs font-medium text-slate-600">Pack sizes sold online (kg, comma separated)</label>
                      <Input placeholder="e.g. 0.5, 1, 5" value={editPacksKg} onChange={(e) => setEditPacksKg(e.target.value)} />
                      <p className="text-[11px] text-slate-500">
                        Loose items show online only after you add pack sizes. You weigh and pack them when the order comes.
                      </p>
                    </div>
                    <div className="space-y-1">
                      <label className="text-xs font-medium text-slate-600">Counter quick-weight buttons (kg)</label>
                      <Input placeholder="e.g. 0.25, 0.5, 1, 2" value={editQuickKg} onChange={(e) => setEditQuickKg(e.target.value)} />
                    </div>
                  </div>
                )}
              </div>
              <DialogFooter>
                <Button variant="outline" onClick={() => setEditingProduct(null)}>Cancel</Button>
                <Button onClick={handleSaveProductEdit} className="bg-emerald-600 hover:bg-emerald-700">Save Changes</Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        )}
      </div>
    </StoreAdminLayout>
  );
}
