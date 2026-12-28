import React, { useState } from "react";
import { Link, useLocation } from "wouter";
import { ArrowLeft, Loader2, ShoppingBag } from "lucide-react";
import { useStaffAuth } from "../contexts/AuthContext";
import { setActiveStoreId } from "@/lib/activeStore";

/**
 * Store management authentication pages:
 *  - MerchantLogin (/auth, /merchant/login) for owners, managers, and staff
 *  - MerchantSignup (/auth/signup, /merchant/signup) for new business registration
 * Shoppers use /login and /signup on the web store instead; the two entities are strictly separate.
 */
function MerchantAuthView({ mode }: { mode: "login" | "signup" }) {
  const [, setLocation] = useLocation();
  const { login, signup } = useStaffAuth();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [business, setBusiness] = useState("");
  const [gstin, setGstin] = useState("");

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      if (mode === "login") {
        const session = await login(email.trim(), password);
        const hasLiveStore = session.stores.some((s) => s.status === "live");
        setLocation(hasLiveStore ? "/store-admin" : "/store-admin/onboarding");
      } else {
        await signup({
          name: name.trim(),
          email: email.trim(),
          password,
          phone: phone.trim() || undefined,
          business_name: business.trim(),
          gstin: gstin.trim() || undefined,
        });
        setActiveStoreId("");
        setLocation("/store-admin/onboarding");
      }
    } catch (err: any) {
      setError(
        err.status === 401
          ? "Email or password is incorrect."
          : err.message || (mode === "login" ? "Couldn't log in. Try again." : "Couldn't create the account. Try again.")
      );
    } finally {
      setBusy(false);
    }
  };

  const input =
    "w-full h-11 px-3 rounded-lg border border-slate-300 text-[15px] focus:outline-none focus:ring-2 focus:ring-teal-600";

  return (
    <div className="min-h-screen bg-slate-50 grid lg:grid-cols-2">
      <div className="hidden lg:flex flex-col justify-between bg-teal-800 text-white p-12">
        <div className="flex items-center gap-2">
          <span className="w-9 h-9 rounded-xl bg-white text-teal-800 grid place-items-center font-display font-extrabold">CP</span>
          <span className="font-display text-xl font-extrabold">CartPilot for stores</span>
        </div>
        <div className="space-y-4 max-w-md">
          <h1 className="font-display text-4xl font-extrabold leading-tight">
            Run your shop's billing, stock and online orders in one place.
          </h1>
          <ul className="space-y-2 text-teal-100 text-[15px]">
            <li>Every sale, delivery and count updates stock automatically.</li>
            <li>Choose which products appear on the CartPilot web store.</li>
            <li>Give staff their own logins with only the access they need.</li>
          </ul>
        </div>
        <Link href="/" className="text-sm text-teal-100 hover:text-white inline-flex items-center gap-1.5">
          <ArrowLeft className="w-4 h-4" />
          Back to Web Store
        </Link>
      </div>

      <div className="flex items-center justify-center px-4 py-12">
        <div className="w-full max-w-sm space-y-6">
          {/* Top navigation bar for Shopper / Merchant separation */}
          <div className="flex items-center justify-between gap-2 pb-3 border-b border-slate-200">
            <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
              {mode === "login" ? "Merchant Log in" : "Store Registration"}
            </span>
            <Link
              href="/login"
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-white hover:bg-slate-100 text-slate-700 border border-slate-200 text-xs font-semibold transition-colors"
            >
              <ShoppingBag className="w-3.5 h-3.5 text-teal-700" />
              Shopper Login
            </Link>
          </div>

          <div className="space-y-1.5">
            <h2 className="font-display text-2xl font-extrabold tracking-tight text-slate-900">
              {mode === "login" ? "Log in to your store" : "Create your business account"}
            </h2>
            <p className="text-sm text-slate-500">
              {mode === "login"
                ? "For store owners, managers and staff."
                : "You'll add your first store and products right after this."}
            </p>
          </div>

          <form onSubmit={submit} className="space-y-3.5">
            {mode === "signup" && (
              <>
                <Field label="Business name">
                  <input className={input} value={business} onChange={(e) => setBusiness(e.target.value)} required autoComplete="organization" />
                </Field>
                <Field label="Your name">
                  <input className={input} value={name} onChange={(e) => setName(e.target.value)} required autoComplete="name" />
                </Field>
                <Field label="Mobile number (optional)">
                  <input className={input} type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} autoComplete="tel" />
                </Field>
              </>
            )}
            <Field label="Work email">
              <input className={input} type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoComplete="email" />
            </Field>
            <Field label={mode === "signup" ? "Password (at least 8 characters)" : "Password"}>
              <input
                className={input}
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
                minLength={mode === "signup" ? 8 : undefined}
                autoComplete={mode === "signup" ? "new-password" : "current-password"}
              />
            </Field>
            {mode === "signup" && (
              <Field label="GSTIN (optional)">
                <input className={input} value={gstin} onChange={(e) => setGstin(e.target.value.toUpperCase())} />
              </Field>
            )}

            {error && <p className="text-sm text-rose-700" role="alert">{error}</p>}

            <button
              type="submit"
              disabled={busy}
              className="w-full h-11 rounded-lg bg-teal-700 hover:bg-teal-800 disabled:opacity-50 text-white font-semibold inline-flex items-center justify-center gap-2"
            >
              {busy && <Loader2 className="w-4 h-4 animate-spin" />}
              {mode === "login" ? "Log in" : "Create business account"}
            </button>
          </form>

          <p className="text-sm text-slate-600">
            {mode === "login" ? "New store owner? " : "Already have a business account? "}
            <Link
              href={mode === "login" ? "/auth/signup" : "/auth"}
              className="font-semibold text-teal-700 hover:text-teal-900 hover:underline"
            >
              {mode === "login" ? "Register your store" : "Log in"}
            </Link>
          </p>
          <p className="text-xs text-slate-500">
            Staff accounts are created by the store owner from Team in store management.
          </p>
        </div>
      </div>
    </div>
  );
}

export function MerchantSignup() {
  return <MerchantAuthView mode="signup" />;
}

export default function Auth() {
  return <MerchantAuthView mode="login" />;
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block space-y-1.5">
      <span className="text-sm font-medium text-slate-700">{label}</span>
      {children}
    </label>
  );
}
