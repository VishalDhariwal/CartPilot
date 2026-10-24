import React, { useState } from "react";
import { Sparkles, Send, HelpCircle, Loader2 } from "lucide-react";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetDescription,
} from "@/components/ui/sheet";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { platformApi } from "@/lib/api/platform";

interface AskMessage {
  id: string;
  sender: "user" | "assistant";
  text: string;
  basedOn?: Record<string, any>;
  suggestions?: string[];
}

const DEFAULT_SUGGESTIONS = [
  "Sales today",
  "Toor dal stock",
  "Atta kitna becha",
  "Who cancelled bills today",
  "How much do I owe Sharma",
  "Top items this month",
];

export function AskSheet({
  storeId,
}: {
  storeId: string | null;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(false);
  const [messages, setMessages] = useState<AskMessage[]>([
    {
      id: "welcome",
      sender: "assistant",
      text: "Namaste! I can answer questions about today's sales, stock levels, staff actions, and supplier dues. Ask in English or Hinglish.",
      suggestions: DEFAULT_SUGGESTIONS,
    },
  ]);

  const handleAsk = async (textToAsk: string) => {
    const q = textToAsk.trim();
    if (!q || !storeId || loading) return;

    const userMsg: AskMessage = {
      id: `u-${Date.now()}`,
      sender: "user",
      text: q,
    };

    setMessages((prev) => [...prev, userMsg]);
    setQuery("");
    setLoading(true);

    try {
      const res = await platformApi.askKirana(storeId, q);
      const assistantMsg: AskMessage = {
        id: `a-${Date.now()}`,
        sender: "assistant",
        text: res.answer || "No response received.",
        basedOn: res.based_on,
        suggestions: res.suggestions,
      };
      setMessages((prev) => [...prev, assistantMsg]);
    } catch (err: any) {
      setMessages((prev) => [
        ...prev,
        {
          id: `err-${Date.now()}`,
          sender: "assistant",
          text: err.message || "Sorry, I couldn't check that right now. Please try again.",
        },
      ]);
    } finally {
      setLoading(false);
    }
  };

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-teal-200 bg-teal-50 text-teal-800 hover:bg-teal-100 transition-colors text-xs font-bold"
        title="Ask store assistant"
        aria-label="Ask assistant"
      >
        <Sparkles className="w-3.5 h-3.5 text-teal-600" />
        <span>Ask</span>
      </button>

      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent side="right" className="w-full sm:max-w-md p-0 flex flex-col">
          <SheetHeader className="p-4 border-b border-slate-100 bg-slate-50/50">
            <SheetTitle className="text-base font-bold text-slate-900 flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-teal-700" />
              Ask CartPilot
            </SheetTitle>
            <SheetDescription className="text-xs text-slate-500">
              Instant rule-based numbers for your shop. No guesswork.
            </SheetDescription>
          </SheetHeader>

          <div className="flex-1 overflow-y-auto p-4 space-y-3">
            {messages.map((m) => (
              <div
                key={m.id}
                className={`flex flex-col ${
                  m.sender === "user" ? "items-end" : "items-start"
                }`}
              >
                <div
                  className={`max-w-[85%] rounded-2xl px-3.5 py-2.5 text-xs ${
                    m.sender === "user"
                      ? "bg-teal-700 text-white rounded-br-none"
                      : "bg-slate-100 text-slate-900 rounded-bl-none border border-slate-200"
                  }`}
                >
                  <p className="whitespace-pre-line leading-relaxed">{m.text}</p>

                  {m.basedOn && Object.keys(m.basedOn).length > 0 && (
                    <div className="mt-2 pt-2 border-t border-slate-200/60 text-[11px] text-slate-500 space-y-0.5">
                      <span className="font-semibold block text-[10px] uppercase text-slate-400">
                        Based on numbers:
                      </span>
                      {Object.entries(m.basedOn).map(([k, v]) => (
                        <div key={k} className="flex justify-between gap-2">
                          <span className="capitalize">{k.replace(/_/g, " ")}:</span>
                          <span className="font-medium text-slate-700">{String(v)}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {m.suggestions && m.suggestions.length > 0 && (
                  <div className="mt-2 flex flex-wrap gap-1.5 max-w-[90%]">
                    {m.suggestions.map((s, idx) => (
                      <button
                        key={idx}
                        type="button"
                        onClick={() => handleAsk(s)}
                        className="text-[11px] px-2 py-1 bg-white border border-slate-200 hover:border-teal-400 hover:bg-teal-50 text-slate-700 rounded-full transition-colors text-left"
                      >
                        {s}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            ))}
            {loading && (
              <div className="flex items-center gap-2 text-xs text-slate-400 p-2">
                <Loader2 className="w-3.5 h-3.5 animate-spin text-teal-600" />
                Checking store data...
              </div>
            )}
          </div>

          <div className="p-3 border-t border-slate-200 bg-white">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                handleAsk(query);
              }}
              className="flex items-center gap-2"
            >
              <Input
                placeholder="Ask e.g. Toor dal stock, Sales today..."
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                disabled={loading}
                className="text-xs h-9"
              />
              <Button
                type="submit"
                size="sm"
                disabled={!query.trim() || loading}
                className="h-9 px-3 bg-teal-700 hover:bg-teal-800 text-white shrink-0"
              >
                <Send className="w-3.5 h-3.5" />
              </Button>
            </form>
          </div>
        </SheetContent>
      </Sheet>
    </>
  );
}
