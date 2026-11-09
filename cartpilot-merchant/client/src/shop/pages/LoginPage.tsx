import React, { useState } from "react";
import { useLocation } from "wouter";
import { Loader2, Phone, Lock, User, AlertCircle, Store } from "lucide-react";
import { Link } from "wouter";
import { useAuth } from "@/contexts/AuthContext";

// Only allow redirects back into the web store (never to another site or the store-admin app).
function safeRedirect(value: string | null): string {
  if (!value || !value.startsWith("/") || value.startsWith("//") || value.startsWith("/store-admin")) return "/";
  return value;
}

/**
 * Buyer sign-in: Phone number (Login ID) + Password.
 * Direct, instant authentication without OTP prompts.
 */
export function LoginPage() {
  const [, setLocation] = useLocation();
  const { loginCustomer } = useAuth();
  const params = new URLSearchParams(window.location.search);
  const redirectTo = safeRedirect(params.get("redirect") || params.get("next"));

  const [phone, setPhone] = useState("");
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const [showNameField, setShowNameField] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const normalizedPhone = () => {
    const digits = phone.replace(/[^\d+]/g, "");
    if (digits.startsWith("+")) return digits;
    return digits.length === 10 ? `+91${digits}` : digits;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const p = normalizedPhone();
    if (!/^\+?\d{10,14}$/.test(p)) {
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
      await loginCustomer(p, password.trim(), name.trim() || undefined);
      setLocation(redirectTo);
    } catch (err: any) {
      setError(err.message || "Invalid mobile number or password.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="max-w-sm mx-auto px-4 py-12 sm:py-20">
      <div className="bg-white rounded-3xl border border-slate-200/90 p-6 sm:p-8 shadow-sm space-y-6">
        <div className="space-y-1.5 text-center">
          <h1 className="font-display text-2xl font-black tracking-tight text-slate-900">
            Log in to Shop
          </h1>
          <p className="text-xs sm:text-sm text-slate-500">
            Enter your mobile number and password to access your account.
          </p>
        </div>

        {error && (
          <div className="p-3 bg-rose-50 border border-rose-200 rounded-xl text-xs text-rose-700 flex items-center gap-2" role="alert">
            <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          {/* Phone Number (Login ID) */}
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

          {/* Password */}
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

          {/* Optional Name field toggle for personalization */}
          {showNameField ? (
            <label className="block space-y-1.5 animate-in fade-in duration-200">
              <span className="text-xs font-bold text-slate-700">Your Name (Optional)</span>
              <div className="relative">
                <User className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  autoComplete="name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="e.g. Rajesh Kumar"
                  className="w-full h-11 pl-9 pr-3 rounded-xl border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-teal-600"
                />
              </div>
            </label>
          ) : (
            <button
              type="button"
              onClick={() => setShowNameField(true)}
              className="text-[11px] font-semibold text-teal-700 hover:text-teal-900 block"
            >
              + Add name for profile display
            </button>
          )}

          <button
            type="submit"
            disabled={busy || !phone.trim() || !password.trim()}
            className="w-full h-11 rounded-xl bg-teal-700 hover:bg-teal-800 disabled:opacity-50 text-white font-bold text-sm inline-flex items-center justify-center gap-2 transition-colors shadow-sm"
          >
            {busy && <Loader2 className="w-4 h-4 animate-spin" />}
            Log in
          </button>
        </form>

        <div className="pt-4 border-t border-slate-100 text-center space-y-1.5">
          <p className="text-xs text-slate-500">Store owner or merchant partner?</p>
          <Link
            href="/auth"
            className="text-xs font-bold text-teal-700 hover:text-teal-900 inline-flex items-center justify-center gap-1.5 hover:underline"
          >
            <Store className="w-3.5 h-3.5 text-teal-600" />
            Store Owner Login &amp; Store Registration &rarr;
          </Link>
        </div>
      </div>
    </div>
  );
}
