import React, { useState, useEffect, useRef } from "react";
import {
  Sparkles,
  X,
  Send,
  Plus,
  Loader2,
  RefreshCw,
  AlertCircle,
  MessageSquare,
  ChevronDown,
} from "lucide-react";
import { useAssistantSession } from "../../assistant/useAssistantSession";
import { MessageBubble } from "../../assistant/MessageBubble";
import { PromptChips } from "../../assistant/PromptChips";
import { SUGGESTED_PROMPTS } from "../../config/prompts";
import { useStoreSelection } from "../../hooks/useStoreSelection";

export function AssistantChatWidget() {
  const [isOpen, setIsOpen] = useState(false);
  const [inputText, setInputText] = useState("");
  const { selectedStore } = useStoreSelection();
  const messagesEndRef = useRef<HTMLDivElement>(null);

  const {
    activeSession,
    createNewSession,
    sendMessage,
    isLoading,
    error,
  } = useAssistantSession();

  // Listen for global open triggers (e.g. from mobile bottom nav, links, banners)
  useEffect(() => {
    const handleOpen = (e: any) => {
      setIsOpen(true);
      if (e.detail?.query) {
        setTimeout(() => sendMessage(e.detail.query), 150);
      }
    };
    window.addEventListener("cartpilot-open-assistant", handleOpen);

    // Also check query param ?assistant=open on mount
    if (window.location.search.includes("assistant=open")) {
      setIsOpen(true);
      const url = new URL(window.location.href);
      url.searchParams.delete("assistant");
      window.history.replaceState(null, "", url.pathname + (url.search ? url.search : ""));
    }

    return () => {
      window.removeEventListener("cartpilot-open-assistant", handleOpen);
    };
  }, [sendMessage]);

  // Auto-scroll to bottom of chat when new messages arrive or loading state changes
  useEffect(() => {
    if (isOpen) {
      messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
    }
  }, [isOpen, activeSession?.messages, isLoading]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const text = inputText.trim();
    if (!text || isLoading) return;
    setInputText("");
    sendMessage(text);
  };

  const handlePromptSelect = (promptQuery: string) => {
    sendMessage(promptQuery);
  };

  const messages = activeSession?.messages || [];

  return (
    <>
      {/* 1. Closed state: Floating Action Button (desktop only, mobile has bottom nav Assistant button) */}
      {!isOpen && (
        <button
          type="button"
          onClick={() => setIsOpen(true)}
          className="hidden md:inline-flex fixed bottom-6 right-6 z-40 h-12 pl-4 pr-5 rounded-full bg-teal-700 hover:bg-teal-800 !text-white text-sm font-bold items-center gap-2.5 shadow-xl hover:shadow-2xl transition-all hover:scale-105 active:scale-95 cursor-pointer"
          aria-label="Open CartPilot Shopping Assistant"
        >
          <Sparkles className="w-4 h-4 text-amber-300 animate-pulse" />
          <span className="!text-white font-bold">Ask CartPilot</span>
        </button>
      )}

      {/* 2. Mobile Backdrop */}
      {isOpen && (
        <div
          className="fixed inset-0 bg-slate-900/40 backdrop-blur-2xs z-40 md:hidden animate-in fade-in duration-150"
          onClick={() => setIsOpen(false)}
        />
      )}

      {/* 3. Open state: Chatbot Popup Modal */}
      {isOpen && (
        <div
          className="fixed z-50 bg-white shadow-2xl border border-slate-200/90 flex flex-col overflow-hidden animate-in fade-in slide-in-from-bottom-4 duration-200
            inset-x-0 bottom-0 h-[85vh] rounded-t-2xl
            md:inset-auto md:bottom-6 md:right-6 md:w-[430px] md:h-[620px] md:max-h-[85vh] md:rounded-2xl"
          role="dialog"
          aria-label="CartPilot AI Shopping Assistant"
        >
          {/* Header */}
          <div className="px-4 py-3 bg-teal-800 text-white flex items-center justify-between shrink-0 shadow-sm">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-8 h-8 rounded-xl bg-teal-700/90 text-white grid place-items-center shadow-xs shrink-0">
                <Sparkles className="w-4 h-4 text-amber-300" />
              </div>
              <div className="min-w-0">
                <div className="flex items-center gap-1.5">
                  <h3 className="font-bold text-sm tracking-tight text-white truncate">
                    CartPilot Assistant
                  </h3>
                  <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse shrink-0" title="Online" />
                </div>
                <p className="text-[11px] text-teal-200 truncate font-medium">
                  {selectedStore ? `Shopping at ${selectedStore.name}` : "Searching all neighborhood stores"}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-1 shrink-0">
              <button
                type="button"
                onClick={createNewSession}
                title="Start a new chat"
                className="w-8 h-8 rounded-lg hover:bg-teal-700 text-teal-100 hover:text-white flex items-center justify-center transition-colors cursor-pointer"
              >
                <Plus className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => setIsOpen(false)}
                title="Close Assistant"
                className="w-8 h-8 rounded-lg hover:bg-teal-700 text-teal-100 hover:text-white flex items-center justify-center transition-colors cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
          </div>

          {/* Messages Scroll Area */}
          <div className="flex-1 overflow-y-auto p-3.5 space-y-3 bg-slate-50/70">
            {messages.map((msg) => (
              <MessageBubble
                key={msg.id}
                message={msg}
                onSelectOption={handlePromptSelect}
              />
            ))}

            {/* Suggested Prompts if starting a conversation */}
            {messages.length <= 1 && (
              <div className="pt-2 pb-2">
                <div className="text-[11px] font-bold uppercase tracking-wider text-slate-400 mb-2">
                  Try asking for
                </div>
                <PromptChips
                  options={SUGGESTED_PROMPTS.map((p) => p.query)}
                  onSelect={handlePromptSelect}
                />
              </div>
            )}

            {/* AI Typing / Searching Indicator */}
            {isLoading && (
              <div className="flex items-center gap-2.5 mb-2">
                <div className="w-7 h-7 rounded-lg bg-teal-700 text-white flex items-center justify-center shrink-0 shadow-xs">
                  <Sparkles className="w-3.5 h-3.5 text-amber-300 animate-pulse" />
                </div>
                <div className="p-2.5 px-3 bg-white border border-slate-200/90 rounded-2xl text-xs text-slate-600 flex items-center gap-2 shadow-xs">
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-teal-700" />
                  <span>Searching live inventory & matching items...</span>
                </div>
              </div>
            )}

            {/* Error Message */}
            {error && (
              <div className="p-2.5 bg-rose-50 border border-rose-200 rounded-xl text-xs text-rose-800 flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
                  <span>{error}</span>
                </div>
              </div>
            )}

            <div ref={messagesEndRef} />
          </div>

          {/* Bottom Chat Input Bar */}
          <div className="p-3 bg-white border-t border-slate-200/90 shrink-0">
            <form onSubmit={handleSubmit} className="relative flex items-center">
              <input
                type="text"
                value={inputText}
                onChange={(e) => setInputText(e.target.value)}
                disabled={isLoading}
                placeholder={
                  selectedStore
                    ? `Ask anything at ${selectedStore.name}...`
                    : "Ask for groceries, recipes, or items..."
                }
                className="w-full h-10 pl-3.5 pr-11 bg-slate-50 border border-slate-200 rounded-xl text-xs sm:text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-teal-600 focus:bg-white transition-all disabled:opacity-60"
              />

              <button
                type="submit"
                disabled={isLoading || !inputText.trim()}
                className="absolute right-1.5 w-7 h-7 rounded-lg bg-teal-700 hover:bg-teal-800 text-white flex items-center justify-center transition-all disabled:opacity-30 disabled:hover:bg-teal-700 shadow-xs active:scale-95 cursor-pointer"
                aria-label="Send query"
              >
                {isLoading ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Send className="w-3.5 h-3.5" />
                )}
              </button>
            </form>
          </div>
        </div>
      )}
    </>
  );
}

