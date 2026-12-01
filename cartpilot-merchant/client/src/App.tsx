import React, { useEffect } from "react";
import { Redirect, Route, Switch, useLocation } from "wouter";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";

import ErrorBoundary from "./components/ErrorBoundary";
import { ThemeProvider } from "./contexts/ThemeContext";
import { AuthProvider, useAuth, useStaffAuth } from "./contexts/AuthContext";
import { CartProvider } from "./contexts/CartContext";

// Merchant & Store Admin Pages
import Auth, { MerchantSignup } from "./pages/Auth";
import PosScreen from "./pages/store-admin/PosScreen";
import OnboardingWizard from "./pages/store-admin/OnboardingWizard";
import TodayPage from "./pages/store-admin/TodayPage";
import StockPage from "./pages/store-admin/StockPage";
import StockLedgerPage from "./pages/store-admin/StockLedgerPage";
import SalesPage from "./pages/store-admin/SalesPage";
import MoneyPage from "./pages/store-admin/MoneyPage";
import BuyingPage from "./pages/store-admin/BuyingPage";
import OnlineShopPage from "./pages/store-admin/OnlineShopPage";
import StaffPage from "./pages/store-admin/StaffPage";
import StoreSettingsPage from "./pages/store-admin/StoreSettingsPage";
import StoreOrdersBoard from "./pages/store-admin/StoreOrdersBoard";
import OpsAgentInboxPage from "./pages/store-admin/OpsAgentInboxPage";
import AskPage from "./pages/store-admin/AskPage";
import StoreAdminLayout, { RequireStoreRole } from "./pages/store-admin/StoreAdminLayout";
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
import { SignupPage } from "./shop/pages/SignupPage";
import { AccountPage } from "./shop/pages/AccountPage";
import { HelpPage } from "./shop/pages/HelpPage";
import { NotFoundPage } from "./shop/pages/NotFoundPage";

function AssistantPopupRedirect() {
  const [, setLocation] = useLocation();
  const { isAuthenticated } = useAuth();
  useEffect(() => {
    if (!isAuthenticated) {
      setLocation(`/login?redirect=${encodeURIComponent("/?assistant=open")}`);
      return;
    }
    window.dispatchEvent(new CustomEvent("cartpilot-open-assistant"));
    setLocation("/");
  }, [isAuthenticated, setLocation]);
  return null;
}

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      refetchOnWindowFocus: false,
      staleTime: 60000,
      retry: 1,
    },
  },
});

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

// One persistent layout per area: the header/sidebar stays mounted while pages change,
// so navigation doesn't flash or refetch the chrome.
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

// One persistent layout per area: the header/sidebar stays mounted while pages change,
// so navigation doesn't flash or refetch the chrome.
function StoreAdminRoutes() {
  return (
    <RequireStaff>
      <StoreAdminLayout>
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
      </StoreAdminLayout>
    </RequireStaff>
  );
}

function ShopRoutes() {
  return (
    <ShopLayout>
      <Switch>
        <Route path="/" component={HomePage} />
        <Route path="/market"><Redirect to="/" /></Route>
        <Route path="/buyer"><Redirect to="/" /></Route>
        <Route path="/buyer/*"><Redirect to="/" /></Route>
        <Route path="/search" component={SearchPage} />
        <Route path="/c/:categoryId" component={SearchPage} />
        <Route path="/p/:productId" component={ProductPage} />
        <Route path="/s/:slug" component={StorePage} />
        <Route path="/cart" component={CartPage} />
        <Route path="/checkout" component={CheckoutPage} />
        <Route path="/orders/:id">
          <RequireCustomer>
            <OrderTrackingPage />
          </RequireCustomer>
        </Route>
        <Route path="/orders">
          <RequireCustomer>
            <OrdersListPage />
          </RequireCustomer>
        </Route>
        <Route path="/assistant" component={AssistantPopupRedirect} />
        <Route path="/login" component={LoginPage} />
        <Route path="/signup" component={SignupPage} />
        <Route path="/account">
          <RequireCustomer>
            <AccountPage />
          </RequireCustomer>
        </Route>
        <Route path="/help" component={HelpPage} />
        <Route component={NotFoundPage} />
      </Switch>
    </ShopLayout>
  );
}

function AppRoutes() {
  return (
    <Switch>
      <Route path="/auth/signup" component={MerchantSignup} />
      <Route path="/auth" component={Auth} />
      <Route path="/merchant/login" component={Auth} />
      <Route path="/merchant/signup" component={MerchantSignup} />
      <Route path="/pay" component={FakeRazorpayCheckout} />
      <Route path="/checkout/pay" component={FakeRazorpayCheckout} />
      <Route path="/merchant"><Redirect to="/store-admin" /></Route>
      <Route path="/merchant/*"><Redirect to="/store-admin" /></Route>
      <Route path="/store-admin" component={StoreAdminRoutes} />
      <Route path="/store-admin/*" component={StoreAdminRoutes} />
      <Route component={ShopRoutes} />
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
