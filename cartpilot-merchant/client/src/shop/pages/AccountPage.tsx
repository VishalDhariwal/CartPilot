import React from "react";
import { Link, useLocation } from "wouter";
import { User, Phone, Mail, MapPin, Package, LogOut, ArrowLeft, Shield } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { useCustomerLocation } from "../hooks/useCustomerLocation";

export function AccountPage() {
  const [, setLocation] = useLocation();
  const { user, logout } = useAuth();
  const { location: custLoc } = useCustomerLocation();

  const handleLogout = () => {
    logout();
    setLocation("/");
  };

  return (
    <div className="max-w-3xl mx-auto px-4 sm:px-6 py-6 sm:py-8 space-y-6">
      {/* Back button */}
      <div>
        <Link
          href="/"
          className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-600 hover:text-teal-700 transition-colors"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>Home</span>
        </Link>
      </div>

      <div className="border-b border-slate-200 pb-4">
        <h1 className="text-xl sm:text-2xl font-black text-slate-900 tracking-tight">
          Customer Account
        </h1>
        <p className="text-xs text-slate-500 mt-1">
          Manage your personal details and saved delivery settings
        </p>
      </div>

      <div className="space-y-6">
        {/* Profile Card */}
        <div className="bg-white rounded-3xl border border-slate-200/90 p-6 shadow-xs space-y-4">
          <div className="flex items-center gap-4">
            <div className="w-14 h-14 rounded-2xl bg-teal-700 text-white flex items-center justify-center font-bold text-xl shadow-sm">
              {user?.name ? user.name[0].toUpperCase() : "U"}
            </div>
            <div>
              <h3 className="text-base font-bold text-slate-900">{user?.name}</h3>
              <p className="text-xs text-slate-500">{user?.email}</p>
              <span className="inline-block mt-1 text-[10px] font-bold uppercase tracking-wider text-teal-800 bg-teal-50 px-2 py-0.5 rounded-full border border-teal-200">
                Verified Shopper
              </span>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-4 border-t border-slate-100 text-xs text-slate-600">
            <div className="p-3 bg-slate-50 rounded-xl space-y-1">
              <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block">
                Phone Number
              </span>
              <div className="flex items-center gap-2 font-semibold text-slate-800">
                <Phone className="w-3.5 h-3.5 text-teal-700" />
                <span>{user?.phone || "+91 98765 43210"}</span>
              </div>
            </div>

            <div className="p-3 bg-slate-50 rounded-xl space-y-1">
              <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block">
                Primary Delivery Area
              </span>
              <div className="flex items-center gap-2 font-semibold text-slate-800">
                <MapPin className="w-3.5 h-3.5 text-teal-700" />
                <span className="truncate">{user?.address || custLoc.address}</span>
              </div>
            </div>
          </div>
        </div>

        {/* Quick Actions */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <Link
            href="/orders"
            className="p-5 bg-white rounded-2xl border border-slate-200/90 hover:border-teal-600/50 hover:shadow-xs transition-all flex items-center gap-4 group"
          >
            <div className="w-10 h-10 rounded-xl bg-teal-50 flex items-center justify-center text-teal-700 group-hover:scale-105 transition-transform">
              <Package className="w-5 h-5" />
            </div>
            <div>
              <h4 className="text-sm font-bold text-slate-900 group-hover:text-teal-700 transition-colors">
                Past Orders
              </h4>
              <p className="text-xs text-slate-500">Track and view past store purchases</p>
            </div>
          </Link>

          <Link
            href="/cart"
            className="p-5 bg-white rounded-2xl border border-slate-200/90 hover:border-teal-600/50 hover:shadow-xs transition-all flex items-center gap-4 group"
          >
            <div className="w-10 h-10 rounded-xl bg-teal-50 flex items-center justify-center text-teal-700 group-hover:scale-105 transition-transform">
              <Shield className="w-5 h-5" />
            </div>
            <div>
              <h4 className="text-sm font-bold text-slate-900 group-hover:text-teal-700 transition-colors">
                Active Shared Cart
              </h4>
              <p className="text-xs text-slate-500">View items currently in your basket</p>
            </div>
          </Link>
        </div>

        {/* Logout */}
        <div className="pt-4 flex justify-end">
          <button
            type="button"
            onClick={handleLogout}
            className="px-4 py-2 rounded-xl border border-rose-200 bg-white hover:bg-rose-50 text-rose-700 font-bold text-xs flex items-center gap-2 transition-colors shadow-2xs"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>Sign Out</span>
          </button>
        </div>
      </div>
    </div>
  );
}
