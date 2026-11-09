import React, { useState } from "react";
import { Sparkles, ShieldCheck, CheckCircle2, AlertCircle, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { platformApi } from "@/lib/api/platform";
import { toast } from "sonner";

interface ConsentCardProps {
  storeId: string;
  isOwner: boolean;
  onConsentChange: (enabled: boolean) => void;
}

export function ConsentCard({ storeId, isOwner, onConsentChange }: ConsentCardProps) {
  const [loading, setLoading] = useState(false);

  const handleEnable = async () => {
    if (!isOwner) return;
    setLoading(true);
    try {
      await platformApi.setCopilotConsent(storeId, true);
      toast.success("AI answers enabled for your shop!");
      onConsentChange(true);
    } catch (err: any) {
      toast.error(err.message || "Failed to enable AI answers.");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="rounded-2xl border border-teal-200 bg-gradient-to-br from-teal-50/70 via-white to-emerald-50/40 p-5 shadow-xs">
      <div className="flex items-start gap-3.5">
        <div className="w-9 h-9 rounded-xl bg-teal-700 text-white grid place-items-center shrink-0 shadow-xs">
          <Sparkles className="w-5 h-5 text-teal-200" />
        </div>
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2">
            <h2 className="font-display text-base font-bold text-slate-900">
              Enable "Ask CartPilot" AI Answers
            </h2>
            <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-700 bg-emerald-100/70 px-2 py-0.5 rounded-full">
              <ShieldCheck className="w-3 h-3" /> Store Scoped
            </span>
          </div>

          <p className="mt-1.5 text-xs text-slate-600 leading-relaxed">
            AI answers convert your questions in plain English or Hinglish into direct, read-only database lookups over your shop's sales, stock, staff, and suppliers.
          </p>

          <div className="mt-3 bg-white/80 rounded-xl p-3 border border-teal-100 text-[11px] text-slate-600 space-y-1">
            <p className="font-semibold text-slate-800 flex items-center gap-1.5">
              <CheckCircle2 className="w-3.5 h-3.5 text-teal-600" />
              Privacy & Data Boundaries
            </p>
            <ul className="list-disc pl-4 space-y-0.5 text-slate-500">
              <li>Customer phones, full names, addresses, and payment IDs are strictly excluded from AI views.</li>
              <li>Queries run inside isolated, read-only transactions scoped strictly to your store.</li>
              <li>Only summary aggregated rows (max 30 items) are processed to build your short answer.</li>
            </ul>
          </div>

          <div className="mt-4 flex items-center gap-3">
            {isOwner ? (
              <Button
                type="button"
                onClick={handleEnable}
                disabled={loading}
                className="h-9 px-4 rounded-xl bg-teal-700 hover:bg-teal-800 text-white text-xs font-bold shadow-xs"
              >
                {loading ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" /> Enabling...
                  </>
                ) : (
                  <>
                    <Sparkles className="w-3.5 h-3.5 mr-1.5" /> Enable AI Answers
                  </>
                )}
              </Button>
            ) : (
              <div className="flex items-center gap-1.5 text-xs text-amber-700 bg-amber-50 px-3 py-1.5 rounded-lg border border-amber-200">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>Ask your store owner to enable AI answers for this shop. Quick rule answers are active.</span>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
