import React, { Suspense, useEffect } from "react";
import { Redirect, Route, Switch, useLocation } from "wouter";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";

import ErrorBoundary from "./components/ErrorBoundary";
import { ThemeProvider } from "./contexts/ThemeContext";
import { AuthProvider, useAuth } from "./contexts/AuthContext";
import { CartProvider } from "./contexts/CartContext";

// Keep HomePage & ShopLayout eager for fast "/" LCP.
import { ShopLayout } from "./shop/components/layout/ShopLayout";
import { HomePage } from "./shop/pages/HomePage";

function lazyNamed<T extends Record<string, any>, K extends keyof T>(
  loader: () => Promise<T>,
  name: K
) {
  return React.lazy(() =>
    loader().then((m) => ({ default: m[name] as React.ComponentType<any> }))
  );
}

// Merchant & Checkout areas (fully isolated from shopper entry bundle)
const Auth = React.lazy(() => import("./pages/Auth"));
const MerchantSignup = lazyNamed(() => import("./pages/Auth"), "MerchantSignup");
const StoreAdminRoutes = React.lazy(() => import("./pages/store-admin/StoreAdminRoutes"));
const FakeRazorpayCheckout = React.lazy(() => import("./pages/checkout/FakeRazorpayCheckout"));

// Secondary shopper pages (loaded on demand)
const SearchPage = lazyNamed(() => import("./shop/pages/SearchPage"), "SearchPage");
const ProductPage = lazyNamed(() => import("./shop/pages/ProductPage"), "ProductPage");
const StorePage = lazyNamed(() => import("./shop/pages/StorePage"), "StorePage");
const CartPage = lazyNamed(() => import("./shop/pages/CartPage"), "CartPage");
const CheckoutPage = lazyNamed(() => import("./shop/pages/CheckoutPage"), "CheckoutPage");
const OrdersListPage = lazyNamed(() => import("./shop/pages/OrdersListPage"), "OrdersListPage");
const OrderTrackingPage = lazyNamed(() => import("./shop/pages/OrderTrackingPage"), "OrderTrackingPage");
const LoginPage = lazyNamed(() => import("./shop/pages/LoginPage"), "LoginPage");
const SignupPage = lazyNamed(() => import("./shop/pages/SignupPage"), "SignupPage");
const AccountPage = lazyNamed(() => import("./shop/pages/AccountPage"), "AccountPage");
const HelpPage = lazyNamed(() => import("./shop/pages/HelpPage"), "HelpPage");
const NotFoundPage = lazyNamed(() => import("./shop/pages/NotFoundPage"), "NotFoundPage");

function PageFallback() {
  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 py-8 space-y-6 animate-pulse" aria-label="Loading">
      <div className="h-8 w-56 bg-slate-200 rounded-lg" />
      <div className="h-64 bg-slate-200 rounded-2xl" />
    </div>
  );
}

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

function ShopRoutes() {
  return (
    <ShopLayout>
      <Suspense fallback={<PageFallback />}>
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
      </Suspense>
    </ShopLayout>
  );
}

function AppRoutes() {
  return (
    <Suspense fallback={<PageFallback />}>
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
    </Suspense>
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
