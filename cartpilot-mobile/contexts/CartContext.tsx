import { useRouter } from 'expo-router';
import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { Alert } from 'react-native';
import { useCustomerAuth } from '@/contexts/CustomerAuthContext';
import { secureStorage } from '@/lib/storage';

export interface CartItem {
  productId: string;
  name: string;
  brand?: string;
  pricePaise: number;
  qty: number;
  packQty?: number;
  packLabel?: string;
  unit?: string;
  imageUrl?: string;
}

export interface StoreCart {
  storeSlug: string;
  storeName: string;
  storeId?: string;
  deliveryFeePaise?: number | null;
  minOrderPaise?: number;
  items: CartItem[];
}

export interface StoreMetaInput {
  slug: string;
  name: string;
  id?: string;
  deliveryFeePaise?: number | null;
  minOrderPaise?: number;
}

export const cartLineKey = (it: { productId: string; packQty?: number }) =>
  it.packQty ? `${it.productId}:${it.packQty}` : it.productId;

interface CartContextValue {
  cart: StoreCart | null;
  itemCount: number;
  subtotalPaise: number;
  addToCart: (store: StoreMetaInput, item: Omit<CartItem, 'qty'>, qty?: number) => boolean;
  replaceItems: (store: StoreMetaInput, items: CartItem[]) => boolean;
  updateQty: (lineKey: string, nextQty: number) => void;
  removeFromCart: (lineKey: string) => void;
  clearCart: () => void;
}

const CartContext = createContext<CartContextValue | null>(null);

export function CartProvider({ children }: { children: React.ReactNode }) {
  const { isAuthenticated } = useCustomerAuth();
  const router = useRouter();
  const [cart, setCart] = useState<StoreCart | null>(null);

  useEffect(() => {
    void (async () => {
      try {
        const raw = await secureStorage.getCartJson();
        if (raw) setCart(JSON.parse(raw));
      } catch {
        // ignore invalid cart JSON
      }
    })();
  }, []);

  const persist = useCallback((next: StoreCart | null) => {
    setCart(next);
    void secureStorage.setCartJson(next && next.items.length > 0 ? JSON.stringify(next) : null);
  }, []);

  const addToCart = useCallback(
    (store: StoreMetaInput, item: Omit<CartItem, 'qty'>, qty = 1): boolean => {
      if (!isAuthenticated) {
        Alert.alert('Sign In Required', 'Log in with your mobile number to add items to your cart.', [
          { text: 'Cancel', style: 'cancel' },
          { text: 'Log in', onPress: () => router.push('/shop-login' as any) },
        ]);
        return false;
      }

      const applyAdd = (baseCart: StoreCart | null) => {
        const existingItems = baseCart ? [...baseCart.items] : [];
        const key = cartLineKey(item);
        const idx = existingItems.findIndex((it) => cartLineKey(it) === key);
        if (idx >= 0) {
          existingItems[idx] = { ...existingItems[idx], qty: existingItems[idx].qty + qty };
        } else {
          existingItems.push({ ...item, qty });
        }
        persist({
          storeSlug: store.slug,
          storeName: store.name,
          storeId: store.id,
          deliveryFeePaise: store.deliveryFeePaise ?? baseCart?.deliveryFeePaise,
          minOrderPaise: store.minOrderPaise ?? baseCart?.minOrderPaise,
          items: existingItems,
        });
      };

      if (cart && cart.items.length > 0 && cart.storeSlug && store.slug && cart.storeSlug !== store.slug) {
        Alert.alert(
          'Replace Cart Items?',
          `Your cart has items from ${cart.storeName}. Replace them with items from ${store.name}?`,
          [
            { text: 'Keep Current', style: 'cancel' },
            {
              text: 'Replace Cart',
              style: 'destructive',
              onPress: () => applyAdd(null),
            },
          ]
        );
        return false;
      }

      applyAdd(cart);
      return true;
    },
    [cart, isAuthenticated, persist, router]
  );

  const replaceItems = useCallback(
    (store: StoreMetaInput, items: CartItem[]): boolean => {
      if (!isAuthenticated) {
        router.push('/shop-login' as any);
        return false;
      }
      if (!items.length) return false;
      persist({
        storeSlug: store.slug,
        storeName: store.name,
        storeId: store.id,
        deliveryFeePaise: store.deliveryFeePaise,
        minOrderPaise: store.minOrderPaise,
        items,
      });
      return true;
    },
    [isAuthenticated, persist, router]
  );

  const updateQty = useCallback(
    (lineKey: string, nextQty: number) => {
      if (!cart) return;
      if (nextQty <= 0) {
        const filtered = cart.items.filter((it) => cartLineKey(it) !== lineKey);
        persist(filtered.length > 0 ? { ...cart, items: filtered } : null);
        return;
      }
      persist({
        ...cart,
        items: cart.items.map((it) => (cartLineKey(it) === lineKey ? { ...it, qty: nextQty } : it)),
      });
    },
    [cart, persist]
  );

  const removeFromCart = useCallback(
    (lineKey: string) => {
      if (!cart) return;
      const filtered = cart.items.filter((it) => cartLineKey(it) !== lineKey);
      persist(filtered.length > 0 ? { ...cart, items: filtered } : null);
    },
    [cart, persist]
  );

  const clearCart = useCallback(() => {
    persist(null);
  }, [persist]);

  const itemCount = useMemo(
    () => (cart ? cart.items.reduce((sum, it) => sum + it.qty, 0) : 0),
    [cart]
  );
  const subtotalPaise = useMemo(
    () => (cart ? cart.items.reduce((sum, it) => sum + it.pricePaise * it.qty, 0) : 0),
    [cart]
  );

  return (
    <CartContext.Provider
      value={{
        cart,
        itemCount,
        subtotalPaise,
        addToCart,
        replaceItems,
        updateQty,
        removeFromCart,
        clearCart,
      }}
    >
      {children}
    </CartContext.Provider>
  );
}

export function useCart() {
  const ctx = useContext(CartContext);
  if (!ctx) throw new Error('useCart must be used inside CartProvider');
  return ctx;
}
