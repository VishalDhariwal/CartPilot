import React from "react";
import { Link } from "wouter";
import { Sparkles } from "lucide-react";

export function AskSheet({
  storeId,
}: {
  storeId: string | null;
}) {
  return (
    <Link
      href="/store-admin/ask"
      className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-teal-200 bg-teal-50 text-teal-800 hover:bg-teal-100 transition-colors text-xs font-bold"
      title="Ask CartPilot AI assistant"
      aria-label="Ask assistant"
    >
      <Sparkles className="w-3.5 h-3.5 text-teal-600" />
      <span>Ask</span>
    </Link>
  );
}
