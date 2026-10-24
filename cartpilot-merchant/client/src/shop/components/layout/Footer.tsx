import React from "react";
import { Link } from "wouter";
import { Store, ShieldCheck, Zap, Heart } from "lucide-react";

export function Footer() {
  return (
    <footer className="bg-slate-900 text-slate-400 text-xs border-t border-slate-800 pb-20 md:pb-8 pt-12">
      <div className="max-w-7xl mx-auto px-4 sm:px-6">
        <div className="grid grid-cols-1 md:grid-cols-4 gap-8 pb-10 border-b border-slate-800">
          {/* Col 1: Brand Info */}
          <div className="space-y-3">
            <div className="flex items-center gap-2">
              <div className="w-8 h-8 rounded-lg bg-teal-600 text-white flex items-center justify-center font-black text-base">
                CP
              </div>
              <span className="text-base font-black tracking-tight text-white">
                Cart<span className="text-teal-400">Pilot</span>
              </span>
            </div>
            <p className="text-xs text-slate-400 leading-relaxed">
              Your hyperlocal neighborhood e-commerce platform. Direct stock from verified local grocers delivered in minutes.
            </p>
            <div className="flex items-center gap-3 text-slate-400 pt-2">
              <span className="inline-flex items-center gap-1 text-[11px]">
                <ShieldCheck className="w-3.5 h-3.5 text-teal-400" />
                <span>Verified Stores</span>
              </span>
              <span className="inline-flex items-center gap-1 text-[11px]">
                <Zap className="w-3.5 h-3.5 text-amber-400" />
                <span>Zero Hallucinations</span>
              </span>
            </div>
          </div>

          {/* Col 2: Shop & Categories */}
          <div>
            <h4 className="text-slate-200 font-bold uppercase tracking-wider text-[11px] mb-3">
              Shop Categories
            </h4>
            <ul className="space-y-2">
              <li>
                <Link href="/search" className="hover:text-white transition-colors">
                  All Groceries
                </Link>
              </li>
              <li>
                <Link href="/search?in_stock_only=true" className="hover:text-white transition-colors">
                  In-Stock Essentials
                </Link>
              </li>
              <li>
                <Link href="/assistant" className="hover:text-white transition-colors">
                  AI Basket Assistant
                </Link>
              </li>
            </ul>
          </div>

          {/* Col 3: Customer Care */}
          <div>
            <h4 className="text-slate-200 font-bold uppercase tracking-wider text-[11px] mb-3">
              Orders & Account
            </h4>
            <ul className="space-y-2">
              <li>
                <Link href="/orders" className="hover:text-white transition-colors">
                  Track Past Orders
                </Link>
              </li>
              <li>
                <Link href="/cart" className="hover:text-white transition-colors">
                  View Cart
                </Link>
              </li>
              <li>
                <Link href="/account" className="hover:text-white transition-colors">
                  Saved Delivery Addresses
                </Link>
              </li>
              <li>
                <Link href="/help" className="hover:text-white transition-colors">
                  Help Center & FAQs
                </Link>
              </li>
            </ul>
          </div>

          {/* Col 4: Merchant Partner CTA */}
          <div className="bg-slate-800/60 p-4 rounded-xl border border-slate-700/60 space-y-3">
            <div className="flex items-center gap-2 text-white font-bold text-sm">
              <Store className="w-4 h-4 text-teal-400" />
              <span>Are you a store owner?</span>
            </div>
            <p className="text-xs text-slate-400 leading-relaxed">
              Bring your inventory online in 10 minutes with instant barcode scanning, POS integration, and automated ops.
            </p>
            <Link
              href="/auth"
              className="inline-flex items-center justify-center w-full py-2 px-3 rounded-lg bg-teal-600 hover:bg-teal-500 text-white font-bold text-xs transition-colors shadow-sm"
            >
              Sell on CartPilot
            </Link>
          </div>
        </div>

        {/* Bottom */}
        <div className="pt-6 flex flex-col sm:flex-row items-center justify-between gap-4 text-[11px] text-slate-500">
          <div>
            &copy; {new Date().getFullYear()} CartPilot Hyperlocal Commerce. All rights reserved.
          </div>
          <div className="flex items-center gap-4">
            <Link href="/" className="hover:underline">Privacy Policy</Link>
            <Link href="/" className="hover:underline">Terms of Service</Link>
            <Link href="/" className="hover:underline">Store Guidelines</Link>
          </div>
        </div>
      </div>
    </footer>
  );
}
