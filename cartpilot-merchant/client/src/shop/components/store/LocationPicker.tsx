import React, { useState } from "react";
import { MapPin, Navigation, ChevronDown, Check, Loader2 } from "lucide-react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { useCustomerLocation } from "../../hooks/useCustomerLocation";

interface LocationPickerProps {
  className?: string;
}

const PRESET_LOCATIONS = [
  { area: "C-Scheme, Jaipur", pincode: "302001", lat: 26.9124, lng: 75.7873 },
  { area: "Malviya Nagar, Jaipur", pincode: "302017", lat: 26.8532, lng: 75.8153 },
  { area: "Vaishali Nagar, Jaipur", pincode: "302021", lat: 26.9085, lng: 75.7423 },
  { area: "Connaught Place, New Delhi", pincode: "110001", lat: 28.6315, lng: 77.2167 },
  { area: "Indiranagar, Bangalore", pincode: "560038", lat: 12.9784, lng: 77.6408 },
  { area: "Bandra West, Mumbai", pincode: "400050", lat: 19.0596, lng: 72.8295 },
];

export function LocationPicker({ className = "" }: LocationPickerProps) {
  const { location, isDefaultLocation, updateLocation, requestBrowserLocation, isLocating } = useCustomerLocation();
  const [open, setOpen] = useState(false);
  const [customArea, setCustomArea] = useState("");
  const [customPincode, setCustomPincode] = useState("");

  const handleSelectPreset = (preset: typeof PRESET_LOCATIONS[0]) => {
    updateLocation({
      lat: preset.lat,
      lng: preset.lng,
      address: preset.area,
      area: preset.area.split(",")[0],
      pincode: preset.pincode,
    });
    setOpen(false);
  };

  const handleManualSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!customArea.trim()) return;
    updateLocation({
      lat: location.lat,
      lng: location.lng,
      address: customArea.trim(),
      area: customArea.trim().split(",")[0],
      pincode: customPincode.trim() || location.pincode,
    });
    setOpen(false);
  };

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
            <span className={`block truncate text-sm font-semibold ${isDefaultLocation ? "text-teal-700" : "text-slate-900"}`}>
              {isDefaultLocation ? "Set location" : location.area || location.pincode || location.address}
            </span>
          </span>
          <ChevronDown className="w-3.5 h-3.5 text-slate-400 shrink-0 ml-auto" />
        </button>
      </DialogTrigger>

      <DialogContent className="sm:max-w-md bg-white p-0 overflow-hidden rounded-2xl">
        <DialogHeader className="p-4 pb-2 border-b border-slate-100">
          <DialogTitle className="text-base font-bold text-slate-900">
            Delivery & Store Location
          </DialogTitle>
          <p className="text-xs text-slate-500">
            Select your location to see real-time in-stock products and local stores.
          </p>
        </DialogHeader>

        <div className="p-4 space-y-4">
          {/* GPS Button */}
          <button
            type="button"
            onClick={() => {
              requestBrowserLocation();
              setOpen(false);
            }}
            disabled={isLocating}
            className="w-full p-3 rounded-xl border border-teal-600/30 bg-teal-50 hover:bg-teal-100/70 text-teal-900 flex items-center justify-center gap-2 text-xs font-bold transition-colors"
          >
            {isLocating ? (
              <Loader2 className="w-4 h-4 animate-spin text-teal-700" />
            ) : (
              <Navigation className="w-4 h-4 text-teal-700" />
            )}
            <span>Use current GPS location</span>
          </button>

          {/* Quick presets */}
          <div>
            <div className="text-[11px] font-bold uppercase tracking-wider text-slate-400 mb-2">
              Popular Delivery Areas
            </div>
            <div className="space-y-1">
              {PRESET_LOCATIONS.map((preset) => {
                const isSelected =
                  location.address === preset.area || location.pincode === preset.pincode;
                return (
                  <button
                    key={preset.area}
                    type="button"
                    onClick={() => handleSelectPreset(preset)}
                    className={`w-full px-3 py-2 rounded-lg flex items-center justify-between text-left text-xs transition-colors ${
                      isSelected
                        ? "bg-teal-50 font-bold text-teal-950"
                        : "hover:bg-slate-50 text-slate-700"
                    }`}
                  >
                    <div>
                      <div>{preset.area}</div>
                      <div className="text-[10px] text-slate-400">PIN: {preset.pincode}</div>
                    </div>
                    {isSelected && <Check className="w-4 h-4 text-teal-700 shrink-0" />}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Manual Input */}
          <form onSubmit={handleManualSubmit} className="pt-2 border-t border-slate-100 space-y-2">
            <div className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
              Or Enter Address Manually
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
        </div>
      </DialogContent>
    </Dialog>
  );
}
