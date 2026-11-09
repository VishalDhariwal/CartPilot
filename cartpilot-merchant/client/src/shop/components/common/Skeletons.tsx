import React from "react";

export function ProductCardSkeleton() {
  return (
    <div className="bg-white rounded-xl border border-slate-200/80 p-3 flex flex-col justify-between animate-pulse w-full h-[340px] sm:h-[356px]">
      <div>
        <div className="w-full aspect-square bg-slate-100 rounded-lg mb-3" />
        <div className="h-3 w-16 bg-slate-200 rounded mb-2" />
        <div className="h-4 w-full bg-slate-200 rounded mb-1" />
        <div className="h-4 w-3/4 bg-slate-200 rounded mb-3" />
      </div>
      <div>
        <div className="h-4 w-20 bg-slate-200 rounded mb-3" />
        <div className="h-8 w-full bg-slate-100 rounded-lg" />
      </div>
    </div>
  );
}

export function ProductGridSkeleton({ count = 8 }: { count?: number }) {
  return (
    <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-4 xl:grid-cols-5 gap-3 md:gap-4">
      {Array.from({ length: count }).map((_, i) => (
        <ProductCardSkeleton key={i} />
      ))}
    </div>
  );
}

export function CategoryStripSkeleton() {
  return (
    <div className="flex gap-4 overflow-hidden py-2 animate-pulse">
      {Array.from({ length: 8 }).map((_, i) => (
        <div key={i} className="flex flex-col items-center gap-1.5 shrink-0">
          <div className="w-12 h-12 rounded-full bg-slate-200" />
          <div className="w-14 h-3 bg-slate-200 rounded" />
        </div>
      ))}
    </div>
  );
}

export function FilterSidebarSkeleton() {
  return (
    <div className="w-64 shrink-0 p-4 bg-white rounded-xl border border-slate-200 space-y-6 animate-pulse hidden md:block">
      <div>
        <div className="h-4 w-24 bg-slate-200 rounded mb-3" />
        <div className="space-y-2">
          {Array.from({ length: 5 }).map((_, i) => (
            <div key={i} className="h-3.5 w-full bg-slate-100 rounded" />
          ))}
        </div>
      </div>
      <div>
        <div className="h-4 w-20 bg-slate-200 rounded mb-3" />
        <div className="space-y-2">
          {Array.from({ length: 4 }).map((_, i) => (
            <div key={i} className="h-3.5 w-3/4 bg-slate-100 rounded" />
          ))}
        </div>
      </div>
    </div>
  );
}

export function OrderCardSkeleton() {
  return (
    <div className="bg-white rounded-xl border border-slate-200 p-5 space-y-4 animate-pulse">
      <div className="flex justify-between items-center">
        <div className="h-4 w-32 bg-slate-200 rounded" />
        <div className="h-6 w-20 bg-slate-200 rounded-full" />
      </div>
      <div className="h-3 w-48 bg-slate-100 rounded" />
      <div className="border-t border-slate-100 pt-3 flex justify-between items-center">
        <div className="h-5 w-24 bg-slate-200 rounded" />
        <div className="h-8 w-28 bg-slate-200 rounded-lg" />
      </div>
    </div>
  );
}
