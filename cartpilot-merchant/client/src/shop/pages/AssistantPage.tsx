import React, { useState } from "react";
import { Link, useLocation } from "wouter";
import {
  Sparkles,
  Plus,
  MessageSquare,
  Trash2,
  ShoppingBag,
  Sheet as SheetIcon,
  ChevronLeft,
} from "lucide-react";
import { useAssistantSession } from "../assistant/useAssistantSession";
import { ChatThread } from "../assistant/ChatThread";
import { AssistantCartPanel } from "../assistant/AssistantCartPanel";
import { useCart } from "@/contexts/CartContext";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";

export function AssistantPage() {
  const [location] = useLocation();
  const searchParams = new URLSearchParams(window.location.search);
  const initialQuery = searchParams.get("q") || "";

  const {
    sessions,
    activeSessionId,
    activeSession,
    setActiveSessionId,
    createNewSession,
    deleteSession,
    sendMessage,
    isLoading,
    error,
  } = useAssistantSession(initialQuery);

  const { itemCount } = useCart();
  const [mobileSessionsOpen, setMobileSessionsOpen] = useState(false);
  const [mobileCartOpen, setMobileCartOpen] = useState(false);

  return (
    <div className="max-w-7xl mx-auto px-2 sm:px-4 lg:px-6 py-3 sm:py-4">
      {/* Mobile top tool strip */}
      <div className="md:hidden flex items-center justify-between gap-2 mb-2 bg-white p-2 rounded-xl border border-slate-200">
        {/* Sessions Sheet Trigger */}
        <Sheet open={mobileSessionsOpen} onOpenChange={setMobileSessionsOpen}>
          <SheetTrigger asChild>
            <button
              type="button"
              className="px-2.5 py-1.5 rounded-lg border border-slate-200 bg-slate-50 text-slate-700 font-bold text-xs flex items-center gap-1.5"
            >
              <MessageSquare className="w-3.5 h-3.5" />
              <span>Chats ({sessions.length})</span>
            </button>
          </SheetTrigger>
          <SheetContent side="left" className="w-72 bg-white p-4">
            <SheetHeader className="pb-3 border-b border-slate-100">
              <SheetTitle className="text-sm font-bold">Shopping Chats</SheetTitle>
            </SheetHeader>
            <div className="pt-3 space-y-2">
              <button
                type="button"
                onClick={() => {
                  createNewSession();
                  setMobileSessionsOpen(false);
                }}
                className="w-full py-2 px-3 rounded-xl bg-teal-700 text-white font-bold text-xs flex items-center justify-center gap-1.5"
              >
                <Plus className="w-4 h-4" />
                <span>New Shopping Chat</span>
              </button>

              <div className="space-y-1 max-h-[70vh] overflow-y-auto pt-2">
                {sessions.map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() => {
                      setActiveSessionId(s.id);
                      setMobileSessionsOpen(false);
                    }}
                    className={`w-full p-2.5 rounded-lg text-left text-xs font-medium flex items-center justify-between ${
                      s.id === activeSessionId
                        ? "bg-teal-50 text-teal-900 font-bold"
                        : "hover:bg-slate-50 text-slate-700"
                    }`}
                  >
                    <span className="truncate pr-2">{s.title}</span>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        deleteSession(s.id);
                      }}
                      className="text-slate-400 hover:text-rose-600 p-1"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </button>
                ))}
              </div>
            </div>
          </SheetContent>
        </Sheet>

        {/* Live Cart Sheet Trigger */}
        <Sheet open={mobileCartOpen} onOpenChange={setMobileCartOpen}>
          <SheetTrigger asChild>
            <button
              type="button"
              className="px-2.5 py-1.5 rounded-lg bg-teal-700 text-white font-bold text-xs flex items-center gap-1.5"
            >
              <ShoppingBag className="w-3.5 h-3.5" />
              <span>Cart ({itemCount})</span>
            </button>
          </SheetTrigger>
          <SheetContent side="right" className="w-80 bg-white p-0">
            <div className="p-4 h-full">
              <AssistantCartPanel />
            </div>
          </SheetContent>
        </Sheet>
      </div>

      {/* 3-Column Layout */}
      <div className="flex gap-4 items-start">
        {/* Left Column (Desktop 240px): Sessions */}
        <aside className="w-60 shrink-0 bg-white border border-slate-200/90 rounded-2xl p-3.5 space-y-3.5 shadow-xs hidden md:flex flex-col h-[calc(100vh-140px)] sticky top-20">
          <button
            type="button"
            onClick={createNewSession}
            className="w-full py-2.5 px-3 rounded-xl bg-teal-700 hover:bg-teal-800 text-white font-bold text-xs flex items-center justify-center gap-1.5 transition-colors shadow-xs active:scale-98"
          >
            <Plus className="w-4 h-4 stroke-[2.5]" />
            <span>New Shopping Chat</span>
          </button>

          <div className="flex-1 overflow-y-auto space-y-1 pr-1 text-xs divide-y divide-slate-100">
            {sessions.map((s) => {
              const isActive = s.id === activeSessionId;
              return (
                <div
                  key={s.id}
                  onClick={() => setActiveSessionId(s.id)}
                  className={`group p-2.5 rounded-xl cursor-pointer flex items-center justify-between transition-colors pt-3 first:pt-2.5 ${
                    isActive
                      ? "bg-teal-50 text-teal-950 font-bold border border-teal-200/60"
                      : "hover:bg-slate-50 text-slate-700"
                  }`}
                >
                  <div className="flex items-center gap-2 min-w-0 pr-2">
                    <MessageSquare className="w-3.5 h-3.5 text-teal-700 shrink-0" />
                    <span className="truncate">{s.title}</span>
                  </div>

                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      deleteSession(s.id);
                    }}
                    className="opacity-0 group-hover:opacity-100 text-slate-400 hover:text-rose-600 transition-opacity p-0.5"
                    aria-label="Delete session"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              );
            })}
          </div>

          <div className="pt-2 border-t border-slate-100 text-[11px] text-slate-400 text-center">
            Last 20 sessions saved locally
          </div>
        </aside>

        {/* Center Column: Chat Thread */}
        <div className="flex-1 min-w-0">
          <ChatThread
            messages={activeSession ? activeSession.messages : []}
            isLoading={isLoading}
            error={error}
            onSendMessage={sendMessage}
            onRetry={() => {
              const last = activeSession?.messages.filter((m) => m.role === "user").slice(-1)[0];
              if (last) sendMessage(last.content);
            }}
          />
        </div>

        {/* Right Column (Desktop 320px): Live Shared Cart */}
        <div className="hidden lg:block">
          <AssistantCartPanel />
        </div>
      </div>
    </div>
  );
}
