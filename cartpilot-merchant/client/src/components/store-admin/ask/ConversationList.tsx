import React from "react";
import { Plus, MessageSquare, Trash2, Clock } from "lucide-react";

export interface ConversationItem {
  id: string;
  title: string;
  created_at: string;
  last_at: string;
}

interface ConversationListProps {
  conversations: ConversationItem[];
  activeId: string | null;
  onSelect: (id: string) => void;
  onNewChat: () => void;
  onDelete: (id: string, e: React.MouseEvent) => void;
}

export function ConversationList({
  conversations,
  activeId,
  onSelect,
  onNewChat,
  onDelete,
}: ConversationListProps) {
  const formatTime = (isoString?: string) => {
    if (!isoString) return "";
    try {
      const d = new Date(isoString);
      return d.toLocaleDateString("en-IN", { month: "short", day: "numeric" });
    } catch {
      return "";
    }
  };

  return (
    <div className="flex flex-col h-full bg-slate-50/70 border-r border-slate-200/80">
      {/* New Chat Header */}
      <div className="p-3 border-b border-slate-200/80">
        <button
          type="button"
          onClick={onNewChat}
          className="w-full flex items-center justify-center gap-2 h-9 px-3 rounded-xl bg-teal-700 hover:bg-teal-800 text-white text-xs font-bold shadow-2xs transition-all active:scale-98"
        >
          <Plus className="w-4 h-4" />
          <span>New Chat</span>
        </button>
      </div>

      {/* Conversations List */}
      <div className="flex-1 overflow-y-auto p-2 space-y-1">
        {conversations.length === 0 ? (
          <div className="py-8 text-center text-xs text-slate-400">
            <MessageSquare className="w-6 h-6 text-slate-300 mx-auto mb-1.5" />
            <span>No previous chats</span>
          </div>
        ) : (
          conversations.map((conv) => {
            const isActive = conv.id === activeId;
            return (
              <div
                key={conv.id}
                onClick={() => onSelect(conv.id)}
                className={`group flex items-center justify-between px-3 py-2.5 rounded-xl text-xs cursor-pointer transition-all ${
                  isActive
                    ? "bg-white text-teal-900 font-bold shadow-2xs border border-teal-200"
                    : "text-slate-700 hover:bg-white/80 hover:text-slate-900 font-medium"
                }`}
              >
                <div className="flex items-center gap-2 min-w-0 flex-1 pr-1">
                  <MessageSquare
                    className={`w-3.5 h-3.5 shrink-0 ${
                      isActive ? "text-teal-700" : "text-slate-400 group-hover:text-slate-600"
                    }`}
                  />
                  <div className="min-w-0 flex-1">
                    <div className="truncate">{conv.title}</div>
                    <div className="text-[10px] text-slate-400 flex items-center gap-1 font-normal">
                      <Clock className="w-2.5 h-2.5" />
                      <span>{formatTime(conv.last_at || conv.created_at)}</span>
                    </div>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={(e) => onDelete(conv.id, e)}
                  className="opacity-0 group-hover:opacity-100 p-1 text-slate-400 hover:text-rose-600 transition-all rounded hover:bg-slate-100"
                  title="Delete chat"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
