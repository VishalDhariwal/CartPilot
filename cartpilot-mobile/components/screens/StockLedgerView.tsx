import { useQuery } from '@tanstack/react-query';
import React from 'react';
import { ActivityIndicator, FlatList, RefreshControl, StyleSheet, Text, View } from 'react-native';
import { useStaffAuth } from '@/contexts/StaffAuthContext';
import { merchantApi, StockItem } from '@/lib/api';
import { formatQty, formatRupees } from '@/lib/format';

export function StockLedgerView() {
  const { activeStoreId } = useStaffAuth();

  const { data, isLoading, isRefetching, refetch } = useQuery({
    queryKey: ['stock-ledger', activeStoreId],
    queryFn: () => merchantApi.getStockOverview(activeStoreId!, { filter: 'all', limit: 100 }),
    enabled: !!activeStoreId,
  });

  if (isLoading && !data) {
    return (
      <View style={styles.centered}>
        <ActivityIndicator size="large" color="#0f766e" />
      </View>
    );
  }

  const items = data?.items || [];

  return (
    <FlatList
      style={styles.screen}
      data={items}
      keyExtractor={(it) => it.product_id}
      contentContainerStyle={styles.list}
      refreshControl={
        <RefreshControl refreshing={isRefetching} onRefresh={() => { void refetch(); }} tintColor="#0f766e" />
      }
      ListEmptyComponent={<Text style={styles.empty}>No inventory ledger items found.</Text>}
      renderItem={({ item }: { item: StockItem }) => (
        <View style={styles.card}>
          <View style={{ flex: 1 }}>
            <Text style={styles.name} numberOfLines={1}>{item.name}</Text>
            <Text style={styles.sub}>
              SKU: {item.sku || '—'} · Reserved: {formatQty(item.reserved ?? 0, item.unit)}
            </Text>
          </View>
          <View style={{ alignItems: 'flex-end' }}>
            <Text style={styles.qty}>{formatQty(item.on_hand ?? 0, item.unit)}</Text>
            <Text style={styles.price}>{formatRupees(item.price_paise)}</Text>
          </View>
        </View>
      )}
    />
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#f8fafc' },
  centered: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  list: { padding: 14, gap: 10, paddingBottom: 24 },
  card: {
    backgroundColor: '#ffffff',
    borderRadius: 14,
    padding: 14,
    borderWidth: 1,
    borderColor: '#e2e8f0',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  name: { fontSize: 14, fontWeight: '700', color: '#0f172a' },
  sub: { fontSize: 12, color: '#64748b', marginTop: 2 },
  qty: { fontSize: 14, fontWeight: '800', color: '#0f766e' },
  price: { fontSize: 12, color: '#64748b', marginTop: 2 },
  empty: { textAlign: 'center', color: '#64748b', marginTop: 40 },
});
