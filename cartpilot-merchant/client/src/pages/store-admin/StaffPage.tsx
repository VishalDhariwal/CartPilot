import React, { useState, useEffect, useCallback } from "react";
import {
  Users,
  Shield,
  Activity,
  UserCheck,
  AlertTriangle,
  Plus,
  Trash2,
  Lock,
  Save,
  CheckCircle2,
  Clock,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { platformApi } from "@/lib/api/platform";
import { useActiveStoreId } from "@/lib/activeStore";
import { useStaffAuth, hasRole } from "@/contexts/AuthContext";
import { rupees } from "@/lib/pricing";
import { toast } from "sonner";

export default function StaffPage() {
  const storeId = useActiveStoreId();
  const { staff, stores } = useStaffAuth();
  const activeStore = stores.find((s) => s.id === storeId);
  const role = activeStore?.role;
  const isOwner = hasRole(role, "owner");
  const isOwnerOrManager = hasRole(role, "manager");

  const [activeTab, setActiveTab] = useState("team");

  // Team State
  const [team, setTeam] = useState<any[]>([]);
  const [inviteOpen, setInviteOpen] = useState(false);
  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteName, setInviteName] = useState("");
  const [inviteRole, setInviteRole] = useState<"manager" | "staff">("staff");
  const [submittingInvite, setSubmittingInvite] = useState(false);

  // Activity State
  const [activities, setActivities] = useState<any[]>([]);
  const [loadingActivity, setLoadingActivity] = useState(false);

  // Today by person State
  const [todayPersonData, setTodayPersonData] = useState<any>(null);
  const [loadingTodayPerson, setLoadingTodayPerson] = useState(false);

  // Rules State
  const [maxStaffDiscountRupees, setMaxStaffDiscountRupees] = useState("50");
  const [staffCanReturn, setStaffCanReturn] = useState(false);
  const [staffCanSeeMoney, setStaffCanSeeMoney] = useState(false);
  const [voidAlertPerHour, setVoidAlertPerHour] = useState("3");
  const [savingRules, setSavingRules] = useState(false);

  const loadTeam = useCallback(async () => {
    if (!storeId) return;
    try {
      const res = await platformApi.getStoreMembers(storeId);
      setTeam(res.members || []);
    } catch {}
  }, [storeId]);

  const loadActivity = useCallback(async () => {
    if (!storeId) return;
    setLoadingActivity(true);
    try {
      const res = await platformApi.getActivity(storeId, { limit: 100 });
      setActivities(res.activity || []);
    } catch (err: any) {
      toast.error(err.message || "Failed to load activity audit trail");
    } finally {
      setLoadingActivity(false);
    }
  }, [storeId]);

  const loadTodayPerson = useCallback(async () => {
    if (!storeId) return;
    setLoadingTodayPerson(true);
    try {
      const res = await platformApi.getStaffToday(storeId);
      setTodayPersonData(res);
    } catch (err: any) {
      toast.error(err.message || "Failed to load today's staff breakdown");
    } finally {
      setLoadingTodayPerson(false);
    }
  }, [storeId]);

  const loadRules = useCallback(async () => {
    if (!storeId) return;
    try {
      const storeRes = await platformApi.getStore(storeId);
      const settings = storeRes.settings || {};
      setMaxStaffDiscountRupees(((settings.max_staff_discount_paise ?? 5000) / 100).toString());
      setStaffCanReturn(Boolean(settings.staff_can_return));
      setStaffCanSeeMoney(Boolean(settings.staff_can_see_money));
      setVoidAlertPerHour((settings.void_alert_per_hour ?? 3).toString());
    } catch {}
  }, [storeId]);

  useEffect(() => {
    loadTeam();
    loadActivity();
    loadTodayPerson();
    loadRules();
  }, [loadTeam, loadActivity, loadTodayPerson, loadRules]);

  const handleInvite = async () => {
    if (!storeId || !inviteEmail.trim() || submittingInvite) return;
    setSubmittingInvite(true);
    try {
      await platformApi.addStoreMember(storeId, {
        email: inviteEmail.trim(),
        name: inviteName.trim() || inviteEmail.trim().split("@")[0],
        role: inviteRole,
      });
      toast.success(`Invite sent to ${inviteEmail}`);
      setInviteOpen(false);
      setInviteEmail("");
      setInviteName("");
      await loadTeam();
    } catch (err: any) {
      toast.error(err.message || "Failed to invite member");
    } finally {
      setSubmittingInvite(false);
    }
  };

  const handleRemoveMember = async (userId: string, memberName: string) => {
    if (!storeId || !isOwner) return;
    if (!confirm(`Are you sure you want to remove ${memberName} from this store?`)) return;
    try {
      await platformApi.removeStoreMember(storeId, userId);
      toast.success("Team member removed");
      await loadTeam();
    } catch (err: any) {
      toast.error(err.message || "Failed to remove member");
    }
  };

  const handleSaveRules = async () => {
    if (!storeId || !isOwner) return;
    setSavingRules(true);
    try {
      const maxDiscountPaise = Math.round((parseFloat(maxStaffDiscountRupees) || 0) * 100);
      const voidLimit = parseInt(voidAlertPerHour, 10) || 3;

      await platformApi.updateStore(storeId, {
        settings: {
          max_staff_discount_paise: maxDiscountPaise,
          staff_can_return: staffCanReturn,
          staff_can_see_money: staffCanSeeMoney,
          void_alert_per_hour: voidLimit,
        },
      });
      toast.success("Staff permissions & rules saved");
      await loadRules();
    } catch (err: any) {
      toast.error(err.message || "Failed to save staff rules");
    } finally {
      setSavingRules(false);
    }
  };

  return (
    <div className="space-y-5 max-w-5xl mx-auto pb-8">
      {/* Page Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-display font-extrabold text-slate-900 tracking-tight">
            Staff & Team
          </h1>
          <p className="text-xs sm:text-sm text-slate-500">
            Manage members, review activity audit log, see cashier totals, and set permissions.
          </p>
        </div>
      </div>

      {/* Tabs */}
      <Tabs value={activeTab} onValueChange={setActiveTab} className="w-full">
        <TabsList className="grid grid-cols-4 max-w-md h-auto p-1 bg-slate-200/70 rounded-xl gap-1">
          <TabsTrigger value="team" className="h-9 text-xs sm:text-sm font-bold">
            Team
          </TabsTrigger>
          <TabsTrigger value="activity" className="h-9 text-xs sm:text-sm font-bold">
            Activity
          </TabsTrigger>
          <TabsTrigger value="today" className="h-9 text-xs sm:text-sm font-bold">
            Today
          </TabsTrigger>
          <TabsTrigger value="rules" className="h-9 text-xs sm:text-sm font-bold">
            Rules
          </TabsTrigger>
        </TabsList>

        {/* ============================================================== */}
        {/* TAB 12.2 (1): Team Members                                     */}
        {/* ============================================================== */}
        <TabsContent value="team" className="space-y-4 pt-3">
          <div className="flex justify-between items-center">
            <h3 className="font-bold text-sm text-slate-900">Store Members</h3>
            {isOwner && (
              <Button
                size="sm"
                onClick={() => setInviteOpen(true)}
                className="bg-teal-700 hover:bg-teal-800 text-white font-bold text-xs gap-1.5 shadow-sm"
              >
                <Plus className="w-3.5 h-3.5" />
                Invite Member
              </Button>
            )}
          </div>

          <div className="bg-white border border-slate-200 rounded-2xl shadow-sm divide-y divide-slate-100 overflow-hidden text-xs">
            {team.length === 0 ? (
              <p className="text-slate-400 py-8 text-center">Loading team members...</p>
            ) : (
              team.map((m: any) => (
                <div key={m.user_id} className="p-4 flex items-center justify-between">
                  <div className="flex items-center gap-3">
                    <span className="w-8 h-8 rounded-full bg-slate-200 text-slate-700 font-bold grid place-items-center text-xs">
                      {(m.name || m.email || "U").slice(0, 1).toUpperCase()}
                    </span>
                    <div>
                      <span className="font-bold text-slate-900 block text-sm">
                        {m.name || "Team Member"}
                      </span>
                      <span className="text-[11px] text-slate-500">{m.email}</span>
                    </div>
                  </div>

                  <div className="flex items-center gap-3">
                    <span
                      className={`text-xs font-bold px-2.5 py-0.5 rounded-full capitalize ${
                        m.role === "owner"
                          ? "bg-purple-100 text-purple-800"
                          : m.role === "manager"
                          ? "bg-blue-100 text-blue-800"
                          : "bg-slate-100 text-slate-800"
                      }`}
                    >
                      {m.role}
                    </span>

                    {isOwner && m.role !== "owner" && (
                      <button
                        type="button"
                        onClick={() => handleRemoveMember(m.user_id, m.name || m.email)}
                        className="text-slate-400 hover:text-rose-600 p-1"
                        title="Remove member"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    )}
                  </div>
                </div>
              ))
            )}
          </div>
        </TabsContent>

        {/* ============================================================== */}
        {/* TAB 12.2 (2): Activity Audit Trail                             */}
        {/* ============================================================== */}
        <TabsContent value="activity" className="space-y-4 pt-3">
          <div className="bg-white border border-slate-200 rounded-2xl shadow-sm divide-y divide-slate-100 overflow-hidden text-xs">
            {loadingActivity ? (
              <div className="p-8 space-y-2">
                {[1, 2, 3].map((n) => (
                  <div key={n} className="h-8 bg-slate-100 rounded-lg animate-pulse" />
                ))}
              </div>
            ) : activities.length === 0 ? (
              <p className="text-slate-400 py-8 text-center">No audit trail activity recorded yet.</p>
            ) : (
              activities.map((act: any) => (
                <div key={act.id} className="p-3.5 flex items-center justify-between">
                  <div className="flex items-center gap-3 min-w-0 mr-2">
                    <span className="w-7 h-7 rounded-full bg-slate-100 text-slate-700 font-bold text-xs grid place-items-center shrink-0">
                      {(act.actor_name || "S").slice(0, 1).toUpperCase()}
                    </span>
                    <div className="min-w-0">
                      <span className="font-semibold text-slate-900 block truncate">
                        {act.summary}
                      </span>
                      <span className="text-[11px] text-slate-400">
                        By {act.actor_name || "Staff"} ({act.actor_role}) ·{" "}
                        {new Date(act.created_at).toLocaleString([], {
                          month: "short",
                          day: "numeric",
                          hour: "2-digit",
                          minute: "2-digit",
                        })}
                      </span>
                    </div>
                  </div>

                  {act.amount_paise != null && (
                    <span className="font-mono font-bold text-slate-900 shrink-0">
                      {rupees(act.amount_paise)}
                    </span>
                  )}
                </div>
              ))
            )}
          </div>
        </TabsContent>

        {/* ============================================================== */}
        {/* TAB 12.2 (3): Today by Person & Unusual Activity               */}
        {/* ============================================================== */}
        <TabsContent value="today" className="space-y-5 pt-3">
          {/* Unusual activity banner if present */}
          {todayPersonData?.unusual_alerts && todayPersonData.unusual_alerts.length > 0 && (
            <div className="p-4 bg-rose-50 border border-rose-200 rounded-2xl space-y-2 text-xs">
              <h4 className="font-bold text-rose-900 flex items-center gap-1.5">
                <AlertTriangle className="w-4 h-4 text-rose-600" />
                Unusual Staff Activity Flagged
              </h4>
              <div className="space-y-1 text-rose-800">
                {todayPersonData.unusual_alerts.map((al: string, idx: number) => (
                  <p key={idx}>• {al}</p>
                ))}
              </div>
            </div>
          )}

          {/* Breakdown cards per person */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {(todayPersonData?.persons || []).map((p: any) => (
              <Card key={p.user_id} className="border-slate-200 rounded-2xl shadow-sm">
                <CardHeader className="pb-3 border-b border-slate-100 flex flex-row items-center justify-between">
                  <div>
                    <CardTitle className="text-sm font-bold text-slate-900">{p.name}</CardTitle>
                    <p className="text-[11px] text-slate-500 capitalize">{p.role}</p>
                  </div>
                  <span className="font-mono font-extrabold text-base text-slate-900">
                    {rupees(p.sales_paise || 0)}
                  </span>
                </CardHeader>
                <CardContent className="pt-4 grid grid-cols-2 gap-2 text-xs">
                  <div className="p-2.5 bg-slate-50 rounded-xl">
                    <span className="text-slate-400 block text-[10px]">Bills Issued</span>
                    <span className="font-bold text-slate-900 text-sm font-mono">{p.bills || 0}</span>
                  </div>
                  <div className="p-2.5 bg-slate-50 rounded-xl">
                    <span className="text-slate-400 block text-[10px]">Bills Cancelled</span>
                    <span className={`font-bold text-sm font-mono ${p.cancels > 0 ? "text-rose-700" : "text-slate-900"}`}>
                      {p.cancels || 0}
                    </span>
                  </div>
                  <div className="p-2.5 bg-slate-50 rounded-xl">
                    <span className="text-slate-400 block text-[10px]">Discounts Given</span>
                    <span className="font-bold text-slate-900 text-sm font-mono">
                      {rupees(p.discounts_paise || 0)}
                    </span>
                  </div>
                  <div className="p-2.5 bg-slate-50 rounded-xl">
                    <span className="text-slate-400 block text-[10px]">Price Overrides</span>
                    <span className="font-bold text-slate-900 text-sm font-mono">{p.overrides || 0}</span>
                  </div>
                </CardContent>
              </Card>
            ))}
          </div>
        </TabsContent>

        {/* ============================================================== */}
        {/* TAB 12.2 (4): Rules & Permissions                             */}
        {/* ============================================================== */}
        <TabsContent value="rules" className="space-y-4 pt-3">
          <Card className="border-slate-200 rounded-2xl shadow-sm">
            <CardHeader className="pb-3 border-b border-slate-100 flex flex-row items-center justify-between">
              <CardTitle className="text-base font-bold flex items-center gap-2">
                <Shield className="w-4 h-4 text-teal-700" />
                Staff Role Permissions & Limits
              </CardTitle>
              {isOwner && (
                <Button
                  onClick={handleSaveRules}
                  disabled={savingRules}
                  className="bg-teal-700 hover:bg-teal-800 text-white font-bold text-xs h-8"
                >
                  Save Rules
                </Button>
              )}
            </CardHeader>
            <CardContent className="pt-4 space-y-4 text-xs">
              <div className="space-y-3">
                <div className="flex items-center justify-between p-3 bg-slate-50 border border-slate-200 rounded-xl">
                  <div>
                    <span className="font-bold text-slate-900 block">Max staff discount per bill</span>
                    <span className="text-slate-500 text-[11px]">
                      Discounts exceeding this require owner or manager approval
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <span className="font-bold text-slate-600">₹</span>
                    <Input
                      type="number"
                      value={maxStaffDiscountRupees}
                      disabled={!isOwner}
                      onChange={(e) => setMaxStaffDiscountRupees(e.target.value)}
                      className="w-20 h-8 text-xs font-mono text-right bg-white"
                    />
                  </div>
                </div>

                <div className="flex items-center justify-between p-3 bg-slate-50 border border-slate-200 rounded-xl">
                  <div>
                    <span className="font-bold text-slate-900 block">Staff can process returns & cancels</span>
                    <span className="text-slate-500 text-[11px]">
                      If disabled, staff must request manager approval for returns
                    </span>
                  </div>
                  <Switch
                    checked={staffCanReturn}
                    disabled={!isOwner}
                    onCheckedChange={setStaffCanReturn}
                    className="data-[state=checked]:bg-teal-700"
                  />
                </div>

                <div className="flex items-center justify-between p-3 bg-slate-50 border border-slate-200 rounded-xl">
                  <div>
                    <span className="font-bold text-slate-900 block">Staff can see sales & profit figures</span>
                    <span className="text-slate-500 text-[11px]">
                      Show money tiles on Today and allow access to Money page
                    </span>
                  </div>
                  <Switch
                    checked={staffCanSeeMoney}
                    disabled={!isOwner}
                    onCheckedChange={setStaffCanSeeMoney}
                    className="data-[state=checked]:bg-teal-700"
                  />
                </div>

                <div className="flex items-center justify-between p-3 bg-slate-50 border border-slate-200 rounded-xl">
                  <div>
                    <span className="font-bold text-slate-900 block">Unusual void alert per hour</span>
                    <span className="text-slate-500 text-[11px]">
                      Trigger an unusual activity alert if cancels exceed this threshold
                    </span>
                  </div>
                  <Input
                    type="number"
                    value={voidAlertPerHour}
                    disabled={!isOwner}
                    onChange={(e) => setVoidAlertPerHour(e.target.value)}
                    className="w-20 h-8 text-xs font-mono text-center bg-white"
                  />
                </div>
              </div>
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>

      {/* Invite Member Dialog */}
      <Dialog open={inviteOpen} onOpenChange={setInviteOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Invite Team Member</DialogTitle>
            <DialogDescription>
              Add a cashier or manager to your store.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-3 py-2 text-xs">
            <div className="space-y-1">
              <Label className="font-bold text-slate-700">Email address</Label>
              <Input
                type="email"
                placeholder="staff@cartpilot.com"
                value={inviteEmail}
                onChange={(e) => setInviteEmail(e.target.value)}
                className="text-xs"
              />
            </div>

            <div className="space-y-1">
              <Label className="font-bold text-slate-700">Full Name (optional)</Label>
              <Input
                placeholder="e.g. Raju Kumar"
                value={inviteName}
                onChange={(e) => setInviteName(e.target.value)}
                className="text-xs"
              />
            </div>

            <div className="space-y-1">
              <Label className="font-bold text-slate-700">Store Role</Label>
              <select
                value={inviteRole}
                onChange={(e) => setInviteRole(e.target.value as any)}
                className="w-full h-9 rounded-md border border-slate-200 text-xs px-2.5 bg-white"
              >
                <option value="staff">Staff / Cashier (Counter billing, stock view)</option>
                <option value="manager">Manager (Stock prices, approvals, day close)</option>
              </select>
            </div>
          </div>

          <DialogFooter className="gap-2 sm:gap-0">
            <Button variant="outline" onClick={() => setInviteOpen(false)} disabled={submittingInvite}>
              Cancel
            </Button>
            <Button
              onClick={handleInvite}
              disabled={!inviteEmail.trim() || submittingInvite}
              className="bg-teal-700 hover:bg-teal-800 text-white font-bold"
            >
              Send Invite
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
