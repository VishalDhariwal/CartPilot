import React, { useState, useEffect } from "react";
import { Link, useLocation } from "wouter";
import {
  ShoppingBag,
  Sparkles,
  User,
  Package,
  LogOut,
  ChevronDown,
  Menu,
} from "lucide-react";
import { useCart } from "@/contexts/CartContext";
import { useAuth } from "@/contexts/AuthContext";
import { SearchBox } from "../search/SearchBox";
import { LocationPicker } from "../store/LocationPicker";
import { StoreSelector } from "../store/StoreSelector";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

interface HeaderProps {
  onOpenCart: () => void;
}

export function Header({ onOpenCart }: HeaderProps) {
  const [, setLocation] = useLocation();
  const { itemCount } = useCart();
  const { user, isAuthenticated, logout } = useAuth();
  const [isBumped, setIsBumped] = useState(false);

  // Animate badge bump when itemCount changes
  useEffect(() => {
    if (itemCount > 0) {
      setIsBumped(true);
      const timer = setTimeout(() => setIsBumped(false), 300);
      return () => clearTimeout(timer);
    }
  }, [itemCount]);

  return (
    <header className="sticky top-0 z-40 bg-white/95 backdrop-blur-md border-b border-slate-200/90 shadow-xs">
      <div className="max-w-7xl mx-auto px-4 sm:px-6">
        <div className="h-16 flex items-center justify-between gap-3 sm:gap-4">
          {/* Left: Brand Logo & Location */}
          <div className="flex items-center gap-3 sm:gap-4 shrink-0">
            <Link
              href="/"
              className="flex items-center gap-2 group focus:outline-none"
            >
              <div className="w-9 h-9 rounded-xl bg-teal-700 text-white flex items-center justify-center font-black text-lg shadow-sm group-hover:bg-teal-800 transition-colors">
                <span className="tracking-tighter">CP</span>
              </div>
              <div className="hidden sm:block">
                <span className="text-lg font-black tracking-tight text-slate-900 group-hover:text-teal-800 transition-colors">
                  Cart<span className="text-teal-700">Pilot</span>
                </span>
                <span className="block text-[10px] font-bold text-slate-400 tracking-wider uppercase -mt-1">
                  Local Storefront
                </span>
              </div>
            </Link>

            <div className="hidden lg:block">
              <LocationPicker />
            </div>
          </div>

          {/* Centre: Wide Search Bar */}
          <div className="flex-1 max-w-xl mx-auto hidden md:block">
            <SearchBox />
          </div>

          {/* Right: Store Selector, AI Assistant, Account, Cart */}
          <div className="flex items-center gap-2 sm:gap-3 shrink-0">
            <div className="hidden xl:block">
              <StoreSelector />
            </div>

            {/* Ask CartPilot Button */}
            <Link
              href="/assistant"
              className="inline-flex items-center gap-1.5 h-9 px-3 rounded-lg bg-teal-50 hover:bg-teal-100/80 border border-teal-600/30 text-teal-900 text-xs font-bold transition-all shadow-xs active:scale-95"
              title="Open AI Shopping Assistant"
            >
              <Sparkles className="w-4 h-4 text-amber-500 animate-pulse" />
              <span className="hidden sm:inline">Ask</span> CartPilot
            </Link>

            {/* User Account Menu */}
            {isAuthenticated ? (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button
                    type="button"
                    className="h-9 px-2.5 rounded-lg border border-slate-200/90 hover:bg-slate-50 text-slate-800 text-xs font-semibold inline-flex items-center gap-1.5 transition-colors"
                  >
                    <div className="w-5 h-5 rounded-full bg-teal-700 text-white flex items-center justify-center text-[10px] font-bold">
                      {user?.name ? user.name[0].toUpperCase() : "U"}
                    </div>
                    <span className="hidden lg:inline max-w-[90px] truncate">
                      {user?.name?.split(" ")[0]}
                    </span>
                    <ChevronDown className="w-3 h-3 text-slate-400" />
                  </button>
                </DropdownMenuTrigger>

                <DropdownMenuContent align="end" className="w-48 bg-white rounded-xl shadow-lg border border-slate-200">
                  <div className="px-3 py-2 border-b border-slate-100">
                    <p className="text-xs font-bold text-slate-900 truncate">{user?.name}</p>
                    <p className="text-[11px] text-slate-500 truncate">{user?.email}</p>
                  </div>
                  <DropdownMenuItem onClick={() => setLocation("/orders")} className="cursor-pointer text-xs">
                    <Package className="w-4 h-4 mr-2 text-slate-500" />
                    <span>My Orders</span>
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={() => setLocation("/account")} className="cursor-pointer text-xs">
                    <User className="w-4 h-4 mr-2 text-slate-500" />
                    <span>Account Settings</span>
                  </DropdownMenuItem>
                  {user?.role === "merchant" && (
                    <DropdownMenuItem onClick={() => setLocation("/store-admin")} className="cursor-pointer text-xs font-semibold text-teal-700">
                      <span>Store Admin</span>
                    </DropdownMenuItem>
                  )}
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onClick={logout} className="cursor-pointer text-xs text-rose-600">
                    <LogOut className="w-4 h-4 mr-2" />
                    <span>Sign Out</span>
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            ) : (
              <Link
                href="/login"
                className="h-9 px-3 rounded-lg border border-slate-200/90 hover:bg-slate-50 text-slate-800 text-xs font-semibold inline-flex items-center gap-1.5 transition-colors"
              >
                <User className="w-4 h-4 text-slate-500" />
                <span>Login</span>
              </Link>
            )}

            {/* Cart Icon Button */}
            <button
              type="button"
              onClick={onOpenCart}
              className="relative h-9 px-3 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-xs font-bold inline-flex items-center gap-1.5 transition-all shadow-sm active:scale-95"
              aria-label={`View cart with ${itemCount} items`}
            >
              <ShoppingBag className="w-4 h-4" />
              <span className="hidden sm:inline">Cart</span>
              {itemCount > 0 && (
                <span
                  className={`bg-amber-400 text-slate-950 font-black text-[11px] px-1.5 py-0.2 rounded-full min-w-[20px] text-center shadow-xs ${
                    isBumped ? "animate-badge-bump" : ""
                  }`}
                >
                  {itemCount}
                </span>
              )}
            </button>
          </div>
        </div>

        {/* Mobile Row 2: Search and Location */}
        <div className="md:hidden pb-3 pt-1 flex items-center gap-2">
          <div className="flex-1">
            <SearchBox />
          </div>
          <LocationPicker className="shrink-0" />
        </div>
      </div>
    </header>
  );
}
