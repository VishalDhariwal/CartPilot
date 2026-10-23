import React, { useState, useEffect } from "react";
import { Link, useLocation } from "wouter";
import {
  MapPin,
  Search,
  ShoppingCart,
  Store,
  Clock,
  Trash2,
  Plus,
  Minus,
  ArrowRight,
  PackageCheck,
  ChevronDown,
  Navigation,
  X,
  AlertTriangle,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
  SheetFooter,
} from "@/components/ui/sheet";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { useCart } from "@/contexts/CartContext";

export interface CustomerLocation {
  name: string;
  lat: number;
  lng: number;
}

export const PRESET_LOCATIONS: CustomerLocation[] = [
  { name: "Indiranagar, Bengaluru", lat: 12.9784, lng: 77.6408 },
  { name: "Koramangala, Bengaluru", lat: 12.9352, lng: 77.6245 },
  { name: "Whitefield, Bengaluru", lat: 12.9698, lng: 77.7500 },
  { name: "Jayanagar, Bengaluru", lat: 12.9298, lng: 77.5838 },
];

const LOCATION_STORAGE_KEY = "cartpilot_customer_location";

export function getSavedLocation(): CustomerLocation {
  try {
    const saved = localStorage.getItem(LOCATION_STORAGE_KEY);
    return saved ? JSON.parse(saved) : PRESET_LOCATIONS[0];
  } catch {
    return PRESET_LOCATIONS[0];
  }
}

export function saveLocation(loc: CustomerLocation): void {
  localStorage.setItem(LOCATION_STORAGE_KEY, JSON.stringify(loc));
}

interface MarketplaceLayoutProps {
  children: React.ReactNode;
}

export default function MarketplaceLayout({ children }: MarketplaceLayoutProps) {
  const [location, setLocation] = useLocation();
  const { cart, updateQty, removeFromCart, clearCart, itemCount, subtotalPaise } = useCart();
  const [activeLocation, setActiveLocation] = useState<CustomerLocation>(getSavedLocation);
  const [locationModalOpen, setLocationModalOpen] = useState(false);
  const [cartOpen, setCartOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");

  const handleSelectLocation = (loc: CustomerLocation) => {
    setActiveLocation(loc);
    saveLocation(loc);
    setLocationModalOpen(false);
    window.location.reload(); // refresh catalog with new coordinates
  };

  const handleDetectLocation = () => {
    if (navigator.geolocation) {
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          const loc: CustomerLocation = {
            name: "My Current Location",
            lat: Number(pos.coords.latitude.toFixed(4)),
            lng: Number(pos.coords.longitude.toFixed(4)),
          };
          handleSelectLocation(loc);
        },
        () => {
          handleSelectLocation(PRESET_LOCATIONS[0]);
        }
      );
    }
  };

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (searchQuery.trim()) {
      setLocation(`/market?q=${encodeURIComponent(searchQuery.trim())}`);
    } else {
      setLocation("/market");
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950 flex flex-col font-sans">
      {/* Header */}
      <header className="sticky top-0 z-40 bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 shadow-sm">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between gap-4">
          {/* Logo & Location */}
          <div className="flex items-center gap-6">
            <Link href="/market" className="flex items-center gap-2 cursor-pointer">
              <div className="h-9 w-9 rounded-xl bg-gradient-to-tr from-emerald-600 to-teal-500 flex items-center justify-center text-white font-bold shadow-md shadow-emerald-500/20">
                CP
              </div>
              <span className="font-extrabold text-xl tracking-tight text-slate-900 dark:text-white">
                Cart<span className="text-emerald-600">Pilot</span>
              </span>
            </Link>

            {/* Location Selector Pill */}
            <button
              onClick={() => setLocationModalOpen(true)}
              className="hidden md:flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-xs font-medium text-slate-700 dark:text-slate-300 transition-colors"
            >
              <MapPin className="h-3.5 w-3.5 text-emerald-600 shrink-0" />
              <span className="truncate max-w-[140px]">{activeLocation.name}</span>
              <ChevronDown className="h-3 w-3 text-slate-400" />
            </button>
          </div>

          {/* Search bar */}
          <form onSubmit={handleSearchSubmit} className="flex-1 max-w-lg relative hidden sm:block">
            <Search className="absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
            <Input
              type="text"
              placeholder="Search groceries, atta, coffee, daily essentials..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="pl-9 pr-4 py-2 bg-slate-50 dark:bg-slate-800 border-slate-200 dark:border-slate-700 rounded-full text-sm focus-visible:ring-emerald-500"
            />
          </form>

          {/* Action buttons */}
          <div className="flex items-center gap-3">
            <Link href="/orders">
              <Button variant="ghost" size="sm" className="hidden lg:flex items-center gap-1.5 text-slate-600 dark:text-slate-300">
                <PackageCheck className="h-4 w-4" />
                <span>My Orders</span>
              </Button>
            </Link>

            <Link href="/store-admin/pos">
              <Button variant="outline" size="sm" className="hidden xl:flex items-center gap-1.5 text-xs">
                <Store className="h-3.5 w-3.5 text-indigo-500" />
                <span>Merchant Admin</span>
              </Button>
            </Link>

            {/* Cart Drawer Trigger */}
            <Sheet open={cartOpen} onOpenChange={setCartOpen}>
              <SheetTrigger asChild>
                <Button className="relative bg-emerald-600 hover:bg-emerald-700 text-white rounded-full px-4 gap-2 shadow-sm shadow-emerald-600/30">
                  <ShoppingCart className="h-4 w-4" />
                  <span className="hidden sm:inline font-medium">Cart</span>
                  {itemCount > 0 && (
                    <span className="bg-white text-emerald-700 font-bold text-xs h-5 w-5 rounded-full flex items-center justify-center">
                      {itemCount}
                    </span>
                  )}
                </Button>
              </SheetTrigger>

              <SheetContent className="w-full sm:max-w-md flex flex-col justify-between p-0">
                <SheetHeader className="p-4 border-b border-slate-200 dark:border-slate-800">
                  <div className="flex items-center justify-between">
                    <SheetTitle className="text-base font-bold flex items-center gap-2">
                      <ShoppingCart className="h-5 w-5 text-emerald-600" />
                      Shopping Cart
                    </SheetTitle>
                    {cart && (
                      <Badge variant="outline" className="text-xs">
                        {cart.storeName}
                      </Badge>
                    )}
                  </div>
                </SheetHeader>

                {/* Cart Items list */}
                <div className="flex-1 overflow-y-auto p-4 space-y-3">
                  {!cart || cart.items.length === 0 ? (
                    <div className="text-center py-16 text-slate-400 space-y-3">
                      <ShoppingCart className="h-12 w-12 mx-auto stroke-1" />
                      <p className="font-medium text-slate-600 dark:text-slate-300">Your cart is empty</p>
                      <p className="text-xs max-w-xs mx-auto">
                        Add items from any nearby physical store to start your order.
                      </p>
                    </div>
                  ) : (
                    cart.items.map((item) => (
                      <div
                        key={item.productId}
                        className="flex items-center justify-between p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-sm"
                      >
                        <div className="flex-1 mr-3">
                          <h4 className="font-semibold text-sm text-slate-900 dark:text-slate-100 line-clamp-1">
                            {item.name}
                          </h4>
                          {item.brand && <p className="text-xs text-slate-500">{item.brand}</p>}
                          <div className="text-xs font-bold text-emerald-600 mt-1">
                            ₹{(item.pricePaise / 100).toFixed(2)}
                          </div>
                        </div>

                        {/* Quantity Stepper */}
                        <div className="flex items-center gap-2 bg-slate-100 dark:bg-slate-800 rounded-lg p-1">
                          <button
                            onClick={() => updateQty(item.productId, item.qty - 1)}
                            className="h-6 w-6 rounded flex items-center justify-center hover:bg-white dark:hover:bg-slate-700 text-slate-600 dark:text-slate-300 transition-colors"
                          >
                            <Minus className="h-3 w-3" />
                          </button>
                          <span className="text-xs font-bold w-4 text-center">{item.qty}</span>
                          <button
                            onClick={() => updateQty(item.productId, item.qty + 1)}
                            className="h-6 w-6 rounded flex items-center justify-center hover:bg-white dark:hover:bg-slate-700 text-slate-600 dark:text-slate-300 transition-colors"
                          >
                            <Plus className="h-3 w-3" />
                          </button>
                        </div>
                      </div>
                    ))
                  )}
                </div>

                {/* Cart Footer */}
                {cart && cart.items.length > 0 && (
                  <SheetFooter className="p-4 border-t border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/50 space-y-3">
                    <div className="w-full space-y-1.5 text-xs text-slate-600 dark:text-slate-400">
                      <div className="flex justify-between">
                        <span>Items Subtotal</span>
                        <span className="font-semibold text-slate-900 dark:text-slate-100">
                          ₹{(subtotalPaise / 100).toFixed(2)}
                        </span>
                      </div>
                      <div className="flex justify-between">
                        <span>Fulfillment</span>
                        <span>Selected at Checkout</span>
                      </div>
                      <div className="flex justify-between text-sm font-bold text-slate-900 dark:text-white pt-2 border-t border-slate-200 dark:border-slate-800">
                        <span>Estimated Total</span>
                        <span className="text-emerald-600">₹{(subtotalPaise / 100).toFixed(2)}</span>
                      </div>
                    </div>

                    <Link href="/checkout" className="w-full">
                      <Button
                        onClick={() => setCartOpen(false)}
                        className="w-full bg-emerald-600 hover:bg-emerald-700 text-white font-semibold py-2.5 rounded-xl shadow-md gap-2"
                      >
                        <span>Proceed to Checkout</span>
                        <ArrowRight className="h-4 w-4" />
                      </Button>
                    </Link>
                  </SheetFooter>
                )}
              </SheetContent>
            </Sheet>
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 lg:px-8 py-6">
        {children}
      </main>

      {/* Location Modal */}
      <Dialog open={locationModalOpen} onOpenChange={setLocationModalOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <MapPin className="h-5 w-5 text-emerald-600" />
              Choose Delivery Location
            </DialogTitle>
            <DialogDescription>
              Select your neighborhood to see live inventory and delivery radius from nearby stores.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-2 py-3">
            <Button
              variant="outline"
              onClick={handleDetectLocation}
              className="w-full justify-start gap-2 border-emerald-500/50 text-emerald-600 hover:bg-emerald-50"
            >
              <Navigation className="h-4 w-4" />
              Use Current GPS Location
            </Button>

            <div className="text-xs font-semibold uppercase text-slate-400 pt-2 pb-1">
              Popular Bangalore Areas
            </div>

            {PRESET_LOCATIONS.map((loc) => (
              <button
                key={loc.name}
                onClick={() => handleSelectLocation(loc)}
                className={`w-full text-left p-3 rounded-lg border text-sm flex items-center justify-between transition-colors ${
                  activeLocation.name === loc.name
                    ? "border-emerald-600 bg-emerald-50/50 dark:bg-emerald-950/20 text-emerald-900 dark:text-emerald-300 font-semibold"
                    : "border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800/50"
                }`}
              >
                <span>{loc.name}</span>
                {activeLocation.name === loc.name && (
                  <Badge className="bg-emerald-600 text-white text-[10px]">Active</Badge>
                )}
              </button>
            ))}
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
