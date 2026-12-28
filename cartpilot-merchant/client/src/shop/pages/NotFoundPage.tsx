import React from "react";
import { Link } from "wouter";
import { SearchX, Sparkles, Home } from "lucide-react";
import { SearchBox } from "../components/search/SearchBox";
import { useAuth } from "@/contexts/AuthContext";

export function NotFoundPage() {
  const { isAuthenticated } = useAuth();

  return (
    <div className="max-w-2xl mx-auto px-4 py-16 sm:py-24 text-center space-y-6">
      <div className="w-16 h-16 rounded-2xl bg-teal-50 border border-teal-100 flex items-center justify-center text-teal-800 mx-auto">
        <SearchX className="w-8 h-8" />
      </div>

      <div className="space-y-2">
        <span className="text-xs font-bold uppercase tracking-wider text-teal-800 bg-teal-50 px-2.5 py-1 rounded-full">
          404 Not Found
        </span>
        <h1 className="text-2xl sm:text-3xl font-black text-slate-900 tracking-tight">
          Page Not Found
        </h1>
        <p className="text-xs sm:text-sm text-slate-500 max-w-md mx-auto leading-relaxed">
          The page or product you're looking for doesn't exist or may have been moved.{" "}
          {isAuthenticated
            ? "Try searching for it or ask our shopping assistant."
            : "Try searching for what you need below."}
        </p>
      </div>

      {/* Search box */}
      <div className="max-w-md mx-auto">
        <SearchBox placeholder="Search groceries, categories, or stores..." />
      </div>

      <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
        <Link
          href="/"
          className="px-5 py-2.5 rounded-xl bg-teal-700 hover:bg-teal-800 text-white font-bold text-xs transition-colors shadow-sm inline-flex items-center gap-2"
        >
          <Home className="w-4 h-4" />
          <span>Go to Homepage</span>
        </Link>

        {isAuthenticated && (
          <Link
            href="/assistant"
            className="px-5 py-2.5 rounded-xl border border-slate-300 text-slate-700 font-bold text-xs hover:bg-slate-50 transition-colors inline-flex items-center gap-2"
          >
            <Sparkles className="w-4 h-4 text-amber-500" />
            <span>Ask the Assistant</span>
          </Link>
        )}
      </div>
    </div>
  );
}
