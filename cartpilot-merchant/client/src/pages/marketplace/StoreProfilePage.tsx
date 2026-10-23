import React, { useState, useEffect } from "react";
import { Link, useRoute } from "wouter";
import {
  Store,
  MapPin,
  Phone,
  Clock,
  Truck,
  ShoppingBag,
  Plus,
  Search,
  ArrowLeft,
  BadgePercent,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { toast } from "sonner";
import MarketplaceLayout from "./MarketplaceLayout";
import { platformApi } from "@/lib/api/platform";
import { useCart } from "@/contexts/CartContext";

export default function StoreProfilePage() {
  const [, params] = useRoute("/s/:slug");
  const slug = params?.slug || "";
  const { addToCart } = useCart();

  const [profile, setProfile] = useState<any>(null);
  const [products, setProducts] = useState<any[]>([]);
  const [categories, setCategories] = useState<any[]>([]);
  const [selectedCategory, setSelectedCategory] = useState<string>("");
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!slug) return;
    setLoading(true);

    platformApi
      .getStoreProfile(slug)
      .then((data) => {
        setProfile(data);
        setCategories(data.categories || []);
      })
      .catch((err) => {
        toast.error("Failed to load store profile");
        console.error(err);
      });

    platformApi
      .searchMarketplace({ store: slug })
      .then((data) => {
        setProducts(data.items || []);
      })
      .catch((err) => console.error(err))
      .finally(() => setLoading(false));
  }, [slug]);

  const filteredProducts = products.filter((p) => {
    const matchesCat = !selectedCategory || p.category_id === selectedCategory;
    const matchesQ =
      !searchQuery ||
      p.product_name.toLowerCase().includes(searchQuery.toLowerCase()) ||
      (p.brand && p.brand.toLowerCase().includes(searchQuery.toLowerCase()));
    return matchesCat && matchesQ;
  });

  if (loading && !profile) {
    return (
      <MarketplaceLayout>
        <div className="h-48 rounded-2xl bg-slate-200 dark:bg-slate-800 animate-pulse mb-6" />
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-4">
          {[...Array(6)].map((_, i) => (
            <div key={i} className="h-60 rounded-2xl bg-slate-200 dark:bg-slate-800 animate-pulse" />
          ))}
        </div>
      </MarketplaceLayout>
    );
  }

  return (
    <MarketplaceLayout>
      <div className="space-y-6">
        {/* Back link */}
        <Link href="/market" className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-500 hover:text-emerald-600 transition-colors">
          <ArrowLeft className="h-3.5 w-3.5" />
          Back to all stores
        </Link>

        {/* Store Banner */}
        <div className="p-6 rounded-3xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div>
              <div className="flex items-center gap-2 mb-1.5">
                <Badge className={profile?.is_open ? "bg-emerald-600 text-white text-xs" : "bg-slate-200 text-slate-700 text-xs"}>
                  {profile?.is_open ? "Open Now" : "Closed"}
                </Badge>
                {profile?.fulfillment_modes?.map((m: string) => (
                  <Badge key={m} variant="outline" className="text-xs uppercase text-slate-600">
                    {m}
                  </Badge>
                ))}
              </div>
              <h1 className="text-2xl font-black text-slate-900 dark:text-white">{profile?.name}</h1>
              <p className="text-xs text-slate-500 flex items-center gap-1 mt-1">
                <MapPin className="h-3.5 w-3.5 text-slate-400" />
                {profile?.address}
              </p>
            </div>

            <div className="flex flex-wrap sm:flex-col items-start sm:items-end gap-2 text-xs text-slate-600 dark:text-slate-400">
              <span className="flex items-center gap-1">
                <Truck className="h-3.5 w-3.5 text-emerald-600" />
                Delivery radius: {profile?.delivery_radius_km} km
              </span>
              <span className="flex items-center gap-1">
                <BadgePercent className="h-3.5 w-3.5 text-emerald-600" />
                Min order: ₹{((profile?.min_order_paise || 0) / 100).toFixed(0)}
              </span>
              <span className="flex items-center gap-1">
                <Phone className="h-3.5 w-3.5 text-slate-400" />
                {profile?.phone}
              </span>
            </div>
          </div>
        </div>

        {/* Search & Category Filter */}
        <div className="flex flex-col sm:flex-row items-center justify-between gap-3">
          <div className="flex items-center gap-2 overflow-x-auto w-full sm:w-auto pb-1 scrollbar-none">
            <button
              onClick={() => setSelectedCategory("")}
              className={`px-3 py-1.5 rounded-full text-xs font-semibold shrink-0 transition-colors ${
                !selectedCategory
                  ? "bg-emerald-600 text-white"
                  : "bg-white dark:bg-slate-800 border border-slate-200 text-slate-700 hover:bg-slate-50"
              }`}
            >
              All Items ({products.length})
            </button>
            {categories.map((c) => (
              <button
                key={c.category_id}
                onClick={() => setSelectedCategory(c.category_id)}
                className={`px-3 py-1.5 rounded-full text-xs font-semibold shrink-0 transition-colors ${
                  selectedCategory === c.category_id
                    ? "bg-emerald-600 text-white"
                    : "bg-white dark:bg-slate-800 border border-slate-200 text-slate-700 hover:bg-slate-50"
                }`}
              >
                {c.category_name} ({c.product_count})
              </button>
            ))}
          </div>

          <div className="w-full sm:w-64 relative">
            <Search className="absolute left-3 top-2.5 h-3.5 w-3.5 text-slate-400" />
            <Input
              type="text"
              placeholder="Search store items..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="pl-8 text-xs rounded-full h-8 bg-white dark:bg-slate-800"
            />
          </div>
        </div>

        {/* Products Grid */}
        {filteredProducts.length === 0 ? (
          <div className="text-center py-16 text-slate-400">
            <p className="text-sm font-semibold">No products found matching your filter</p>
          </div>
        ) : (
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-4">
            {filteredProducts.map((item) => {
              const inStock = item.availability !== "out_of_stock";
              return (
                <Card key={item.product_id} className="rounded-2xl border-slate-200 dark:border-slate-800 p-4 flex flex-col justify-between hover:shadow-md transition-shadow">
                  <div>
                    <div className="h-32 rounded-xl bg-slate-100 dark:bg-slate-800 flex items-center justify-center text-slate-400 mb-3 overflow-hidden">
                      {item.image_url ? (
                        <img src={item.image_url} alt={item.product_name} className="h-full w-full object-contain" />
                      ) : (
                        <Store className="h-10 w-10 stroke-1" />
                      )}
                    </div>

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

                    <h4 className="font-bold text-slate-900 dark:text-slate-100 text-sm line-clamp-2 mt-1">
                      {item.product_name}
                    </h4>
                    {item.brand && <p className="text-xs text-slate-500">{item.brand}</p>}
                  </div>

                  <div className="flex items-center justify-between border-t border-slate-100 dark:border-slate-800 pt-3 mt-3">
                    <div className="font-extrabold text-base text-slate-900 dark:text-white">
                      ₹{(item.price_paise / 100).toFixed(2)}
                    </div>

                    <Button
                      size="sm"
                      disabled={!inStock}
                      onClick={() => {
                        addToCart(
                          { slug, name: profile.name, id: profile.id, deliveryFeePaise: profile.delivery_fee_paise, minOrderPaise: profile.min_order_paise },
                          {
                            productId: item.product_id,
                            name: item.product_name,
                            brand: item.brand,
                            pricePaise: item.price_paise,
                            availability: item.availability,
                          },
                          1
                        );
                        toast.success(`Added ${item.product_name} to cart`);
                      }}
                      className="bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-xs"
                    >
                      <Plus className="h-3.5 w-3.5 mr-1" />
                      Add
                    </Button>
                  </div>
                </Card>
              );
            })}
          </div>
        )}
      </div>
    </MarketplaceLayout>
  );
}
