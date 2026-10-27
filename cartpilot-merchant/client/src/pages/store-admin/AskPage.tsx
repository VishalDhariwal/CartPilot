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

interface Turn {
  id: string;
  question: string;
  answer?: { text?: string; big_value?: string | null; note?: string | null };
  table?: { columns: TableColumn[]; rows: Record<string, any>[] } | null;
  chart?: { type: string; x: string; y: string } | null;
  clarify?: { question: string; options: string[]; rephrase?: string[] } | null;
  how?: { plan?: string; row_count?: number; duration_ms?: number; source?: string; sql?: string | null };
  helpful?: boolean | null;
  pending?: boolean;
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
                table: r.table,
                chart: r.chart,
                clarify: r.clarify,
                how: r.how,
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
                      className="flex-1 min-w-0 text-left px-2 py-1.5 text-xs truncate cursor-pointer"
                      title={c.title}
                    >
                      {c.title || "Chat"}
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
                    canSeeSql={canSeeSql}
                    onAsk={ask}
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

function TurnView({
  turn,
  storeId,
  canSeeSql,
  onAsk,
}: {
  turn: Turn;
  storeId: string;
  canSeeSql: boolean;
  onAsk: (q: string) => void;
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
            <p className="text-[15px] leading-relaxed text-slate-800">{turn.answer.text}</p>
          )}
          {turn.answer?.note && (
            <p className="text-xs text-slate-500">{turn.answer.note}</p>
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

          {turn.chart && hasTable && turn.chart.type !== "none" && (
            <ResultChart chart={turn.chart} rows={turn.table!.rows} />
          )}
          {hasTable && !(showBig && turn.table!.rows.length === 1) && (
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
