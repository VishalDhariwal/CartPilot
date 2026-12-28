import React, { useEffect, useState } from "react";
import { Link, useLocation } from "wouter";
import { AlertCircle, Loader2, Lock, Phone, Store } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import {
  isValidCustomerPhone,
  normalizeCustomerPhone,
  safeShopRedirect,
} from "../lib/phone";

/**
 * Dedicated shopper login page (Mobile Number + Password).
 * Signup is cleanly separated on /signup, and Merchant Portal access is placed at the top when logged out.
 */
export function LoginPage() {
  const [, setLocation] = useLocation();
  const { loginCustomer, isAuthenticated } = useAuth();
  const params = new URLSearchParams(window.location.search);
  const redirectTo = safeShopRedirect(params.get("redirect") || params.get("next"));

  const [phone, setPhone] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (isAuthenticated) {
      setLocation(redirectTo === "/" ? "/account" : redirectTo);
    }
  }, [isAuthenticated, redirectTo, setLocation]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const p = normalizeCustomerPhone(phone);
    if (!isValidCustomerPhone(p)) {
      setError("Enter a valid mobile number (e.g. 98765 43210).");
      return;
    }
    if (!password.trim()) {
      setError("Please enter your password.");
      return;
    }

    setBusy(true);
    setError(null);
    try {
      await loginCustomer(p, password.trim());
      setLocation(redirectTo);
    } catch (err: any) {
      setError(err.message || "Invalid mobile number or password.");
    } finally {
      setBusy(false);
    }
  };

  const signupHref =
    redirectTo !== "/" ? `/signup?redirect=${encodeURIComponent(redirectTo)}` : "/signup";

  return (
    <div className="max-w-sm mx-auto px-4 py-10 sm:py-16">
      <div className="bg-white rounded-3xl border border-slate-200/90 p-6 sm:p-8 shadow-sm space-y-6">
        {/* Top bar with Merchant Portal button at the top (hidden if shopper is logged in) */}
        <div className="flex items-center justify-between gap-2 pb-3 border-b border-slate-100">
          <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
            Shopper Log in
          </span>
          {!isAuthenticated && (
            <Link
              href="/auth"
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-teal-50 hover:bg-teal-100 text-teal-800 border border-teal-200/80 text-xs font-bold transition-colors"
            >
              <Store className="w-3.5 h-3.5" />
              Merchant Portal
            </Link>
          )}
        </div>

        <div className="space-y-1.5 text-center">
          <h1 className="font-display text-2xl font-black tracking-tight text-slate-900">
            Log in to Shop
          </h1>
          <p className="text-xs sm:text-sm text-slate-500">
            Enter your mobile number and password to access your shopper account.
          </p>
        </div>

        {error && (
          <div
            className="p-3 bg-rose-50 border border-rose-200 rounded-xl text-xs text-rose-700 flex items-center gap-2"
            role="alert"
          >
            <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          <label className="block space-y-1.5">
            <span className="text-xs font-bold text-slate-700">Mobile Number (Login ID)</span>
            <div className="relative">
              <Phone className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="tel"
                inputMode="tel"
                autoComplete="tel"
                autoFocus
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="98765 43210"
                className="w-full h-11 pl-9 pr-3 rounded-xl border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-teal-600"
                required
              />
            </div>
          </label>

          <label className="block space-y-1.5">
            <span className="text-xs font-bold text-slate-700">Password</span>
            <div className="relative">
              <Lock className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Enter password"
                className="w-full h-11 pl-9 pr-3 rounded-xl border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-teal-600"
                required
              />
            </div>
          </label>

          <button
            type="submit"
            disabled={busy || !phone.trim() || !password.trim()}
            className="w-full h-11 rounded-xl bg-teal-700 hover:bg-teal-800 disabled:opacity-50 text-white font-bold text-sm inline-flex items-center justify-center gap-2 transition-colors shadow-sm"
          >
            {busy && <Loader2 className="w-4 h-4 animate-spin" />}
            Log in
          </button>
        </form>

        <div className="pt-4 border-t border-slate-100 text-center">
          <p className="text-xs text-slate-500">
            New to CartPilot?{" "}
            <Link href={signupHref} className="font-bold text-teal-700 hover:text-teal-900 hover:underline">
              Create a shopper account
            </Link>
          </p>
        </div>
      </div>
    </div>
  );
}
