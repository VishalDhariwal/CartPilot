import React from "react";
import { Link } from "wouter";
import { ShieldCheck, Zap, MapPin, Store } from "lucide-react";
import { CartPilotLogo } from "@/components/common/CartPilotLogo";
import { useAuth } from "@/contexts/AuthContext";

export function Footer() {
  const { isAuthenticated } = useAuth();

  return (
    <footer className="mt-auto bg-white border-t border-slate-200/90 text-slate-600 pb-20 md:pb-0">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 pt-10 pb-8">
        <div
          className={`grid grid-cols-2 gap-8 ${
            isAuthenticated ? "md:grid-cols-4" : "md:grid-cols-[1.5fr_1fr_1fr_1.1fr]"
          }`}
        >
          {/* Brand & Value Props */}
          <div className={`col-span-2 ${isAuthenticated ? "md:col-span-2" : "md:col-span-1"} space-y-4`}>
            <Link href="/" className="inline-flex items-center">
              <CartPilotLogo size="sm" theme="light" />
            </Link>
            <p className="text-[13px] text-slate-500 leading-relaxed max-w-xs">
              Order everyday essentials directly from verified neighborhood stores with live shelf stock and quick pickup or delivery.
            </p>
            <div className="flex flex-wrap gap-2">
              <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-teal-800 bg-teal-50 border border-teal-100 px-2.5 py-1 rounded-full">
                <ShieldCheck className="w-3.5 h-3.5 text-teal-700" />
                Verified stores
              </span>
              <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-amber-800 bg-amber-50 border border-amber-100 px-2.5 py-1 rounded-full">
                <Zap className="w-3.5 h-3.5 text-amber-600" />
                Live stock
              </span>
            </div>
          </div>

          {/* Shop Links */}
          <div className="space-y-3">
            <h3 className="text-xs font-bold uppercase tracking-wider text-slate-900">
              Shop
            </h3>
            <ul className="space-y-2.5 text-[13px]">
              <li>
                <Link href="/" className="text-slate-600 hover:text-teal-700 transition-colors">
                  Home
                </Link>
              </li>
              <li>
                <Link href="/search" className="text-slate-600 hover:text-teal-700 transition-colors">
                  All Groceries
                </Link>
              </li>
              <li>
                <Link href="/cart" className="text-slate-600 hover:text-teal-700 transition-colors">
                  Your Cart
                </Link>
              </li>
            </ul>
          </div>

          {/* Account & Help Links */}
          <div className="space-y-3">
            <h3 className="text-xs font-bold uppercase tracking-wider text-slate-900">
              Support
            </h3>
            <ul className="space-y-2.5 text-[13px]">
              <li>
                <Link href="/orders" className="text-slate-600 hover:text-teal-700 transition-colors">
                  Track Orders
                </Link>
              </li>
              {isAuthenticated && (
                <li>
                  <Link href="/account" className="text-slate-600 hover:text-teal-700 transition-colors">
                    My Account
                  </Link>
                </li>
              )}
              <li>
                <Link href="/help" className="text-slate-600 hover:text-teal-700 transition-colors">
                  Help &amp; FAQs
                </Link>
              </li>
            </ul>
          </div>

          {/* Merchant Callout (hidden when a shopper is logged in) */}
          {!isAuthenticated && (
            <div className="col-span-2 md:col-span-1">
              <div className="rounded-2xl bg-slate-50 border border-slate-200/80 p-4 space-y-2.5">
                <div className="flex items-center gap-2 text-slate-900">
                  <span className="w-7 h-7 rounded-lg bg-[#125b56] text-white grid place-items-center shrink-0">
                    <Store className="w-3.5 h-3.5" />
                  </span>
                  <span className="text-xs font-bold">Own a local store?</span>
                </div>
                <p className="text-[12px] text-slate-500 leading-relaxed">
                  Manage counter billing, stock, and online orders from one dashboard.
                </p>
                <div className="flex flex-wrap items-center gap-3 pt-0.5 text-xs font-semibold">
                  <Link href="/auth" className="text-teal-700 hover:text-teal-900 hover:underline">
                    Merchant login →
                  </Link>
                  <Link href="/merchant/signup" className="text-slate-600 hover:text-slate-900 hover:underline">
                    Register store
                  </Link>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Bottom Legal Bar */}
        <div className="mt-8 pt-5 border-t border-slate-100 flex flex-col sm:flex-row items-center justify-between gap-2 text-[12px] text-slate-500">
          <span>&copy; {new Date().getFullYear()} CartPilot. Hyperlocal grocery commerce.</span>
          <span className="inline-flex items-center gap-1.5 text-slate-400">
            <MapPin className="w-3.5 h-3.5" />
            Made for neighborhood kiranas &amp; shoppers
          </span>
        </div>
      </div>
    </footer>
  );
}
