import React, { createContext, useContext, useState, useEffect } from "react";
import { useLocation } from "wouter";
import { useAuth } from "./AuthContext";
import { toast } from "sonner";

export interface CartItem {
  productId: string;
  name: string;
  brand?: string;
  /** Price of ONE cart unit: a piece, or one pack for loose goods (e.g. the 500 g pack price). */
  pricePaise: number;
  /** Pieces, or number of packs for loose goods. */
  qty: number;
  /** Loose goods only: grams/ml per pack, its label ("500 g"), and the store's rate per kg/L. */
  packQty?: number;
  packLabel?: string;
  unit?: string;
  ratePaise?: number;
  availability: string;
  imageUrl?: string;
  unavailableReason?: string;
}

export interface StoreCart {
  storeSlug: string;
  storeName: string;
  storeId?: string;
  deliveryFeePaise?: number | null;
  minOrderPaise?: number;
  items: CartItem[];
}

interface CartContextType {
  cart: StoreCart | null;
  addToCart: (
    store: { slug: string; name: string; id?: string; deliveryFeePaise?: number | null; minOrderPaise?: number },
    item: Omit<CartItem, "qty">,
    qty?: number
  ) => { conflict: boolean; unauthenticated?: boolean; currentStore?: string; newStore?: string };
  clearAndAddToCart: (
    store: { slug: string; name: string; id?: string; deliveryFeePaise?: number | null; minOrderPaise?: number },
    item: Omit<CartItem, "qty">,
    qty?: number
  ) => void;
  replaceItems: (
    store: { slug: string; name: string; id?: string; deliveryFeePaise?: number | null; minOrderPaise?: number },
    items: CartItem[]
  ) => { conflict: boolean; unauthenticated?: boolean; currentStore?: string; newStore?: string };
  clearAndReplaceItems: (
    store: { slug: string; name: string; id?: string; deliveryFeePaise?: number | null; minOrderPaise?: number },
    items: CartItem[]
  ) => void;
  updateQty: (lineKey: string, qty: number) => void;
  removeFromCart: (lineKey: string) => void;
  setItemUnavailable: (productId: string, reason?: string) => void;
  clearCart: () => void;
  lastValidatedAt: number | null;
  setLastValidatedAt: (time: number) => void;
  itemCount: number;
  subtotalPaise: number;
}

const STORAGE_KEY = "cartpilot_market_cart";

/** One cart line per product, or per (product, pack size) for loose goods. */
export const cartLineKey = (it: { productId: string; packQty?: number }) =>
  it.packQty ? `${it.productId}:${it.packQty}` : it.productId;

const CartContext = createContext<CartContextType | undefined>(undefined);

export function CartProvider({ children }: { children: React.ReactNode }) {
  const { isAuthenticated } = useAuth();
  const [, setLocation] = useLocation();

  const [cart, setCart] = useState<StoreCart | null>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      return saved ? JSON.parse(saved) : null;
    } catch {
      return null;
    }
  });

  const [lastValidatedAt, setLastValidatedAt] = useState<number | null>(null);

  // Clear cart if not logged in
  useEffect(() => {
    if (!isAuthenticated) {
      setCart(null);
      try {
        localStorage.removeItem(STORAGE_KEY);
      } catch {}
    }
  }, [isAuthenticated]);

  useEffect(() => {
    if (isAuthenticated && cart && cart.items.length > 0) {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(cart));
    } else {
      localStorage.removeItem(STORAGE_KEY);
    }
  }, [cart, isAuthenticated]);

  // Auto-repair missing storeSlug in existing cart (e.g., from older sessions)
  useEffect(() => {
    if (cart && (!cart.storeSlug || cart.storeSlug === "undefined") && cart.items.length > 0) {
      fetch(`/api/market/products/${cart.items[0].productId}`)
        .then((r) => r.json())
        .then((data) => {
          const offer = data?.offers?.[0];
          if (offer?.store_slug) {
            setCart((prev) =>
              prev
                ? {
                    ...prev,
                    storeSlug: offer.store_slug,
                    storeName: prev.storeName || offer.store_name || "Local Store",
                    storeId: prev.storeId || offer.store_id,
                  }
                : null
            );
          }
        })
        .catch(() => {});
    }
  }, [cart]);

  const promptLogin = () => {
    toast.error("Please log in to add items to your cart");
    const current = window.location.pathname + window.location.search;
    setLocation(`/login?redirect=${encodeURIComponent(current)}`);
  };

  const addToCart = (
    store: { slug?: string; store_slug?: string; name?: string; store_name?: string; id?: string; store_id?: string; deliveryFeePaise?: number | null; minOrderPaise?: number },
    item: Omit<CartItem, "qty">,
    qty = 1
  ) => {
    if (!isAuthenticated) {
      promptLogin();
      return { conflict: false, unauthenticated: true };
    }

    const targetSlug = store.slug || store.store_slug || "";
    const targetName = store.name || store.store_name || "Store";
    const targetId = store.id || store.store_id;

    // Check single-store restriction (§9.1)
    if (cart && cart.items.length > 0 && cart.storeSlug && targetSlug && cart.storeSlug !== targetSlug) {
      return {
        conflict: true,
        currentStore: cart.storeName,
        newStore: targetName,
      };
    }

    setCart((prev) => {
      const currentItems = prev ? [...prev.items] : [];
      const idx = currentItems.findIndex((it) => cartLineKey(it) === cartLineKey(item));

      if (idx >= 0) {
        currentItems[idx] = {
          ...currentItems[idx],
          qty: currentItems[idx].qty + qty,
          availability: item.availability || currentItems[idx].availability,
          pricePaise: item.pricePaise || currentItems[idx].pricePaise,
        };
      } else {
        currentItems.push({ ...item, qty });
      }

      return {
        storeSlug: targetSlug || prev?.storeSlug || "",
        storeName: targetName || prev?.storeName || "",
        storeId: targetId || prev?.storeId,
        deliveryFeePaise: store.deliveryFeePaise !== undefined ? store.deliveryFeePaise : prev?.deliveryFeePaise ?? null, // null = no delivery, 0 = free
        minOrderPaise: store.minOrderPaise ?? prev?.minOrderPaise ?? 0,
        items: currentItems,
      };
    });

    return { conflict: false };
  };

  const clearAndAddToCart = (
    store: { slug?: string; store_slug?: string; name?: string; store_name?: string; id?: string; store_id?: string; deliveryFeePaise?: number | null; minOrderPaise?: number },
    item: Omit<CartItem, "qty">,
    qty = 1
  ) => {
    if (!isAuthenticated) {
      promptLogin();
      return;
    }
    const targetSlug = store.slug || store.store_slug || "";
    const targetName = store.name || store.store_name || "Store";
    const targetId = store.id || store.store_id;

    setCart({
      storeSlug: targetSlug,
      storeName: targetName,
      storeId: targetId,
      deliveryFeePaise: store.deliveryFeePaise ?? null, // null = no delivery, 0 = free
      minOrderPaise: store.minOrderPaise ?? 0,
      items: [{ ...item, qty }],
    });
  };

  const replaceItems = (
    store: { slug: string; name: string; id?: string; deliveryFeePaise?: number | null; minOrderPaise?: number },
    items: CartItem[]
  ) => {
    if (!isAuthenticated) {
      promptLogin();
      return { conflict: false, unauthenticated: true };
    }
    if (cart && cart.items.length > 0 && cart.storeSlug !== store.slug) {
      return {
        conflict: true,
        currentStore: cart.storeName,
        newStore: store.name,
      };
    }

    setCart({
      storeSlug: store.slug,
      storeName: store.name,
      storeId: store.id || cart?.storeId,
      deliveryFeePaise: store.deliveryFeePaise !== undefined ? store.deliveryFeePaise : cart?.deliveryFeePaise ?? null, // null = no delivery, 0 = free
      minOrderPaise: store.minOrderPaise ?? cart?.minOrderPaise ?? 0,
      items,
    });
    return { conflict: false };
  };

  const clearAndReplaceItems = (
    store: { slug: string; name: string; id?: string; deliveryFeePaise?: number | null; minOrderPaise?: number },
    items: CartItem[]
  ) => {
    if (!isAuthenticated) {
      promptLogin();
      return;
    }
    setCart({
      storeSlug: store.slug,
      storeName: store.name,
      storeId: store.id,
      deliveryFeePaise: store.deliveryFeePaise ?? null, // null = no delivery, 0 = free
      minOrderPaise: store.minOrderPaise ?? 0,
      items,
    });
  };

  /** key = cartLineKey(item); for packed goods that is just the productId. */
  const updateQty = (key: string, qty: number) => {
    if (!isAuthenticated) {
      promptLogin();
      return;
    }
    setCart((prev) => {
      if (!prev) return null;
      if (qty <= 0) {
        const nextItems = prev.items.filter((it) => cartLineKey(it) !== key);
        return nextItems.length > 0 ? { ...prev, items: nextItems } : null;
      }
      return {
        ...prev,
        items: prev.items.map((it) =>
          cartLineKey(it) === key ? { ...it, qty } : it
        ),
      };
    });
  };

  const removeFromCart = (key: string) => {
    updateQty(key, 0);
  };

  const setItemUnavailable = (productId: string, reason?: string) => {
    setCart((prev) => {
      if (!prev) return null;
      return {
        ...prev,
        items: prev.items.map((it) =>
          it.productId === productId
            ? { ...it, availability: "out_of_stock", unavailableReason: reason || "Out of stock" }
            : it
        ),
      };
    });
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
        replaceItems,
        clearAndReplaceItems,
        updateQty,
        removeFromCart,
        setItemUnavailable,
        clearCart,
        lastValidatedAt,
        setLastValidatedAt,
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
