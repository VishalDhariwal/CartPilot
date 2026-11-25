import { Ionicons } from '@expo/vector-icons';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { useLocalSearchParams } from 'expo-router';
import React, { useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { CartFloatingBar } from '@/components/shopper/CartFloatingBar';
import { ProductCard } from '@/components/shopper/ProductCard';
import { THEME } from '@/constants/theme';
import { useCart } from '@/contexts/CartContext';
import { useCustomerLocation } from '@/contexts/LocationContext';
import { ListingCard, shopperApi } from '@/lib/shopperApi';

type SortOption = 'relevance' | 'price_asc' | 'price_desc' | 'distance';
const PAGE_SIZE = 20;

export function ShopSearchView() {
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams<{ category?: string; q?: string }>();
  const { location, selectedStore } = useCustomerLocation();
  const { itemCount } = useCart();

  const [query, setQuery] = useState(params.q || '');
  const [debouncedQ, setDebouncedQ] = useState(params.q || '');
  const [selectedCategory, setSelectedCategory] = useState<string | undefined>(params.category);
  const [sort, setSort] = useState<SortOption>('relevance');
  const [inStockOnly, setInStockOnly] = useState(true);

  useEffect(() => {
    if (params.category) setSelectedCategory(params.category);
  }, [params.category]);

  useEffect(() => {
    const t = setTimeout(() => setDebouncedQ(query.trim()), 260);
    return () => clearTimeout(t);
  }, [query]);

  const { data: catData } = useQuery({
    queryKey: ['market-cats-search', location.lat, location.lng, selectedStore?.slug],
    queryFn: () =>
      shopperApi.getCategories({
        ...(location.isDefault ? {} : { lat: location.lat, lng: location.lng }),
        store: selectedStore?.slug,
      }),
  });

  const {
    data,
    isLoading,
    isFetchingNextPage,
    hasNextPage,
    fetchNextPage,
    refetch,
  } = useInfiniteQuery({
    queryKey: [
      'market-search',
      debouncedQ,
      selectedCategory,
      selectedStore?.slug,
      sort,
      inStockOnly,
      location.lat,
      location.lng,
    ],
    initialPageParam: 1,
    queryFn: async ({ pageParam }) =>
      shopperApi.searchCatalog({
        q: debouncedQ || undefined,
        category: selectedCategory,
        store: selectedStore?.slug,
        sort,
        in_stock_only: inStockOnly,
        lat: location.lat,
        lng: location.lng,
        page: pageParam,
        page_size: PAGE_SIZE,
      }),
    getNextPageParam: (lastPage, allPages) => {
      const loaded = allPages.reduce((sum, p) => sum + (p.items?.length || 0), 0);
      if ((lastPage.total || 0) > loaded && (lastPage.items?.length || 0) > 0) {
        return (lastPage.page || allPages.length) + 1;
      }
      return undefined;
    },
  });

  const items: ListingCard[] = useMemo(() => {
    if (!data?.pages) return [];
    const seen = new Set<string>();
    const out: ListingCard[] = [];
    for (const page of data.pages) {
      for (const it of page.items || []) {
        const k = `${it.store_id}-${it.product_id}`;
        if (seen.has(k)) continue;
        seen.add(k);
        out.push(it);
      }
    }
    return out;
  }, [data]);

  const recipe = data?.pages?.[0]?.recipe;
  const totalCount = data?.pages?.[0]?.total ?? items.length;
  const categories = catData?.categories || [];

  return (
    <View style={[styles.screen, { paddingTop: Math.max(insets.top, 6) }]}>
      <View style={styles.topBar}>
        <View style={styles.searchWrap}>
          <Ionicons name="search" size={18} color={THEME.textMuted} />
          <TextInput
            style={styles.searchInput}
            placeholder="Search groceries, brands, or dishes..."
            placeholderTextColor={THEME.textLight}
            value={query}
            onChangeText={setQuery}
            returnKeyType="search"
          />
          {query ? (
            <Pressable onPress={() => setQuery('')} hitSlop={8}>
              <Ionicons name="close-circle" size={18} color={THEME.textLight} />
            </Pressable>
          ) : null}
        </View>

        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.filterRow}>
          <Pressable
            onPress={() => setInStockOnly((v) => !v)}
            style={[styles.chip, inStockOnly && styles.chipActive]}
          >
            <Text style={[styles.chipText, inStockOnly && styles.chipTextActive]}>In Stock</Text>
          </Pressable>
          {(
            [
              { key: 'relevance', label: 'Relevant' },
              { key: 'price_asc', label: 'Price Low-High' },
              { key: 'price_desc', label: 'Price High-Low' },
              { key: 'distance', label: 'Nearest' },
            ] as const
          ).map((s) => (
            <Pressable
              key={s.key}
              onPress={() => setSort(s.key)}
              style={[styles.chip, sort === s.key && styles.chipActive]}
            >
              <Text style={[styles.chipText, sort === s.key && styles.chipTextActive]}>{s.label}</Text>
            </Pressable>
          ))}
        </ScrollView>

        {categories.length > 0 ? (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.filterRow}>
            <Pressable
              onPress={() => setSelectedCategory(undefined)}
              style={[styles.catPill, !selectedCategory && styles.catPillActive]}
            >
              <Text style={[styles.catText, !selectedCategory && styles.catTextActive]}>All</Text>
            </Pressable>
            {categories.map((cat) => {
              const active = selectedCategory === cat.id;
              return (
                <Pressable
                  key={cat.id}
                  onPress={() => setSelectedCategory(active ? undefined : cat.id)}
                  style={[styles.catPill, active && styles.catPillActive]}
                >
                  <Text style={[styles.catText, active && styles.catTextActive]}>{cat.name}</Text>
                </Pressable>
              );
            })}
          </ScrollView>
        ) : null}
      </View>

      {isLoading && !data ? (
        <View style={styles.centered}>
          <ActivityIndicator size="large" color={THEME.primary} />
        </View>
      ) : (
        <FlatList
          data={items}
          numColumns={2}
          keyExtractor={(it, idx) => `${it.store_id}-${it.product_id}-${idx}`}
          columnWrapperStyle={styles.columnWrap}
          contentContainerStyle={[styles.listContent, itemCount > 0 && { paddingBottom: 92 }]}
          onRefresh={() => void refetch()}
          refreshing={false}
          onEndReached={() => {
            if (hasNextPage && !isFetchingNextPage) void fetchNextPage();
          }}
          onEndReachedThreshold={0.35}
          ListHeaderComponent={
            recipe ? (
              <View style={styles.recipeBanner}>
                <Text style={styles.recipeTitle}>
                  {recipe.emoji ? `${recipe.emoji} ` : ''}{recipe.name} Ingredients
                </Text>
                <Text style={styles.recipeSub}>{recipe.description}</Text>
              </View>
            ) : (
              <Text style={styles.resultCountText}>
                {totalCount} result{totalCount === 1 ? '' : 's'}
                {selectedStore ? ` in ${selectedStore.name}` : ''}
              </Text>
            )
          }
          ListEmptyComponent={
            <View style={styles.emptyBox}>
              <Ionicons name="search-outline" size={38} color={THEME.textLight} />
              <Text style={styles.emptyTitle}>No matching items</Text>
              <Text style={styles.emptySub}>Try another search term or clear category filters.</Text>
            </View>
          }
          ListFooterComponent={
            isFetchingNextPage ? (
              <View style={styles.footerLoader}>
                <ActivityIndicator size="small" color={THEME.primary} />
                <Text style={styles.footerText}>Loading more items...</Text>
              </View>
            ) : undefined
          }
          renderItem={({ item }) => (
            <View style={styles.cell}>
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
  topBar: {
    backgroundColor: THEME.surface,
    paddingHorizontal: 14,
    paddingBottom: 10,
    borderBottomWidth: 1,
    borderBottomColor: THEME.border,
    gap: 8,
  },
  searchWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: THEME.surfaceMuted,
    borderWidth: 1,
    borderColor: THEME.border,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 9,
  },
  searchInput: { flex: 1, fontSize: 14.5, color: THEME.text, paddingVertical: 1 },
  filterRow: { gap: 7, paddingVertical: 1 },
  chip: {
    paddingHorizontal: 11,
    paddingVertical: 6,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: THEME.border,
    backgroundColor: THEME.surfaceMuted,
  },
  chipActive: { backgroundColor: THEME.text, borderColor: THEME.text },
  chipText: { fontSize: 12, fontWeight: '700', color: THEME.textSecondary },
  chipTextActive: { color: '#ffffff' },
  catPill: {
    paddingHorizontal: 11,
    paddingVertical: 5,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: THEME.border,
    backgroundColor: THEME.surface,
  },
  catPillActive: { backgroundColor: THEME.primaryLight, borderColor: THEME.primary },
  catText: { fontSize: 12, fontWeight: '600', color: THEME.textMuted },
  catTextActive: { color: THEME.primary, fontWeight: '700' },
  centered: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  listContent: { padding: 12, gap: 10, paddingBottom: 32 },
  columnWrap: { gap: 10 },
  cell: { flex: 1, maxWidth: '48.8%' },
  resultCountText: { fontSize: 12, fontWeight: '600', color: THEME.textMuted, marginBottom: 4 },
  recipeBanner: {
    backgroundColor: '#fffbeb',
    borderWidth: 1,
    borderColor: '#fde68a',
    borderRadius: 14,
    padding: 12,
    marginBottom: 6,
    gap: 3,
  },
  recipeTitle: { fontSize: 14.5, fontWeight: '800', color: '#92400e' },
  recipeSub: { fontSize: 12, color: '#b45309' },
  emptyBox: { alignItems: 'center', marginTop: 64, gap: 6 },
  emptyTitle: { fontSize: 16, fontWeight: '700', color: THEME.textSecondary },
  emptySub: { fontSize: 13, color: THEME.textMuted },
  footerLoader: { paddingVertical: 16, flexDirection: 'row', justifyContent: 'center', gap: 8 },
  footerText: { fontSize: 12, color: THEME.textMuted, fontWeight: '600' },
});
