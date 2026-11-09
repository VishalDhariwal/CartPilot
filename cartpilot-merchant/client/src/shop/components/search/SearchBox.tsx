import React, { useState, useEffect, useRef } from "react";
import { useLocation } from "wouter";
import { Search, X, Package, Tag, Layers, Store, ArrowRight, Loader2 } from "lucide-react";
import { useDebounce } from "../../hooks/useDebounce";
import { getAutocompleteSuggestions } from "../../api/market";
import { useCustomerLocation } from "../../hooks/useCustomerLocation";
import type { AutocompleteSuggestion } from "../../api/types";

interface SearchBoxProps {
  initialQuery?: string;
  placeholder?: string;
  className?: string;
}

export function SearchBox({
  initialQuery = "",
  placeholder = "Search groceries, milk, fruits, brands or stores...",
  className = "",
}: SearchBoxProps) {
  const [, setLocation] = useLocation();
  const { location } = useCustomerLocation();
  const [query, setQuery] = useState(initialQuery);
  const [suggestions, setSuggestions] = useState<AutocompleteSuggestion[]>([]);
  const [isOpen, setIsOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [selectedIndex, setSelectedIndex] = useState<number>(-1);
  const containerRef = useRef<HTMLDivElement>(null);

  const debouncedQuery = useDebounce(query, 200);

  // Sync external initialQuery if updated
  useEffect(() => {
    setQuery(initialQuery);
  }, [initialQuery]);

  // Fetch suggestions
  useEffect(() => {
    const q = debouncedQuery.trim();
    if (q.length < 2) {
      setSuggestions([]);
      setIsOpen(false);
      return;
    }

    setLoading(true);
    getAutocompleteSuggestions(q, {
      lat: location.lat,
      lng: location.lng,
      limit: 8,
    })
      .then((res) => {
        setSuggestions(res.suggestions || []);
        setIsOpen((res.suggestions || []).length > 0);
        setSelectedIndex(-1);
      })
      .catch(() => {
        setSuggestions([]);
      })
      .finally(() => {
        setLoading(false);
      });
  }, [debouncedQuery, location.lat, location.lng]);

  // Close on outside click
  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setIsOpen(false);
      }
    };
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  const handleSelectSuggestion = (s: AutocompleteSuggestion) => {
    setIsOpen(false);
    if (s.type === "product") {
      setLocation(`/p/${s.id_or_slug}`);
    } else if (s.type === "category") {
      setLocation(`/c/${s.id_or_slug}`);
    } else if (s.type === "brand") {
      setLocation(`/search?brand=${encodeURIComponent(s.id_or_slug)}`);
    } else if (s.type === "store") {
      setLocation(`/s/${s.id_or_slug}`);
    } else if (s.type === "recipe") {
      const qVal = s.id_or_slug || "biryani";
      setQuery(qVal);
      setLocation(`/search?q=${encodeURIComponent(qVal)}`);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setIsOpen(false);
    if (selectedIndex >= 0 && selectedIndex < suggestions.length) {
      handleSelectSuggestion(suggestions[selectedIndex]);
      return;
    }
    const trimmed = query.trim();
    if (trimmed) {
      setLocation(`/search?q=${encodeURIComponent(trimmed)}`);
    } else {
      setLocation(`/search`);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (!isOpen || suggestions.length === 0) return;

    if (e.key === "ArrowDown") {
      e.preventDefault();
      setSelectedIndex((prev) => (prev < suggestions.length - 1 ? prev + 1 : 0));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setSelectedIndex((prev) => (prev > 0 ? prev - 1 : suggestions.length - 1));
    } else if (e.key === "Escape") {
      setIsOpen(false);
    }
  };

  const renderIcon = (type: AutocompleteSuggestion["type"]) => {
    switch (type) {
      case "product":
        return <Package className="w-3.5 h-3.5 text-teal-600" />;
      case "brand":
        return <Tag className="w-3.5 h-3.5 text-amber-600" />;
      case "category":
        return <Layers className="w-3.5 h-3.5 text-indigo-600" />;
      case "store":
        return <Store className="w-3.5 h-3.5 text-emerald-600" />;
      case "recipe":
        return <span className="text-xs">🥘</span>;
      default:
        return <Search className="w-3.5 h-3.5 text-slate-400" />;
    }
  };

  return (
    <div ref={containerRef} className={`relative w-full ${className}`}>
      <form onSubmit={handleSubmit} className="relative flex items-center">
        <div className="absolute left-3.5 flex items-center pointer-events-none text-slate-400">
          {loading ? (
            <Loader2 className="w-4 h-4 animate-spin text-teal-600" />
          ) : (
            <Search className="w-4 h-4 text-slate-400" />
          )}
        </div>

        <input
          type="text"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setIsOpen(true);
          }}
          onFocus={() => {
            if (suggestions.length > 0) setIsOpen(true);
          }}
          onKeyDown={handleKeyDown}
          placeholder={placeholder}
          className="w-full h-10 pl-10 pr-9 bg-slate-50 border border-slate-200/90 rounded-xl text-xs sm:text-sm text-slate-900 placeholder:text-slate-400 transition-all focus:outline-none focus:ring-2 focus:ring-teal-600 focus:bg-white focus:border-transparent shadow-inner"
        />

        {query && (
          <button
            type="button"
            onClick={() => {
              setQuery("");
              setSuggestions([]);
              setIsOpen(false);
            }}
            className="absolute right-3 text-slate-400 hover:text-slate-600"
            aria-label="Clear search"
          >
            <X className="w-4 h-4" />
          </button>
        )}
      </form>

      {/* Autocomplete Dropdown */}
      {isOpen && suggestions.length > 0 && (
        <div className="absolute top-full left-0 right-0 mt-1.5 bg-white rounded-xl border border-slate-200 shadow-xl overflow-hidden z-50 divide-y divide-slate-100 max-h-80 overflow-y-auto">
          {suggestions.map((s, idx) => {
            const isSelected = idx === selectedIndex;
            return (
              <button
                key={`${s.type}-${s.id_or_slug}`}
                type="button"
                onClick={() => handleSelectSuggestion(s)}
                onMouseEnter={() => setSelectedIndex(idx)}
                className={`w-full px-3.5 py-2.5 flex items-center justify-between text-left transition-colors ${
                  isSelected ? "bg-teal-50/70" : "hover:bg-slate-50"
                }`}
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <div className="w-6 h-6 rounded-md bg-slate-100 flex items-center justify-center shrink-0">
                    {renderIcon(s.type)}
                  </div>
                  <span className="text-xs sm:text-sm text-slate-800 font-medium truncate">
                    {s.label}
                  </span>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <span
                    className={`text-[10px] uppercase font-bold tracking-wider px-1.5 py-0.5 rounded ${
                      s.type === "recipe"
                        ? "text-amber-700 bg-amber-100 dark:text-amber-300 dark:bg-amber-900/60 font-extrabold"
                        : "text-slate-400 bg-slate-100"
                    }`}
                  >
                    {s.type}
                  </span>
                  <ArrowRight className="w-3.5 h-3.5 text-slate-300" />
                </div>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
