import React from "react";
import { Link, useLocation } from "wouter";
import { Home, Layers, Sparkles, ShoppingBag, User } from "lucide-react";
import { useCart } from "@/contexts/CartContext";
import { useAuth } from "@/contexts/AuthContext";

export function MobileBottomNav() {
  const [location] = useLocation();
  const { itemCount } = useCart();
  const { isAuthenticated } = useAuth();

  const navItems = [
    { label: "Home", href: "/", icon: Home },
    { label: "Categories", href: "/search", icon: Layers },
    ...(isAuthenticated
      ? [
          {
            label: "Assistant",
            href: "/assistant",
            icon: Sparkles,
            highlight: true,
          },
        ]
      : []),
    {
      label: "Cart",
      href: "/cart",
      icon: ShoppingBag,
      badge: itemCount > 0 ? itemCount : undefined,
    },
    {
      label: "Account",
      href: isAuthenticated ? "/account" : "/login",
      icon: User,
    },
  ];

  return (
    <nav
      className="md:hidden fixed bottom-0 left-0 right-0 h-16 bg-white/95 backdrop-blur-md border-t border-slate-200/90 z-40 px-2 flex items-center justify-around shadow-lg"
      aria-label="Mobile navigation"
    >
      {navItems.map((item) => {
        const isActive =
          item.href === "/"
            ? location === "/"
            : location.startsWith(item.href);

        const Icon = item.icon;

        if (item.label === "Assistant") {
          return (
            <button
              key={item.label}
              type="button"
              onClick={() => window.dispatchEvent(new CustomEvent("cartpilot-open-assistant"))}
              className="flex flex-col items-center justify-center w-14 h-full relative text-[10px] font-semibold text-teal-700 cursor-pointer"
            >
              <div className="w-8 h-8 rounded-full bg-teal-50 border border-teal-200 flex items-center justify-center text-teal-700 shadow-xs">
                <Icon className="w-4 h-4 text-amber-500" />
              </div>
              <span className="text-[10px] text-teal-800 font-bold">Assistant</span>
            </button>
          );
        }

        return (
          <Link
            key={item.label}
            href={item.href}
            className={`flex flex-col items-center justify-center w-14 h-full relative text-[10px] font-semibold transition-colors ${
              isActive
                ? item.highlight
                  ? "text-teal-700 font-bold"
                  : "text-teal-700 font-bold"
                : "text-slate-500 hover:text-slate-800"
            }`}
          >
            <div className="relative">
              {item.highlight ? (
                <div className="w-8 h-8 rounded-full bg-teal-50 border border-teal-200 flex items-center justify-center text-teal-700 shadow-xs">
                  <Icon className="w-4 h-4 text-amber-500" />
                </div>
              ) : (
                <Icon className="w-5 h-5 mb-0.5" />
              )}

              {item.badge !== undefined && (
                <span className="absolute -top-1 -right-2 bg-amber-500 text-white text-[9px] font-black w-4 h-4 rounded-full flex items-center justify-center animate-badge-bump shadow-xs">
                  {item.badge}
                </span>
              )}
            </div>

            <span className={item.highlight ? "text-[10px] text-teal-800 font-bold" : ""}>
              {item.label}
            </span>
          </Link>
        );
      })}
    </nav>
  );
}
