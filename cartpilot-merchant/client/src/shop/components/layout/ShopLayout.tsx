import React, { useEffect, useState } from "react";
import { Link, useLocation } from "wouter";
import { Sparkles } from "lucide-react";
import { Header } from "./Header";
import { CategoryStrip } from "./CategoryStrip";
import { Footer } from "./Footer";
import { MobileBottomNav } from "./MobileBottomNav";
import { MiniCartDrawer } from "./MiniCartDrawer";
import { StoreConflictDialog } from "../store/StoreConflictDialog";

interface ShopLayoutProps {
  children: React.ReactNode;
  /** Override; by default the category bar shows on browsing pages only. */
  showCategoryStrip?: boolean;
}

// Pages where shoppers are finishing a task, not browsing: no category bar, no assistant button.
const TASK_PAGES = ["/cart", "/checkout", "/login", "/account", "/orders", "/assistant"];

export function ShopLayout({ children, showCategoryStrip }: ShopLayoutProps) {
  const [cartDrawerOpen, setCartDrawerOpen] = useState(false);
  const [location] = useLocation();

  const isTaskPage = TASK_PAGES.some((p) => location === p || location.startsWith(`${p}/`));
  const stripVisible = showCategoryStrip ?? !isTaskPage;

  // New page = start at the top (the layout persists between pages, so the browser won't do it).
  useEffect(() => {
    window.scrollTo({ top: 0, behavior: "auto" });
  }, [location]);

  return (
    <div className="shop min-h-screen flex flex-col bg-slate-50 text-slate-900 selection:bg-teal-100 selection:text-teal-900">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:bg-white focus:px-3 focus:py-2 focus:rounded-lg focus:ring-2 focus:ring-teal-700"
      >
        Skip to content
      </a>

      <Header onOpenCart={() => setCartDrawerOpen(true)} />
      {stripVisible && <CategoryStrip />}

      <main id="main" className="flex-1 pb-20 md:pb-0">
        {children}
      </main>

      {/* One entry point to the shopping assistant on desktop (phones use the bottom bar). */}
      {!isTaskPage && (
        <Link
          href="/assistant"
          className="hidden md:inline-flex fixed bottom-6 right-6 z-30 h-12 pl-4 pr-5 rounded-full bg-slate-900 text-white text-sm font-semibold items-center gap-2 shadow-lg hover:bg-slate-800 transition-colors"
        >
          <Sparkles className="w-4 h-4 text-amber-300" />
          Ask CartPilot
        </Link>
      )}

      <MiniCartDrawer open={cartDrawerOpen} onOpenChange={setCartDrawerOpen} />
      <StoreConflictDialog />
      <Footer />
      <MobileBottomNav />
    </div>
  );
}
