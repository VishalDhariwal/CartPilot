import React, { useState, useEffect } from "react";
import {
  Sparkles,
  Bot,
  AlertTriangle,
  TrendingDown,
  Clock,
  CheckCircle2,
  XCircle,
  Settings2,
  RefreshCw,
  ArrowRight,
  ShieldAlert,
  Percent,
  Package,
  Layers,
  ChevronRight,
  Sliders,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { toast } from "sonner";
import StoreAdminLayout from "./StoreAdminLayout";
import { platformApi } from "@/lib/api/platform";

export default function OpsAgentInboxPage() {
  const [storeId, setStoreId] = useState("");
  const [health, setHealth] = useState<any>(null);
  const [actions, setActions] = useState<any[]>([]);
  const [policy, setPolicy] = useState<any>(null);
  const [activeTab, setActiveTab] = useState("pending");
  const [loading, setLoading] = useState(true);
  const [scanning, setScanning] = useState(false);
  const [policyModalOpen, setPolicyModalOpen] = useState(false);

  // Reject Modal State
  const [rejectModal, setRejectModal] = useState<{
    open: boolean;
    actionId: string;
    reason: string;
  }>({
    open: false,
    actionId: "",
    reason: "",
  });

  useEffect(() => {
    const saved = localStorage.getItem("cartpilot_active_store");
    if (saved) setStoreId(saved);
  }, []);

  const loadData = () => {
    if (!storeId) return;
    setLoading(true);

    Promise.all([
      platformApi.getOpsHealth(storeId),
      platformApi.getOpsActions(storeId),
      platformApi.getOpsPolicy(storeId),
    ])
      .then(([healthData, actionsData, policyData]) => {
        setHealth(healthData);
        setActions(actionsData.actions || []);
        setPolicy(policyData);
      })
      .catch((err) => {
        console.error("Failed to load ops agent data:", err);
      })
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    loadData();
  }, [storeId]);

  const handleRunScan = async () => {
    setScanning(true);
    try {
      const res = await platformApi.triggerOpsDetect(storeId, false);
      toast.success(
        `Diagnostic scan completed! ${res.total_detected} anomalies analyzed (${res.auto_executed} auto-executed, ${res.pending_approval} pending approval).`
      );
      loadData();
    } catch (err: any) {
      toast.error(err.message || "Failed to run scan");
    } finally {
      setScanning(false);
    }
  };

  const handleApprove = async (actionId: string) => {
    try {
      await platformApi.approveOpsAction(storeId, actionId);
      toast.success("Action approved and executed!");
      loadData();
    } catch (err: any) {
      toast.error(err.message || "Failed to approve action");
    }
  };

  const handleRejectConfirm = async () => {
    if (!rejectModal.reason.trim()) {
      toast.error("Please enter a feedback reason");
      return;
    }
    try {
      await platformApi.rejectOpsAction(storeId, rejectModal.actionId, rejectModal.reason.trim());
      toast.success("Action rejected");
      setRejectModal({ open: false, actionId: "", reason: "" });
      loadData();
    } catch (err: any) {
      toast.error(err.message || "Failed to reject action");
    }
  };

  const handleSavePolicy = async () => {
    try {
      await platformApi.updateOpsPolicy(storeId, policy);
      toast.success("Store autonomy policies updated");
      setPolicyModalOpen(false);
      loadData();
    } catch (err: any) {
      toast.error(err.message || "Failed to update policy");
    }
  };

  const filteredActions = actions.filter((a) => {
    if (activeTab === "pending") return a.status === "pending";
    if (activeTab === "executed") return a.status === "executed" || a.status === "approved";
    if (activeTab === "rejected") return a.status === "rejected";
    return true;
  });

  return (
    <StoreAdminLayout>
      <div className="space-y-6">
        {/* Header with Diagnostic Button */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h1 className="text-xl font-bold text-slate-900 dark:text-slate-100 flex items-center gap-2">
              <Bot className="h-5 w-5 text-indigo-600" />
              Autonomous Ops Agent
            </h1>
            <p className="text-xs text-slate-500">
              AI retail copilot monitoring stockout risks, near-expiry perishables, dead capital, and auto-drafting POs.
            </p>
          </div>

          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => setPolicyModalOpen(true)}
              className="gap-1.5 text-xs"
            >
              <Sliders className="h-3.5 w-3.5 text-slate-600" />
              Autonomy Policies
            </Button>
            <Button
              size="sm"
              disabled={scanning}
              onClick={handleRunScan}
              className="bg-indigo-600 hover:bg-indigo-700 text-white gap-1.5 text-xs shadow-sm"
            >
              <Sparkles className="h-3.5 w-3.5" />
              {scanning ? "Scanning Ledger..." : "Run AI Diagnostics"}
            </Button>
          </div>
        </div>

        {/* Operational Health Metrics Cards */}
        {health && (
          <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
            {/* Health Score */}
            <Card className="rounded-2xl border-slate-200 dark:border-slate-800 p-4 bg-gradient-to-tr from-indigo-50/50 to-white dark:from-slate-900 dark:to-slate-950 flex flex-col justify-between">
              <div className="text-xs text-slate-500 font-semibold uppercase tracking-wider">In-Stock Rate</div>
              <div className="flex items-baseline gap-2 my-2">
                <span className="text-3xl font-black text-indigo-600">
                  {health.in_stock_rate == null ? "—" : `${health.in_stock_rate}%`}
                </span>
              </div>
              <span className="text-[11px] text-slate-400">
                {health.in_stock_rate == null
                  ? "No listed products yet"
                  : `${health.in_stock_skus} of ${health.total_listed_skus} listed items available online`}
              </span>
            </Card>

            {/* Stockout Risks */}
            <Card className="rounded-2xl border-slate-200 dark:border-slate-800 p-4 flex flex-col justify-between">
              <div className="text-xs text-slate-500 font-semibold flex items-center justify-between">
                <span>Stockout Risks</span>
                <TrendingDown className="h-3.5 w-3.5 text-red-500" />
              </div>
              <div className="text-2xl font-black text-slate-900 dark:text-white my-1">
                {health.stockout_risks_count}
              </div>
              <span className="text-[11px] text-slate-400">Pending reorder proposals</span>
            </Card>

            {/* Dead Stock */}
            <Card className="rounded-2xl border-slate-200 dark:border-slate-800 p-4 flex flex-col justify-between">
              <div className="text-xs text-slate-500 font-semibold flex items-center justify-between">
                <span>Slow / Dead Stock</span>
                <Clock className="h-3.5 w-3.5 text-amber-500" />
              </div>
              <div className="text-2xl font-black text-slate-900 dark:text-white my-1">
                {health.dead_stock_count}
              </div>
              <span className="text-[11px] text-slate-400">
                Pending clearance proposals
                {health.dead_stock_value_paise > 0 &&
                  ` · ₹${(health.dead_stock_value_paise / 100).toLocaleString("en-IN", { maximumFractionDigits: 0 })} at cost`}
              </span>
            </Card>

            {/* Near Expiry */}
            <Card className="rounded-2xl border-slate-200 dark:border-slate-800 p-4 flex flex-col justify-between">
              <div className="text-xs text-slate-500 font-semibold flex items-center justify-between">
                <span>Near Expiry</span>
                <AlertTriangle className="h-3.5 w-3.5 text-amber-600" />
              </div>
              <div className="text-2xl font-black text-slate-900 dark:text-white my-1">
                {health.near_expiry_count}
              </div>
              <span className="text-[11px] text-slate-400">
                Pending expiry proposals
                {health.expiring_value_paise > 0 &&
                  ` · ₹${(health.expiring_value_paise / 100).toLocaleString("en-IN", { maximumFractionDigits: 0 })} expiring at cost`}
              </span>
            </Card>

            {/* Active Inventory Value */}
            <Card className="rounded-2xl border-slate-200 dark:border-slate-800 p-4 flex flex-col justify-between">
              <div className="text-xs text-slate-500 font-semibold flex items-center justify-between">
                <span>Stock Value (at cost)</span>
                <Layers className="h-3.5 w-3.5 text-emerald-500" />
              </div>
              <div className="text-xl font-black text-slate-900 dark:text-white my-1">
                ₹{(health.inventory_value_paise / 100).toLocaleString("en-IN", { maximumFractionDigits: 0 })}
              </div>
              <span className="text-[11px] text-slate-400">
                {health.total_active_skus} active SKUs
                {health.skus_missing_cost > 0 && ` · ${health.skus_missing_cost} without cost price (not counted)`}
              </span>
            </Card>
          </div>
        )}

        {/* Approval Inbox Tabs */}
        <Tabs value={activeTab} onValueChange={setActiveTab} className="space-y-4">
          <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-2">
            <TabsList className="bg-slate-100 dark:bg-slate-800">
              <TabsTrigger value="pending" className="text-xs gap-1.5">
                Pending Approval
                {health?.pending_actions_count > 0 && (
                  <Badge className="bg-indigo-600 text-white text-[10px] h-4 w-4 rounded-full p-0 flex items-center justify-center">
                    {health.pending_actions_count}
                  </Badge>
                )}
              </TabsTrigger>
              <TabsTrigger value="executed" className="text-xs">
                Auto-Executed / Approved
              </TabsTrigger>
              <TabsTrigger value="rejected" className="text-xs">
                Rejected History
              </TabsTrigger>
            </TabsList>

            <span className="text-xs text-slate-400">
              Showing {filteredActions.length} proposal{filteredActions.length !== 1 ? "s" : ""}
            </span>
          </div>

          <TabsContent value={activeTab} className="space-y-3 mt-0">
            {filteredActions.length === 0 ? (
              <div className="text-center py-16 text-slate-400 space-y-2">
                <CheckCircle2 className="h-10 w-10 mx-auto text-emerald-500" />
                <h3 className="font-semibold text-sm text-slate-700 dark:text-slate-300">
                  {activeTab === "pending"
                    ? "Inbox zero! No actions requiring approval."
                    : "No action records in this view."}
                </h3>
                <p className="text-xs text-slate-400">
                  {activeTab === "pending" && "Run an AI diagnostic scan above to evaluate live inventory."}
                </p>
              </div>
            ) : (
              filteredActions.map((act) => {
                const isPending = act.status === "pending";
                const isExecuted = act.status === "executed" || act.status === "approved";

                return (
                  <Card
                    key={act.id}
                    className="rounded-2xl border-slate-200 dark:border-slate-800 p-4 shadow-sm flex flex-col sm:flex-row sm:items-center justify-between gap-4 bg-white dark:bg-slate-900"
                  >
                    <div className="space-y-2 flex-1">
                      <div className="flex items-center gap-2">
                        <Badge
                          variant="secondary"
                          className={
                            act.detector_type === "stockout_risk"
                              ? "bg-red-50 text-red-700 border-red-200 text-[10px]"
                              : act.detector_type === "near_expiry"
                              ? "bg-amber-50 text-amber-700 border-amber-200 text-[10px]"
                              : "bg-indigo-50 text-indigo-700 border-indigo-200 text-[10px]"
                          }
                        >
                          {act.detector_type.replace(/_/g, " ").toUpperCase()}
                        </Badge>

                        <Badge variant="outline" className="text-[10px] font-mono">
                          Action: {act.action_type.replace(/_/g, " ")}
                        </Badge>

                        {act.payload?.evidence && (
                          <span className="text-[11px] text-slate-400">
                            Based on {act.payload.evidence.sales_events_count} sale
                            {act.payload.evidence.sales_events_count === 1 ? "" : "s"} over{" "}
                            {act.payload.evidence.days_observed} in-stock day
                            {act.payload.evidence.days_observed === 1 ? "" : "s"}
                          </span>
                        )}
                        {act.payload?.low_data && (
                          <Badge variant="outline" className="text-[10px] border-amber-300 text-amber-700">
                            Low data
                          </Badge>
                        )}
                      </div>

                      <p className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                        {act.explanation}
                      </p>

                      {/* Impact / Action details */}
                      <div className="flex flex-wrap gap-3 text-[11px] text-slate-500 pt-1">
                        {act.payload.supplier_name && (
                          <span>Vendor: <strong>{act.payload.supplier_name}</strong></span>
                        )}
                        {act.payload.discount_pct && (
                          <span className="text-emerald-600 font-semibold">
                            Markdown: -{act.payload.discount_pct}% (New: ₹{(act.payload.new_price_paise / 100).toFixed(2)})
                          </span>
                        )}
                        {act.impact_estimate?.order_cost_paise != null && (
                          <span>Order cost: <strong>₹{(act.impact_estimate.order_cost_paise / 100).toFixed(2)}</strong></span>
                        )}
                        {act.impact_estimate?.revenue_at_risk_paise != null && act.impact_estimate.revenue_at_risk_paise > 0 && (
                          <span>Sales at risk before restock: <strong>₹{(act.impact_estimate.revenue_at_risk_paise / 100).toFixed(2)}</strong></span>
                        )}
                        {act.impact_estimate?.stock_value_at_cost_paise != null && (
                          <span>Stock value at cost: <strong>₹{(act.impact_estimate.stock_value_at_cost_paise / 100).toFixed(2)}</strong></span>
                        )}
                        {act.impact_estimate?.margin_per_unit_after_markdown_paise != null && (
                          <span>Margin per {act.payload?.unit === "g" ? "kg" : act.payload?.unit === "ml" ? "L" : "unit"} after markdown: <strong>₹{(act.impact_estimate.margin_per_unit_after_markdown_paise / 100).toFixed(2)}</strong></span>
                        )}
                        {act.impact_estimate?.value_at_risk_paise != null && (
                          <span>Value expiring (at cost): <strong>₹{(act.impact_estimate.value_at_risk_paise / 100).toFixed(2)}</strong></span>
                        )}
                        {Array.isArray(act.payload?.missing) && act.payload.missing.length > 0 && (
                          <span className="text-amber-700 font-semibold">
                            Missing: {act.payload.missing.map((m: string) => m.replace(/_paise|_days/g, "").replace(/_/g, " ")).join(", ")}
                          </span>
                        )}
                        {act.feedback_note && (
                          <span className="italic text-slate-400">Note: {act.feedback_note}</span>
                        )}
                      </div>
                    </div>

                    {/* Action Buttons */}
                    <div className="flex items-center gap-2 shrink-0">
                      {isPending ? (
                        <>
                          <Button
                            size="sm"
                            onClick={() => handleApprove(act.id)}
                            className="bg-emerald-600 hover:bg-emerald-700 text-white text-xs rounded-xl h-8 px-3 gap-1"
                          >
                            <CheckCircle2 className="h-3.5 w-3.5" />
                            Approve
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => setRejectModal({ open: true, actionId: act.id, reason: "" })}
                            className="text-red-500 hover:bg-red-50 text-xs rounded-xl h-8 px-3"
                          >
                            Reject
                          </Button>
                        </>
                      ) : (
                        <Badge
                          variant="secondary"
                          className={isExecuted ? "bg-emerald-100 text-emerald-800 text-xs" : "bg-slate-100 text-slate-600 text-xs"}
                        >
                          {act.status.toUpperCase()}
                        </Badge>
                      )}
                    </div>
                  </Card>
                );
              })
            )}
          </TabsContent>
        </Tabs>
      </div>

      {/* Autonomy Policies Dialog */}
      <Dialog open={policyModalOpen} onOpenChange={setPolicyModalOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-indigo-600">
              <Sliders className="h-5 w-5" />
              Store Autonomy Guardrails
            </DialogTitle>
            <DialogDescription>
              Configure what actions the Ops Agent can execute autonomously without human approval.
            </DialogDescription>
          </DialogHeader>

          {policy && (
            <div className="space-y-4 py-2 text-xs">
              <div className="flex items-center justify-between">
                <div>
                  <div className="font-semibold text-slate-900 dark:text-slate-100">Auto-Draft Purchase Orders</div>
                  <div className="text-slate-500 text-[11px]">Automatically create draft POs when DOC is low</div>
                </div>
                <Switch
                  checked={policy.auto_draft_po}
                  onCheckedChange={(checked) => setPolicy({ ...policy, auto_draft_po: checked })}
                />
              </div>

              <div className="flex items-center justify-between pt-2 border-t">
                <div>
                  <div className="font-semibold text-slate-900 dark:text-slate-100">Auto-Apply Markdowns</div>
                  <div className="text-slate-500 text-[11px]">Automatically discount dead or expiring stock</div>
                </div>
                <Switch
                  checked={policy.auto_markdown_enabled}
                  onCheckedChange={(checked) => setPolicy({ ...policy, auto_markdown_enabled: checked })}
                />
              </div>

              <div className="space-y-1.5 pt-2 border-t">
                <Label className="text-xs">Max Autonomous Markdown Percentage</Label>
                <Input
                  type="number"
                  min={5}
                  max={50}
                  value={policy.max_markdown_pct}
                  onChange={(e) => setPolicy({ ...policy, max_markdown_pct: Number(e.target.value) })}
                  className="text-xs rounded-xl"
                />
                <span className="text-[11px] text-slate-400">Discounts above this will route to Approval Inbox</span>
              </div>

              <div className="space-y-1.5">
                <Label className="text-xs">Dead Stock Threshold (Days with 0 Sales)</Label>
                <Input
                  type="number"
                  value={policy.dead_stock_days}
                  onChange={(e) => setPolicy({ ...policy, dead_stock_days: Number(e.target.value) })}
                  className="text-xs rounded-xl"
                />
              </div>
            </div>
          )}

          <DialogFooter className="gap-2 sm:gap-0">
            <Button variant="outline" onClick={() => setPolicyModalOpen(false)}>
              Cancel
            </Button>
            <Button onClick={handleSavePolicy} className="bg-indigo-600 text-white">
              Save Policy
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Reject Reason Modal */}
      <Dialog open={rejectModal.open} onOpenChange={(open) => !open && setRejectModal({ open: false, actionId: "", reason: "" })}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="text-red-600 text-sm font-bold">Reject Proposal</DialogTitle>
            <DialogDescription className="text-xs">
              Provide feedback for the Ops Agent to calibrate future suggestions for this SKU.
            </DialogDescription>
          </DialogHeader>

          <Input
            placeholder="e.g. Festival demand expected next week, supplier out of stock..."
            value={rejectModal.reason}
            onChange={(e) => setRejectModal({ ...rejectModal, reason: e.target.value })}
            className="text-xs"
          />

          <DialogFooter className="gap-2 sm:gap-0">
            <Button variant="outline" onClick={() => setRejectModal({ open: false, actionId: "", reason: "" })}>
              Back
            </Button>
            <Button variant="destructive" onClick={handleRejectConfirm}>
              Confirm Reject
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </StoreAdminLayout>
  );
}
