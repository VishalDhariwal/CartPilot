import { Ionicons } from '@expo/vector-icons';
import { Stack, useRouter } from 'expo-router';
import React, { useEffect, useState } from 'react';
import { ActivityIndicator, Alert, Image, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { ScalePressable } from '@/components/Motion';
import { THEME, cardShadow } from '@/constants/theme';
import { cartLineKey, useCart } from '@/contexts/CartContext';
import { shopperApi } from '@/lib/shopperApi';
import { availablePacksFor, formatINR, isLoose } from '@/lib/shopperFormat';

export default function CartScreen() {
  const { cart, itemCount, subtotalPaise, updateQty, removeFromCart, clearCart } = useCart();
  const router = useRouter();
  const [validating, setValidating] = useState(false);
  const [invalidReasons, setInvalidReasons] = useState<Record<string, string>>({});

  useEffect(() => {
    if (!cart || cart.items.length === 0) {
      setInvalidReasons({});
      return;
    }
    let alive = true;
    setValidating(true);
    void (async () => {
      const nextReasons: Record<string, string> = {};
      await Promise.all(
        cart.items.map(async (item) => {
          const key = cartLineKey(item);
          try {
            const details = await shopperApi.getProductDetails(item.productId);
            const offer = (details.offers || []).find(
              (o) => o.store_slug === cart.storeSlug || o.store_id === cart.storeId
            );
            if (!offer || offer.availability === 'out_of_stock') {
              nextReasons[key] = 'Currently out of stock';
              return;
            }
            const unit = offer.unit || details.product.unit || item.unit;
            if (isLoose(unit)) {
              const validPacks = availablePacksFor(offer.pack_options, offer.available_qty);
              if (!item.packQty || !validPacks.includes(item.packQty)) {
                nextReasons[key] = validPacks.length
                  ? 'Selected pack size unavailable — remove & pick an available size'
                  : 'Available only at store counter';
                return;
              }
              if (
                offer.available_qty != null &&
                item.packQty * item.qty > offer.available_qty
              ) {
                nextReasons[key] = 'Requested quantity exceeds store stock';
              }
            } else if (offer.available_qty != null && item.qty > offer.available_qty) {
              nextReasons[key] = `Only ${offer.available_qty} left in stock`;
            }
          } catch {
            // Keep existing cart item if offline
          }
        })
      );
      if (alive) {
        setInvalidReasons(nextReasons);
        setValidating(false);
      }
    })();
    return () => {
      alive = false;
    };
  }, [cart]);

  if (!cart || cart.items.length === 0) {
    return (
      <View style={styles.emptyScreen}>
        <Stack.Screen options={{ title: 'Your Cart' }} />
        <View style={styles.emptyCard}>
          <Ionicons name="bag-outline" size={44} color={THEME.textLight} />
          <Text style={styles.emptyTitle}>Your Cart is Empty</Text>
          <Text style={styles.emptySub}>
            Explore neighborhood stores and add groceries to start an order.
          </Text>
          <ScalePressable onPress={() => router.replace('/(tabs)')} style={styles.browseBtn}>
            <Text style={styles.browseBtnText}>Browse Stores</Text>
          </ScalePressable>
        </View>
      </View>
    );
  }

  const hasIssues = Object.keys(invalidReasons).length > 0;

  return (
    <View style={styles.screen}>
      <Stack.Screen options={{ title: `Cart (${itemCount})` }} />

      <ScrollView contentContainerStyle={styles.content}>
        <View style={styles.storeBanner}>
          <View style={styles.storeLeft}>
            <Ionicons name="storefront" size={20} color={THEME.primary} />
            <View>
              <Text style={styles.storeKicker}>ORDERING FROM</Text>
              <Text style={styles.storeName}>{cart.storeName}</Text>
            </View>
          </View>
          <Pressable
            onPress={() =>
              Alert.alert('Clear Cart?', 'Remove all items from your cart?', [
                { text: 'Cancel', style: 'cancel' },
                { text: 'Clear', style: 'destructive', onPress: clearCart },
              ])
            }
          >
            <Text style={styles.clearText}>Clear</Text>
          </Pressable>
        </View>

        {hasIssues ? (
          <View style={styles.issueBanner}>
            <Ionicons name="alert-circle" size={18} color={THEME.danger} />
            <Text style={styles.issueBannerText}>
              Some items or pack sizes are unavailable right now. Remove them to proceed.
            </Text>
          </View>
        ) : null}

        <View style={styles.itemsCard}>
          {cart.items.map((item, idx) => {
            const key = cartLineKey(item);
            const reason = invalidReasons[key];
            return (
              <View
                key={key}
                style={[
                  styles.itemRow,
                  reason && styles.itemRowInvalid,
                  idx === cart.items.length - 1 && { borderBottomWidth: 0 },
                ]}
              >
                <View style={styles.thumb}>
                  {item.imageUrl ? (
                    <Image source={{ uri: item.imageUrl }} style={styles.thumbImg} resizeMode="contain" />
                  ) : (
                    <Ionicons name="basket-outline" size={20} color={THEME.textLight} />
                  )}
                </View>

                <View style={{ flex: 1, gap: 2 }}>
                  <Text style={styles.itemName} numberOfLines={2}>
                    {item.name}
                  </Text>
                  <Text style={styles.itemMeta}>
                    {item.packLabel ? `${item.packLabel} pack · ` : ''}
                    {formatINR(item.pricePaise)} each
                  </Text>
                  {reason ? <Text style={styles.invalidText}>{reason}</Text> : null}
                  <Pressable onPress={() => removeFromCart(key)}>
                    <Text style={styles.removeLink}>Remove</Text>
                  </Pressable>
                </View>

                <View style={styles.rightCol}>
                  <View style={styles.stepper}>
                    <Pressable onPress={() => updateQty(key, item.qty - 1)} style={styles.stepBtn}>
                      <Ionicons name="remove" size={14} color={THEME.text} />
                    </Pressable>
                    <Text style={styles.stepQty}>{item.qty}</Text>
                    <Pressable onPress={() => updateQty(key, item.qty + 1)} style={styles.stepBtn}>
                      <Ionicons name="add" size={14} color={THEME.text} />
                    </Pressable>
                  </View>
                  <Text style={styles.lineTotal}>{formatINR(item.pricePaise * item.qty)}</Text>
                </View>
              </View>
            );
          })}
        </View>
      </ScrollView>

      <View style={styles.dock}>
        <View style={styles.totalRow}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            <Text style={styles.totalLabel}>Items Subtotal</Text>
            {validating ? <ActivityIndicator size="small" color={THEME.primary} /> : null}
          </View>
          <Text style={styles.totalVal}>{formatINR(subtotalPaise)}</Text>
        </View>
        <ScalePressable
          onPress={() => router.push('/checkout' as any)}
          disabled={hasIssues || validating}
          style={[styles.checkoutBtn, (hasIssues || validating) && { opacity: 0.5 }]}
        >
          <Text style={styles.checkoutText}>
            {hasIssues ? 'Fix Unavailable Items First' : 'Proceed to Checkout'}
          </Text>
          {!hasIssues ? <Ionicons name="arrow-forward" size={18} color="#ffffff" /> : null}
        </ScalePressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: THEME.bg },
  emptyScreen: { flex: 1, backgroundColor: THEME.bg, justifyContent: 'center', padding: 24 },
  emptyCard: {
    backgroundColor: THEME.surface,
    borderRadius: 20,
    padding: 28,
    alignItems: 'center',
    gap: 10,
    borderWidth: 1,
    borderColor: THEME.border,
  },
  emptyTitle: { fontSize: 18, fontWeight: '800', color: THEME.text },
  emptySub: { fontSize: 13.5, color: THEME.textMuted, textAlign: 'center', lineHeight: 20 },
  browseBtn: {
    marginTop: 6,
    backgroundColor: THEME.primary,
    paddingHorizontal: 20,
    paddingVertical: 12,
    borderRadius: 12,
  },
  browseBtnText: { color: '#ffffff', fontSize: 14, fontWeight: '800' },
  content: { padding: 14, gap: 12, paddingBottom: 24 },
  storeBanner: {
    backgroundColor: THEME.primaryLight,
    borderWidth: 1,
    borderColor: THEME.primaryBorder,
    borderRadius: 14,
    padding: 13,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  storeLeft: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  storeKicker: { fontSize: 10, fontWeight: '800', color: THEME.primary },
  storeName: { fontSize: 15, fontWeight: '800', color: THEME.text },
  clearText: { fontSize: 13, fontWeight: '700', color: THEME.danger },
  issueBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: THEME.dangerLight,
    borderWidth: 1,
    borderColor: THEME.dangerBorder,
    borderRadius: 12,
    padding: 12,
  },
  issueBannerText: { flex: 1, fontSize: 12.5, fontWeight: '600', color: THEME.danger },
  itemsCard: {
    backgroundColor: THEME.surface,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: THEME.border,
    overflow: 'hidden',
    ...cardShadow,
  },
  itemRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    padding: 14,
    borderBottomWidth: 1,
    borderBottomColor: THEME.borderSubtle,
  },
  itemRowInvalid: { backgroundColor: '#fff1f2' },
  thumb: {
    width: 50,
    height: 50,
    borderRadius: 10,
    backgroundColor: THEME.surfaceMuted,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 4,
  },
  thumbImg: { width: '100%', height: '100%' },
  itemName: { fontSize: 14, fontWeight: '700', color: THEME.text },
  itemMeta: { fontSize: 12, color: THEME.textMuted },
  invalidText: { fontSize: 11.5, fontWeight: '700', color: THEME.danger, marginTop: 2 },
  removeLink: { fontSize: 11.5, fontWeight: '700', color: THEME.danger, marginTop: 2 },
  rightCol: { alignItems: 'flex-end', gap: 6 },
  stepper: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: THEME.surfaceMuted,
    borderWidth: 1,
    borderColor: THEME.border,
    borderRadius: 9,
    paddingHorizontal: 6,
    paddingVertical: 4,
  },
  stepBtn: {
    width: 22,
    height: 22,
    borderRadius: 6,
    backgroundColor: THEME.surface,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stepQty: { fontSize: 13, fontWeight: '800', color: THEME.text, minWidth: 16, textAlign: 'center' },
  lineTotal: { fontSize: 14.5, fontWeight: '800', color: THEME.text },
  dock: {
    backgroundColor: THEME.surface,
    borderTopWidth: 1,
    borderTopColor: THEME.border,
    padding: 16,
    gap: 10,
  },
  totalRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  totalLabel: { fontSize: 14, fontWeight: '600', color: THEME.textMuted },
  totalVal: { fontSize: 20, fontWeight: '800', color: THEME.text },
  checkoutBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    backgroundColor: THEME.primary,
    borderRadius: 14,
    paddingVertical: 14,
  },
  checkoutText: { color: '#ffffff', fontSize: 15, fontWeight: '800' },
});
