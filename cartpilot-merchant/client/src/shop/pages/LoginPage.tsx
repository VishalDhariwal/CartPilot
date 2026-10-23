import React, { useState } from "react";
import { useLocation, Link } from "wouter";
import { Loader2, Phone } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { InputOTP, InputOTPGroup, InputOTPSlot } from "@/components/ui/input-otp";

// Only allow redirects back into the web store (never to another site or the store-admin app).
function safeRedirect(value: string | null): string {
  if (!value || !value.startsWith("/") || value.startsWith("//") || value.startsWith("/store-admin")) return "/";
  return value;
}

/** Shopper sign-in: phone number + one-time code. Separate from the store owners' login (/auth). */
export function LoginPage() {
  const [, setLocation] = useLocation();
  const { requestOtp, verifyOtp } = useAuth();
  const params = new URLSearchParams(window.location.search);
  const redirectTo = safeRedirect(params.get("redirect") || params.get("next"));

  const [step, setStep] = useState<"phone" | "code">("phone");
  const [phone, setPhone] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const normalizedPhone = () => {
    const digits = phone.replace(/[^\d+]/g, "");
    if (digits.startsWith("+")) return digits;
    return digits.length === 10 ? `+91${digits}` : digits;
  };

  const sendCode = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const p = normalizedPhone();
    if (!/^\+?\d{10,14}$/.test(p)) {
      setError("Enter a valid mobile number, for example 98765 43210.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await requestOtp(p);
      setStep("code");
      setCode("");
    } catch (err: any) {
      setError(err.message || "Couldn't send the code. Try again in a minute.");
    } finally {
      setBusy(false);
    }
  };

  const confirmCode = async (e?: React.FormEvent | string) => {
    const value = typeof e === "string" ? e : code;
    if (typeof e !== "string") e?.preventDefault();
    if (value.length < 6) return;
    setBusy(true);
    setError(null);
    try {
      await verifyOtp(normalizedPhone(), value);
      setLocation(redirectTo);
    } catch (err: any) {
      setError(err.message || "That code didn't work. Check it or request a new one.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="max-w-sm mx-auto px-4 py-12 sm:py-20">
      <div className="bg-white rounded-2xl border border-slate-200 p-6 sm:p-8 space-y-6">
        <div className="space-y-1.5">
          <h1 className="font-display text-2xl font-extrabold tracking-tight text-slate-900">
            {step === "phone" ? "Log in to shop" : "Enter the code"}
          </h1>
          <p className="text-sm text-slate-500">
            {step === "phone"
              ? "We'll text a 6-digit code to your mobile number. New here? The same step creates your account."
              : `We sent a code to ${normalizedPhone()}.`}
          </p>
        </div>

        {step === "phone" ? (
          <form onSubmit={sendCode} className="space-y-4">
            <label className="block space-y-1.5">
              <span className="text-sm font-medium text-slate-700">Mobile number</span>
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
                  className="w-full h-11 pl-9 pr-3 rounded-lg border border-slate-300 text-[15px] focus:outline-none focus:ring-2 focus:ring-teal-600"
                />
              </div>
            </label>
            <button
              type="submit"
              disabled={busy || !phone.trim()}
              className="w-full h-11 rounded-lg bg-teal-700 hover:bg-teal-800 disabled:opacity-50 text-white font-semibold inline-flex items-center justify-center gap-2"
            >
              {busy && <Loader2 className="w-4 h-4 animate-spin" />}
              Send code
            </button>
          </form>
        ) : (
          <form onSubmit={confirmCode} className="space-y-4">
            <InputOTP maxLength={6} value={code} onChange={setCode} onComplete={(v: string) => confirmCode(v)} autoFocus>
              <InputOTPGroup>
                {Array.from({ length: 6 }).map((_, i) => (
                  <InputOTPSlot key={i} index={i} />
                ))}
              </InputOTPGroup>
            </InputOTP>
            {import.meta.env.DEV && (
              <p className="text-xs text-slate-500">Development mode: the code is printed in the API log (123456 also works).</p>
            )}
            <button
              type="submit"
              disabled={busy || code.length < 6}
              className="w-full h-11 rounded-lg bg-teal-700 hover:bg-teal-800 disabled:opacity-50 text-white font-semibold inline-flex items-center justify-center gap-2"
            >
              {busy && <Loader2 className="w-4 h-4 animate-spin" />}
              Log in
            </button>
            <div className="flex justify-between text-sm">
              <button type="button" onClick={() => setStep("phone")} className="text-slate-600 hover:text-slate-900">
                Change number
              </button>
              <button type="button" onClick={() => sendCode()} disabled={busy} className="text-teal-700 font-semibold hover:text-teal-900">
                Send a new code
              </button>
            </div>
          </form>
        )}

        {error && <p className="text-sm text-rose-700" role="alert">{error}</p>}
      </div>

      <p className="mt-6 text-center text-sm text-slate-500">
        Own a store?{" "}
        <Link href="/auth" className="font-semibold text-teal-700 hover:text-teal-900">
          Log in to manage it
        </Link>
      </p>
    </div>
  );
}
