import { Ionicons } from '@expo/vector-icons';
import { useQuery } from '@tanstack/react-query';
import React, { useState } from 'react';
import { ActivityIndicator, Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import { THEME, cardShadow } from '@/constants/theme';
import { useStaffAuth } from '@/contexts/StaffAuthContext';
import { merchantApi } from '@/lib/api';
import { formatQty, formatRupees } from '@/lib/format';

export function PurchaseView() {
  const { activeStoreId } = useStaffAuth();
  const [tab, setTab] = useState<'shopping' | 'orders'>('shopping');

  const { data: shoppingData, isLoading, isRefetching, refetch } = useQuery({
    queryKey: ['shopping-list', activeStoreId],
    queryFn: () => merchantApi.getShoppingList(activeStoreId!),
    enabled: !!activeStoreId,
  });

  const { data: poData, refetch: refetchPOs } = useQuery({
    queryKey: ['purchase-orders', activeStoreId],
    queryFn: () => merchantApi.getPurchaseOrders(activeStoreId!),
    enabled: !!activeStoreId,
  });

  if (isLoading && !shoppingData) {
    return (
      <View style={styles.centered}>
        <ActivityIndicator size="large" color={THEME.primary} />
      </View>
    );
  }

  const buyList = shoppingData?.items || (Array.isArray(shoppingData) ? shoppingData : []);
  const pos = poData?.purchase_orders || (Array.isArray(poData) ? poData : []);

  return (
    <View style={styles.screen}>
      <View style={styles.topSegment}>
        <View style={styles.segmentWrap}>
          <Pressable
            onPress={() => setTab('shopping')}
            style={[styles.segmentBtn, tab === 'shopping' && styles.segmentBtnActive]}
          >
            <Text style={[styles.segmentText, tab === 'shopping' && styles.segmentTextActive]}>
              Shopping List ({buyList.length})
            </Text>
          </Pressable>
          <Pressable
            onPress={() => setTab('orders')}
            style={[styles.segmentBtn, tab === 'orders' && styles.segmentBtnActive]}
          >
            <Text style={[styles.segmentText, tab === 'orders' && styles.segmentTextActive]}>
              Purchase Orders ({pos.length})
            </Text>
          </Pressable>
        </View>
      </View>

      <ScrollView
        contentContainerStyle={styles.content}
        refreshControl={
          <RefreshControl
            refreshing={isRefetching}
            onRefresh={() => {
              void refetch();
              void refetchPOs();
            }}
            tintColor={THEME.primary}
          />
        }
      >
        {tab === 'shopping' ? (
          buyList.length === 0 ? (
            <View style={styles.emptyBox}>
              <Ionicons name="checkmark-circle-outline" size={38} color={THEME.success} />
              <Text style={styles.emptyTitle}>Nothing to restock right now</Text>
            </View>
          ) : (
            buyList.slice(0, 40).map((it: any, idx: number) => (
              <View key={it.product_id || idx} style={styles.card}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.name} numberOfLines={2}>{it.name}</Text>
                  <Text style={styles.meta}>
                    On hand: {formatQty(it.on_hand ?? 0, it.unit)} · Suggest: {it.suggested_order_qty ?? 10}
                  </Text>
                </View>
                {it.cost_paise ? (
                  <Text style={styles.cost}>{formatRupees(it.cost_paise)}</Text>
                ) : null}
              </View>
            ))
          )
        ) : pos.length === 0 ? (
          <View style={styles.emptyBox}>
            <Ionicons name="document-text-outline" size={38} color={THEME.textLight} />
            <Text style={styles.emptyTitle}>No purchase orders yet</Text>
          </View>
        ) : (
          pos.slice(0, 30).map((po: any, idx: number) => (
            <View key={po.id || idx} style={styles.card}>
              <View style={{ flex: 1 }}>
                <Text style={styles.name}>{po.po_number || po.id}</Text>
                <Text style={styles.meta}>
                  {po.supplier_name || 'Supplier'} · {(po.status || 'draft').toUpperCase()}
                </Text>
              </View>
              <Text style={styles.cost}>{formatRupees(po.total_paise ?? 0)}</Text>
            </View>
          ))
        )}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: THEME.bg },
  centered: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: THEME.bg },
  topSegment: {
    backgroundColor: THEME.surface,
    padding: 12,
    borderBottomWidth: 1,
    borderBottomColor: THEME.border,
  },
  segmentWrap: {
    flexDirection: 'row',
    backgroundColor: '#e2e8f0',
    borderRadius: 10,
    padding: 3,
    gap: 3,
  },
  segmentBtn: { flex: 1, paddingVertical: 8, borderRadius: 8, alignItems: 'center' },
  segmentBtnActive: { backgroundColor: THEME.surface, ...cardShadow },
  segmentText: { fontSize: 12.5, fontWeight: '700', color: THEME.textMuted },
  segmentTextActive: { color: THEME.text },
  content: { padding: 14, gap: 10, paddingBottom: 28 },
  card: {
    backgroundColor: THEME.surface,
    borderRadius: 16,
    padding: 14,
    borderWidth: 1,
    borderColor: THEME.border,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    ...cardShadow,
  },
  name: { fontSize: 14, fontWeight: '700', color: THEME.text },
  meta: { fontSize: 12, color: THEME.textMuted, marginTop: 3 },
  cost: { fontSize: 15, fontWeight: '800', color: THEME.primary },
  emptyBox: { alignItems: 'center', marginTop: 60, gap: 8 },
  emptyTitle: { fontSize: 15, fontWeight: '700', color: THEME.textSecondary },
});
