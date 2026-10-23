import React, { useState } from "react";
import { Header } from "./Header";
import { CategoryStrip } from "./CategoryStrip";
import { Footer } from "./Footer";
import { MobileBottomNav } from "./MobileBottomNav";
import { MiniCartDrawer } from "./MiniCartDrawer";
import { StoreConflictDialog } from "../store/StoreConflictDialog";

interface ShopLayoutProps {
  children: React.ReactNode;
  showCategoryStrip?: boolean;
}

export function ShopLayout({
  children,
  showCategoryStrip = true,
}: ShopLayoutProps) {
  const [cartDrawerOpen, setCartDrawerOpen] = useState(false);

  return (
    <div className="min-h-screen flex flex-col bg-slate-50 text-slate-900 font-sans selection:bg-teal-100 selection:text-teal-900">
      {/* Sticky Header */}
      <Header onOpenCart={() => setCartDrawerOpen(true)} />

      {/* Category Strip */}
      {showCategoryStrip && <CategoryStrip />}

      {/* Main Page Content */}
      <main className="flex-1 pb-16 md:pb-0">
        {children}
      </main>

      {/* Shared Slide-in Mini Cart Drawer */}
      <MiniCartDrawer
        open={cartDrawerOpen}
        onOpenChange={setCartDrawerOpen}
      />

      {/* Single-Store Restriction Conflict Modal */}
      <StoreConflictDialog />

      {/* Footer */}
      <Footer />

      {/* Mobile Bottom Navigation */}
      <MobileBottomNav />
    </div>
  );
}
