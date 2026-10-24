import React from "react";
import { Link } from "wouter";
import { Store, MapPin, Clock, Bike, ShoppingBag, Star } from "lucide-react";
import type { StoreProfile } from "../../api/types";
import { formatDistance, formatINR } from "../../lib/format";

interface StoreCardProps {
  store: StoreProfile;
  className?: string;
}

export function StoreCard({ store, className = "" }: StoreCardProps) {
  const modes = store.fulfillment_modes || ["delivery", "pickup"];
  const hasDelivery = modes.includes("delivery");
  const hasPickup = modes.includes("pickup");
  const hasRating = (store.rating_count ?? 0) >= 3 && store.rating_avg != null;

  return (
    <Link
      href={`/s/${store.slug}`}
      className={`group block p-4 bg-white rounded-xl border border-slate-200/90 hover:border-teal-600/50 hover:shadow-md transition-all ${className}`}
    >
      <div className="flex items-start justify-between gap-3 mb-2.5">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-11 h-11 rounded-xl bg-teal-50 border border-teal-100/80 flex items-center justify-center text-teal-800 font-bold text-lg group-hover:bg-teal-700 group-hover:text-white transition-colors shrink-0">
            <Store className="w-6 h-6" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h4 className="font-bold text-slate-900 text-sm sm:text-base group-hover:text-teal-700 transition-colors truncate">
                {store.name}
              </h4>
              {hasRating && (
                <span className="inline-flex items-center gap-0.5 text-xs font-bold text-amber-800 bg-amber-50 px-1.5 py-0.2 rounded border border-amber-200 shrink-0">
                  <Star className="w-3 h-3 text-amber-500 fill-amber-500" />
                  <span>{store.rating_avg}</span>
                  <span className="text-[10px] text-amber-600 font-normal">({store.rating_count})</span>
                </span>
              )}
            </div>
            <p className="text-xs text-slate-500 line-clamp-1 mt-0.5">
              {store.address}
            </p>
          </div>
        </div>

        <span
          className={`shrink-0 inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-0.5 rounded-full ${
            store.is_open
              ? "bg-emerald-50 text-emerald-800 border border-emerald-200"
              : "bg-slate-100 text-slate-600"
          }`}
        >
          <span
            className={`w-1.5 h-1.5 rounded-full ${
              store.is_open ? "bg-emerald-500" : "bg-slate-400"
            }`}
          />
          {store.is_open ? "Open" : "Closed"}
        </span>
      </div>

      <div className="flex flex-wrap items-center gap-3 text-xs text-slate-600 pt-2.5 border-t border-slate-100">
        {store.lat && store.lng && store.delivery_radius_km != null && (
          <span className="inline-flex items-center gap-1 text-slate-500">
            <MapPin className="w-3.5 h-3.5 text-slate-400" />
            <span>Store radius: {store.delivery_radius_km} km</span>
          </span>
        )}

        <div className="flex items-center gap-1.5 ml-auto">
          {hasDelivery && store.delivery_fee_paise != null && (
            <span className="inline-flex items-center gap-1 bg-slate-100 text-slate-700 px-2 py-0.5 rounded text-[11px] font-medium">
              <Bike className="w-3 h-3 text-slate-500" />
              <span>{store.delivery_fee_paise === 0 ? "Free delivery" : `Delivery ${formatINR(store.delivery_fee_paise ?? 0)}`}</span>
            </span>
          )}

          {hasPickup && (
            <span className="inline-flex items-center gap-1 bg-slate-100 text-slate-700 px-2 py-0.5 rounded text-[11px] font-medium">
              <ShoppingBag className="w-3 h-3 text-slate-500" />
              <span>Pickup</span>
            </span>
          )}
        </div>
      </div>
    </Link>
  );
}
