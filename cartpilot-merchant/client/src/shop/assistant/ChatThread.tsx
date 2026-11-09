import React, { useState, useRef, useEffect } from "react";
import { Send, Sparkles, Loader2, RefreshCw, AlertCircle } from "lucide-react";
import type { AssistantMessage } from "./useAssistantSession";
import { MessageBubble } from "./MessageBubble";
import { PromptChips } from "./PromptChips";
import { SUGGESTED_PROMPTS } from "../config/prompts";
import { StoreSelector } from "../components/store/StoreSelector";
import { useStoreSelection } from "../hooks/useStoreSelection";

interface ChatThreadProps {
  messages: AssistantMessage[];
  isLoading: boolean;
  error: string | null;
  onSendMessage: (text: string) => void;
  onRetry?: () => void;
}

export function ChatThread({
  messages,
  isLoading,
  error,
  onSendMessage,
  onRetry,
}: ChatThreadProps) {
  const [inputText, setInputText] = useState("");
  const { selectedStore } = useStoreSelection();
  const messagesEndRef = useRef<HTMLDivElement>(null);

  // Auto-scroll to bottom when messages or loading changes
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, isLoading]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const text = inputText.trim();
    if (!text || isLoading) return;
    setInputText("");
    onSendMessage(text);
  };

  const handlePromptSelect = (promptQuery: string) => {
    onSendMessage(promptQuery);
  };

  return (
    <div className="flex-1 flex flex-col bg-slate-50/50 rounded-2xl border border-slate-200/90 overflow-hidden shadow-xs h-[calc(100vh-140px)]">
      {/* Top Context Bar: Store Chip */}
      <div className="px-4 py-2.5 bg-white border-b border-slate-200/80 flex items-center justify-between gap-3">
        <div className="flex items-center gap-2 text-xs text-slate-600 font-medium">
          <span>Shopping context:</span>
          <StoreSelector />
        </div>

        <div className="flex items-center gap-1.5 text-[11px] text-teal-800 font-semibold bg-teal-50 px-2.5 py-1 rounded-full border border-teal-200/80">
          <Sparkles className="w-3.5 h-3.5 text-amber-500" />
          <span>Real-time Inventory</span>
        </div>
      </div>

      {/* Messages Scroll Area */}
      <div className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-4">
        {messages.map((msg) => (
          <MessageBubble
            key={msg.id}
            message={msg}
            onSelectOption={handlePromptSelect}
          />
        ))}

        {/* Suggested Prompts if chat is just starting */}
        {messages.length <= 1 && (
          <div className="pt-2 pb-4">
            <div className="text-xs font-bold uppercase tracking-wider text-slate-400 mb-2.5">
              Suggested queries
            </div>
            <PromptChips
              options={SUGGESTED_PROMPTS.map((p) => p.query)}
              onSelect={handlePromptSelect}
            />
          </div>
        )}

        {/* Typing Indicator */}
        {isLoading && (
          <div className="flex items-center gap-3 mb-4">
            <div className="w-8 h-8 rounded-xl bg-teal-700 text-white flex items-center justify-center shrink-0 shadow-xs">
              <Sparkles className="w-4 h-4 text-amber-300 animate-pulse" />
            </div>
            <div className="p-3.5 bg-white border border-slate-200/90 rounded-2xl text-xs text-slate-500 flex items-center gap-2 shadow-xs">
              <Loader2 className="w-3.5 h-3.5 animate-spin text-teal-700" />
              <span>Checking live inventory & building recommendations...</span>
            </div>
          </div>
        )}

        {/* Error banner */}
        {error && (
          <div className="p-3 bg-rose-50 border border-rose-200 rounded-xl text-xs text-rose-800 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
              <span>{error}</span>
            </div>
            {onRetry && (
              <button
                type="button"
                onClick={onRetry}
                className="px-2.5 py-1 bg-white border border-rose-300 text-rose-700 font-semibold rounded-md hover:bg-rose-100/50 flex items-center gap-1 shrink-0"
              >
                <RefreshCw className="w-3 h-3" />
                <span>Retry</span>
              </button>
            )}
          </div>
        )}

        <div ref={messagesEndRef} />
      </div>

      {/* Bottom Sticky Input Bar */}
      <div className="p-3 sm:p-4 bg-white border-t border-slate-200/80">
        <form onSubmit={handleSubmit} className="relative flex items-center">
          <input
            type="text"
            value={inputText}
            onChange={(e) => setInputText(e.target.value)}
            disabled={isLoading}
            placeholder={
              selectedStore
                ? `Ask anything at ${selectedStore.name}...`
                : "Ask for groceries, recipes, or items near you..."
            }
            className="w-full h-11 pl-4 pr-12 bg-slate-50 border border-slate-200 rounded-xl text-xs sm:text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-teal-600 focus:bg-white transition-all disabled:opacity-60"
          />

          <button
            type="submit"
            disabled={isLoading || !inputText.trim()}
            className="absolute right-2 w-8 h-8 rounded-lg bg-teal-700 hover:bg-teal-800 text-white flex items-center justify-center transition-all disabled:opacity-30 disabled:hover:bg-teal-700 shadow-sm active:scale-95"
            aria-label="Send message"
          >
            {isLoading ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <Send className="w-4 h-4" />
            )}
          </button>
        </form>
      </div>
    </div>
  );
}
