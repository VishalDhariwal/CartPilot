import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { Route, Switch, useLocation } from "wouter";
import ErrorBoundary from "./components/ErrorBoundary";
import { ThemeProvider } from "./contexts/ThemeContext";
import { AuthProvider, useAuth } from "./contexts/AuthContext";
import Auth from "./pages/Auth";
import BuyerApp from "./pages/buyer/BuyerApp";
import Home from "./pages/Home";
import FakeRazorpayCheckout from "./pages/checkout/FakeRazorpayCheckout";
import { useEffect } from "react";

import PosScreen from "./pages/store-admin/PosScreen";
import OnboardingWizard from "./pages/store-admin/OnboardingWizard";
import ProductsListingsPage from "./pages/store-admin/ProductsListingsPage";
import InventoryPage from "./pages/store-admin/InventoryPage";
import CountSessionsPage from "./pages/store-admin/CountSessionsPage";
import StoreSettingsPage from "./pages/store-admin/StoreSettingsPage";
import StoreOrdersBoard from "./pages/store-admin/StoreOrdersBoard";

import MarketplaceHomePage from "./pages/marketplace/MarketplaceHomePage";
import StoreProfilePage from "./pages/marketplace/StoreProfilePage";
import CheckoutPage from "./pages/marketplace/CheckoutPage";
import OrderTrackingPage from "./pages/marketplace/OrderTrackingPage";
import { CartProvider } from "./contexts/CartContext";

function ProtectedRouter() {
  const { user, isAuthenticated } = useAuth();
  const [location, setLocation] = useLocation();

  useEffect(() => {
    const isPublicMarketRoute =
      location.startsWith("/pay") ||
      location.startsWith("/checkout") ||
      location.startsWith("/market") ||
      location.startsWith("/s/") ||
      location.startsWith("/orders") ||
      location === "/";
    const isStoreAdminRoute = location.startsWith("/store-admin");

    if (!isAuthenticated && !isStoreAdminRoute && !isPublicMarketRoute && location !== "/auth") {
      setLocation("/auth");
    }
  }, [isAuthenticated, location, user]);

  return (
    <Switch>
      <Route path="/auth" component={Auth} />
      <Route path="/buyer" component={MarketplaceHomePage} />
      <Route path="/merchant" component={Home} />
      <Route path="/merchant/*" component={Home} />

      {/* Store Admin */}
      <Route path="/store-admin/pos" component={PosScreen} />
      <Route path="/store-admin/orders" component={StoreOrdersBoard} />
      <Route path="/store-admin/onboarding" component={OnboardingWizard} />
      <Route path="/store-admin/products" component={ProductsListingsPage} />
      <Route path="/store-admin/inventory" component={InventoryPage} />
      <Route path="/store-admin/counts" component={CountSessionsPage} />
      <Route path="/store-admin/settings" component={StoreSettingsPage} />
      <Route path="/store-admin" component={PosScreen} />

      {/* Customer Marketplace */}
      <Route path="/market" component={MarketplaceHomePage} />
      <Route path="/s/:slug" component={StoreProfilePage} />
      <Route path="/checkout" component={CheckoutPage} />
      <Route path="/orders/:id" component={OrderTrackingPage} />
      <Route path="/orders" component={MarketplaceHomePage} />
      <Route path="/pay" component={FakeRazorpayCheckout} />
      <Route path="/checkout/pay" component={FakeRazorpayCheckout} />

      <Route path="/" component={MarketplaceHomePage} />
      <Route path="*" component={MarketplaceHomePage} />
    </Switch>
  );
}

function App() {
  return (
    <ErrorBoundary>
      <AuthProvider>
        <CartProvider>
          <ThemeProvider defaultTheme="light">
            <TooltipProvider>
              <Toaster />
              <ProtectedRouter />
            </TooltipProvider>
          </ThemeProvider>
        </CartProvider>
      </AuthProvider>
    </ErrorBoundary>
  );
}

export default App;
