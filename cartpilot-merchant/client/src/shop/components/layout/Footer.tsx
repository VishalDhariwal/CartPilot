import React from "react";
import { Link } from "wouter";
import { ShieldCheck, Zap } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";

export function Footer() {
  const { isAuthenticated } = useAuth();
  return (
    <footer className="mt-auto bg-slate-900 text-slate-400 text-xs border-t border-slate-800 py-6 pb-20 md:pb-6">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 flex flex-col sm:flex-row items-center justify-between gap-4">
        {/* Brand & Badges */}
        <div className="flex items-center gap-3">
          <div className="w-7 h-7 rounded-lg bg-teal-600 text-white flex items-center justify-center font-black text-sm">
            CP
          </div>
          <span className="text-sm font-black tracking-tight text-white">
            Cart<span className="text-teal-400">Pilot</span>
          </span>
          <span className="hidden md:inline text-slate-600">·</span>
          <span className="hidden md:inline-flex items-center gap-1 text-[11px] text-slate-400">
            <ShieldCheck className="w-3.5 h-3.5 text-teal-400" />
            Verified Local Grocers
          </span>
          <span className="hidden lg:inline text-slate-600">·</span>
          <span className="hidden lg:inline-flex items-center gap-1 text-[11px] text-slate-400">
            <Zap className="w-3.5 h-3.5 text-amber-400" />
            Live Store Inventory
          </span>
        </div>

        {/* Quick Nav Links */}
        <div className="flex flex-wrap items-center justify-center gap-4 text-[12px] text-slate-400">
          <Link href="/search" className="hover:text-white transition-colors">
            All Groceries
          </Link>
          <Link href="/orders" className="hover:text-white transition-colors">
            Track Orders
          </Link>
          <Link href="/cart" className="hover:text-white transition-colors">
            Cart
          </Link>
          <Link href="/help" className="hover:text-white transition-colors">
            Help & FAQs
          </Link>
          {!isAuthenticated && (
            <>
              <span className="text-slate-700">|</span>
              <Link href="/auth" className="text-teal-400 font-semibold hover:text-teal-300 transition-colors">
                Store Owner / Merchant Login
              </Link>
            </>
          )}
        </div>

        {/* Copyright */}
        <div className="text-[11px] text-slate-500 text-center sm:text-right">
          &copy; {new Date().getFullYear()} CartPilot Hyperlocal Commerce.
        </div>
      </div>
    </footer>
  );
}
