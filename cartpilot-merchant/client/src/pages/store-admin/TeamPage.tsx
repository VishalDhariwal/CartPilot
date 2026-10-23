import React, { useEffect, useState } from "react";
import { Loader2, Trash2, UserPlus, Copy } from "lucide-react";
import { toast } from "sonner";
import StoreAdminLayout from "./StoreAdminLayout";
import { platformApi } from "@/lib/api/platform";
import { useActiveStoreId } from "@/lib/activeStore";

type Member = {
  id: string;
  role: "owner" | "manager" | "staff";
  scope: "all_stores" | "this_store";
  user_id: string;
  name: string;
  email: string;
  phone?: string;
};

const ROLE_HELP: Record<string, string> = {
  staff: "Billing counter, online orders, stock counts, receiving deliveries",
  manager: "Everything staff can do, plus prices, listings, purchasing, ops approvals and settings",
  owner: "Everything, plus team, go-live and adding stores",
};

/** Owner-only: who can access this store, and with which role. */
export default function TeamPage() {
  const storeId = useActiveStoreId();
  const [members, setMembers] = useState<Member[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState({ name: "", email: "", phone: "", role: "staff" as "staff" | "manager" });
  const [newPassword, setNewPassword] = useState<{ email: string; password: string } | null>(null);

  const load = () => {
    if (!storeId) return;
    setLoading(true);
    platformApi
      .getStoreMembers(storeId)
      .then((res: any) => setMembers(res.members || []))
      .catch((e: any) => toast.error(e.message || "Couldn't load the team"))
      .finally(() => setLoading(false));
  };

  useEffect(load, [storeId]);

  const add = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const res: any = await platformApi.addStoreMember(storeId, {
        name: form.name.trim(),
        email: form.email.trim(),
        phone: form.phone.trim() || undefined,
        role: form.role,
      });
      if (res.temporary_password) setNewPassword({ email: form.email.trim(), password: res.temporary_password });
      toast.success(`${form.name.trim()} added as ${form.role}`);
      setForm({ name: "", email: "", phone: "", role: "staff" });
      load();
    } catch (err: any) {
      toast.error(err.message || "Couldn't add this person");
    } finally {
      setSaving(false);
    }
  };

  const remove = async (m: Member) => {
    if (!window.confirm(`Remove ${m.name} from this store? They'll lose access immediately.`)) return;
    try {
      await platformApi.removeStoreMember(storeId, m.id);
      toast.success(`${m.name} removed`);
      load();
    } catch (err: any) {
      toast.error(err.message || "Couldn't remove this person");
    }
  };

  const input = "h-10 px-3 rounded-lg border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-teal-600";

  return (
    <StoreAdminLayout>
      <div className="space-y-6 max-w-4xl">
        <header>
          <h1 className="font-display text-2xl sm:text-3xl font-extrabold tracking-tight text-slate-900">Team</h1>
          <p className="text-sm text-slate-500 mt-1">
            Each person gets their own login. Staff added here can only open this store.
          </p>
        </header>

        <section className="bg-white rounded-2xl border border-slate-200 p-5">
          <h2 className="font-display text-lg font-extrabold text-slate-900 mb-3">Add a person</h2>
          <form onSubmit={add} className="grid sm:grid-cols-2 gap-3">
            <input className={input} placeholder="Full name" required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
            <input className={input} type="email" placeholder="Email (used to log in)" required value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
            <input className={input} type="tel" placeholder="Mobile (optional)" value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} />
            <select className={input} value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value as "staff" | "manager" })}>
              <option value="staff">Staff</option>
              <option value="manager">Manager</option>
            </select>
            <p className="sm:col-span-2 text-xs text-slate-500">{ROLE_HELP[form.role]}</p>
            <div className="sm:col-span-2">
              <button
                type="submit"
                disabled={saving}
                className="h-10 px-4 rounded-lg bg-teal-700 hover:bg-teal-800 disabled:opacity-50 text-white text-sm font-semibold inline-flex items-center gap-2"
              >
                {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <UserPlus className="w-4 h-4" />}
                Add to team
              </button>
            </div>
          </form>

          {newPassword && (
            <div className="mt-4 rounded-xl bg-amber-50 border border-amber-200 p-4 text-sm text-amber-950 space-y-2">
              <p>
                Share this temporary password with <strong>{newPassword.email}</strong> privately. It won't be shown again.
              </p>
              <div className="flex items-center gap-2">
                <code className="px-2 py-1 rounded bg-white border border-amber-200 font-mono">{newPassword.password}</code>
                <button
                  type="button"
                  onClick={() => navigator.clipboard?.writeText(newPassword.password).then(() => toast.success("Copied"))}
                  className="inline-flex items-center gap-1 text-amber-900 font-semibold"
                >
                  <Copy className="w-4 h-4" /> Copy
                </button>
                <button type="button" onClick={() => setNewPassword(null)} className="ml-auto text-amber-900">
                  Done
                </button>
              </div>
            </div>
          )}
        </section>

        <section className="bg-white rounded-2xl border border-slate-200">
          <div className="px-5 py-4 border-b border-slate-100">
            <h2 className="font-display text-lg font-extrabold text-slate-900">People with access</h2>
          </div>
          {loading ? (
            <div className="p-5 space-y-2">
              {Array.from({ length: 3 }).map((_, i) => (
                <div key={i} className="h-12 rounded-lg bg-slate-100 animate-pulse" />
              ))}
            </div>
          ) : (
            <ul className="divide-y divide-slate-100">
              {members.map((m) => (
                <li key={m.id} className="px-5 py-3.5 flex items-center gap-3">
                  <span className="w-9 h-9 rounded-full bg-slate-100 text-slate-700 grid place-items-center text-sm font-semibold shrink-0">
                    {(m.name || m.email || "?").slice(0, 1).toUpperCase()}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-semibold text-slate-900 truncate">{m.name}</span>
                    <span className="block text-xs text-slate-500 truncate">{m.email}</span>
                  </span>
                  <span className="text-xs text-slate-600 text-right shrink-0">
                    <span className="block font-semibold capitalize text-slate-900">{m.role}</span>
                    {m.scope === "all_stores" ? "All stores" : "This store"}
                  </span>
                  {m.scope === "this_store" && m.role !== "owner" ? (
                    <button
                      type="button"
                      onClick={() => remove(m)}
                      className="p-2 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50"
                      aria-label={`Remove ${m.name}`}
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  ) : (
                    <span className="w-8" />
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </StoreAdminLayout>
  );
}
