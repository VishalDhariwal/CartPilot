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
  Sparkles,
  Languages,
  Loader2,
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
  const [activeTab, setActiveTab] = useState<"pricing" | "search_tags">("pricing");
  const [editPriceRupees, setEditPriceRupees] = useState("");
  const [editOnlinePriceRupees, setEditOnlinePriceRupees] = useState("");
  const [editOnlineBuffer, setEditOnlineBuffer] = useState("");
  const [editMaxOnlineQty, setEditMaxOnlineQty] = useState("");
  const [editPacksKg, setEditPacksKg] = useState("");
  const [editQuickKg, setEditQuickKg] = useState("");

  // Multilingual Search Tags
  const [tagsLoading, setTagsLoading] = useState(false);
  const [tagsGenerating, setTagsGenerating] = useState(false);
  const [tagsHi, setTagsHi] = useState("");
  const [tagsHinglish, setTagsHinglish] = useState("");
  const [tagsTa, setTagsTa] = useState("");
  const [tagsTe, setTagsTe] = useState("");
  const [tagsMr, setTagsMr] = useState("");
  const [intentKeywords, setIntentKeywords] = useState("");
  const [isReviewed, setIsReviewed] = useState(false);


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

  const openEditModal = async (p: any) => {
    setEditingProduct(p);
    setActiveTab("pricing");
    setEditPriceRupees((p.price_paise / 100).toFixed(2));
    setEditOnlinePriceRupees(p.online_price_paise ? (p.online_price_paise / 100).toFixed(2) : "");
    // Loose items: buffer/cap/packs are typed in kg (or L) and stored in grams (ml)
    const f = isLooseUnit(p.unit) ? 1000 : 1;
    setEditOnlineBuffer(p.online_buffer != null ? String(p.online_buffer / f) : "");
    setEditMaxOnlineQty(p.max_online_qty != null ? String(p.max_online_qty / f) : "");
    setEditPacksKg(Array.isArray(p.pack_options) ? p.pack_options.map((g: number) => g / 1000).join(", ") : "");
    setEditQuickKg(Array.isArray(p.quick_weights) ? p.quick_weights.map((g: number) => g / 1000).join(", ") : "");

    // Fetch Multilingual & Intent Tags
    setTagsLoading(true);
    try {
      const res = await platformApi.getProductMultilingualTags(storeId, p.product_id);
      setTagsHi((res.tags_hi || []).join(", "));
      setTagsHinglish((res.tags_hinglish || []).join(", "));
      setTagsTa((res.tags_ta || []).join(", "));
      setTagsTe((res.tags_te || []).join(", "));
      setTagsMr((res.tags_mr || []).join(", "));
      setIntentKeywords((res.intent_keywords || []).join(", "));
      setIsReviewed(Boolean(res.is_reviewed));
    } catch (err: any) {
      console.warn("Could not fetch tags:", err);
      setTagsHi("");
      setTagsHinglish("");
      setTagsTa("");
      setTagsTe("");
      setTagsMr("");
      setIntentKeywords("");
      setIsReviewed(false);
    } finally {
      setTagsLoading(false);
    }
  };

  const handleGenerateTags = async () => {
    if (!editingProduct) return;
    setTagsGenerating(true);
    try {
      const res = await platformApi.generateProductMultilingualTags(storeId, editingProduct.product_id);
      const t = res.tags || {};
      setTagsHi((t.tags_hi || []).join(", "));
      setTagsHinglish((t.tags_hinglish || []).join(", "));
      setTagsTa((t.tags_ta || []).join(", "));
      setTagsTe((t.tags_te || []).join(", "));
      setTagsMr((t.tags_mr || []).join(", "));
      setIntentKeywords((t.intent_keywords || []).join(", "));
      setIsReviewed(false);
      toast.success("Multilingual tags generated via local Qwen!");
    } catch (err: any) {
      toast.error(err.message || "Failed to generate tags");
    } finally {
      setTagsGenerating(false);
    }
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

      const splitCsv = (str: string) =>
        str
          .split(",")
          .map((s) => s.trim().toLowerCase())
          .filter(Boolean);

      // 1. Update Product Listing & Pricing
      await platformApi.updateProduct(storeId, editingProduct.product_id, {
        price_paise: pricePaise,
        online_price_paise: onlinePricePaise,
        online_buffer: onlineBuffer,
        max_online_qty: maxOnlineQty,
        ...(loose ? { pack_options: kgList(editPacksKg), quick_weights: kgList(editQuickKg) } : {}),
      });

      // 2. Update Multilingual Tags & Sync Typesense
      await platformApi.updateProductMultilingualTags(storeId, editingProduct.product_id, {
        tags_hi: splitCsv(tagsHi),
        tags_hinglish: splitCsv(tagsHinglish),
        tags_ta: splitCsv(tagsTa),
        tags_te: splitCsv(tagsTe),
        tags_mr: splitCsv(tagsMr),
        intent_keywords: splitCsv(intentKeywords),
        is_reviewed: isReviewed,
      });

      toast.success("Product and Search tags saved!");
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
            <DialogContent className="max-w-xl max-h-[90vh] overflow-y-auto">
              <DialogHeader>
                <DialogTitle className="text-base font-bold flex items-center justify-between">
                  <span>Edit Product Listing</span>
                  <div className="flex items-center gap-1 bg-slate-100 dark:bg-slate-800 p-1 rounded-lg text-xs">
                    <button
                      type="button"
                      className={`px-3 py-1 rounded-md transition-all font-medium ${
                        activeTab === "pricing"
                          ? "bg-white dark:bg-slate-700 shadow-sm text-slate-900 dark:text-slate-100"
                          : "text-slate-500 hover:text-slate-900"
                      }`}
                      onClick={() => setActiveTab("pricing")}
                    >
                      Pricing & Stock
                    </button>
                    <button
                      type="button"
                      className={`px-3 py-1 rounded-md transition-all font-medium flex items-center gap-1.5 ${
                        activeTab === "search_tags"
                          ? "bg-white dark:bg-slate-700 shadow-sm text-emerald-700 dark:text-emerald-400"
                          : "text-slate-500 hover:text-slate-900"
                      }`}
                      onClick={() => setActiveTab("search_tags")}
                    >
                      <Sparkles className="h-3.5 w-3.5 text-emerald-600" />
                      Multilingual Search
                    </button>
                  </div>
                </DialogTitle>
              </DialogHeader>

              <div className="font-semibold text-sm border-b pb-2 border-slate-100 dark:border-slate-800 text-slate-900 dark:text-slate-100">
                {editingProduct.name}
              </div>

              {activeTab === "pricing" ? (
                <div className="space-y-4 py-2">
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
              ) : (
                <div className="space-y-4 py-2">
                  <div className="flex items-center justify-between bg-emerald-50/70 dark:bg-emerald-950/30 p-2.5 rounded-lg border border-emerald-200/60 dark:border-emerald-800/40">
                    <div className="flex items-center gap-2">
                      <Languages className="h-4 w-4 text-emerald-600" />
                      <div className="text-xs">
                        <div className="font-semibold text-emerald-900 dark:text-emerald-200">
                          Typesense + Qwen Search Engine
                        </div>
                        <div className="text-[11px] text-emerald-700 dark:text-emerald-400">
                          Indexed in native Indian scripts, Hinglish & buyer intent
                        </div>
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      <Badge variant={isReviewed ? "default" : "secondary"} className={`text-[10px] ${isReviewed ? "bg-emerald-600" : ""}`}>
                        {isReviewed ? "Store Reviewed" : "AI Generated"}
                      </Badge>
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-7 text-xs gap-1 border-emerald-300 hover:bg-emerald-100 dark:border-emerald-700"
                        onClick={handleGenerateTags}
                        disabled={tagsGenerating}
                      >
                        {tagsGenerating ? (
                          <Loader2 className="h-3 w-3 animate-spin text-emerald-600" />
                        ) : (
                          <Sparkles className="h-3 w-3 text-emerald-600" />
                        )}
                        {tagsGenerating ? "Extracting..." : "Run Qwen AI"}
                      </Button>
                    </div>
                  </div>

                  {tagsLoading ? (
                    <div className="py-8 text-center text-xs text-slate-400 flex items-center justify-center gap-2">
                      <Loader2 className="h-4 w-4 animate-spin text-emerald-600" />
                      Loading multilingual tags...
                    </div>
                  ) : (
                    <div className="space-y-3">
                      <div className="space-y-1">
                        <label className="text-xs font-semibold text-slate-700 dark:text-slate-300 flex items-center justify-between">
                          <span>Hindi (हिंदी)</span>
                          <span className="text-[10px] text-slate-400 font-normal">Comma-separated</span>
                        </label>
                        <Input
                          placeholder="e.g. दूध, ताज़ा दूध, गाय का दूध"
                          value={tagsHi}
                          onChange={(e) => setTagsHi(e.target.value)}
                        />
                      </div>

                      <div className="space-y-1">
                        <label className="text-xs font-semibold text-slate-700 dark:text-slate-300 flex items-center justify-between">
                          <span>Hinglish & Romanized Colloquial</span>
                          <span className="text-[10px] text-slate-400 font-normal">Phonetic / typos</span>
                        </label>
                        <Input
                          placeholder="e.g. doodh, dudh, milk, taza doodh"
                          value={tagsHinglish}
                          onChange={(e) => setTagsHinglish(e.target.value)}
                        />
                      </div>

                      <div className="grid grid-cols-2 gap-3">
                        <div className="space-y-1">
                          <label className="text-xs font-semibold text-slate-700 dark:text-slate-300">Tamil (தமிழ்)</label>
                          <Input
                            placeholder="e.g. பால்"
                            value={tagsTa}
                            onChange={(e) => setTagsTa(e.target.value)}
                          />
                        </div>
                        <div className="space-y-1">
                          <label className="text-xs font-semibold text-slate-700 dark:text-slate-300">Telugu (తెలుగు)</label>
                          <Input
                            placeholder="e.g. పాలు"
                            value={tagsTe}
                            onChange={(e) => setTagsTe(e.target.value)}
                          />
                        </div>
                      </div>

                      <div className="space-y-1">
                        <label className="text-xs font-semibold text-slate-700 dark:text-slate-300">Marathi (मराठी)</label>
                        <Input
                          placeholder="e.g. दूध, ताजे दूध"
                          value={tagsMr}
                          onChange={(e) => setTagsMr(e.target.value)}
                        />
                      </div>

                      <div className="space-y-1">
                        <label className="text-xs font-semibold text-slate-700 dark:text-slate-300 flex items-center justify-between">
                          <span>Intent Queries & Problem Keywords</span>
                          <span className="text-[10px] text-slate-400 font-normal">e.g. "macchar kha gaye re baba"</span>
                        </label>
                        <Input
                          placeholder="e.g. macchar maarne ki machine, dengue protection spray"
                          value={intentKeywords}
                          onChange={(e) => setIntentKeywords(e.target.value)}
                        />
                        <p className="text-[10px] text-slate-400">
                          Semantic intents allow customers to discover products even when typing problem statements rather than product names.
                        </p>
                      </div>

                      <div className="flex items-center justify-between pt-2 border-t border-slate-100 dark:border-slate-800">
                        <div className="text-xs font-medium text-slate-700 dark:text-slate-300">
                          Verified & approved by store admin
                        </div>
                        <Switch
                          checked={isReviewed}
                          onCheckedChange={(v) => setIsReviewed(v)}
                        />
                      </div>
                    </div>
                  )}
                </div>
              )}

              <DialogFooter className="border-t pt-3 border-slate-100 dark:border-slate-800">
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
