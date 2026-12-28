import { Ionicons } from '@expo/vector-icons';
import { useQuery } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import React from 'react';
import { ActivityIndicator, Alert, FlatList, Pressable, RefreshControl, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ScalePressable } from '@/components/Motion';
import { THEME, cardShadow } from '@/constants/theme';
import { CartItem, useCart } from '@/contexts/CartContext';
import { useCustomerAuth } from '@/contexts/CustomerAuthContext';
import { CustomerOrder, shopperApi } from '@/lib/shopperApi';
import {
  availablePacksFor,
  formatCustomerOrderId,
  formatDate,
  formatINR,
  isLoose,
  packLabel,
  packPricePaise,
} from '@/lib/shopperFormat';

const STATUS_BADGE: Record<string, { label: string; bg: string; fg: string }> = {
  CREATED: { label: 'Created', bg: '#f1f5f9', fg: '#475569' },
  CONFIRMED: { label: 'Confirmed', bg: '#dbeafe', fg: '#1d4ed8' },
  PICKING: { label: 'Packing', bg: '#fef3c7', fg: '#92400e' },
  READY_FOR_PICKUP: { label: 'Ready', bg: '#ecfdf5', fg: '#065f46' },
  OUT_FOR_DELIVERY: { label: 'On the Way', bg: '#e0f2fe', fg: '#0369a1' },
  COMPLETED: { label: 'Delivered', bg: '#ecfdf5', fg: '#065f46' },
  CANCELLED: { label: 'Cancelled', bg: '#fff1f2', fg: '#be123c' },
  placed: { label: 'Placed', bg: '#dbeafe', fg: '#1d4ed8' },
  accepted: { label: 'Accepted', bg: '#f0fdfa', fg: '#0f766e' },
  packed: { label: 'Packed', bg: '#fef3c7', fg: '#92400e' },
  out_for_delivery: { label: 'On the Way', bg: '#e0f2fe', fg: '#0369a1' },
  completed: { label: 'Delivered', bg: '#ecfdf5', fg: '#065f46' },
  cancelled: { label: 'Cancelled', bg: '#fff1f2', fg: '#be123c' },
};

export function ShopOrdersView() {
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { isAuthenticated } = useCustomerAuth();
  const { replaceItems } = useCart();

  const { data, isLoading, isRefetching, refetch } = useQuery({
    queryKey: ['customer-orders'],
    queryFn: () => shopperApi.listCustomerOrders(),
    enabled: isAuthenticated,
    refetchInterval: 20_000,
  });

  const handleBuyAgain = async (order: CustomerOrder) => {
    const rawLines = order.lines || order.items || [];
    if (!rawLines.length) return;

    const cartItems: CartItem[] = [];
    let skipped = 0;

    for (const l of rawLines as any[]) {
      try {
        const details = await shopperApi.getProductDetails(l.product_id);
        const offer = details.offers?.find(
          (o) =>
            (order.store_slug && o.store_slug === order.store_slug) || o.store_id === order.store_id
        );
        if (!offer || offer.availability === 'out_of_stock') {
          skipped++;
          continue;
        }
        const unit = offer.unit || details.product.unit || l.unit;
        const loose = isLoose(unit);
        const validPacks = loose ? availablePacksFor(offer.pack_options, offer.available_qty) : [];
        let chosenPack: number | undefined;
        if (loose) {
          chosenPack = l.pack_qty && validPacks.includes(l.pack_qty) ? l.pack_qty : validPacks[0];
          if (!chosenPack) {
            skipped++;
            continue;
          }
        }
        cartItems.push({
          productId: l.product_id,
          name: details.product.name || l.product_name || l.name || 'Item',
          pricePaise: chosenPack
            ? packPricePaise(chosenPack, offer.price_paise, offer.price_unit_qty || 1000)
            : offer.price_paise,
          qty: l.qty || 1,
          packQty: chosenPack,
          packLabel: chosenPack ? packLabel(chosenPack, unit) : undefined,
          unit,
          imageUrl: details.product.images?.[0],
        });
      } catch {
        skipped++;
      }
    }

    if (!cartItems.length) {
      Alert.alert('Unavailable', 'Items from this order are currently unavailable online.');
      return;
    }

    const ok = replaceItems(
      {
        slug: order.store_slug || order.store_id,
        name: order.store_name || 'Local Store',
        id: order.store_id,
      },
      cartItems
    );
    if (ok) {
      if (skipped > 0) {
        Alert.alert('Partially Added', `${skipped} unavailable item(s) were skipped.`);
      }
      router.push('/cart' as any);
    }
  };

  if (!isAuthenticated) {
    return (
      <View style={[styles.emptyScreen, { paddingTop: insets.top }]}>
        <View style={styles.emptyCard}>
          <Ionicons name="receipt-outline" size={42} color={THEME.primary} />
          <Text style={styles.emptyTitle}>Sign in to view orders</Text>
          <Text style={styles.emptySub}>
            Track live order progress, pickup codes, and reorder past baskets.
          </Text>
          <ScalePressable onPress={() => router.push('/shop-login' as any)} style={styles.loginBtn}>
            <Text style={styles.loginBtnText}>Log in</Text>
          </ScalePressable>
          <Pressable onPress={() => router.push('/shop-signup' as any)} style={{ marginTop: 6 }}>
            <Text style={{ color: THEME.primary, fontWeight: '700', fontSize: 13 }}>
              New shopper? Create an account
            </Text>
          </Pressable>
        </View>
      </View>
    );
  }

  const orders = data?.orders || [];

  return (
    <View style={[styles.screen, { paddingTop: Math.max(insets.top, 6) }]}>
      <View style={styles.headerBar}>
        <Text style={styles.headerTitle}>My Orders</Text>
      </View>

      {isLoading && !data ? (
        <View style={styles.centered}>
          <ActivityIndicator size="large" color={THEME.primary} />
        </View>
      ) : (
        <FlatList
          data={orders}
          keyExtractor={(item) => item.id}
          contentContainerStyle={styles.listContent}
          refreshControl={
            <RefreshControl
              refreshing={isRefetching}
              onRefresh={() => void refetch()}
              tintColor={THEME.primary}
            />
          }
          ListEmptyComponent={
            <View style={styles.emptyCard}>
              <Ionicons name="bag-outline" size={38} color={THEME.textLight} />
              <Text style={styles.emptyTitle}>No Orders Yet</Text>
              <Text style={styles.emptySub}>Start exploring neighborhood stores to place your first order.</Text>
            </View>
          }
          renderItem={({ item: ord }) => {
            const st = STATUS_BADGE[ord.status] || {
              label: ord.status,
              bg: '#f1f5f9',
              fg: '#475569',
            };
            const lineCount = (ord.lines || ord.items || []).length;

            return (
              <Pressable
                onPress={() => router.push(`/order/${ord.id}` as any)}
                style={styles.card}
              >
                <View style={styles.topRow}>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.orderCode}>{formatCustomerOrderId(ord)}</Text>
                    <Text style={styles.storeName}>{ord.store_name || 'Neighborhood Store'}</Text>
                  </View>
                  <View style={[styles.badge, { backgroundColor: st.bg }]}>
                    <Text style={[styles.badgeText, { color: st.fg }]}>{st.label}</Text>
                  </View>
                </View>

                <Text style={styles.metaText}>
                  {lineCount} item{lineCount === 1 ? '' : 's'} · {formatDate(ord.created_at)}
                </Text>

                <View style={styles.footerRow}>
                  <Text style={styles.total}>{formatINR(ord.total_paise)}</Text>
                  <View style={{ flexDirection: 'row', gap: 8 }}>
                    <Pressable onPress={() => void handleBuyAgain(ord)} style={styles.reorderBtn}>
                      <Ionicons name="repeat" size={14} color={THEME.primary} />
                      <Text style={styles.reorderText}>Buy Again</Text>
                    </Pressable>
                    <View style={styles.trackBtn}>
                      <Text style={styles.trackText}>Track →</Text>
                    </View>
                  </View>
                </View>
              </Pressable>
            );
          }}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: THEME.bg },
  centered: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  headerBar: {
    backgroundColor: THEME.surface,
    paddingHorizontal: 16,
    paddingBottom: 12,
    borderBottomWidth: 1,
    borderBottomColor: THEME.border,
  },
  headerTitle: { fontSize: 19, fontWeight: '800', color: THEME.text },
  listContent: { padding: 14, gap: 12, paddingBottom: 32 },
  emptyScreen: { flex: 1, backgroundColor: THEME.bg, justifyContent: 'center', padding: 24 },
  emptyCard: {
    backgroundColor: THEME.surface,
    borderRadius: 18,
    padding: 26,
    alignItems: 'center',
    gap: 8,
    borderWidth: 1,
    borderColor: THEME.border,
    marginTop: 20,
  },
  emptyTitle: { fontSize: 17, fontWeight: '800', color: THEME.text },
  emptySub: { fontSize: 13, color: THEME.textMuted, textAlign: 'center' },
  loginBtn: {
    marginTop: 6,
    backgroundColor: THEME.primary,
    paddingHorizontal: 24,
    paddingVertical: 11,
    borderRadius: 12,
  },
  loginBtnText: { color: '#ffffff', fontSize: 14, fontWeight: '800' },
  card: {
    backgroundColor: THEME.surface,
    borderRadius: 16,
    padding: 15,
    borderWidth: 1,
    borderColor: THEME.border,
    gap: 8,
    ...cardShadow,
  },
  topRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start' },
  orderCode: { fontSize: 15.5, fontWeight: '800', color: THEME.text },
  storeName: { fontSize: 12.5, fontWeight: '600', color: THEME.primary, marginTop: 1 },
  badge: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: 999 },
  badgeText: { fontSize: 11.5, fontWeight: '800' },
  metaText: { fontSize: 12, color: THEME.textMuted },
  footerRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingTop: 8,
    borderTopWidth: 1,
    borderTopColor: THEME.borderSubtle,
  },
  total: { fontSize: 17, fontWeight: '800', color: THEME.text },
  reorderBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: THEME.primaryLight,
    borderWidth: 1,
    borderColor: THEME.primaryBorder,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 9,
  },
  reorderText: { fontSize: 12, fontWeight: '700', color: THEME.primary },
  trackBtn: {
    backgroundColor: THEME.surfaceMuted,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 9,
  },
  trackText: { fontSize: 12, fontWeight: '700', color: THEME.text },
});
