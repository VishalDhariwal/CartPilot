import React, { useEffect } from "react";
import { Route, Switch, useLocation } from "wouter";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";

import ErrorBoundary from "./components/ErrorBoundary";
import { ThemeProvider } from "./contexts/ThemeContext";
import { AuthProvider, useAuth } from "./contexts/AuthContext";
import { CartProvider } from "./contexts/CartContext";

// Merchant & Store Admin Pages
import Auth from "./pages/Auth";
import PosScreen from "./pages/store-admin/PosScreen";
import OnboardingWizard from "./pages/store-admin/OnboardingWizard";
import ProductsListingsPage from "./pages/store-admin/ProductsListingsPage";
import InventoryPage from "./pages/store-admin/InventoryPage";
import CountSessionsPage from "./pages/store-admin/CountSessionsPage";
import StoreSettingsPage from "./pages/store-admin/StoreSettingsPage";
import StoreOrdersBoard from "./pages/store-admin/StoreOrdersBoard";
import OpsAgentInboxPage from "./pages/store-admin/OpsAgentInboxPage";
import ProcurementPage from "./pages/store-admin/ProcurementPage";
import FakeRazorpayCheckout from "./pages/checkout/FakeRazorpayCheckout";

// Consumer Storefront Architecture
import { ShopLayout } from "./shop/components/layout/ShopLayout";
import { HomePage } from "./shop/pages/HomePage";
import { SearchPage } from "./shop/pages/SearchPage";
import { ProductPage } from "./shop/pages/ProductPage";
import { StorePage } from "./shop/pages/StorePage";
import { CartPage } from "./shop/pages/CartPage";
import { CheckoutPage } from "./shop/pages/CheckoutPage";
import { OrdersListPage } from "./shop/pages/OrdersListPage";
import { OrderTrackingPage } from "./shop/pages/OrderTrackingPage";
import { AssistantPage } from "./shop/pages/AssistantPage";
import { LoginPage } from "./shop/pages/LoginPage";
import { AccountPage } from "./shop/pages/AccountPage";
import { NotFoundPage } from "./shop/pages/NotFoundPage";

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      refetchOnWindowFocus: false,
      staleTime: 60000,
      retry: 1,
    },
  },
});

function RequireStaff({ children }: { children: React.ReactNode }) {
  const { user, isAuthenticated } = useAuth();
  const [, setLocation] = useLocation();

  const isStaff = isAuthenticated && (user?.kind === "staff" || user?.role === "merchant");

  useEffect(() => {
    if (!isStaff) {
      setLocation("/auth");
    }
  }, [isStaff, setLocation]);

  if (!isStaff) return null;
  return <>{children}</>;
}

function RequireCustomer({ children }: { children: React.ReactNode }) {
  const { isAuthenticated } = useAuth();
  const [location, setLocation] = useLocation();

  useEffect(() => {
    if (!isAuthenticated) {
      setLocation(`/login?redirect=${encodeURIComponent(location)}`);
    }
  }, [isAuthenticated, location, setLocation]);

  if (!isAuthenticated) return null;
  return <>{children}</>;
}

function AppRoutes() {
  return (
    <Switch>
      {/* Merchant Authentication */}
      <Route path="/auth" component={Auth} />

      {/* Legacy Redirects */}
      <Route path="/buyer" component={() => <ShopLayout><HomePage /></ShopLayout>} />
      <Route path="/buyer/*" component={() => <ShopLayout><HomePage /></ShopLayout>} />
      <Route path="/merchant" component={() => <RequireStaff><PosScreen /></RequireStaff>} />
      <Route path="/merchant/*" component={() => <RequireStaff><PosScreen /></RequireStaff>} />

      {/* Store Admin (Protected by RequireStaff) */}
      <Route path="/store-admin/pos" component={() => <RequireStaff><PosScreen /></RequireStaff>} />
      <Route path="/store-admin/orders" component={() => <RequireStaff><StoreOrdersBoard /></RequireStaff>} />
      <Route path="/store-admin/ops" component={() => <RequireStaff><OpsAgentInboxPage /></RequireStaff>} />
      <Route path="/store-admin/procurement" component={() => <RequireStaff><ProcurementPage /></RequireStaff>} />
      <Route path="/store-admin/onboarding" component={() => <RequireStaff><OnboardingWizard /></RequireStaff>} />
      <Route path="/store-admin/products" component={() => <RequireStaff><ProductsListingsPage /></RequireStaff>} />
      <Route path="/store-admin/inventory" component={() => <RequireStaff><InventoryPage /></RequireStaff>} />
      <Route path="/store-admin/counts" component={() => <RequireStaff><CountSessionsPage /></RequireStaff>} />
      <Route path="/store-admin/settings" component={() => <RequireStaff><StoreSettingsPage /></RequireStaff>} />
      <Route path="/store-admin" component={() => <RequireStaff><PosScreen /></RequireStaff>} />

      {/* Legacy payment simulation routes */}
      <Route path="/pay" component={FakeRazorpayCheckout} />
      <Route path="/checkout/pay" component={FakeRazorpayCheckout} />

      {/* Consumer Storefront Routes (wrapped in ShopLayout) */}
      <Route path="/" component={() => <ShopLayout><HomePage /></ShopLayout>} />
      <Route path="/market" component={() => <ShopLayout><HomePage /></ShopLayout>} />
      <Route path="/search" component={() => <ShopLayout><SearchPage /></ShopLayout>} />
      <Route path="/c/:categoryId">
        {(params) => (
          <ShopLayout>
            <SearchPage categoryId={params.categoryId} />
          </ShopLayout>
        )}
      </Route>
      <Route path="/p/:productId">
        {() => (
          <ShopLayout>
            <ProductPage />
          </ShopLayout>
        )}
      </Route>
      <Route path="/s/:slug">
        {() => (
          <ShopLayout>
            <StorePage />
          </ShopLayout>
        )}
      </Route>
      <Route path="/cart" component={() => <ShopLayout showCategoryStrip={false}><CartPage /></ShopLayout>} />
      <Route path="/checkout" component={() => <ShopLayout showCategoryStrip={false}><CheckoutPage /></ShopLayout>} />
      <Route path="/orders/:id">
        {() => (
          <ShopLayout>
            <OrderTrackingPage />
          </ShopLayout>
        )}
      </Route>
      <Route path="/orders">
        {() => (
          <RequireCustomer>
            <ShopLayout>
              <OrdersListPage />
            </ShopLayout>
          </RequireCustomer>
        )}
      </Route>
      <Route path="/assistant" component={() => <ShopLayout showCategoryStrip={false}><AssistantPage /></ShopLayout>} />
      <Route path="/login" component={() => <ShopLayout showCategoryStrip={false}><LoginPage /></ShopLayout>} />
      <Route path="/account">
        {() => (
          <RequireCustomer>
            <ShopLayout>
              <AccountPage />
            </ShopLayout>
          </RequireCustomer>
        )}
      </Route>

      {/* 404 Catch-All Page */}
      <Route>
        {() => (
          <ShopLayout>
            <NotFoundPage />
          </ShopLayout>
        )}
      </Route>
    </Switch>
  );
}

export function App() {
  return (
    <ErrorBoundary>
      <QueryClientProvider client={queryClient}>
        <AuthProvider>
          <CartProvider>
            <ThemeProvider defaultTheme="light">
              <TooltipProvider>
                <Toaster />
                <AppRoutes />
              </TooltipProvider>
            </ThemeProvider>
          </CartProvider>
        </AuthProvider>
      </QueryClientProvider>
    </ErrorBoundary>
  );
}

export default App;
