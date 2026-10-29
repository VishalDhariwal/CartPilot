import React, { useState } from "react";
import { ThumbsUp, ThumbsDown, User, Sparkles, Send, Check } from "lucide-react";
import { HowComputed } from "./HowComputed";
import { ResultTable, type TableColumn } from "./ResultTable";
import { ResultChart } from "./ResultChart";
import { platformApi } from "@/lib/api/platform";
import { toast } from "sonner";

export interface MessageTurn {
  id: string;
  sender: "user" | "assistant";
  question: string;
  answer?: {
    text: string;
    big_value?: string | null;
    language?: string;
  };
  table?: {
    columns: TableColumn[];
    rows: Record<string, any>[];
  } | null;
  chart?: {
    type: string;
    x: string;
    y: string;
  } | null;
  clarify?: {
    question: string;
    options: string[];
  } | null;
  how?: {
    plan: string;
    views_used: string[];
    row_count: number;
    truncated?: boolean;
    duration_ms: number;
    source: "rules" | "ai" | string;
    sql?: string | null;
  };
  action?: any;
  suggestions?: string[];
  helpful?: boolean | null;
  timestamp?: string;
}

interface AnswerCardProps {
  message: MessageTurn;
  storeId: string;
  onSuggestionClick?: (question: string) => void;
}

export function AnswerCard({ message, storeId, onSuggestionClick }: AnswerCardProps) {
  const [helpfulState, setHelpfulState] = useState<boolean | null>(message.helpful ?? null);
  const [feedbackNoteOpen, setFeedbackNoteOpen] = useState(false);
  const [feedbackNote, setFeedbackNote] = useState("");
  const [submittingFeedback, setSubmittingFeedback] = useState(false);

  const handleFeedback = async (isHelpful: boolean) => {
    setHelpfulState(isHelpful);
    if (!isHelpful) {
      setFeedbackNoteOpen(true);
    } else {
      try {
        await platformApi.submitCopilotFeedback(storeId, message.id, true);
        toast.success("Thank you for your feedback!");
      } catch (err) {
        // silent
      }
    }
  };

  const submitNote = async () => {
    setSubmittingFeedback(true);
    try {
      await platformApi.submitCopilotFeedback(storeId, message.id, false, feedbackNote);
      toast.success("Feedback submitted!");
      setFeedbackNoteOpen(false);
    } catch (err: any) {
      toast.error(err.message || "Failed to submit note.");
    } finally {
      setSubmittingFeedback(false);
    }
  };

  return (
    <div className="space-y-3.5 my-4">
      {/* 1. User Question Bubble */}
      <div className="flex justify-end items-end gap-2">
        <div className="max-w-[85%] sm:max-w-[70%] bg-teal-800 text-white rounded-2xl rounded-br-xs px-4 py-2.5 text-sm font-medium shadow-xs leading-relaxed">
          {message.question}
        </div>
        <div className="w-7 h-7 rounded-full bg-slate-200 text-slate-600 grid place-items-center text-xs shrink-0 font-bold">
          <User className="w-3.5 h-3.5" />
        </div>
      </div>

      {/* 2. Assistant Response Bubble */}
      <div className="flex justify-start items-start gap-2.5">
        <div className="w-7 h-7 rounded-xl bg-gradient-to-br from-teal-700 to-emerald-800 text-white grid place-items-center text-xs shrink-0 shadow-xs mt-0.5">
          <Sparkles className="w-3.5 h-3.5 text-teal-200" />
        </div>

        <div className="flex-1 min-w-0 max-w-[95%] sm:max-w-[85%] space-y-2">
          <div className="bg-white rounded-2xl rounded-tl-xs border border-slate-200/90 p-4 shadow-xs space-y-3">
            {/* Big Value Display */}
            {message.answer?.big_value && (
              <div className="space-y-1">
                <div className="font-display text-3xl sm:text-4xl font-extrabold text-teal-800 tracking-tight">
                  {message.answer.big_value}
                </div>
                <div className="text-xs font-semibold text-slate-600">
                  {message.answer.text}
                </div>
              </div>
            )}

            {/* Prose Answer Line (if not just single value) */}
            {(!message.answer?.big_value || message.table) && message.answer?.text && (
              <div className="text-sm font-medium text-slate-800 leading-relaxed">
                {message.answer.text}
              </div>
            )}

            {/* Clarification Options */}
            {message.clarify && (
              <div className="space-y-2 pt-1">
                <div className="text-xs font-bold text-teal-900">
                  {message.clarify.question}
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {message.clarify.options.map((opt) => (
                    <button
                      key={opt}
                      type="button"
                      onClick={() => onSuggestionClick?.(opt)}
                      className="px-3 py-1.5 rounded-xl border border-teal-300 bg-teal-50 text-teal-900 hover:bg-teal-100 transition-colors text-xs font-bold"
                    >
                      {opt}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* Chart */}
            {message.chart && message.table && (
              <ResultChart chart={message.chart} rows={message.table.rows} />
            )}

            {/* Table */}
            {message.table && message.table.rows && (
              <ResultTable columns={message.table.columns} rows={message.table.rows} />
            )}

            {/* How Computed Section & SQL Viewer */}
            <HowComputed
              how={
                message.how || {
                  plan: "Query result derived from database views.",
                  views_used: ["Shop Records"],
                  row_count: message.table?.rows?.length || 1,
                  duration_ms: 10,
                  source: "rules",
                  sql: null,
                }
              }
            />

            {/* Feedback Footer */}
            <div className="flex items-center justify-between pt-2 border-t border-slate-100 text-xs text-slate-400">
              <div className="flex items-center gap-1.5">
                <span>Was this helpful?</span>
                <button
                  type="button"
                  onClick={() => handleFeedback(true)}
                  className={`p-1 rounded hover:bg-slate-100 transition-colors ${
                    helpfulState === true ? "text-emerald-600 font-bold" : "text-slate-400"
                  }`}
                  title="Helpful"
                >
                  <ThumbsUp className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => handleFeedback(false)}
                  className={`p-1 rounded hover:bg-slate-100 transition-colors ${
                    helpfulState === false ? "text-rose-600 font-bold" : "text-slate-400"
                  }`}
                  title="Not helpful"
                >
                  <ThumbsDown className="w-3.5 h-3.5" />
                </button>
              </div>

              {message.how?.source && (
                <span className="text-[10px] text-slate-400 font-mono">
                  {message.how.source === "rules" ? "Quick intent" : "PostgreSQL view"}
                </span>
              )}
            </div>

            {/* Negative Feedback Note Input */}
            {feedbackNoteOpen && (
              <div className="mt-2 p-2.5 rounded-xl bg-slate-50 border border-slate-200 space-y-2">
                <div className="text-xs font-semibold text-slate-700">What went wrong with this answer?</div>
                <input
                  type="text"
                  placeholder="e.g. Wrong items included, incorrect numbers..."
                  value={feedbackNote}
                  onChange={(e) => setFeedbackNote(e.target.value)}
                  className="w-full h-8 px-2.5 rounded-lg border border-slate-200 bg-white text-xs text-slate-800 placeholder:text-slate-400 focus:outline-teal-600"
                />
                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setFeedbackNoteOpen(false)}
                    className="px-2.5 py-1 text-xs text-slate-500 hover:text-slate-700"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={submitNote}
                    disabled={submittingFeedback}
                    className="px-3 py-1 bg-teal-700 hover:bg-teal-800 text-white rounded-lg text-xs font-bold shadow-2xs"
                  >
                    {submittingFeedback ? "Saving..." : "Submit"}
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Follow-up Suggestions Chips */}
          {message.suggestions && message.suggestions.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 pt-1 pl-1">
              <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider mr-1">Follow up:</span>
              {message.suggestions.map((sug) => (
                <button
                  key={sug}
                  type="button"
                  onClick={() => onSuggestionClick?.(sug)}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-200/90 bg-white hover:bg-teal-50 hover:border-teal-200 hover:text-teal-900 text-xs font-medium text-slate-600 shadow-2xs transition-all active:scale-95"
                >
                  <Sparkles className="w-2.5 h-2.5 text-teal-600" />
                  <span>{sug}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
