import React, { useEffect, useRef, useState } from "react";
import {
  ArrowUp,
  Mic,
  Plus,
  Trash2,
  ThumbsUp,
  ThumbsDown,
  ChevronDown,
  Copy,
  X,
  Search,
  PanelLeftClose,
  Check,
  ShieldCheck,
  Lock,
  Tag,
  PackageSearch,
  ArrowRight,
} from "lucide-react";
import { toast } from "sonner";
import { platformApi } from "@/lib/api/platform";
import { useActiveStoreId } from "@/lib/activeStore";
import { useActiveStoreRole } from "./StoreAdminLayout";
import { ResultTable, type TableColumn } from "@/components/store-admin/ask/ResultTable";
import { ResultChart } from "@/components/store-admin/ask/ResultChart";

interface Conversation {
  id: string;
  title: string;
  created_at: string;
  last_at: string;
}

export interface CandidateProduct {
  product_id: string;
  name: string;
  brand?: string;
  unit?: string;
  current_price_paise?: number;
  current_price_rupees?: number;
  mrp_paise?: number;
  mrp_rupees?: number | null;
}

export interface TurnAction {
  type: string;
  status: "pending_approval" | "disambiguation_required" | "price_needed" | "executed" | "declined" | string;
  query?: string;
  target_price_rupees?: number | null;
  product_id?: string;
  product_name?: string;
  current_price_paise?: number;
  current_price_rupees?: number;
  new_price_paise?: number;
  new_price_rupees?: number;
  mrp_paise?: number;
  mrp_rupees?: number | null;
  unit?: string;
  products?: CandidateProduct[];
}

interface Turn {
  id: string;
  question: string;
  answer?: { text?: string; big_value?: string | null; note?: string | null };
  action?: TurnAction | null;
  table?: { columns: TableColumn[]; rows: Record<string, any>[] } | null;
  chart?: { type: string; x: string; y: string } | null;
  clarify?: { question: string; options: string[]; rephrase?: string[] } | null;
  how?: { plan?: string; row_count?: number; duration_ms?: number; source?: string; sql?: string | null };
  suggestions?: string[];
  helpful?: boolean | null;
  pending?: boolean;
}

function formatChatDate(dateStr?: string | null): string {
  if (!dateStr) return "";
  try {
    const d = new Date(dateStr);
    if (isNaN(d.getTime())) return "";
    const day = d.getDate();
    const month = String(d.getMonth() + 1).padStart(2, "0");
    return `${day}/${month}`;
  } catch {
    return "";
  }
}

export default function AskPage() {
  const storeId = useActiveStoreId();
  const role = useActiveStoreRole() || "staff";
  const canSeeSql = role === "owner" || role === "manager";

  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<any>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [searchFilter, setSearchFilter] = useState("");

  const endRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [turns]);

  const loadConversations = async () => {
    if (!storeId) return [];
    try {
      const data = (await platformApi.getCopilotConversations(storeId)) || [];
      setConversations(data);
      return data;
    } catch {
      return [];
    }
  };

  useEffect(() => {
    if (!storeId) return;
    loadConversations().then((convList) => {
      try {
        const savedId = sessionStorage.getItem("cp_ask_active_conv");
        if (savedId && convList && convList.some((c: any) => c.id === savedId)) {
          openConversation(savedId);
        }
      } catch {
        /* ignore */
      }
    });
    platformApi.getCopilotStatus(storeId).then(setStatus).catch(() => setStatus(null));
    const q = new URLSearchParams(window.location.search).get("q");
    if (q?.trim()) {
      window.history.replaceState({}, document.title, window.location.pathname);
      ask(q.trim());
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storeId]);

  const openConversation = async (id: string) => {
    if (!storeId) return;
    setActiveId(id);
    setHistoryOpen(false);
    try {
      sessionStorage.setItem("cp_ask_active_conv", id);
    } catch {
      /* ignore */
    }
    try {
      const msgs = (await platformApi.getCopilotConversationMessages(storeId, id)) || [];
      setTurns(
        msgs.map((m: any) => ({
          id: m.id,
          question: m.question,
          answer: {
            text:
              m.answer_text ||
              (m.status === "clarify"
                ? "I asked which one you meant."
                : m.error
                ? "I couldn't answer this one."
                : "Ask again to see the full result."),
          },
          how: { row_count: m.row_count, duration_ms: m.duration_ms, source: m.source, sql: m.sql },
          helpful: m.helpful,
        }))
      );
    } catch (err: any) {
      toast.error(err.message || "Couldn't open this chat");
    }
  };

  const newChat = () => {
    setActiveId(null);
    setTurns([]);
    setText("");
    setHistoryOpen(false);
    try {
      sessionStorage.removeItem("cp_ask_active_conv");
    } catch {
      /* ignore */
    }
    inputRef.current?.focus();
  };

  const deleteConversation = async (id: string) => {
    if (!storeId) return;
    try {
      await platformApi.deleteCopilotConversation(storeId, id);
      setConversations((prev) => prev.filter((c) => c.id !== id));
      if (activeId === id) newChat();
    } catch (err: any) {
      toast.error(err.message || "Couldn't delete this chat");
    }
  };

  const clearAllChats = async () => {
    if (!storeId || conversations.length === 0) return;
    if (!window.confirm("Clear all chat history?")) return;
    try {
      await platformApi.clearAllCopilotConversations(storeId);
      setConversations([]);
      newChat();
      toast.success("Chat history cleared");
    } catch (err: any) {
      toast.error(err.message || "Couldn't clear chat history");
    }
  };

  async function ask(question: string) {
    const q = question.trim();
    if (!q || !storeId || busy) return;
    setText("");
    setBusy(true);
    const tempId = `pending-${Date.now()}`;
    setTurns((prev) => [...prev, { id: tempId, question: q, pending: true }]);
    try {
      const r = await platformApi.askCopilot(storeId, q, activeId || undefined);
      if (r.conversation_id && !activeId) {
        setActiveId(r.conversation_id);
        try {
          sessionStorage.setItem("cp_ask_active_conv", r.conversation_id);
        } catch {
          /* ignore */
        }
        loadConversations();
      }
      setTurns((prev) =>
        prev.map((t) =>
          t.id === tempId
            ? {
                id: r.message_id || tempId,
                question: q,
                answer: r.answer,
                action: r.action,
                table: r.table,
                chart: r.chart,
                clarify: r.clarify,
                how: r.how,
                suggestions: r.suggestions,
              }
            : t
        )
      );
    } catch (err: any) {
      setTurns((prev) =>
        prev.map((t) =>
          t.id === tempId ? { ...t, pending: false, answer: { text: err.message || "Something went wrong. Try again." } } : t
        )
      );
    } finally {
      setBusy(false);
      inputRef.current?.focus();
    }
  }

  const handleActionExecuted = (turnId: string, updatedAction: TurnAction, note?: string) => {
    setTurns((prev) =>
      prev.map((t) => {
        if (t.id === turnId) {
          return {
            ...t,
            action: updatedAction,
            answer: {
              ...t.answer,
              text: note || t.answer?.text,
              big_value: `₹${updatedAction.new_price_rupees.toFixed(2)}`,
            },
          };
        }
        return t;
      })
    );
  };

  const empty = turns.length === 0;
  const aiOff = status && !status.ai_enabled;

  const filteredConversations = conversations.filter((c) =>
    searchFilter ? (c.title || "").toLowerCase().includes(searchFilter.toLowerCase()) : true
  );

  const input = (
    <AskInput
      inputRef={inputRef}
      value={text}
      onChange={setText}
      onSend={() => ask(text)}
      busy={busy}
      autoFocus
    />
  );

  return (
    <div className="relative flex-1 min-h-0 h-full w-full flex flex-col bg-white overflow-hidden pb-14 md:pb-0">
      {/* ------------------------------------------------------------- */}
      {/* OVERLAY HISTORY DRAWER (SLIDES OVER CURRENT CHAT)             */}
      {/* ------------------------------------------------------------- */}
      {historyOpen && (
        <div className="fixed inset-0 z-50 flex">
          {/* Dark backdrop scrim */}
          <div
            className="fixed inset-0 bg-slate-900/40 backdrop-blur-xs transition-opacity animate-in fade-in duration-200"
            onClick={() => setHistoryOpen(false)}
          />

          {/* Overlapping slide-over panel */}
          <aside className="relative w-80 max-w-[85vw] h-full bg-white flex flex-col shadow-2xl z-10 border-r border-slate-200 animate-in slide-in-from-left duration-200">
            {/* Drawer Header */}
            <div className="h-13 px-4 border-b border-slate-200 flex items-center justify-between shrink-0">
              <div className="flex items-center gap-2">
                <PanelLeftClose className="w-5 h-5 text-slate-600" />
                <h3 className="font-semibold text-sm text-slate-900">Chat History</h3>
              </div>
              <button
                type="button"
                onClick={() => setHistoryOpen(false)}
                className="w-8 h-8 rounded-lg grid place-items-center text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Quick New Chat Button */}
            <div className="p-3 border-b border-slate-100 shrink-0">
              <button
                type="button"
                onClick={newChat}
                className="w-full h-9 px-3 rounded-lg bg-teal-700 hover:bg-teal-800 text-white font-medium text-xs flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
              >
                <Plus className="w-4 h-4" /> New chat
              </button>
            </div>

            {/* Search if multiple conversations */}
            {conversations.length > 3 && (
              <div className="px-3 pt-2.5 pb-1 shrink-0">
                <div className="relative">
                  <Search className="w-3.5 h-3.5 absolute left-3 top-2.5 text-slate-400" />
                  <input
                    type="text"
                    value={searchFilter}
                    onChange={(e) => setSearchFilter(e.target.value)}
                    placeholder="Search chats..."
                    className="w-full h-8 pl-8 pr-3 bg-slate-100 text-xs rounded-lg focus:outline-none focus:ring-1 focus:ring-teal-600"
                  />
                </div>
              </div>
            )}

            {/* Conversations List */}
            <div className="flex-1 overflow-y-auto p-2 space-y-1">
              {filteredConversations.length === 0 ? (
                <div className="py-12 text-center text-xs text-slate-400">
                  {searchFilter ? "No matching chats found" : "No chats yet"}
                </div>
              ) : (
                filteredConversations.map((c) => (
                  <div
                    key={c.id}
                    className={`group flex items-center rounded-lg p-1 transition-colors ${
                      c.id === activeId
                        ? "bg-slate-100 text-slate-900 font-medium"
                        : "hover:bg-slate-100 text-slate-700"
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => openConversation(c.id)}
                      className="flex-1 min-w-0 text-left px-2 py-1.5 cursor-pointer"
                      title={c.title}
                    >
                      <div className="flex items-center justify-between gap-1.5">
                        <span className="text-xs truncate">{c.title || "Chat"}</span>
                        {(c.last_at || c.created_at) && (
                          <span className="text-[10px] text-slate-400 shrink-0 font-normal">
                            {formatChatDate(c.last_at || c.created_at)}
                          </span>
                        )}
                      </div>
                    </button>
                    <button
                      type="button"
                      onClick={() => deleteConversation(c.id)}
                      title="Delete chat"
                      className="w-7 h-7 rounded grid place-items-center text-slate-400 hover:text-rose-600 opacity-60 group-hover:opacity-100 transition-opacity cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))
              )}
            </div>

            {/* Bottom Clear History button */}
            {conversations.length > 0 && (
              <div className="p-3 border-t border-slate-100 bg-slate-50 shrink-0">
                <button
                  type="button"
                  onClick={clearAllChats}
                  className="w-full h-8 rounded-lg text-xs font-medium text-rose-600 hover:bg-rose-50 flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" /> Clear all history
                </button>
              </div>
            )}
          </aside>
        </div>
      )}

      {/* ------------------------------------------------------------- */}
      {/* TOP BAR: ONLY THE BOOK ICON ON THE LEFT SIDE                  */}
      {/* ------------------------------------------------------------- */}
      <div className="shrink-0 h-11 flex items-center px-3 sm:px-4">
        <button
          type="button"
          onClick={() => setHistoryOpen(true)}
          title="Chat history"
          aria-label="Chat history"
          className="w-9 h-9 rounded-lg grid place-items-center text-slate-500 hover:bg-slate-100 hover:text-slate-900 transition-colors cursor-pointer"
        >
          <PanelLeftClose className="w-5 h-5" />
        </button>
      </div>

      {/* ------------------------------------------------------------- */}
      {/* MAIN CHAT AREA (CLEAN, SIMPLE COLORS & FONTS AS BEFORE)       */}
      {/* ------------------------------------------------------------- */}
      <div className="flex-1 min-h-0 w-full flex flex-col overflow-hidden bg-white">
        {empty ? (
          <div className="flex-1 flex flex-col items-center justify-center px-4 pb-16">
            <h1 className="font-display text-2xl sm:text-3xl font-bold text-slate-900 text-center">
              Ask anything about your store
            </h1>
            <div className="w-full max-w-2xl mt-6">{input}</div>
            {aiOff && <AiOffNote status={status} storeId={storeId} onEnabled={setStatus} />}
          </div>
        ) : (
          <div className="flex-1 min-h-0 flex flex-col h-full overflow-hidden">
            {/* Scrollable Conversation Stream */}
            <div className="flex-1 min-h-0 overflow-y-auto">
              <div className="max-w-3xl mx-auto px-4 py-6 space-y-8">
                {turns.map((t) => (
                  <TurnView
                    key={t.id}
                    turn={t}
                    storeId={storeId!}
                    role={role}
                    canSeeSql={canSeeSql}
                    conversationId={activeId || undefined}
                    onAsk={ask}
                    onActionExecuted={(updatedAction, note) =>
                      handleActionExecuted(t.id, updatedAction, note)
                    }
                  />
                ))}
                <div ref={endRef} />
              </div>
            </div>

            {/* Sticky Bottom Input Bar */}
            <div className="px-4 pb-4 pt-2 shrink-0">
              <div className="max-w-3xl mx-auto">{input}</div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function AskInput({
  inputRef,
  value,
  onChange,
  onSend,
  busy,
  autoFocus,
}: {
  inputRef: React.RefObject<HTMLTextAreaElement | null>;
  value: string;
  onChange: (v: string) => void;
  onSend: () => void;
  busy: boolean;
  autoFocus?: boolean;
}) {
  const recRef = useRef<any>(null);
  const [listening, setListening] = useState(false);
  const SR =
    typeof window !== "undefined"
      ? (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition
      : null;

  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
  }, [value, inputRef]);

  const toggleMic = () => {
    if (!SR) return;
    if (listening) {
      recRef.current?.stop();
      return;
    }
    const rec = new SR();
    rec.lang = "en-IN";
    rec.interimResults = false;
    rec.onresult = (e: any) =>
      onChange(`${value ? `${value} ` : ""}${e.results[0][0].transcript}`);
    rec.onend = () => setListening(false);
    rec.onerror = () => setListening(false);
    recRef.current = rec;
    try {
      rec.start();
      setListening(true);
    } catch {
      setListening(false);
    }
  };

  return (
    <div className="flex items-end gap-2 rounded-2xl border border-slate-300 bg-white px-3 py-2 shadow-sm focus-within:border-teal-600 focus-within:ring-2 focus-within:ring-teal-600/15">
      <textarea
        ref={inputRef}
        rows={1}
        autoFocus={autoFocus}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            onSend();
          }
        }}
        placeholder="Ask about sales, items, stock, staff…"
        className="flex-1 resize-none bg-transparent outline-none text-[15px] leading-6 py-1.5 max-h-40 placeholder:text-slate-400"
      />
      {SR && (
        <button
          type="button"
          onClick={toggleMic}
          title="Speak"
          className={`w-9 h-9 rounded-full grid place-items-center shrink-0 ${
            listening ? "bg-rose-50 text-rose-600" : "text-slate-400 hover:text-slate-700"
          }`}
        >
          <Mic className="w-[18px] h-[18px]" />
        </button>
      )}
      <button
        type="button"
        onClick={onSend}
        disabled={busy || !value.trim()}
        title="Send"
        className="w-9 h-9 rounded-full grid place-items-center shrink-0 bg-teal-700 text-white disabled:bg-slate-200 disabled:text-slate-400"
      >
        <ArrowUp className="w-[18px] h-[18px]" />
      </button>
    </div>
  );
}

function ProductDisambiguationCard({
  action,
  onSelectProduct,
}: {
  action: TurnAction;
  onSelectProduct: (productName: string, targetPrice?: number | null) => void;
}) {
  const products = action.products || [];
  const targetPrice = action.target_price_rupees;

  if (products.length === 0) return null;

  return (
    <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs space-y-3">
      {/* Header */}
      <div className="flex items-center justify-between border-b border-slate-100 pb-2.5">
        <div className="flex items-center gap-2">
          <div className="w-8 h-8 rounded-lg bg-teal-50 text-teal-700 grid place-items-center shrink-0">
            <PackageSearch className="w-4 h-4" />
          </div>
          <div>
            <h4 className="text-xs font-bold uppercase tracking-wider text-slate-700">
              Select Product to Update
            </h4>
            <p className="text-[11px] text-slate-500">
              Found {products.length} matching items in store stock
            </p>
          </div>
        </div>
        {targetPrice && (
          <span className="text-xs font-semibold px-2 py-0.5 rounded-md bg-teal-50 text-teal-800 border border-teal-200/60 font-mono">
            Target: ₹{targetPrice.toFixed(2)}
          </span>
        )}
      </div>

      {/* Product List */}
      <div className="divide-y divide-slate-100">
        {products.map((p) => {
          const curr = p.current_price_rupees ?? (p.current_price_paise ? p.current_price_paise / 100 : 0);
          const mrp = p.mrp_rupees ?? (p.mrp_paise ? p.mrp_paise / 100 : null);

          return (
            <div
              key={p.product_id}
              className="py-2.5 flex items-center justify-between gap-3 group hover:bg-slate-50/80 px-2 rounded-xl transition-colors cursor-pointer"
              onClick={() => onSelectProduct(p.name, targetPrice)}
            >
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5 flex-wrap">
                  {p.brand && (
                    <span className="text-[10px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 font-mono">
                      {p.brand}
                    </span>
                  )}
                  <span className="text-sm font-semibold text-slate-900 group-hover:text-teal-900 transition-colors">
                    {p.name}
                  </span>
                </div>
                <div className="flex items-center gap-2 text-xs text-slate-500 mt-1">
                  <span>
                    Current: <strong className="text-slate-700">₹{curr.toFixed(2)}</strong>
                  </span>
                  {mrp && (
                    <>
                      <span>·</span>
                      <span>MRP ₹{mrp.toFixed(2)}</span>
                    </>
                  )}
                </div>
              </div>

              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onSelectProduct(p.name, targetPrice);
                }}
                className="shrink-0 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-teal-50 group-hover:bg-teal-700 text-teal-800 group-hover:text-white border border-teal-200 group-hover:border-teal-700 transition-all cursor-pointer"
              >
                {targetPrice ? (
                  <>
                    <span>Set to ₹{targetPrice}</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </>
                ) : (
                  <>
                    <span>Select</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </>
                )}
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function RequestPriceCard({
  action,
  onSetPrice,
}: {
  action: TurnAction;
  onSetPrice: (productName: string, price: number) => void;
}) {
  const [val, setVal] = useState("");
  const curr = action.current_price_rupees ?? 0;
  const mrp = action.mrp_rupees;

  const handleSubmit = (e?: React.FormEvent) => {
    e?.preventDefault();
    const num = parseFloat(val);
    if (!isNaN(num) && num > 0 && action.product_name) {
      onSetPrice(action.product_name, num);
    }
  };

  return (
    <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs space-y-3">
      <div className="flex items-center justify-between border-b border-slate-100 pb-2">
        <div className="flex items-center gap-2">
          <div className="w-7 h-7 rounded-lg bg-teal-50 text-teal-700 grid place-items-center">
            <Tag className="w-4 h-4" />
          </div>
          <div>
            <h4 className="text-xs font-bold uppercase tracking-wider text-slate-700">Set Selling Price</h4>
            <p className="text-sm font-bold text-slate-900 mt-0.5">{action.product_name}</p>
          </div>
        </div>
        <div className="text-right text-xs text-slate-500">
          <div>Current: <strong className="text-slate-800">₹{curr.toFixed(2)}</strong></div>
          {mrp && <div>MRP: ₹{mrp.toFixed(2)}</div>}
        </div>
      </div>

      {/* Quick Price Buttons */}
      <div className="flex items-center gap-2 flex-wrap pt-1">
        <span className="text-[11px] text-slate-400 font-medium">Quick suggestions:</span>
        {curr > 5 && (
          <button
            type="button"
            onClick={() => onSetPrice(action.product_name!, curr - 5)}
            className="text-xs font-medium px-2.5 py-1 rounded-lg border border-slate-200 bg-slate-50 hover:bg-teal-50 hover:border-teal-300 hover:text-teal-800 transition-colors cursor-pointer"
          >
            ₹{(curr - 5).toFixed(2)} (-₹5)
          </button>
        )}
        <button
          type="button"
          onClick={() => onSetPrice(action.product_name!, curr + 5)}
          className="text-xs font-medium px-2.5 py-1 rounded-lg border border-slate-200 bg-slate-50 hover:bg-teal-50 hover:border-teal-300 hover:text-teal-800 transition-colors cursor-pointer"
        >
          ₹{(curr + 5).toFixed(2)} (+₹5)
        </button>
        {mrp && mrp > curr && (
          <button
            type="button"
            onClick={() => onSetPrice(action.product_name!, mrp)}
            className="text-xs font-medium px-2.5 py-1 rounded-lg border border-slate-200 bg-slate-50 hover:bg-teal-50 hover:border-teal-300 hover:text-teal-800 transition-colors cursor-pointer"
          >
            MRP ₹{mrp.toFixed(2)}
          </button>
        )}
      </div>

      {/* Manual Input Form */}
      <form onSubmit={handleSubmit} className="flex items-center gap-2 pt-1">
        <div className="relative flex-1">
          <span className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 text-sm font-semibold">₹</span>
          <input
            type="number"
            step="any"
            value={val}
            onChange={(e) => setVal(e.target.value)}
            placeholder="Enter new price…"
            className="w-full pl-7 pr-3 py-1.5 rounded-lg border border-slate-200 text-sm focus:border-teal-600 focus:outline-hidden"
          />
        </div>
        <button
          type="submit"
          disabled={!val || isNaN(parseFloat(val)) || parseFloat(val) <= 0}
          className="px-4 py-1.5 rounded-lg bg-teal-700 text-white text-xs font-semibold hover:bg-teal-800 disabled:bg-slate-200 disabled:text-slate-400 transition-colors cursor-pointer"
        >
          Propose
        </button>
      </form>
    </div>
  );
}

function ActionProposalCard({
  action,
  storeId,
  role,
  conversationId,
  onActionExecuted,
}: {
  action: TurnAction;
  storeId: string;
  role: string;
  conversationId?: string;
  onActionExecuted: (updatedAction: TurnAction, note?: string) => void;
}) {
  const [loading, setLoading] = useState(false);
  const isOwner = role === "owner";

  const handleApprove = async () => {
    if (!isOwner) {
      toast.error("Permission Denied: Only the store Owner can approve price updates.");
      return;
    }
    if (!action.product_id || !action.new_price_paise) {
      toast.error("Missing product details to update");
      return;
    }
    setLoading(true);
    try {
      const res = await platformApi.approveCopilotPriceChange(storeId, {
        product_id: action.product_id,
        new_price_paise: action.new_price_paise,
        conversation_id: conversationId,
      });
      toast.success(res.message || `Price updated to ₹${action.new_price_rupees?.toFixed(2)}!`);
      onActionExecuted(
        {
          ...action,
          status: "executed",
        },
        `✅ Confirmed and updated to ₹${action.new_price_rupees?.toFixed(2)} by Store Owner`
      );
    } catch (err: any) {
      toast.error(err.message || "Failed to approve price change");
    } finally {
      setLoading(false);
    }
  };

  const handleDecline = () => {
    onActionExecuted(
      {
        ...action,
        status: "declined",
      },
      "Price change was declined."
    );
    toast.info("Price change declined.");
  };

  const curr = action.current_price_rupees ?? 0;
  const newPr = action.new_price_rupees ?? 0;
  const diff = newPr - curr;
  const mrp = action.mrp_rupees;

  return (
    <div className="rounded-2xl border border-teal-200 bg-white shadow-xs overflow-hidden space-y-0">
      {/* Top Banner */}
      <div className="bg-gradient-to-r from-teal-50 to-emerald-50/60 px-4 py-2.5 border-b border-teal-100 flex items-center justify-between">
        <div className="flex items-center gap-1.5 text-xs font-semibold text-teal-900">
          <ShieldCheck className="w-4 h-4 text-teal-700" />
          <span>Price Update Confirmation</span>
          <span className="text-[10px] font-mono font-bold px-1.5 py-0.2 rounded bg-teal-100 text-teal-800 ml-1">
            Owner Approval
          </span>
        </div>

        {action.status === "executed" && (
          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-200 font-mono">
            <Check className="w-3 h-3" /> APPLIED
          </span>
        )}
        {action.status === "declined" && (
          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-slate-100 text-slate-600 border border-slate-200 font-mono">
            <X className="w-3 h-3" /> CANCELLED
          </span>
        )}
      </div>

      <div className="p-4 space-y-4">
        {/* Product Title */}
        <div>
          <h4 className="text-[15px] font-bold text-slate-900 leading-snug">{action.product_name}</h4>
          <p className="text-xs text-slate-500 mt-0.5">Stock unit: {action.unit || "piece"}</p>
        </div>

        {/* Clean Price Visual Strip */}
        <div className="flex items-center justify-between p-3 rounded-xl bg-slate-50 border border-slate-200/70">
          <div className="space-y-0.5">
            <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block">Current Price</span>
            <span className="text-sm font-semibold text-slate-400 line-through">
              ₹{curr.toFixed(2)}
            </span>
          </div>

          <div className="text-slate-300 text-lg font-light">→</div>

          <div className="space-y-0.5 text-center">
            <span className="text-[10px] font-bold uppercase tracking-wider text-teal-800 block">Proposed Price</span>
            <div className="flex items-baseline justify-center gap-1.5">
              <span className="text-xl font-extrabold text-teal-800 tabular-nums">
                ₹{newPr.toFixed(2)}
              </span>
              <span
                className={`text-[11px] font-bold px-1.5 py-0.5 rounded ${
                  diff > 0
                    ? "bg-emerald-100 text-emerald-800"
                    : diff < 0
                    ? "bg-amber-100 text-amber-800"
                    : "bg-slate-100 text-slate-600"
                }`}
              >
                {diff > 0 ? `+₹${diff.toFixed(2)}` : diff < 0 ? `-₹${Math.abs(diff).toFixed(2)}` : "No change"}
              </span>
            </div>
          </div>

          <div className="space-y-0.5 text-right">
            <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block">MRP</span>
            <span className="text-sm font-semibold text-slate-700">
              {mrp ? `₹${mrp.toFixed(2)}` : "—"}
            </span>
          </div>
        </div>

        {/* Buttons / Result state */}
        {action.status === "pending_approval" && (
          <div>
            {isOwner ? (
              <div className="flex items-center gap-2.5 pt-1">
                <button
                  type="button"
                  disabled={loading}
                  onClick={handleApprove}
                  className="flex-1 inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl bg-teal-700 hover:bg-teal-800 active:bg-teal-900 text-white text-xs font-bold shadow-xs disabled:opacity-50 transition-colors cursor-pointer"
                >
                  <Check className="w-4 h-4" />
                  {loading ? "Updating Price..." : "Approve & Update Price"}
                </button>
                <button
                  type="button"
                  disabled={loading}
                  onClick={handleDecline}
                  className="px-4 py-2.5 rounded-xl border border-slate-200 hover:bg-slate-50 active:bg-slate-100 text-slate-600 text-xs font-semibold transition-colors cursor-pointer"
                >
                  Cancel
                </button>
              </div>
            ) : (
              <div className="flex items-center gap-2 p-2.5 rounded-xl bg-amber-50 border border-amber-200 text-amber-800 text-xs">
                <Lock className="w-4 h-4 shrink-0 text-amber-600" />
                <span>
                  <strong>Owner Approval Required:</strong> You are signed in as <strong>{role}</strong>. Only the store Owner can approve price updates.
                </span>
              </div>
            )}
          </div>
        )}

        {action.status === "executed" && (
          <div className="flex items-center gap-2 text-xs font-medium text-emerald-800 bg-emerald-50 border border-emerald-200 px-3.5 py-2.5 rounded-xl">
            <Check className="w-4 h-4 text-emerald-600 shrink-0" />
            <span>Price updated to <strong>₹{newPr.toFixed(2)}</strong> across Catalog, POS & Market.</span>
          </div>
        )}
      </div>
    </div>
  );
}

function TurnView({
  turn,
  storeId,
  role,
  canSeeSql,
  conversationId,
  onAsk,
  onActionExecuted,
}: {
  turn: Turn;
  storeId: string;
  role: string;
  canSeeSql: boolean;
  conversationId?: string;
  onAsk: (q: string) => void;
  onActionExecuted: (updatedAction: TurnAction, note?: string) => void;
}) {
  const [showDetails, setShowDetails] = useState(false);
  const [helpful, setHelpful] = useState<boolean | null>(turn.helpful ?? null);

  const sendFeedback = async (v: boolean) => {
    setHelpful(v);
    try {
      await platformApi.submitCopilotFeedback(storeId, turn.id, v);
    } catch {
      /* ignore */
    }
  };

  const hasTable = !!turn.table && turn.table.rows?.length > 0;
  const showBig = !!turn.answer?.big_value;
  const details = turn.how && (turn.how.plan || turn.how.sql);

  return (
    <div className="space-y-3">
      <div className="flex justify-end">
        <div className="max-w-[85%] rounded-2xl bg-slate-100 px-4 py-2 text-[15px] text-slate-900">
          {turn.question}
        </div>
      </div>

      {turn.pending ? (
        <div className="flex items-center gap-1.5 text-slate-400 text-sm" aria-live="polite">
          <span className="w-1.5 h-1.5 rounded-full bg-slate-400 animate-bounce [animation-delay:-0.2s]" />
          <span className="w-1.5 h-1.5 rounded-full bg-slate-400 animate-bounce [animation-delay:-0.1s]" />
          <span className="w-1.5 h-1.5 rounded-full bg-slate-400 animate-bounce" />
        </div>
      ) : (
        <div className="space-y-3">
          {showBig && (
            <div className="text-3xl font-extrabold text-slate-900 tabular-nums">
              {turn.answer!.big_value}
            </div>
          )}
          {turn.answer?.text && (
            <p className="text-[15px] leading-relaxed text-slate-800 whitespace-pre-line">{turn.answer.text}</p>
          )}
          {turn.answer?.note && (
            <p className="text-xs text-slate-500">{turn.answer.note}</p>
          )}

          {/* Interactive Action Proposal Card */}
          {turn.action && turn.action.type === "update_price" && (
            <ActionProposalCard
              action={turn.action}
              storeId={storeId}
              role={role}
              conversationId={conversationId}
              onActionExecuted={onActionExecuted}
            />
          )}

          {/* Interactive Product Disambiguation Card */}
          {turn.action && turn.action.type === "disambiguate_product" && (
            <ProductDisambiguationCard
              action={turn.action}
              onSelectProduct={(name, targetPrice) => {
                const query = targetPrice
                  ? `Change price of ${name} to ${targetPrice}`
                  : `Change price of ${name}`;
                onAsk(query);
              }}
            />
          )}

          {/* Interactive Request Price Card */}
          {turn.action && turn.action.type === "request_price" && (
            <RequestPriceCard
              action={turn.action}
              onSetPrice={(name, price) => {
                onAsk(`Change price of ${name} to ${price}`);
              }}
            />
          )}

          {turn.clarify?.options?.length ? (
            <div className="flex flex-wrap gap-2">
              {turn.clarify.options.map((o, i) => (
                <button
                  key={o}
                  type="button"
                  onClick={() => onAsk(turn.clarify?.rephrase?.[i] || o)}
                  className="h-8 px-3 rounded-full border border-slate-300 text-[13px] text-slate-700 hover:border-teal-600 hover:text-teal-800 transition-colors"
                >
                  {o}
                </button>
              ))}
            </div>
          ) : null}

          {/* Quick suggestions pills (only shown for non-action turns) */}
          {turn.suggestions?.length && !turn.action ? (
            <div className="flex flex-wrap gap-1.5 pt-1">
              {turn.suggestions.map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => onAsk(s)}
                  className="h-7 px-2.5 rounded-lg border border-slate-200 bg-slate-50 text-[12px] font-medium text-slate-700 hover:bg-teal-50 hover:border-teal-300 hover:text-teal-800 transition-colors cursor-pointer"
                >
                  {s}
                </button>
              ))}
            </div>
          ) : null}

          {turn.chart && hasTable && turn.chart.type !== "none" && (
            <ResultChart chart={turn.chart} rows={turn.table!.rows} />
          )}
          {hasTable && !turn.action && !(showBig && turn.table!.rows.length === 1) && (
            <ResultTable columns={turn.table!.columns} rows={turn.table!.rows} />
          )}

          <div className="flex items-center gap-1 text-slate-400">
            <button
              type="button"
              onClick={() => sendFeedback(true)}
              title="Helpful"
              className={`w-7 h-7 rounded-md grid place-items-center hover:bg-slate-100 transition-colors ${
                helpful === true ? "text-teal-700" : ""
              }`}
            >
              <ThumbsUp className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => sendFeedback(false)}
              title="Not right"
              className={`w-7 h-7 rounded-md grid place-items-center hover:bg-slate-100 transition-colors ${
                helpful === false ? "text-rose-600" : ""
              }`}
            >
              <ThumbsDown className="w-3.5 h-3.5" />
            </button>
            {details && (
              <button
                type="button"
                onClick={() => setShowDetails((v) => !v)}
                className="ml-1 h-7 px-2 rounded-md flex items-center gap-1 text-xs hover:bg-slate-100 hover:text-slate-600 transition-colors"
              >
                Details{" "}
                <ChevronDown
                  className={`w-3.5 h-3.5 transition-transform ${showDetails ? "rotate-180" : ""}`}
                />
              </button>
            )}
          </div>

          {showDetails && details && (
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 space-y-2 text-xs text-slate-600">
              {turn.how?.plan && <p>{turn.how.plan}</p>}
              <p className="text-slate-400">
                {turn.how?.row_count ?? 0} row{turn.how?.row_count === 1 ? "" : "s"}
                {typeof turn.how?.duration_ms === "number" ? ` · ${turn.how.duration_ms} ms` : ""}
              </p>
              {canSeeSql && turn.how?.sql && (
                <div className="relative">
                  <pre className="whitespace-pre-wrap break-words font-mono text-[11px] text-slate-700 bg-white border border-slate-200 rounded-lg p-2.5 pr-9">
                    {turn.how.sql}
                  </pre>
                  <button
                    type="button"
                    title="Copy SQL"
                    onClick={() => {
                      navigator.clipboard?.writeText(turn.how?.sql || "");
                      toast.success("Copied");
                    }}
                    className="absolute top-1.5 right-1.5 w-6 h-6 rounded grid place-items-center text-slate-400 hover:text-slate-700 bg-slate-50 border border-slate-200"
                  >
                    <Copy className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function AiOffNote({ status, storeId, onEnabled }: { status: any; storeId: string; onEnabled: (s: any) => void }) {
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);

  if (status?.reason && status?.owner_consent) {
    return <p className="mt-4 text-xs text-slate-400 text-center">AI answers aren't available right now. Quick answers still work.</p>;
  }
  if (!status?.is_owner) {
    return <p className="mt-4 text-xs text-slate-400 text-center">Quick answers only. The owner can turn on AI answers.</p>;
  }
  return (
    <div className="mt-4 text-center text-xs text-slate-500 max-w-md">
      {!open ? (
        <button type="button" onClick={() => setOpen(true)} className="underline underline-offset-2 hover:text-slate-800">
          Turn on AI answers
        </button>
      ) : (
        <div className="rounded-xl border border-slate-200 p-3 text-left space-y-2">
          <p>
            Your question, a description of your shop's data and up to 30 result rows (never phone numbers or addresses)
            are sent to the AI service to write and explain the answer.
          </p>
          <div className="flex gap-2 justify-end">
            <button type="button" onClick={() => setOpen(false)} className="h-7 px-3 rounded-md hover:bg-slate-100">
              Not now
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={async () => {
                setSaving(true);
                try {
                  await platformApi.setCopilotConsent(storeId, true);
                  onEnabled(await platformApi.getCopilotStatus(storeId));
                  toast.success("AI answers are on");
                } catch (err: any) {
                  toast.error(err.message || "Couldn't turn it on");
                } finally {
                  setSaving(false);
                }
              }}
              className="h-7 px-3 rounded-md bg-teal-700 text-white font-semibold"
            >
              Turn on
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
