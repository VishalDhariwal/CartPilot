import React, { useState, useEffect } from "react";
import { Link, useLocation } from "wouter";
import {
  Store,
  MapPin,
  Clock,
  Sparkles,
  Search,
  ShoppingCart,
  Filter,
  CheckCircle2,
  AlertCircle,
  ChevronRight,
  ArrowRight,
  Plus,
  Layers,
  Building,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { toast } from "sonner";
import MarketplaceLayout, { getSavedLocation } from "./MarketplaceLayout";
import { platformApi } from "@/lib/api/platform";
import { useCart } from "@/contexts/CartContext";

export default function MarketplaceHomePage() {
  const [location, setLocation] = useLocation();
  const { cart, addToCart, clearAndAddToCart } = useCart();
  const customerLoc = getSavedLocation();

  const [nearbyStores, setNearbyStores] = useState<any[]>([]);
  const [selectedStoreSlug, setSelectedStoreSlug] = useState<string>("");
  const [selectedCategory, setSelectedCategory] = useState<string>("");
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [inStockOnly, setInStockOnly] = useState<boolean>(false);
  const [loading, setLoading] = useState<boolean>(true);

  // Search Results State
  const [searchResults, setSearchResults] = useState<any>(null);

  // Store Offer Selection Modal (when clicking a grouped product)
  const [offerModalProduct, setOfferModalProduct] = useState<any>(null);

  // Cart Store Conflict Modal State
  const [conflictModal, setConflictModal] = useState<{
    open: boolean;
    currentStore: string;
    newStore: string;
    store: any;
    item: any;
  }>({
    open: false,
    currentStore: "",
    newStore: "",
    store: null,
    item: null,
  });

  // Extract URL search parameters
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const qParam = params.get("q") || "";
    const storeParam = params.get("store") || "";
    const catParam = params.get("category") || "";

    if (qParam) setSearchQuery(qParam);
    if (storeParam) setSelectedStoreSlug(storeParam);
    if (catParam) setSelectedCategory(catParam);
  }, [location]);

  // Load nearby stores
  useEffect(() => {
    platformApi
      .getNearbyStores({ lat: customerLoc.lat, lng: customerLoc.lng, radius_km: 25.0 })
      .then((data) => {
        setNearbyStores(data.stores || []);
      })
      .catch((err) => {
        console.error("Failed to load stores:", err);
      });
  }, [customerLoc.lat, customerLoc.lng]);

  // Fetch marketplace products based on active filters
  useEffect(() => {
    setLoading(true);
    platformApi
      .searchMarketplace({
        q: searchQuery,
        lat: customerLoc.lat,
        lng: customerLoc.lng,
        store: selectedStoreSlug,
        category: selectedCategory,
        in_stock_only: inStockOnly,
        page: 1,
      })
      .then((data) => {
        setSearchResults(data);
      })
      .catch((err) => {
        toast.error("Failed to load marketplace catalog");
        console.error(err);
      })
      .finally(() => {
        setLoading(false);
      });
  }, [searchQuery, selectedStoreSlug, selectedCategory, inStockOnly, customerLoc.lat, customerLoc.lng]);

  const handleAddToCart = (store: { slug: string; name: string; id?: string }, item: any) => {
    const isLoose = item.unit && ["g", "kg", "ml", "l"].includes(String(item.unit).toLowerCase());
    const defaultPackQty = isLoose ? (item.price_unit_qty || 1000) : undefined;
    const itemMeta = {
      productId: item.product_id,
      name: item.name || item.product_name,
      brand: item.brand,
      pricePaise: item.price_paise,
      availability: item.availability || "in_stock",
      packQty: defaultPackQty,
      packLabel: isLoose ? (["g", "kg"].includes(String(item.unit).toLowerCase()) ? "1 kg" : "1 L") : undefined,
      unit: item.unit,
      ratePaise: isLoose ? item.price_paise : undefined,
    };
    const res = addToCart(store, itemMeta, 1);

    if (res.conflict) {
      setConflictModal({
        open: true,
        currentStore: res.currentStore || "current store",
        newStore: res.newStore || store.name,
        store,
        item: itemMeta,
      });
    } else {
      toast.success(`Added ${item.name || item.product_name} to cart`);
      if (offerModalProduct) setOfferModalProduct(null);
    }
  };

  const handleConfirmStoreSwitch = () => {
    if (conflictModal.store && conflictModal.item) {
      clearAndAddToCart(
        conflictModal.store,
        {
          productId: conflictModal.item.product_id,
          name: conflictModal.item.name || conflictModal.item.product_name,
          brand: conflictModal.item.brand,
          pricePaise: conflictModal.item.price_paise,
          availability: conflictModal.item.availability || "in_stock",
        },
        1
      );
      toast.success(`Started new cart with ${conflictModal.store.name}`);
      setConflictModal({ open: false, currentStore: "", newStore: "", store: null, item: null });
      if (offerModalProduct) setOfferModalProduct(null);
    }
  };

  const categories = [
    { id: "", name: "All Categories" },
    { id: "cat_grocery", name: "Grocery & Staples" },
    { id: "cat_dairy", name: "Dairy & Eggs" },
    { id: "cat_beverages", name: "Beverages" },
    { id: "cat_snacks", name: "Snacks & Packaged" },
    { id: "cat_personal", name: "Personal Care" },
  ];

  return (
    <MarketplaceLayout>
      <div className="space-y-8">
        {/* Nearby Stores Row */}
        <div>
          <div className="flex items-center justify-between mb-3">
            <h2 className="text-base font-bold text-slate-900 dark:text-slate-100 flex items-center gap-2">
              <Store className="h-4 w-4 text-emerald-600" />
              Stores Serving Your Area
            </h2>
            {selectedStoreSlug && (
              <button
                onClick={() => setSelectedStoreSlug("")}
                className="text-xs font-semibold text-emerald-600 hover:text-emerald-700"
              >
                Show All Stores
              </button>
            )}
          </div>

          <div className="flex gap-4 overflow-x-auto pb-2 scrollbar-none">
            {nearbyStores.map((store) => {
              const isSelected = selectedStoreSlug === store.slug;
              return (
                <div
                  key={store.id}
                  onClick={() => setSelectedStoreSlug(isSelected ? "" : store.slug)}
                  className={`min-w-[260px] p-4 rounded-2xl border transition-all cursor-pointer flex flex-col justify-between ${
                    isSelected
                      ? "border-emerald-600 bg-emerald-50/50 dark:bg-emerald-950/20 shadow-md ring-2 ring-emerald-500/30"
                      : "border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 hover:border-slate-300 shadow-sm"
                  }`}
                >
                  <div>
                    <div className="flex items-center justify-between mb-1.5">
                      <Badge
                        variant="secondary"
                        className={store.is_open ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 text-[10px]" : "bg-slate-100 text-slate-600 text-[10px]"}
                      >
                        {store.is_open ? "Open Now" : "Closed"}
                      </Badge>
                      {store.distance_km !== null && (
                        <span className="text-[11px] font-semibold text-slate-500">
                          {store.distance_km} km away
                        </span>
                      )}
                    </div>

                    <h3 className="font-bold text-slate-900 dark:text-slate-100 text-sm line-clamp-1">
                      {store.name}
                    </h3>
                    <p className="text-xs text-slate-500 line-clamp-1 mt-0.5">{store.address}</p>
                  </div>

                  <div className="flex items-center justify-between mt-3 pt-2 border-t border-slate-100 dark:border-slate-800 text-[11px]">
                    <span className="text-slate-500">
                      Min: ₹{(store.min_order_paise / 100).toFixed(0)}
                    </span>
                    <span className="font-semibold text-emerald-600">
                      {isSelected ? "Browsing" : "Filter Store"}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Selected Store Banner (if filtering by a single store) */}
        {selectedStoreSlug && (
          <div className="p-4 rounded-2xl bg-gradient-to-r from-emerald-600 to-teal-600 text-white flex items-center justify-between shadow-md">
            <div>
              <div className="text-xs font-semibold uppercase tracking-wider text-emerald-100">
                Active Store Filter
              </div>
              <h2 className="text-lg font-extrabold mt-0.5">
                {nearbyStores.find((s) => s.slug === selectedStoreSlug)?.name || selectedStoreSlug}
              </h2>
              <p className="text-xs text-emerald-100 mt-1">
                Showing live on-shelf products available at this branch.
              </p>
            </div>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => setSelectedStoreSlug("")}
              className="bg-white/20 hover:bg-white/30 text-white border-0"
            >
              Clear Filter
            </Button>
          </div>
        )}

        {/* Filter Navigation Chips */}
        <div className="flex items-center gap-2 overflow-x-auto pb-1 scrollbar-none">
          {categories.map((c) => (
            <button
              key={c.id}
              onClick={() => setSelectedCategory(c.id)}
              className={`px-3.5 py-1.5 rounded-full text-xs font-medium shrink-0 transition-colors ${
                selectedCategory === c.id
                  ? "bg-slate-900 text-white dark:bg-white dark:text-slate-900 font-semibold"
                  : "bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100"
              }`}
            >
              {c.name}
            </button>
          ))}

          <button
            onClick={() => setInStockOnly(!inStockOnly)}
            className={`px-3.5 py-1.5 rounded-full text-xs font-medium shrink-0 transition-colors ml-auto border ${
              inStockOnly
                ? "bg-emerald-600 text-white border-emerald-600 font-semibold"
                : "border-slate-200 dark:border-slate-700 text-slate-600 hover:bg-slate-100"
            }`}
          >
            In Stock Only
          </button>
        </div>

        {/* Smart Recipe Recommendation Banner */}
        {searchResults?.recipe && (
          <div className="bg-gradient-to-r from-amber-500/10 via-orange-500/10 to-amber-500/5 border border-amber-300 dark:border-amber-700/60 rounded-2xl p-4 sm:p-5 shadow-xs transition-all">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="flex items-start gap-3.5">
                <div className="h-12 w-12 rounded-2xl bg-gradient-to-br from-amber-400 to-orange-500 text-white flex items-center justify-center text-2xl shrink-0 shadow-sm">
                  {searchResults.recipe.emoji || "🥘"}
                </div>
                <div>
                  <div className="flex items-center gap-2">
                    <span className="text-[10px] uppercase tracking-wider font-extrabold text-amber-700 dark:text-amber-300 bg-amber-100 dark:bg-amber-950/70 px-2.5 py-0.5 rounded-full border border-amber-300/60 dark:border-amber-700/50">
                      Smart Recipe Search
                    </span>
                    <h3 className="font-extrabold text-base text-slate-900 dark:text-white">
                      Cooking {searchResults.recipe.name}?
                    </h3>
                  </div>
                  <p className="text-xs text-slate-600 dark:text-slate-300 mt-1 max-w-xl">
                    {searchResults.recipe.description || "Here are the grocery ingredients you need for this recipe:"}
                  </p>
                  <div className="flex flex-wrap items-center gap-1.5 mt-2.5">
                    <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400 mr-1">Recommended Ingredients:</span>
                    {searchResults.recipe.ingredients.map((ing: string) => (
                      <span
                        key={ing}
                        className="inline-flex items-center text-xs font-semibold px-2.5 py-1 rounded-lg bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-200 border border-amber-200 dark:border-slate-700 shadow-2xs"
                      >
                        <span className="text-emerald-600 dark:text-emerald-400 font-bold mr-1">✓</span>
                        {ing}
                      </span>
                    ))}
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Catalog Grid */}
        {loading ? (
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-4 py-8">
            {[...Array(8)].map((_, i) => (
              <div key={i} className="h-64 rounded-2xl bg-slate-200 dark:bg-slate-800 animate-pulse" />
            ))}
          </div>
        ) : !searchResults || (searchResults.mode === "store" ? searchResults.items.length === 0 : searchResults.products.length === 0) ? (
          <div className="text-center py-20 space-y-3">
            <Layers className="h-12 w-12 mx-auto text-slate-400 stroke-1" />
            <h3 className="font-bold text-slate-800 dark:text-slate-200 text-base">No products found</h3>
            <p className="text-xs text-slate-500 max-w-sm mx-auto">
              Try searching for a different keyword or removing the active store/category filter.
            </p>
          </div>
        ) : searchResults.mode === "store" ? (
          /* Single-Store Flat Products List */
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-4">
            {searchResults.items.map((item: any) => {
              const inStock = item.availability !== "out_of_stock";
              return (
                <Card key={item.product_id} className="rounded-2xl border-slate-200 dark:border-slate-800 overflow-hidden flex flex-col justify-between hover:shadow-md transition-shadow">
                  <div className="p-4">
                    <div className="h-32 rounded-xl bg-slate-100 dark:bg-slate-800 flex items-center justify-center text-slate-400 mb-3 overflow-hidden">
                      {item.image_url ? (
                        <img src={item.image_url} alt={item.product_name} className="h-full w-full object-contain" />
                      ) : (
                        <Store className="h-10 w-10 stroke-1" />
                      )}
                    </div>

                    <div className="flex items-center gap-2 mb-1">
                      <Badge
                        variant="secondary"
                        className={
                          item.availability === "in_stock"
                            ? "bg-emerald-50 text-emerald-700 text-[10px]"
                            : item.availability === "few_left"
                            ? "bg-amber-50 text-amber-700 text-[10px]"
                            : "bg-red-50 text-red-700 text-[10px]"
                        }
                      >
                        {item.availability === "in_stock" ? "In Stock" : item.availability === "few_left" ? "Few Left" : "Out of Stock"}
                      </Badge>
                    </div>

                    <h4 className="font-bold text-slate-900 dark:text-slate-100 text-sm line-clamp-2">
                      {item.product_name}
                    </h4>
                    {item.brand && <p className="text-xs text-slate-500 mt-0.5">{item.brand}</p>}
                  </div>

                  <div className="p-4 pt-0 flex items-center justify-between border-t border-slate-100 dark:border-slate-800 mt-2">
                    <div>
                      <div className="text-xs text-slate-400">Price</div>
                      <div className="font-extrabold text-base text-slate-900 dark:text-white">
                        ₹{(item.price_paise / 100).toFixed(2)}
                      </div>
                    </div>

                    <Button
                      size="sm"
                      disabled={!inStock}
                      onClick={() => handleAddToCart({ slug: item.store_slug, name: item.store_name, id: item.store_id }, item)}
                      className="rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-semibold text-xs px-3"
                    >
                      <Plus className="h-3.5 w-3.5 mr-1" />
                      Add
                    </Button>
                  </div>
                </Card>
              );
            })}
          </div>
        ) : (
          /* Multi-Store Grouped Products List */
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-4">
            {searchResults.products.map((prod: any) => {
              const bestOffer = prod.offers[0];
              const availableStoreCount = prod.offers.filter((o: any) => o.availability !== "out_of_stock").length;

              return (
                <Card key={prod.product_id} className="rounded-2xl border-slate-200 dark:border-slate-800 overflow-hidden flex flex-col justify-between hover:shadow-md transition-shadow">
                  <div className="p-4">
                    <div className="h-32 rounded-xl bg-slate-100 dark:bg-slate-800 flex items-center justify-center text-slate-400 mb-3 overflow-hidden">
                      {prod.image_url ? (
                        <img src={prod.image_url} alt={prod.name} className="h-full w-full object-contain" />
                      ) : (
                        <Store className="h-10 w-10 stroke-1" />
                      )}
                    </div>

                    <div className="mb-2">
                      <Badge variant="outline" className="text-[10px] text-slate-600 border-slate-300">
                        {availableStoreCount > 0 ? `Available at ${availableStoreCount} stores` : "Out of stock nearby"}
                      </Badge>
                    </div>

                    <h4 className="font-bold text-slate-900 dark:text-slate-100 text-sm line-clamp-2">
                      {prod.name}
                    </h4>
                    {prod.brand && <p className="text-xs text-slate-500 mt-0.5">{prod.brand}</p>}
                  </div>

                  <div className="p-4 pt-0 flex items-center justify-between border-t border-slate-100 dark:border-slate-800 mt-2">
                    <div>
                      <div className="text-[11px] text-slate-400">From</div>
                      <div className="font-extrabold text-base text-slate-900 dark:text-white">
                        ₹{(prod.min_price_paise / 100).toFixed(2)}
                      </div>
                    </div>

                    <Button
                      size="sm"
                      onClick={() => setOfferModalProduct(prod)}
                      className="rounded-xl bg-slate-900 dark:bg-white text-white dark:text-slate-900 hover:bg-slate-800 font-semibold text-xs px-3"
                    >
                      Choose Store
                    </Button>
                  </div>
                </Card>
              );
            })}
          </div>
        )}
      </div>

      {/* Store Offers Modal */}
      {offerModalProduct && (
        <Dialog open={!!offerModalProduct} onOpenChange={() => setOfferModalProduct(null)}>
          <DialogContent className="sm:max-w-md">
            <DialogHeader>
              <DialogTitle className="text-base font-bold">
                {offerModalProduct.name}
              </DialogTitle>
              <DialogDescription>
                Available from these physical branches near your location:
              </DialogDescription>
            </DialogHeader>

            <div className="space-y-2 py-3 max-h-80 overflow-y-auto">
              {offerModalProduct.offers.map((offer: any) => {
                const inStock = offer.availability !== "out_of_stock";
                return (
                  <div
                    key={offer.store_id}
                    className="p-3 rounded-xl border border-slate-200 dark:border-slate-800 flex items-center justify-between"
                  >
                    <div>
                      <div className="font-semibold text-sm text-slate-900 dark:text-slate-100">
                        {offer.store_name}
                      </div>
                      <div className="flex items-center gap-2 text-xs text-slate-500 mt-0.5">
                        {offer.distance_km !== null && <span>{offer.distance_km} km away</span>}
                        <span>•</span>
                        <span className={inStock ? "text-emerald-600 font-semibold" : "text-red-500 font-semibold"}>
                          {offer.availability === "in_stock" ? "In Stock" : offer.availability === "few_left" ? "Few Left" : "Out of Stock"}
                        </span>
                      </div>
                    </div>

                    <div className="flex items-center gap-3">
                      <div className="text-right">
                        <div className="font-extrabold text-sm text-slate-900 dark:text-white">
                          ₹{(offer.price_paise / 100).toFixed(2)}
                        </div>
                      </div>

                      <Button
                        size="sm"
                        disabled={!inStock}
                        onClick={() =>
                          handleAddToCart(
                            { slug: offer.store_slug, name: offer.store_name, id: offer.store_id },
                            { ...offerModalProduct, price_paise: offer.price_paise, availability: offer.availability }
                          )
                        }
                        className="bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-xs"
                      >
                        Add
                      </Button>
                    </div>
                  </div>
                );
              })}
            </div>
          </DialogContent>
        </Dialog>
      )}

      {/* Cart Multi-Store Conflict Dialog (§9.1) */}
      <Dialog open={conflictModal.open} onOpenChange={(open) => !open && setConflictModal({ open: false, currentStore: "", newStore: "", store: null, item: null })}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-amber-600">
              <AlertCircle className="h-5 w-5" />
              Start new cart from {conflictModal.newStore}?
            </DialogTitle>
            <DialogDescription>
              Your current cart contains items from <strong>{conflictModal.currentStore}</strong>. Orders can only be placed from one store at a time.
            </DialogDescription>
          </DialogHeader>

          <DialogFooter className="gap-2 sm:gap-0">
            <Button
              variant="outline"
              onClick={() => setConflictModal({ open: false, currentStore: "", newStore: "", store: null, item: null })}
            >
              Keep Current Cart
            </Button>
            <Button
              variant="destructive"
              onClick={handleConfirmStoreSwitch}
              className="bg-emerald-600 hover:bg-emerald-700 text-white"
            >
              Start New Cart
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </MarketplaceLayout>
  );
}
