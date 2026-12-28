import React, { useState, useEffect } from "react";
import { Link, useLocation } from "wouter";
import { ShoppingBag, User, Package, LogOut, ChevronDown, Store, HelpCircle } from "lucide-react";
import { useCart } from "@/contexts/CartContext";
import { useAuth } from "@/contexts/AuthContext";
import { SearchBox } from "../search/SearchBox";
import { LocationPicker } from "../store/LocationPicker";
import { CartPilotLogo } from "@/components/common/CartPilotLogo";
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

/**
 * Customer header: only what shoppers need on every page —
 * brand, delivery location, search, account and cart.
 * The store filter lives in the category bar; the assistant has its own floating button.
 */
export function Header({ onOpenCart }: HeaderProps) {
  const [, setLocation] = useLocation();
  const { itemCount } = useCart();
  const { user, isAuthenticated, logout } = useAuth();
  const [bump, setBump] = useState(false);

  useEffect(() => {
    if (itemCount > 0) {
      setBump(true);
      const t = setTimeout(() => setBump(false), 300);
      return () => clearTimeout(t);
    }
  }, [itemCount]);

  return (
    <header className="sticky top-0 z-40 bg-white border-b border-slate-200">
      <div className="max-w-7xl mx-auto px-4 sm:px-6">
        <div className="h-16 flex items-center gap-3 sm:gap-5">
          {/* Brand */}
          <Link href="/" className="flex items-center shrink-0 rounded-lg focus-visible:outline-2 focus-visible:outline-teal-700">
            <CartPilotLogo size="md" />
          </Link>

          {/* Delivery location (desktop) */}
          <div className="hidden lg:block shrink-0">
            <LocationPicker />
          </div>

          {/* Search (desktop) */}
          <div className="hidden md:block flex-1 max-w-2xl">
            <SearchBox />
          </div>

          <div className="ml-auto flex items-center gap-1.5 sm:gap-2 shrink-0">
            {/* Location on small screens */}
            <div className="lg:hidden">
              <LocationPicker />
            </div>

            {/* Account */}
            {isAuthenticated ? (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button
                    type="button"
                    className="hidden md:inline-flex h-10 px-3 rounded-lg hover:bg-slate-100 text-slate-800 text-sm font-semibold items-center gap-2 transition-colors shrink-0 max-w-[200px]"
                  >
                    <User className="w-4 h-4 text-teal-700 shrink-0" />
                    <span className="max-w-[120px] lg:max-w-[150px] truncate" title={user?.name?.trim() || user?.phone || "Account"}>
                      {user?.name?.trim() || user?.phone || "Account"}
                    </span>
                    <ChevronDown className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-52 bg-white rounded-xl border border-slate-200">
                  <div className="px-3 py-2 border-b border-slate-100">
                    <p className="text-sm font-semibold text-slate-900 truncate">{user?.name || "Your account"}</p>
                    <p className="text-xs text-slate-500 truncate">{user?.phone}</p>
                  </div>
                  <DropdownMenuItem onClick={() => setLocation("/orders")} className="cursor-pointer text-sm">
                    <Package className="w-4 h-4 mr-2 text-slate-500" />
                    My orders
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={() => setLocation("/account")} className="cursor-pointer text-sm">
                    <User className="w-4 h-4 mr-2 text-slate-500" />
                    Account
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={() => setLocation("/help")} className="cursor-pointer text-sm">
                    <HelpCircle className="w-4 h-4 mr-2 text-slate-500" />
                    Help & FAQs
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onClick={logout} className="cursor-pointer text-sm text-rose-600">
                    <LogOut className="w-4 h-4 mr-2" />
                    Sign out
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            ) : (
              <div className="flex items-center gap-1.5">
                <Link
                  href="/auth"
                  className="hidden sm:inline-flex h-9 px-2.5 rounded-lg bg-teal-50 hover:bg-teal-100 text-teal-800 border border-teal-200/80 text-xs font-bold items-center gap-1.5 transition-colors"
                >
                  <Store className="w-3.5 h-3.5" />
                  Merchant
                </Link>
                <Link
                  href="/login"
                  className="hidden md:inline-flex h-10 px-3 rounded-lg hover:bg-slate-100 text-slate-800 text-sm font-semibold items-center gap-1.5 transition-colors"
                >
                  <User className="w-4 h-4 text-slate-500" />
                  Log in
                </Link>
                <Link
                  href="/signup"
                  className="hidden md:inline-flex h-9 px-3 rounded-lg border border-slate-200 hover:bg-slate-50 text-slate-700 text-xs font-bold items-center transition-colors"
                >
                  Sign up
                </Link>
              </div>
            )}

            {/* Cart - Dedicated Page Link */}
            <Link
              href="/cart"
              className="relative h-10 pl-3 pr-3.5 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-sm font-semibold inline-flex items-center gap-2 transition-colors"
              aria-label={`Open cart, ${itemCount} item${itemCount === 1 ? "" : "s"}`}
            >
              <ShoppingBag className="w-[18px] h-[18px]" />
              <span className="hidden sm:inline">Cart</span>
              {itemCount > 0 && (
                <span
                  className={`min-w-[20px] h-5 px-1.5 rounded-full bg-amber-400 text-slate-950 text-[11px] font-bold grid place-items-center tabular-nums ${
                    bump ? "animate-badge-bump" : ""
                  }`}
                >
                  {itemCount}
                </span>
              )}
            </Link>
          </div>
        </div>

        {/* Search on phones/tablets */}
        <div className="md:hidden pb-3">
          <SearchBox />
        </div>
      </div>
    </header>
  );
}
