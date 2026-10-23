import React, { createContext, useContext, useState, useEffect } from "react";

export interface CartItem {
  productId: string;
  name: string;
  brand?: string;
  pricePaise: number;
  qty: number;
  availability: string;
  imageUrl?: string;
}

export interface StoreCart {
  storeSlug: string;
  storeName: string;
  storeId?: string;
  deliveryFeePaise?: number;
  minOrderPaise?: number;
  items: CartItem[];
}

interface CartContextType {
  cart: StoreCart | null;
  addToCart: (
    store: { slug: string; name: string; id?: string; deliveryFeePaise?: number; minOrderPaise?: number },
    item: Omit<CartItem, "qty">,
    qty?: number
  ) => { conflict: boolean; currentStore?: string; newStore?: string };
  clearAndAddToCart: (
    store: { slug: string; name: string; id?: string; deliveryFeePaise?: number; minOrderPaise?: number },
    item: Omit<CartItem, "qty">,
    qty?: number
  ) => void;
  updateQty: (productId: string, qty: number) => void;
  removeFromCart: (productId: string) => void;
  clearCart: () => void;
  itemCount: number;
  subtotalPaise: number;
}

const STORAGE_KEY = "cartpilot_market_cart";

const CartContext = createContext<CartContextType | undefined>(undefined);

export function CartProvider({ children }: { children: React.ReactNode }) {
  const [cart, setCart] = useState<StoreCart | null>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      return saved ? JSON.parse(saved) : null;
    } catch {
      return null;
    }
  });

  useEffect(() => {
    if (cart && cart.items.length > 0) {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(cart));
    } else {
      localStorage.removeItem(STORAGE_KEY);
    }
  }, [cart]);

  const addToCart = (
    store: { slug: string; name: string; id?: string; deliveryFeePaise?: number; minOrderPaise?: number },
    item: Omit<CartItem, "qty">,
    qty = 1
  ) => {
    // Check single-store restriction (§9.1)
    if (cart && cart.items.length > 0 && cart.storeSlug !== store.slug) {
      return {
        conflict: true,
        currentStore: cart.storeName,
        newStore: store.name,
      };
    }

    setCart((prev) => {
      const currentItems = prev ? [...prev.items] : [];
      const idx = currentItems.findIndex((it) => it.productId === item.productId);

      if (idx >= 0) {
        currentItems[idx].qty += qty;
      } else {
        currentItems.push({ ...item, qty });
      }

      return {
        storeSlug: store.slug,
        storeName: store.name,
        storeId: store.id || prev?.storeId,
        deliveryFeePaise: store.deliveryFeePaise ?? prev?.deliveryFeePaise ?? 4000,
        minOrderPaise: store.minOrderPaise ?? prev?.minOrderPaise ?? 0,
        items: currentItems,
      };
    });

    return { conflict: false };
  };

  const clearAndAddToCart = (
    store: { slug: string; name: string; id?: string; deliveryFeePaise?: number; minOrderPaise?: number },
    item: Omit<CartItem, "qty">,
    qty = 1
  ) => {
    setCart({
      storeSlug: store.slug,
      storeName: store.name,
      storeId: store.id,
      deliveryFeePaise: store.deliveryFeePaise ?? 4000,
      minOrderPaise: store.minOrderPaise ?? 0,
      items: [{ ...item, qty }],
    });
  };

  const updateQty = (productId: string, qty: number) => {
    setCart((prev) => {
      if (!prev) return null;
      if (qty <= 0) {
        const nextItems = prev.items.filter((it) => it.productId !== productId);
        return nextItems.length > 0 ? { ...prev, items: nextItems } : null;
      }
      return {
        ...prev,
        items: prev.items.map((it) =>
          it.productId === productId ? { ...it, qty } : it
        ),
      };
    });
  };

  const removeFromCart = (productId: string) => {
    updateQty(productId, 0);
  };

  const clearCart = () => {
    setCart(null);
  };

  const itemCount = cart?.items.reduce((sum, it) => sum + it.qty, 0) || 0;
  const subtotalPaise =
    cart?.items.reduce((sum, it) => sum + it.pricePaise * it.qty, 0) || 0;

  return (
    <CartContext.Provider
      value={{
        cart,
        addToCart,
        clearAndAddToCart,
        updateQty,
        removeFromCart,
        clearCart,
        itemCount,
        subtotalPaise,
      }}
    >
      {children}
    </CartContext.Provider>
  );
}

export function useCart() {
  const ctx = useContext(CartContext);
  if (!ctx) throw new Error("useCart must be used within a CartProvider");
  return ctx;
}
