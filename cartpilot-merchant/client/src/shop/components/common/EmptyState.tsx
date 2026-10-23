import React from "react";
import { Link } from "wouter";
import { SearchX, Sparkles } from "lucide-react";

interface EmptyStateAction {
  label: string;
  onClick?: () => void;
  href?: string;
  variant?: "primary" | "secondary" | "outline";
}

interface EmptyStateProps {
  title: string;
  description?: string;
  icon?: React.ReactNode;
  action?: EmptyStateAction;
  secondaryAction?: EmptyStateAction;
  className?: string;
}

export function EmptyState({
  title,
  description,
  icon,
  action,
  secondaryAction,
  className = "",
}: EmptyStateProps) {
  const renderAction = (act: EmptyStateAction, isSecondary = false) => {
    const baseClasses =
      "inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-lg text-sm font-semibold transition-all shadow-sm";
    const variantClasses = isSecondary
      ? "bg-white border border-slate-300 text-slate-700 hover:bg-slate-50 hover:border-slate-400"
      : "bg-teal-700 hover:bg-teal-800 text-white shadow-teal-700/20";

    const content = (
      <>
        {act.label.toLowerCase().includes("assistant") && (
          <Sparkles className="w-4 h-4 text-amber-400 animate-pulse" />
        )}
        <span>{act.label}</span>
      </>
    );

    if (act.href) {
      return (
        <Link href={act.href} className={`${baseClasses} ${variantClasses}`}>
          {content}
        </Link>
      );
    }

    return (
      <button
        type="button"
        onClick={act.onClick}
        className={`${baseClasses} ${variantClasses}`}
      >
        {content}
      </button>
    );
  };

  return (
    <div
      className={`flex flex-col items-center justify-center text-center p-8 md:p-12 bg-white rounded-2xl border border-slate-200/80 max-w-lg mx-auto ${className}`}
    >
      <div className="w-16 h-16 rounded-2xl bg-teal-50 border border-teal-100 flex items-center justify-center text-teal-700 mb-4 shadow-sm">
        {icon || <SearchX className="w-8 h-8 text-teal-700" />}
      </div>

      <h3 className="text-lg md:text-xl font-bold text-slate-900 tracking-tight mb-2">
        {title}
      </h3>

      {description && (
        <p className="text-sm text-slate-600 max-w-md mb-6 leading-relaxed">
          {description}
        </p>
      )}

      {(action || secondaryAction) && (
        <div className="flex flex-wrap items-center justify-center gap-3 w-full">
          {action && renderAction(action, false)}
          {secondaryAction && renderAction(secondaryAction, true)}
        </div>
      )}
    </div>
  );
}
