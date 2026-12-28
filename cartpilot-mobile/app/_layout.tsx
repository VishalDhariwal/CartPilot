import { useFonts } from 'expo-font';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { DarkTheme, DefaultTheme, Stack, ThemeProvider, useRouter, useSegments } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { useEffect } from 'react';
import { ActivityIndicator, View } from 'react-native';
import 'react-native-reanimated';

import { useColorScheme } from '@/components/useColorScheme';
import { AppModeProvider, useAppMode } from '@/contexts/AppModeContext';
import { CartProvider } from '@/contexts/CartContext';
import { CustomerAuthProvider } from '@/contexts/CustomerAuthContext';
import { LocationProvider } from '@/contexts/LocationContext';
import { StaffAuthProvider, useStaffAuth } from '@/contexts/StaffAuthContext';
import { TabConfigProvider } from '@/contexts/TabConfigContext';

export { ErrorBoundary } from 'expo-router';

export const unstable_settings = {
  initialRouteName: '(tabs)',
};

SplashScreen.preventAutoHideAsync();

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      retry: 1,
    },
  },
});

export default function RootLayout() {
  const [loaded, error] = useFonts({
    SpaceMono: require('../assets/fonts/SpaceMono-Regular.ttf'),
  });

  useEffect(() => {
    if (error) throw error;
  }, [error]);

  useEffect(() => {
    if (loaded) {
      SplashScreen.hideAsync();
    }
  }, [loaded]);

  if (!loaded) {
    return null;
  }

  return (
    <QueryClientProvider client={queryClient}>
      <AppModeProvider>
        <StaffAuthProvider>
          <CustomerAuthProvider>
            <LocationProvider>
              <CartProvider>
                <TabConfigProvider>
                  <RootLayoutNav />
                </TabConfigProvider>
              </CartProvider>
            </LocationProvider>
          </CustomerAuthProvider>
        </StaffAuthProvider>
      </AppModeProvider>
    </QueryClientProvider>
  );
}

function RootLayoutNav() {
  const colorScheme = useColorScheme();
  const { appMode, isLoaded: modeLoaded } = useAppMode();
  const { isLoading: staffLoading, isAuthenticated: isStaffAuthenticated } = useStaffAuth();
  const segments = useSegments();
  const router = useRouter();

  useEffect(() => {
    if (!modeLoaded || staffLoading) return;
    const seg = segments[0] as string;
    const onMerchantAuth = seg === 'login' || seg === 'merchant-signup';
    const onShopperAuth = seg === 'shop-login' || seg === 'shop-signup';

    if (appMode === 'merchant') {
      if (!isStaffAuthenticated && !onMerchantAuth) {
        router.replace('/login');
      } else if (isStaffAuthenticated && (onMerchantAuth || onShopperAuth)) {
        router.replace('/(tabs)');
      }
    } else {
      // Shopper mode allows browsing freely without staff auth; clear merchant auth screens if active
      if (onMerchantAuth) {
        router.replace('/(tabs)');
      }
    }
  }, [appMode, modeLoaded, staffLoading, isStaffAuthenticated, segments, router]);

  if (!modeLoaded || (appMode === 'merchant' && staffLoading)) {
    return (
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: '#f8fafc' }}>
        <ActivityIndicator size="large" color="#0f766e" />
      </View>
    );
  }

  return (
    <ThemeProvider value={colorScheme === 'dark' ? DarkTheme : DefaultTheme}>
      <Stack>
        <Stack.Screen name="login" options={{ headerShown: false }} />
        <Stack.Screen name="merchant-signup" options={{ headerShown: false }} />
        <Stack.Screen name="shop-login" options={{ headerShown: false }} />
        <Stack.Screen name="shop-signup" options={{ headerShown: false }} />
        <Stack.Screen name="(tabs)" options={{ headerShown: false }} />

        {/* Shopper Stack Screens */}
        <Stack.Screen name="cart" options={{ title: 'Your Cart' }} />
        <Stack.Screen name="checkout" options={{ title: 'Checkout' }} />
        <Stack.Screen name="store/[slug]" options={{ title: 'Storefront' }} />
        <Stack.Screen name="product/[id]" options={{ title: 'Product Details' }} />
        <Stack.Screen name="order/[id]" options={{ title: 'Order Tracking' }} />

        {/* Merchant Stack Screens */}
        <Stack.Screen name="today" options={{ title: 'Today' }} />
        <Stack.Screen name="billing" options={{ title: 'Billing' }} />
        <Stack.Screen name="orders" options={{ title: 'Orders' }} />
        <Stack.Screen name="copilot" options={{ title: 'Copilot' }} />
        <Stack.Screen name="stock" options={{ title: 'Stock' }} />
        <Stack.Screen name="sales" options={{ title: 'Sales' }} />
        <Stack.Screen name="stock-ledger" options={{ title: 'Stock Ledger' }} />
        <Stack.Screen name="purchase" options={{ title: 'Purchase' }} />
        <Stack.Screen name="online-shop" options={{ title: 'Online Shop' }} />
        <Stack.Screen name="staff" options={{ title: 'Staff' }} />
        <Stack.Screen name="settings" options={{ title: 'Settings' }} />
        <Stack.Screen name="modal" options={{ presentation: 'modal', title: 'About CartPilot' }} />
      </Stack>
    </ThemeProvider>
  );
}
