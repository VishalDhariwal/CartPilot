import React from "react";
import { Sparkles } from "lucide-react";

interface PromptChipsProps {
  question?: string;
  options: string[];
  onSelect?: (option: string) => void;
  className?: string;
}

export function PromptChips({
  question,
  options,
  onSelect,
  className = "",
}: PromptChipsProps) {
  if (!options || options.length === 0) return null;

  return (
    <div className={`space-y-2 ${className}`}>
      {question && (
        <div className="text-xs font-semibold text-slate-700 flex items-center gap-1.5">
          <Sparkles className="w-3.5 h-3.5 text-amber-500" />
          <span>{question}</span>
        </div>
      )}

      <div className="flex flex-wrap gap-1.5">
        {options.map((opt, i) => (
          <button
            key={i}
            type="button"
            onClick={() => onSelect && onSelect(opt)}
            className="px-3 py-1.5 rounded-full text-xs font-medium bg-white hover:bg-teal-50 hover:text-teal-900 border border-slate-200/90 text-slate-700 transition-all shadow-2xs active:scale-95 text-left"
          >
            {opt}
          </button>
        ))}
      </div>
    </div>
  );
}
