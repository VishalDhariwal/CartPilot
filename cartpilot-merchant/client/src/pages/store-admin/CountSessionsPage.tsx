import React, { useState, useEffect } from "react";
import {
  ClipboardList,
  Plus,
  CheckCircle,
  AlertCircle,
  Search,
  Layers,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { toast } from "sonner";
import StoreAdminLayout from "./StoreAdminLayout";
import { platformApi } from "@/lib/api/platform";

export default function CountSessionsPage() {
  const [storeId, setStoreId] = useState("");
  const [activeSession, setActiveSession] = useState<any>(null);
  const [products, setProducts] = useState<any[]>([]);
  const [countedQuantities, setCountedQuantities] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(false);
  const [variances, setVariances] = useState<any[]>([]);

  useEffect(() => {
    const sId = localStorage.getItem("cartpilot_active_store") || "sto_indiranagar";
    setStoreId(sId);
  }, []);

  const handleStartSession = async () => {
    if (!storeId) return;
    setLoading(true);
    try {
      const res = await platformApi.startCount(storeId, {});
      setActiveSession(res.session);

      // Load products for counting
      const prodRes = await platformApi.getStock(storeId, { limit: 100 });
      setProducts(prodRes.stock || []);

      // Pre-fill current on_hand as initial count
      const initialCounts: Record<string, string> = {};
      (prodRes.stock || []).forEach((p: any) => {
        initialCounts[p.product_id] = String(p.on_hand);
      });
      setCountedQuantities(initialCounts);
      setVariances([]);
      toast.success("Count session opened!");
    } catch (err: any) {
      toast.error(err.message || "Failed to start count session");
    } finally {
      setLoading(false);
    }
  };

  const handleSaveLines = async () => {
    if (!activeSession) return;
    try {
      const lines = Object.entries(countedQuantities).map(([productId, countStr]) => ({
        product_id: productId,
        counted_qty: parseInt(countStr || "0"),
      }));
      await platformApi.saveCountLines(storeId, activeSession.id, lines);
      toast.success("Counted quantities saved!");
    } catch (err: any) {
      toast.error(err.message || "Failed to save lines");
    }
  };

  const handleApplySession = async () => {
    if (!activeSession) return;
    setLoading(true);
    try {
      // First save lines
      const lines = Object.entries(countedQuantities).map(([productId, countStr]) => ({
        product_id: productId,
        counted_qty: parseInt(countStr || "0"),
      }));
      await platformApi.saveCountLines(storeId, activeSession.id, lines);

      // Apply
      const res = await platformApi.applyCount(storeId, activeSession.id);
      setVariances(res.variances || []);
      toast.success("Count session adjustments applied to inventory!");
      setActiveSession(null);
    } catch (err: any) {
      toast.error(err.message || "Failed to apply count session");
    } finally {
      setLoading(false);
    }
  };

  return (
    <StoreAdminLayout>
      <div className="space-y-6">
        {/* Header */}
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white flex items-center gap-2">
              <ClipboardList className="h-6 w-6 text-emerald-600" /> Physical Stock Counts
            </h1>
            <p className="text-sm text-slate-500">
              Conduct physical shelf audits and record authoritative count variance adjustments.
            </p>
          </div>

          {!activeSession && (
            <Button onClick={handleStartSession} disabled={loading} className="bg-emerald-600 hover:bg-emerald-700 gap-1.5">
              <Plus className="h-4 w-4" /> Start New Count Session
            </Button>
          )}
        </div>

        {/* Note from Spec §7.3 */}
        <div className="p-3.5 bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 rounded-lg text-xs text-amber-800 dark:text-amber-200 flex items-start gap-2">
          <AlertCircle className="h-4 w-4 mt-0.5 flex-shrink-0" />
          <div>
            <span className="font-bold">Staff Shelf Count Rule:</span> Counted quantity means physical units on the shelf, which includes units reserved but not yet picked for online orders.
          </div>
        </div>

        {/* Active Session Card */}
        {activeSession ? (
          <Card className="border-emerald-200 dark:border-emerald-800">
            <CardHeader className="py-3 px-4 border-b flex flex-row items-center justify-between">
              <div>
                <CardTitle className="text-base font-bold flex items-center gap-2">
                  <span>Session: {activeSession.id}</span>
                  <Badge variant="outline" className="text-emerald-600 border-emerald-300">Open</Badge>
                </CardTitle>
                <CardDescription>Enter actual physical count for each shelf item.</CardDescription>
              </div>

              <div className="flex items-center gap-2">
                <Button variant="outline" size="sm" onClick={handleSaveLines}>
                  Save Progress
                </Button>
                <Button size="sm" onClick={handleApplySession} disabled={loading} className="bg-emerald-600 hover:bg-emerald-700">
                  {loading ? "Applying..." : "Apply Count Variances"}
                </Button>
              </div>
            </CardHeader>

            <CardContent className="p-0">
              <div className="max-h-[500px] overflow-y-auto">
                <table className="w-full text-sm text-left">
                  <thead className="bg-slate-50 dark:bg-slate-900/50 text-slate-500 text-xs font-semibold uppercase tracking-wider border-b">
                    <tr>
                      <th className="py-2.5 px-4">Product</th>
                      <th className="py-2.5 px-3">System On-Hand</th>
                      <th className="py-2.5 px-3 text-right">Physical Counted Qty</th>
                      <th className="py-2.5 px-4 text-center">Variance Delta</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {products.map((p) => {
                      const counted = parseInt(countedQuantities[p.product_id] || "0");
                      const delta = counted - p.on_hand;
                      return (
                        <tr key={p.product_id} className="hover:bg-slate-50/50">
                          <td className="py-2.5 px-4 font-medium text-slate-900 dark:text-slate-100">{p.name}</td>
                          <td className="py-2.5 px-3 font-bold">{p.on_hand}</td>
                          <td className="py-2.5 px-3 text-right">
                            <Input
                              type="number"
                              min="0"
                              value={countedQuantities[p.product_id] || ""}
                              onChange={(e) =>
                                setCountedQuantities({
                                  ...countedQuantities,
                                  [p.product_id]: e.target.value,
                                })
                              }
                              className="w-24 ml-auto text-right font-mono"
                            />
                          </td>
                          <td className="py-2.5 px-4 text-center font-mono font-bold">
                            {delta === 0 ? (
                              <span className="text-slate-400">0</span>
                            ) : delta > 0 ? (
                              <span className="text-emerald-600">+{delta}</span>
                            ) : (
                              <span className="text-rose-600">{delta}</span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </CardContent>
          </Card>
        ) : (
          /* Applied Variances Summary (if any) */
          variances.length > 0 && (
            <Card className="border-slate-200 dark:border-slate-800">
              <CardHeader>
                <CardTitle className="text-base flex items-center gap-2">
                  <CheckCircle className="h-5 w-5 text-emerald-600" /> Count Session Applied Successfully
                </CardTitle>
                <CardDescription>The following adjustments were recorded to the movement ledger:</CardDescription>
              </CardHeader>
              <CardContent>
                <div className="max-h-60 overflow-y-auto space-y-2">
                  {variances.map((v, i) => (
                    <div key={i} className="p-2.5 rounded border bg-slate-50 dark:bg-slate-900/40 text-xs flex items-center justify-between">
                      <span className="font-mono">{v.product_id}</span>
                      <span className="text-slate-500">Expected: {v.expected_on_hand} • Counted: {v.counted_qty}</span>
                      <span className={`font-bold font-mono ${v.delta < 0 ? "text-rose-600" : v.delta > 0 ? "text-emerald-600" : "text-slate-400"}`}>
                        Delta: {v.delta > 0 ? `+${v.delta}` : v.delta}
                      </span>
                    </div>
                  ))}
                </div>
              </CardContent>
            </Card>
          )
        )}
      </div>
    </StoreAdminLayout>
  );
}
