import React, { useState } from "react";
import { useLocation, Link } from "wouter";
import { User, Phone, Mail, ArrowRight, ShieldCheck, Sparkles } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";

export function LoginPage() {
  const [, setLocation] = useLocation();
  const { login } = useAuth();
  const searchParams = new URLSearchParams(window.location.search);
  const redirectUrl = searchParams.get("redirect") || "/";

  const [phone, setPhone] = useState("+91 98765 43210");
  const [name, setName] = useState("Alex Rivera");
  const [email, setEmail] = useState("alex@example.com");

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    login("buyer", {
      name,
      email,
      phone,
      kind: "customer",
    });
    setLocation(redirectUrl);
  };

  const handleQuickLogin = (demoName: string, demoEmail: string, demoPhone: string) => {
    login("buyer", {
      name: demoName,
      email: demoEmail,
      phone: demoPhone,
      kind: "customer",
    });
    setLocation(redirectUrl);
  };

  return (
    <div className="max-w-md mx-auto px-4 py-12 sm:py-20 space-y-6">
      <div className="bg-white rounded-3xl border border-slate-200/90 p-6 sm:p-8 shadow-sm space-y-6">
        <div className="text-center space-y-2">
          <div className="w-12 h-12 rounded-2xl bg-teal-50 border border-teal-100 flex items-center justify-center text-teal-800 mx-auto font-bold text-lg">
            CP
          </div>
          <h1 className="text-xl font-black text-slate-900 tracking-tight">
            Customer Sign In
          </h1>
          <p className="text-xs text-slate-500">
            Sign in to track orders, save delivery addresses, and sync your cart.
          </p>
        </div>

        {/* Quick Demo One-Click Sign In */}
        <div className="p-3.5 bg-teal-50/60 border border-teal-200/80 rounded-2xl space-y-2">
          <span className="text-[11px] font-bold uppercase tracking-wider text-teal-900 block">
            Instant Demo Logins
          </span>
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => handleQuickLogin("Alex Rivera", "alex@example.com", "+91 98765 43210")}
              className="p-2 rounded-xl bg-white border border-teal-200 text-teal-950 font-bold text-xs hover:bg-teal-50 transition-colors shadow-2xs text-left"
            >
              <div>Alex Rivera</div>
              <div className="text-[10px] text-slate-400 font-normal">Shopper 1</div>
            </button>

            <button
              type="button"
              onClick={() => handleQuickLogin("Priya Sharma", "priya@example.com", "+91 98123 45678")}
              className="p-2 rounded-xl bg-white border border-teal-200 text-teal-950 font-bold text-xs hover:bg-teal-50 transition-colors shadow-2xs text-left"
            >
              <div>Priya Sharma</div>
              <div className="text-[10px] text-slate-400 font-normal">Shopper 2</div>
            </button>
          </div>
        </div>

        {/* Standard Form */}
        <form onSubmit={handleSubmit} className="space-y-4 text-xs">
          <div className="space-y-1">
            <label className="font-semibold text-slate-700">Full Name</label>
            <input
              type="text"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Your name"
              className="w-full px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-slate-900 focus:outline-none focus:ring-1 focus:ring-teal-600 focus:bg-white"
            />
          </div>

          <div className="space-y-1">
            <label className="font-semibold text-slate-700">Mobile Phone</label>
            <input
              type="tel"
              required
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              placeholder="+91 98765 43210"
              className="w-full px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-slate-900 focus:outline-none focus:ring-1 focus:ring-teal-600 focus:bg-white"
            />
          </div>

          <div className="space-y-1">
            <label className="font-semibold text-slate-700">Email Address (Optional)</label>
            <input
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@example.com"
              className="w-full px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-slate-900 focus:outline-none focus:ring-1 focus:ring-teal-600 focus:bg-white"
            />
          </div>

          <button
            type="submit"
            className="w-full py-3.5 rounded-xl bg-teal-700 hover:bg-teal-800 text-white font-bold text-xs transition-colors shadow-sm flex items-center justify-center gap-1.5"
          >
            <span>Continue to Store</span>
            <ArrowRight className="w-4 h-4" />
          </button>
        </form>

        <div className="pt-2 border-t border-slate-100 text-center">
          <Link
            href="/auth"
            className="text-xs text-slate-500 hover:text-teal-700 font-semibold"
          >
            Store Owner? Access Merchant Portal &rarr;
          </Link>
        </div>
      </div>
    </div>
  );
}
