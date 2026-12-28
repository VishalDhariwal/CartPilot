import React, { Suspense, useEffect } from "react";
import { Redirect, Route, Switch, useLocation } from "wouter";
import { useStaffAuth } from "@/contexts/AuthContext";
import StoreAdminLayout, { RequireStoreRole } from "./StoreAdminLayout";

const TodayPage = React.lazy(() => import("./TodayPage"));
const PosScreen = React.lazy(() => import("./PosScreen"));
const OnboardingWizard = React.lazy(() => import("./OnboardingWizard"));
const StockPage = React.lazy(() => import("./StockPage"));
const StockLedgerPage = React.lazy(() => import("./StockLedgerPage"));
const SalesPage = React.lazy(() => import("./SalesPage"));
const MoneyPage = React.lazy(() => import("./MoneyPage"));
const BuyingPage = React.lazy(() => import("./BuyingPage"));
const OnlineShopPage = React.lazy(() => import("./OnlineShopPage"));
const StaffPage = React.lazy(() => import("./StaffPage"));
const StoreSettingsPage = React.lazy(() => import("./StoreSettingsPage"));
const StoreOrdersBoard = React.lazy(() => import("./StoreOrdersBoard"));
const OpsAgentInboxPage = React.lazy(() => import("./OpsAgentInboxPage"));
const AskPage = React.lazy(() => import("./AskPage"));

function AdminRouteFallback() {
  return (
    <div className="p-6 space-y-4 animate-pulse" aria-label="Loading page">
      <div className="h-7 w-48 bg-slate-200 rounded-lg" />
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        {Array.from({ length: 4 }).map((_, i) => (
          <div key={i} className="h-24 bg-slate-200 rounded-xl" />
        ))}
      </div>
      <div className="h-64 bg-slate-200 rounded-2xl" />
    </div>
  );
}

// Store management requires a STAFF sign-in (owner / manager / staff). A shopper sign-in never counts.
function RequireStaff({ children }: { children: React.ReactNode }) {
  const { isAuthenticated } = useStaffAuth();
  const [, setLocation] = useLocation();
  useEffect(() => {
    if (!isAuthenticated) setLocation("/auth");
  }, [isAuthenticated, setLocation]);
  if (!isAuthenticated) return null;
  return <>{children}</>;
}

// Each admin page checks the person's role in the active store (the API enforces the same rules).
function adminPage(path: string, Page: React.ComponentType) {
  return function GuardedAdminPage() {
    return (
      <RequireStoreRole path={path}>
        <Page />
      </RequireStoreRole>
    );
  };
}

const AdminToday = adminPage("/store-admin", TodayPage);
const AdminPos = adminPage("/store-admin/pos", PosScreen);
const AdminOrders = adminPage("/store-admin/orders", StoreOrdersBoard);
const AdminStock = adminPage("/store-admin/stock", StockPage);
const AdminStockLedger = adminPage("/store-admin/stock-ledger", StockLedgerPage);
const AdminBuying = adminPage("/store-admin/buying", BuyingPage);
const AdminOnlineShop = adminPage("/store-admin/online-shop", OnlineShopPage);
const AdminStaff = adminPage("/store-admin/staff", StaffPage);
const AdminSettings = adminPage("/store-admin/settings", StoreSettingsPage);
const AdminOps = adminPage("/store-admin/ops", OpsAgentInboxPage);
const AdminAsk = adminPage("/store-admin/ask", AskPage);
const AdminSales = adminPage("/store-admin/sales", SalesPage);
const AdminMoney = adminPage("/store-admin/money", MoneyPage);

export default function StoreAdminRoutes() {
  return (
    <RequireStaff>
      <StoreAdminLayout>
        <Suspense fallback={<AdminRouteFallback />}>
          <Switch>
            <Route path="/store-admin/ask" component={AdminAsk} />
            <Route path="/store-admin/sales" component={AdminSales} />
            <Route path="/store-admin/pos" component={AdminPos} />
            <Route path="/store-admin/orders" component={AdminOrders} />
            <Route path="/store-admin/stock" component={AdminStock} />
            <Route path="/store-admin/stock-ledger" component={AdminStockLedger} />
            <Route path="/store-admin/money" component={AdminMoney} />
            <Route path="/store-admin/buying" component={AdminBuying} />
            <Route path="/store-admin/online-shop" component={AdminOnlineShop} />
            <Route path="/store-admin/staff" component={AdminStaff} />
            <Route path="/store-admin/settings" component={AdminSettings} />
            <Route path="/store-admin/ops" component={AdminOps} />
            {/* Setup wizard is open to any signed-in staff account */}
            <Route path="/store-admin/onboarding" component={OnboardingWizard} />

            {/* Backward compatibility redirects (Section 1.3) */}
            <Route path="/store-admin/inventory"><Redirect to="/store-admin/stock" /></Route>
            <Route path="/store-admin/products"><Redirect to="/store-admin/stock" /></Route>
            <Route path="/store-admin/counts"><Redirect to="/store-admin/stock" /></Route>
            <Route path="/store-admin/procurement"><Redirect to="/store-admin/buying" /></Route>
            <Route path="/store-admin/team"><Redirect to="/store-admin/staff" /></Route>

            <Route path="/store-admin" component={AdminToday} />
            <Route>
              <Redirect to="/store-admin" />
            </Route>
          </Switch>
        </Suspense>
      </StoreAdminLayout>
    </RequireStaff>
  );
}
