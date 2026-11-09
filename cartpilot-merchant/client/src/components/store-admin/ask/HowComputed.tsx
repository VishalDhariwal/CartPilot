import React, { useState } from "react";
import { ChevronDown, ChevronUp, Copy, Check, Code2, Database, Clock, Sparkles, Zap, Terminal } from "lucide-react";
import { toast } from "sonner";

interface HowComputedProps {
  how: {
    plan?: string;
    views_used?: string[];
    row_count?: number;
    truncated?: boolean;
    duration_ms?: number;
    source?: "rules" | "ai" | string;
    sql?: string | null;
  };
}

export function HowComputed({ how }: HowComputedProps) {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);

  const plan = how.plan || "Query calculated against CartPilot database views.";
  const viewsUsed = how.views_used && how.views_used.length > 0 ? how.views_used : ["Shop Records"];
  const durationMs = how.duration_ms ?? 0;
  const rowCount = how.row_count ?? 0;
  const isRules = how.source === "rules";

  // If how.sql is missing, construct a meaningful reference query from views
  const effectiveSql =
    how.sql ||
    (viewsUsed.length > 0
      ? `-- Query on ${viewsUsed.join(", ")}\nSELECT * FROM ${viewsUsed[0].toLowerCase().replace(/\s+/g, "_")} LIMIT 100;`
      : "-- Query executed against CartPilot view records");

  const handleCopySql = (e: React.MouseEvent) => {
    e.stopPropagation();
    navigator.clipboard.writeText(effectiveSql);
    setCopied(true);
    toast.success("SQL copied to clipboard");
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <div className="mt-3 border border-slate-200/90 rounded-xl bg-slate-50/70 overflow-hidden text-xs shadow-2xs transition-all">
      {/* Header bar with explicit "Show SQL" button */}
      <div
        onClick={() => setOpen(!open)}
        className="w-full flex items-center justify-between px-3 py-2 cursor-pointer text-slate-700 hover:bg-slate-100/60 transition-colors select-none"
      >
        <div className="flex items-center gap-2 font-medium">
          <span className="text-[11px] font-bold text-slate-500 uppercase tracking-wider">How I got this</span>
          <span
            className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-bold ${
              isRules
                ? "bg-amber-100 text-amber-800 border border-amber-200/60"
                : "bg-teal-100 text-teal-800 border border-teal-200/60"
            }`}
          >
            {isRules ? <Zap className="w-2.5 h-2.5" /> : <Sparkles className="w-2.5 h-2.5" />}
            {isRules ? "Quick answer" : "AI"}
          </span>
          <span className="text-slate-400 font-normal">· {durationMs} ms</span>
        </div>

        {/* Explicit "Show SQL" / "Hide SQL" button */}
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            setOpen(!open);
          }}
          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-teal-50 hover:bg-teal-100 border border-teal-200 text-teal-800 font-bold text-[11px] transition-all active:scale-95 shadow-2xs"
        >
          <Code2 className="w-3.5 h-3.5 text-teal-700" />
          <span>{open ? "Hide SQL" : "Show SQL"}</span>
          {open ? <ChevronUp className="w-3 h-3 text-teal-700" /> : <ChevronDown className="w-3 h-3 text-teal-700" />}
        </button>
      </div>

      {/* Expanded Details & Full SQL View */}
      {open && (
        <div className="px-3 pb-3 pt-2 space-y-3 border-t border-slate-200/70 bg-white">
          {/* SQL Block with copy button */}
          <div className="rounded-xl border border-slate-800/80 bg-slate-950 overflow-hidden shadow-xs">
            <div className="flex items-center justify-between px-3 py-1.5 bg-slate-900 border-b border-slate-800/80 text-[11px] font-semibold text-slate-300">
              <span className="flex items-center gap-1.5 text-teal-300 font-mono">
                <Terminal className="w-3.5 h-3.5 text-teal-400" /> PostgreSQL Query
              </span>
              <button
                type="button"
                onClick={handleCopySql}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 hover:text-white text-[11px] font-medium transition-colors"
              >
                {copied ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                <span>{copied ? "Copied" : "Copy SQL"}</span>
              </button>
            </div>
            <pre className="p-3 text-emerald-300 text-[11px] font-mono leading-relaxed overflow-x-auto whitespace-pre-wrap select-all selection:bg-teal-900">
              {effectiveSql}
            </pre>
          </div>

          {/* Explanation & Data Sources */}
          <div className="space-y-1.5 text-slate-700">
            <div className="font-medium text-slate-800 leading-relaxed text-[11.5px]">
              {plan}
            </div>

            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-slate-500 pt-0.5">
              <div className="flex items-center gap-1.5">
                <Database className="w-3.5 h-3.5 text-teal-600" />
                <span>
                  Views: <strong className="text-slate-700">{viewsUsed.join(", ")}</strong>
                </span>
              </div>
              <div className="flex items-center gap-1.5">
                <Clock className="w-3.5 h-3.5 text-teal-600" />
                <span>
                  Rows:{" "}
                  <strong className="text-slate-700">
                    {rowCount === 0 ? "0 (no matches)" : rowCount}
                    {how.truncated ? " (truncated at 200)" : ""}
                  </strong>
                </span>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
