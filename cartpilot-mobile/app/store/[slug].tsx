import { Ionicons } from '@expo/vector-icons';
import { useQuery } from '@tanstack/react-query';
import { Stack, useLocalSearchParams } from 'expo-router';
import React, { useState } from 'react';
import { ActivityIndicator, FlatList, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { CartFloatingBar } from '@/components/shopper/CartFloatingBar';
import { ProductCard } from '@/components/shopper/ProductCard';
import { THEME } from '@/constants/theme';
import { useCart } from '@/contexts/CartContext';
import { useCustomerLocation } from '@/contexts/LocationContext';
import { shopperApi } from '@/lib/shopperApi';
import { formatDistance, formatINR } from '@/lib/shopperFormat';

export default function StorefrontScreen() {
  const { slug } = useLocalSearchParams<{ slug: string }>();
  const { location, selectedStore, selectStore } = useCustomerLocation();
  const { itemCount } = useCart();
  const [search, setSearch] = useState('');

  const { data: store, isLoading: loadingStore } = useQuery({
    queryKey: ['store-profile', slug],
    queryFn: () => shopperApi.getStoreProfile(slug!),
    enabled: !!slug,
  });

  const { data: catalog, isLoading: loadingCatalog } = useQuery({
    queryKey: ['store-catalog', slug, search],
    queryFn: () =>
      shopperApi.searchCatalog({
        store: slug!,
        q: search.trim() || undefined,
        in_stock_only: true,
        lat: location.lat,
        lng: location.lng,
        page_size: 40,
      }),
    enabled: !!slug,
  });

  const isPinned = selectedStore?.slug === slug;
  const items = catalog?.items || [];

  return (
    <View style={styles.screen}>
      <Stack.Screen options={{ title: store?.name || 'Storefront' }} />

      {loadingStore && !store ? (
        <View style={styles.centered}>
          <ActivityIndicator size="large" color={THEME.primary} />
        </View>
      ) : (
        <FlatList
          data={items}
          numColumns={2}
          keyExtractor={(it, idx) => `${it.product_id}-${idx}`}
          columnWrapperStyle={{ gap: 10 }}
          contentContainerStyle={[styles.content, itemCount > 0 && { paddingBottom: 92 }]}
          ListHeaderComponent={
            <View style={{ gap: 12, marginBottom: 4 }}>
              {store ? (
                <View style={styles.storeHero}>
                  <View style={styles.heroTop}>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.storeName}>{store.name}</Text>
                      <Text style={styles.storeAddr} numberOfLines={2}>
                        {store.address || 'Local Neighborhood Store'}
                      </Text>
                    </View>
                    <View style={[styles.statusBadge, !store.is_open && { backgroundColor: '#f1f5f9' }]}>
                      <Text style={[styles.statusText, !store.is_open && { color: THEME.textMuted }]}>
                        {store.is_open ? 'Open' : 'Closed'}
                      </Text>
                    </View>
                  </View>

                  <View style={styles.metaRow}>
                    {store.distance_km != null ? (
                      <Text style={styles.metaChip}>{formatDistance(store.distance_km)}</Text>
                    ) : null}
                    <Text style={styles.metaChip}>
                      {store.delivery_fee_paise != null
                        ? store.delivery_fee_paise === 0
                          ? 'Free delivery'
                          : `Delivery ${formatINR(store.delivery_fee_paise)}`
                        : 'Pickup only'}
                    </Text>
                    {store.min_order_paise ? (
                      <Text style={styles.metaChip}>Min {formatINR(store.min_order_paise)}</Text>
                    ) : null}
                  </View>

                  <Pressable
                    onPress={() => void selectStore(isPinned ? null : store)}
                    style={[styles.pinBtn, isPinned && styles.pinBtnActive]}
                  >
                    <Ionicons
                      name={isPinned ? 'checkmark-circle' : 'pin-outline'}
                      size={15}
                      color={isPinned ? '#ffffff' : THEME.primary}
                    />
                    <Text style={[styles.pinText, isPinned && { color: '#ffffff' }]}>
                      {isPinned ? 'Shopping at this store (tap to unpin)' : 'Set as active store'}
                    </Text>
                  </Pressable>
                </View>
              ) : null}

              <View style={styles.searchWrap}>
                <Ionicons name="search" size={17} color={THEME.textMuted} />
                <TextInput
                  style={styles.searchInput}
                  placeholder={`Search inside ${store?.name || 'store'}...`}
                  placeholderTextColor={THEME.textLight}
                  value={search}
                  onChangeText={setSearch}
                />
              </View>
            </View>
          }
          ListEmptyComponent={
            loadingCatalog ? (
              <ActivityIndicator size="large" color={THEME.primary} style={{ marginTop: 32 }} />
            ) : (
              <Text style={styles.emptyText}>No matching items available in this store.</Text>
            )
          }
          renderItem={({ item }) => (
            <View style={{ flex: 1, maxWidth: '48.8%' }}>
              <ProductCard item={item} />
            </View>
          )}
        />
      )}

      <CartFloatingBar />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: THEME.bg },
  centered: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  content: { padding: 14, gap: 10, paddingBottom: 32 },
  storeHero: {
    backgroundColor: THEME.surface,
    borderRadius: 18,
    padding: 16,
    borderWidth: 1,
    borderColor: THEME.border,
    gap: 10,
  },
  heroTop: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', gap: 10 },
  storeName: { fontSize: 19, fontWeight: '800', color: THEME.text },
  storeAddr: { fontSize: 12.5, color: THEME.textMuted, marginTop: 2 },
  statusBadge: { backgroundColor: THEME.successLight, paddingHorizontal: 10, paddingVertical: 4, borderRadius: 999 },
  statusText: { fontSize: 11.5, fontWeight: '800', color: THEME.success },
  metaRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  metaChip: {
    fontSize: 11.5,
    fontWeight: '700',
    color: THEME.textSecondary,
    backgroundColor: THEME.surfaceMuted,
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 8,
  },
  pinBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    borderWidth: 1,
    borderColor: THEME.primaryBorder,
    backgroundColor: THEME.primaryLight,
    borderRadius: 10,
    paddingVertical: 9,
  },
  pinBtnActive: { backgroundColor: THEME.primary, borderColor: THEME.primary },
  pinText: { fontSize: 12.5, fontWeight: '700', color: THEME.primary },
  searchWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: THEME.surface,
    borderWidth: 1,
    borderColor: THEME.border,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 9,
  },
  searchInput: { flex: 1, fontSize: 14, color: THEME.text },
  emptyText: { textAlign: 'center', color: THEME.textMuted, marginTop: 32 },
});
