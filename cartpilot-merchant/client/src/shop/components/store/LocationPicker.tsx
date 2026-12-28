import React, { useEffect, useState } from "react";
import {
  MapPin,
  Navigation,
  ChevronDown,
  Check,
  Loader2,
  Search,
  Clock,
  X,
} from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { useCustomerLocation } from "../../hooks/useCustomerLocation";
import type { StoredLocation } from "../../lib/storage";

interface LocationPickerProps {
  className?: string;
}

interface SearchResultItem {
  id: string;
  area: string;
  address: string;
  subtitle: string;
  pincode?: string;
  lat: number;
  lng: number;
}

function parseNominatimResult(raw: any): SearchResultItem {
  const addr = raw?.address || {};
  const primary =
    addr.suburb ||
    addr.neighbourhood ||
    addr.quarter ||
    addr.road ||
    addr.city_district ||
    addr.town ||
    addr.village ||
    addr.city ||
    String(raw?.display_name || "").split(",")[0]?.trim() ||
    "Selected area";

  const city = addr.city || addr.town || addr.state_district || "";
  const state = addr.state || "";
  const pincode = addr.postcode ? String(addr.postcode) : undefined;

  const shortAddress =
    city && city.toLowerCase() !== primary.toLowerCase()
      ? `${primary}, ${city}`
      : state && state.toLowerCase() !== primary.toLowerCase()
      ? `${primary}, ${state}`
      : primary;

  const subtitleParts = [city, state].filter(
    (p, i, arr) => p && p.toLowerCase() !== primary.toLowerCase() && arr.indexOf(p) === i
  );
  const subtitle = subtitleParts.join(", ") || String(raw?.display_name || "");

  return {
    id: String(raw?.place_id || `${raw?.lat}-${raw?.lon}`),
    area: primary,
    address: shortAddress,
    subtitle,
    pincode,
    lat: Number(Number(raw?.lat).toFixed(4)),
    lng: Number(Number(raw?.lon).toFixed(4)),
  };
}

export function LocationPicker({ className = "" }: LocationPickerProps) {
  const {
    location,
    recentLocations,
    isDefaultLocation,
    updateLocation,
    removeRecentLocation,
    clearRecentLocations,
    requestBrowserLocation,
    isLocating,
    error: gpsError,
  } = useCustomerLocation();

  const [open, setOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [results, setResults] = useState<SearchResultItem[]>([]);
  const [isSearching, setIsSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);

  const [showManual, setShowManual] = useState(false);
  const [customArea, setCustomArea] = useState("");
  const [customPincode, setCustomPincode] = useState("");

  // Reset transient search state whenever modal closes
  useEffect(() => {
    if (!open) {
      setSearchQuery("");
      setResults([]);
      setSearchError(null);
      setIsSearching(false);
      setShowManual(false);
    }
  }, [open]);

  // Debounced live location search (OpenStreetMap Nominatim, scoped to India)
  useEffect(() => {
    const q = searchQuery.trim();
    if (!open || q.length < 3) {
      setResults([]);
      setSearchError(null);
      setIsSearching(false);
      return;
    }

    const controller = new AbortController();
    setIsSearching(true);
    setSearchError(null);

    const timer = window.setTimeout(async () => {
      try {
        const res = await fetch(
          `https://nominatim.openstreetmap.org/search?format=jsonv2&addressdetails=1&countrycodes=in&limit=6&q=${encodeURIComponent(q)}`,
          {
            signal: controller.signal,
            headers: { "Accept-Language": "en" },
          }
        );
        if (!res.ok) {
          throw new Error("Could not search locations right now.");
        }
        const data = await res.json();
        const parsed = Array.isArray(data) ? data.map(parseNominatimResult) : [];
        setResults(parsed);
      } catch (err: any) {
        if (err?.name === "AbortError") return;
        setResults([]);
        setSearchError("Unable to search locations right now. Try GPS or enter manually.");
      } finally {
        if (!controller.signal.aborted) {
          setIsSearching(false);
        }
      }
    }, 350);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [open, searchQuery]);

  const handleSelectLocation = (loc: StoredLocation) => {
    updateLocation(loc);
    setOpen(false);
  };

  const handleUseGps = async () => {
    const ok = await requestBrowserLocation();
    if (ok) {
      setOpen(false);
    }
  };

  const handleManualSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = customArea.trim();
    if (!trimmed) return;
    updateLocation({
      lat: location.lat,
      lng: location.lng,
      address: trimmed,
      area: trimmed.split(",")[0].trim(),
      pincode: customPincode.trim() || undefined,
    });
    setCustomArea("");
    setCustomPincode("");
    setOpen(false);
  };

  const trimmedQuery = searchQuery.trim();
  const isShowingSearch = trimmedQuery.length >= 3;

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <button
          type="button"
          className={`h-10 px-2.5 rounded-lg hover:bg-slate-100 text-left inline-flex items-center gap-1.5 transition-colors max-w-[200px] ${className}`}
          aria-label={isDefaultLocation ? "Set your location" : "Change your location"}
        >
          <MapPin className="w-4 h-4 text-teal-700 shrink-0" />
          <span className="min-w-0 leading-tight">
            <span className="hidden sm:block text-[11px] text-slate-500">
              {isDefaultLocation ? "Shopping near" : "Delivering to"}
            </span>
            <span
              className={`block truncate text-sm font-semibold ${
                isDefaultLocation ? "text-teal-700" : "text-slate-900"
              }`}
            >
              {isDefaultLocation ? "Set location" : location.area || location.pincode || location.address}
            </span>
          </span>
          <ChevronDown className="w-3.5 h-3.5 text-slate-400 shrink-0 ml-auto" />
        </button>
      </DialogTrigger>

      <DialogContent className="sm:max-w-md bg-white p-0 overflow-hidden rounded-2xl">
        <DialogHeader className="p-4 pb-3 border-b border-slate-100">
          <DialogTitle className="text-base font-bold text-slate-900">
            Delivery &amp; Store Location
          </DialogTitle>
          <p className="text-xs text-slate-500">
            Search your area or use GPS to see nearby stores and live stock.
          </p>
        </DialogHeader>

        <div className="p-4 space-y-4">
          {/* Search Input */}
          <div className="relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search area, street, city, or pincode..."
              autoFocus
              className="w-full h-10 pl-9 pr-9 bg-slate-50 border border-slate-200 rounded-xl text-xs sm:text-sm text-slate-900 placeholder:text-slate-400 focus:bg-white focus:outline-none focus:ring-2 focus:ring-teal-600/30 focus:border-teal-600 transition-colors"
            />
            {isSearching ? (
              <Loader2 className="w-4 h-4 text-teal-700 animate-spin absolute right-3 top-1/2 -translate-y-1/2" />
            ) : searchQuery ? (
              <button
                type="button"
                onClick={() => setSearchQuery("")}
                aria-label="Clear search"
                className="text-slate-400 hover:text-slate-700 absolute right-2.5 top-1/2 -translate-y-1/2 p-0.5 rounded"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            ) : null}
          </div>

          {/* GPS Button */}
          <div className="space-y-1.5">
            <button
              type="button"
              onClick={handleUseGps}
              disabled={isLocating}
              className="w-full p-2.5 rounded-xl border border-teal-600/30 bg-teal-50 hover:bg-teal-100/70 text-teal-900 flex items-center justify-center gap-2 text-xs font-bold transition-colors disabled:opacity-60"
            >
              {isLocating ? (
                <Loader2 className="w-4 h-4 animate-spin text-teal-700" />
              ) : (
                <Navigation className="w-4 h-4 text-teal-700" />
              )}
              <span>{isLocating ? "Detecting location..." : "Use current GPS location"}</span>
            </button>
            {gpsError && (
              <p className="text-[11px] text-rose-600 px-1">{gpsError}</p>
            )}
          </div>

          {/* Live Search Results OR Recent Searched Locations ONLY */}
          <div className="min-h-[84px] max-h-[240px] overflow-y-auto">
            {isShowingSearch ? (
              <div className="space-y-1">
                <div className="text-[11px] font-bold uppercase tracking-wider text-slate-400 mb-1.5">
                  Search Results
                </div>
                {isSearching && results.length === 0 ? (
                  <div className="py-6 text-center text-xs text-slate-400">
                    Searching locations...
                  </div>
                ) : searchError ? (
                  <div className="py-4 px-3 rounded-xl bg-rose-50 border border-rose-100 text-xs text-rose-700">
                    {searchError}
                  </div>
                ) : results.length === 0 ? (
                  <div className="py-6 text-center text-xs text-slate-400">
                    No matching locations found for &ldquo;{trimmedQuery}&rdquo;.
                  </div>
                ) : (
                  results.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() =>
                        handleSelectLocation({
                          lat: item.lat,
                          lng: item.lng,
                          address: item.address,
                          area: item.area,
                          pincode: item.pincode,
                        })
                      }
                      className="w-full px-3 py-2.5 rounded-xl flex items-start gap-2.5 text-left hover:bg-slate-50 transition-colors"
                    >
                      <MapPin className="w-4 h-4 text-teal-700 shrink-0 mt-0.5" />
                      <div className="min-w-0 flex-1">
                        <div className="text-xs font-bold text-slate-900 truncate">
                          {item.area}
                        </div>
                        <div className="text-[11px] text-slate-500 truncate">
                          {item.subtitle}
                          {item.pincode ? ` · ${item.pincode}` : ""}
                        </div>
                      </div>
                    </button>
                  ))
                )}
              </div>
            ) : trimmedQuery.length > 0 ? (
              <div className="py-6 text-center text-xs text-slate-400">
                Type at least 3 characters to search locations.
              </div>
            ) : recentLocations.length > 0 ? (
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
                    Recent Locations
                  </span>
                  <button
                    type="button"
                    onClick={clearRecentLocations}
                    className="text-[11px] font-semibold text-slate-400 hover:text-rose-600 transition-colors"
                  >
                    Clear all
                  </button>
                </div>
                <div className="space-y-1">
                  {recentLocations.map((recent) => {
                    const isSelected =
                      !isDefaultLocation &&
                      location.address === recent.address &&
                      location.pincode === recent.pincode;
                    return (
                      <div
                        key={`${recent.address}-${recent.pincode || ""}-${recent.lat}-${recent.lng}`}
                        className={`group px-2.5 py-2 rounded-xl flex items-center gap-2 transition-colors ${
                          isSelected ? "bg-teal-50" : "hover:bg-slate-50"
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => handleSelectLocation(recent)}
                          className="flex items-center gap-2.5 text-left min-w-0 flex-1"
                        >
                          <Clock
                            className={`w-4 h-4 shrink-0 ${
                              isSelected ? "text-teal-700" : "text-slate-400"
                            }`}
                          />
                          <div className="min-w-0 flex-1">
                            <div
                              className={`text-xs truncate ${
                                isSelected
                                  ? "font-bold text-teal-950"
                                  : "font-medium text-slate-800"
                              }`}
                            >
                              {recent.address}
                            </div>
                            {recent.pincode && (
                              <div className="text-[10px] text-slate-400">
                                PIN: {recent.pincode}
                              </div>
                            )}
                          </div>
                          {isSelected && (
                            <Check className="w-4 h-4 text-teal-700 shrink-0" />
                          )}
                        </button>
                        <button
                          type="button"
                          onClick={() => removeRecentLocation(recent)}
                          aria-label={`Remove ${recent.address}`}
                          className="p-1 rounded text-slate-300 hover:text-slate-600 hover:bg-slate-200/60 transition-colors shrink-0"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>
            ) : (
              <div className="py-6 text-center space-y-1">
                <p className="text-xs font-medium text-slate-500">
                  No recent locations yet
                </p>
                <p className="text-[11px] text-slate-400">
                  Search for your area or use GPS above to get started.
                </p>
              </div>
            )}
          </div>

          {/* Optional collapsible manual entry */}
          <div className="pt-2 border-t border-slate-100">
            {!showManual ? (
              <button
                type="button"
                onClick={() => setShowManual(true)}
                className="w-full text-center text-[11px] font-semibold text-slate-500 hover:text-teal-700 transition-colors py-0.5"
              >
                Can&apos;t find your area? Enter address manually
              </button>
            ) : (
              <form onSubmit={handleManualSubmit} className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
                    Enter Address Manually
                  </span>
                  <button
                    type="button"
                    onClick={() => setShowManual(false)}
                    className="text-[11px] text-slate-400 hover:text-slate-600"
                  >
                    Hide
                  </button>
                </div>
                <div className="grid grid-cols-3 gap-2">
                  <input
                    type="text"
                    placeholder="Area / Colony / Street"
                    value={customArea}
                    onChange={(e) => setCustomArea(e.target.value)}
                    className="col-span-2 px-3 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-xs text-slate-900 focus:outline-none focus:ring-1 focus:ring-teal-600"
                  />
                  <input
                    type="text"
                    placeholder="Pincode"
                    value={customPincode}
                    onChange={(e) => setCustomPincode(e.target.value)}
                    className="px-3 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-xs text-slate-900 focus:outline-none focus:ring-1 focus:ring-teal-600"
                  />
                </div>
                <button
                  type="submit"
                  disabled={!customArea.trim()}
                  className="w-full py-2 rounded-lg bg-teal-700 text-white font-semibold text-xs hover:bg-teal-800 disabled:opacity-40 transition-colors"
                >
                  Set Location
                </button>
              </form>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
