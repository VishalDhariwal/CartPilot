import { Ionicons } from '@expo/vector-icons';
import { useQuery } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import React, { useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { MotionCard, ScalePressable } from '@/components/Motion';
import { CartFloatingBar } from '@/components/shopper/CartFloatingBar';
import { LocationModal } from '@/components/shopper/LocationModal';
import { ProductCard } from '@/components/shopper/ProductCard';
import { THEME, cardShadow } from '@/constants/theme';
import { useAppMode } from '@/contexts/AppModeContext';
import { useCart } from '@/contexts/CartContext';
import { useCustomerAuth } from '@/contexts/CustomerAuthContext';
import { useCustomerLocation } from '@/contexts/LocationContext';
import { shopperApi } from '@/lib/shopperApi';
import { formatDistance, formatINR } from '@/lib/shopperFormat';

export function ShopHomeView() {
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { setAppMode } = useAppMode();
  const { isAuthenticated: isShopperLoggedIn } = useCustomerAuth();
  const { location, selectedStore, selectStore } = useCustomerLocation();
  const { itemCount } = useCart();
  const [locOpen, setLocOpen] = useState(false);

  const storeSlug = selectedStore?.slug;

  const {
    data: storesData,
    isRefetching: refetchingStores,
    refetch: refetchStores,
  } = useQuery({
    queryKey: ['market-stores', location.lat, location.lng, location.isDefault],
    queryFn: () =>
      shopperApi.getNearbyStores(
        location.isDefault ? {} : { lat: location.lat, lng: location.lng, radius_km: 25 }
      ),
  });

  const { data: catData, refetch: refetchCats } = useQuery({
    queryKey: ['market-cats', location.lat, location.lng, storeSlug],
    queryFn: () =>
      shopperApi.getCategories({
        ...(location.isDefault ? {} : { lat: location.lat, lng: location.lng }),
        store: storeSlug,
      }),
  });

  const {
    data: popularData,
    isLoading: loadingPopular,
    isRefetching: refetchingPop,
    refetch: refetchPop,
  } = useQuery({
    queryKey: ['market-popular', location.lat, location.lng, storeSlug],
    queryFn: () =>
      shopperApi.searchCatalog({
        lat: location.lat,
        lng: location.lng,
        in_stock_only: true,
        store: storeSlug,
        page_size: 12,
        sort: 'relevance',
      }),
  });

  const stores = storesData?.stores || [];
  const categories = useMemo(
    () => [...(catData?.categories || [])].sort((a, b) => b.product_count - a.product_count),
    [catData]
  );
  const popular = popularData?.items || [];

  return (
    <View style={[styles.screen, { paddingTop: Math.max(insets.top, 6) }]}>
      <View style={styles.headerBar}>
        <Pressable onPress={() => setLocOpen(true)} style={styles.locBtn}>
          <View style={styles.locIcon}>
            <Ionicons name="location" size={16} color={THEME.primary} />
          </View>
          <View style={{ flex: 1 }}>
            <Text style={styles.locKicker}>SHOPPING NEAR</Text>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
              <Text style={styles.locTitle} numberOfLines={1}>
                {location.label}
              </Text>
              <Ionicons name="chevron-down" size={14} color={THEME.textMuted} />
            </View>
          </View>
        </Pressable>

        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          {!isShopperLoggedIn ? (
            <Pressable
              onPress={() => void setAppMode('merchant')}
              style={styles.partnerPill}
            >
              <Ionicons name="storefront-outline" size={14} color={THEME.primary} />
              <Text style={styles.partnerPillText}>Merchant</Text>
            </Pressable>
          ) : null}

          <Pressable onPress={() => router.push('/cart' as any)} style={styles.cartHeaderBtn}>
            <Ionicons name="bag-handle-outline" size={21} color={THEME.text} />
            {itemCount > 0 ? (
              <View style={styles.cartHeaderBadge}>
                <Text style={styles.cartHeaderBadgeText}>{itemCount}</Text>
              </View>
            ) : null}
          </Pressable>
        </View>
      </View>

      <ScrollView
        contentContainerStyle={[styles.content, itemCount > 0 && { paddingBottom: 92 }]}
        refreshControl={
          <RefreshControl
            refreshing={refetchingStores || refetchingPop}
            onRefresh={() => {
              void refetchStores();
              void refetchCats();
              void refetchPop();
            }}
            tintColor={THEME.primary}
          />
        }
      >
        <ScalePressable
          onPress={() => router.push('/(tabs)/slot2' as any)}
          style={styles.searchTrigger}
        >
          <Ionicons name="search" size={18} color={THEME.textMuted} />
          <Text style={styles.searchPlaceholder}>
            Search milk, atta, dal, snacks, or recipes...
          </Text>
        </ScalePressable>

        {selectedStore ? (
          <MotionCard index={0} style={styles.heroCard}>
            <View style={{ flex: 1, gap: 4 }}>
              <Text style={styles.heroKicker}>SHOPPING AT</Text>
              <Text style={styles.heroTitle}>{selectedStore.name}</Text>
              <Text style={styles.heroMeta}>
                {selectedStore.is_open ? '● Open now' : 'Closed now'}
                {selectedStore.delivery_fee_paise != null
                  ? selectedStore.delivery_fee_paise === 0
                    ? ' · Free delivery'
                    : ` · Delivery ${formatINR(selectedStore.delivery_fee_paise)}`
                  : ' · Store Pickup'}
              </Text>
            </View>
            <View style={styles.heroActions}>
              <Pressable
                onPress={() => router.push(`/store/${selectedStore.slug}` as any)}
                style={styles.heroWhiteBtn}
              >
                <Text style={styles.heroWhiteBtnText}>Storefront</Text>
              </Pressable>
              <Pressable onPress={() => void selectStore(null)} style={styles.heroOutlineBtn}>
                <Text style={styles.heroOutlineBtnText}>All Stores</Text>
              </Pressable>
            </View>
          </MotionCard>
        ) : (
          <MotionCard index={0} style={styles.heroCard}>
            <Text style={styles.heroTitle}>Fresh essentials from stores around you</Text>
            <Text style={styles.heroSub}>
              Order directly from nearby neighborhood kiranas for quick pickup or doorstep delivery.
            </Text>
            {isShopperLoggedIn ? (
              <Pressable
                onPress={() => router.push('/(tabs)/slot3' as any)}
                style={styles.heroAiBtn}
              >
                <Ionicons name="sparkles" size={15} color={THEME.primary} />
                <Text style={styles.heroAiText}>Plan my basket with AI Assistant</Text>
                <Ionicons name="arrow-forward" size={14} color={THEME.primary} />
              </Pressable>
            ) : null}
          </MotionCard>
        )}

        {stores.length > 0 ? (
          <View style={styles.section}>
            <View style={styles.sectionHeader}>
              <Text style={styles.sectionTitle}>Nearby Stores ({stores.length})</Text>
              {selectedStore ? (
                <Pressable onPress={() => void selectStore(null)}>
                  <Text style={styles.linkText}>Show all</Text>
                </Pressable>
              ) : null}
            </View>
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.horizontalRail}
            >
              {stores.map((st) => {
                const isSelected = selectedStore?.slug === st.slug;
                return (
                  <Pressable
                    key={st.id}
                    onPress={() => router.push(`/store/${st.slug}` as any)}
                    style={[styles.storeCard, isSelected && styles.storeCardActive]}
                  >
                    <View style={styles.storeTopRow}>
                      <View style={styles.storeAvatar}>
                        <Ionicons name="storefront" size={18} color={THEME.primary} />
                      </View>
                      <View
                        style={[
                          styles.openBadge,
                          !st.is_open && { backgroundColor: '#f1f5f9' },
                        ]}
                      >
                        <Text style={[styles.openText, !st.is_open && { color: THEME.textMuted }]}>
                          {st.is_open ? 'Open' : 'Closed'}
                        </Text>
                      </View>
                    </View>
                    <Text style={styles.storeName} numberOfLines={1}>
                      {st.name}
                    </Text>
                    <Text style={styles.storeMeta} numberOfLines={1}>
                      {st.distance_km != null ? `${formatDistance(st.distance_km)} · ` : ''}
                      {st.delivery_fee_paise != null
                        ? st.delivery_fee_paise === 0
                          ? 'Free del.'
                          : `${formatINR(st.delivery_fee_paise)} del.`
                        : 'Pickup only'}
                    </Text>
                  </Pressable>
                );
              })}
            </ScrollView>
          </View>
        ) : null}

        {categories.length > 0 ? (
          <View style={styles.section}>
            <Text style={styles.sectionTitle}>Shop by Category</Text>
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.horizontalRail}
            >
              {categories.slice(0, 12).map((cat) => (
                <Pressable
                  key={cat.id}
                  onPress={() =>
                    router.push({ pathname: '/(tabs)/slot2', params: { category: cat.id } } as any)
                  }
                  style={styles.catChip}
                >
                  <Text style={styles.catName}>{cat.name}</Text>
                  <Text style={styles.catCount}>{cat.product_count}</Text>
                </Pressable>
              ))}
            </ScrollView>
          </View>
        ) : null}

        <View style={styles.section}>
          <View style={styles.sectionHeader}>
            <Text style={styles.sectionTitle}>
              {selectedStore ? `Popular at ${selectedStore.name}` : 'Fresh & Popular Near You'}
            </Text>
            <Pressable onPress={() => router.push('/(tabs)/slot2' as any)}>
              <Text style={styles.linkText}>See all →</Text>
            </Pressable>
          </View>

          {loadingPopular && popular.length === 0 ? (
            <ActivityIndicator size="large" color={THEME.primary} style={{ marginVertical: 24 }} />
          ) : popular.length === 0 ? (
            <View style={styles.emptyBox}>
              <Text style={styles.emptyText}>No in-stock products found in this area.</Text>
            </View>
          ) : (
            <View style={styles.grid}>
              {popular.map((item) => (
                <View key={`${item.store_id}-${item.product_id}`} style={styles.gridCell}>
                  <ProductCard item={item} />
                </View>
              ))}
            </View>
          )}
        </View>
      </ScrollView>

      <CartFloatingBar />
      <LocationModal visible={locOpen} onClose={() => setLocOpen(false)} />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: THEME.bg },
  headerBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 14,
    paddingBottom: 10,
    backgroundColor: THEME.surface,
    borderBottomWidth: 1,
    borderBottomColor: THEME.border,
  },
  locBtn: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 10, marginRight: 8 },
  locIcon: {
    width: 34,
    height: 34,
    borderRadius: 11,
    backgroundColor: THEME.primaryLight,
    borderWidth: 1,
    borderColor: THEME.primaryBorder,
    alignItems: 'center',
    justifyContent: 'center',
  },
  locKicker: { fontSize: 10, fontWeight: '800', color: THEME.primary, letterSpacing: 0.5 },
  locTitle: { fontSize: 14, fontWeight: '800', color: THEME.text },
  partnerPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: THEME.primaryLight,
    borderWidth: 1,
    borderColor: THEME.primaryBorder,
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 10,
  },
  partnerPillText: { fontSize: 12, fontWeight: '800', color: THEME.primary },
  cartHeaderBtn: {
    width: 40,
    height: 40,
    borderRadius: 12,
    backgroundColor: THEME.surfaceMuted,
    alignItems: 'center',
    justifyContent: 'center',
    position: 'relative',
  },
  cartHeaderBadge: {
    position: 'absolute',
    top: -3,
    right: -3,
    minWidth: 18,
    height: 18,
    borderRadius: 9,
    backgroundColor: THEME.primary,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 4,
  },
  cartHeaderBadgeText: { color: '#ffffff', fontSize: 10, fontWeight: '800' },
  content: { padding: 14, gap: 18, paddingBottom: 32 },
  searchTrigger: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: THEME.surface,
    borderWidth: 1,
    borderColor: THEME.border,
    borderRadius: 14,
    paddingHorizontal: 14,
    paddingVertical: 12,
    ...cardShadow,
  },
  searchPlaceholder: { fontSize: 13.5, color: THEME.textLight, fontWeight: '500', flex: 1 },
  heroCard: {
    backgroundColor: THEME.primary,
    borderRadius: 20,
    padding: 18,
    gap: 8,
    ...cardShadow,
  },
  heroKicker: { fontSize: 10.5, fontWeight: '800', color: '#99f6e4', letterSpacing: 0.6 },
  heroTitle: { fontSize: 20, fontWeight: '800', color: '#ffffff', lineHeight: 26 },
  heroSub: { fontSize: 13, color: '#ccfbf1', lineHeight: 19 },
  heroMeta: { fontSize: 12.5, color: '#ccfbf1', fontWeight: '600' },
  heroActions: { flexDirection: 'row', gap: 10, marginTop: 6 },
  heroWhiteBtn: {
    backgroundColor: '#ffffff',
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 10,
  },
  heroWhiteBtnText: { color: THEME.primary, fontSize: 12.5, fontWeight: '800' },
  heroOutlineBtn: {
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.45)',
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 10,
  },
  heroOutlineBtnText: { color: '#ffffff', fontSize: 12.5, fontWeight: '700' },
  heroAiBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    backgroundColor: '#ffffff',
    borderRadius: 12,
    paddingVertical: 10,
    marginTop: 6,
  },
  heroAiText: { fontSize: 13, fontWeight: '800', color: THEME.primary },
  section: { gap: 10 },
  sectionHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  sectionTitle: { fontSize: 16.5, fontWeight: '800', color: THEME.text },
  linkText: { fontSize: 13, fontWeight: '700', color: THEME.primary },
  horizontalRail: { gap: 10, paddingRight: 6 },
  storeCard: {
    width: 175,
    backgroundColor: THEME.surface,
    borderRadius: 16,
    padding: 13,
    borderWidth: 1,
    borderColor: THEME.border,
    gap: 6,
    ...cardShadow,
  },
  storeCardActive: { borderColor: THEME.primary, backgroundColor: THEME.primaryLight },
  storeTopRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  storeAvatar: {
    width: 34,
    height: 34,
    borderRadius: 10,
    backgroundColor: THEME.primaryLight,
    alignItems: 'center',
    justifyContent: 'center',
  },
  openBadge: {
    backgroundColor: THEME.successLight,
    paddingHorizontal: 7,
    paddingVertical: 3,
    borderRadius: 999,
  },
  openText: { fontSize: 10.5, fontWeight: '800', color: THEME.success },
  storeName: { fontSize: 14, fontWeight: '800', color: THEME.text, marginTop: 2 },
  storeMeta: { fontSize: 11.5, color: THEME.textMuted, fontWeight: '500' },
  catChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: THEME.surface,
    borderWidth: 1,
    borderColor: THEME.border,
    borderRadius: 999,
    paddingHorizontal: 13,
    paddingVertical: 8,
  },
  catName: { fontSize: 13, fontWeight: '700', color: THEME.text },
  catCount: { fontSize: 11.5, fontWeight: '700', color: THEME.primary },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  gridCell: { width: '48.5%' },
  emptyBox: {
    backgroundColor: THEME.surface,
    borderRadius: 16,
    padding: 24,
    alignItems: 'center',
    borderWidth: 1,
    borderColor: THEME.border,
  },
  emptyText: { fontSize: 13.5, color: THEME.textMuted },
});
