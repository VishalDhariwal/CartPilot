import { Ionicons } from '@expo/vector-icons';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import React, { useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Linking,
  Modal,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { ScalePressable } from '@/components/Motion';
import { THEME, cardShadow } from '@/constants/theme';
import { useStaffAuth } from '@/contexts/StaffAuthContext';
import { merchantApi, StoreOrder } from '@/lib/api';
import { formatOrderDisplayId, formatQty, formatRupees, formatTimeAgo } from '@/lib/format';

type FilterTab = 'active' | 'ready' | 'completed';

const PAGE_SIZE = 20;

const STAGE_META: Record<string, { label: string; bg: string; fg: string; accent: string }> = {
  CONFIRMED: { label: 'New', bg: '#fff1f2', fg: '#be123c', accent: '#e11d48' },
  RESERVED: { label: 'Pay@Store', bg: '#fff1f2', fg: '#be123c', accent: '#e11d48' },
  PENDING_PAYMENT: { label: 'Pending', bg: '#fffbeb', fg: '#92400e', accent: '#d97706' },
  PICKING: { label: 'Packing', bg: '#fef3c7', fg: '#92400e', accent: '#f59e0b' },
  READY_FOR_PICKUP: { label: 'Ready', bg: '#ecfdf5', fg: '#065f46', accent: '#059669' },
  OUT_FOR_DELIVERY: { label: 'On Way', bg: '#e0f2fe', fg: '#075985', accent: '#0284c7' },
  COMPLETED: { label: 'Done', bg: '#f1f5f9', fg: '#475569', accent: '#94a3b8' },
  CANCELLED: { label: 'Cancelled', bg: '#f1f5f9', fg: '#64748b', accent: '#cbd5e1' },
  EXPIRED: { label: 'Expired', bg: '#f1f5f9', fg: '#64748b', accent: '#cbd5e1' },
};

function getNextAction(order: StoreOrder): { label: string; short: string; toStatus: string; payload?: Record<string, any> } | null {
  const isPickup = (order.fulfillment_type || order.fulfillment) === 'pickup';
  switch (order.status) {
    case 'CONFIRMED':
      return { label: 'Start Packing', short: 'Pack', toStatus: 'PICKING' };
    case 'PICKING':
      return isPickup
        ? { label: 'Mark Ready for Pickup', short: 'Ready', toStatus: 'READY_FOR_PICKUP' }
        : { label: 'Send Out for Delivery', short: 'Dispatch', toStatus: 'OUT_FOR_DELIVERY' };
    case 'READY_FOR_PICKUP':
    case 'OUT_FOR_DELIVERY':
      return { label: 'Complete Handover', short: 'Done', toStatus: 'COMPLETED' };
    case 'RESERVED':
      return {
        label: 'Collect Cash & Complete',
        short: 'Collect',
        toStatus: 'COMPLETED',
        payload: { collected_mode: 'cash' },
      };
    default:
      return null;
  }
}

export function OrdersView() {
  const { activeStoreId, activeStore } = useStaffAuth();
  const queryClient = useQueryClient();
  const [tab, setTab] = useState<FilterTab>('active');
  const [search, setSearch] = useState('');
  const [debouncedQ, setDebouncedQ] = useState('');
  const [selectedOrder, setSelectedOrder] = useState<StoreOrder | null>(null);

  useEffect(() => {
    const t = setTimeout(() => setDebouncedQ(search.trim()), 250);
    return () => clearTimeout(t);
  }, [search]);

  const { data: inbox } = useQuery({
    queryKey: ['inbox-summary', activeStoreId],
    queryFn: () => merchantApi.getInboxSummary(activeStoreId!),
    enabled: !!activeStoreId,
    refetchInterval: 15_000,
  });

  const {
    data,
    isLoading,
    isRefetching,
    isFetchingNextPage,
    hasNextPage,
    fetchNextPage,
    refetch,
    error,
  } = useInfiniteQuery({
    queryKey: ['orders-paginated', activeStoreId, tab, debouncedQ],
    initialPageParam: 1,
    queryFn: async ({ pageParam }) => {
      const res = await merchantApi.getStoreOrders(activeStoreId!, {
        tab,
        q: debouncedQ || undefined,
        page: pageParam,
        limit: PAGE_SIZE,
      });
      if (Array.isArray(res)) {
        return { orders: res, total: res.length, page: pageParam, limit: PAGE_SIZE };
      }
      return {
        orders: res?.orders || [],
        total: res?.total ?? (res?.orders?.length || 0),
        page: res?.page ?? pageParam,
        limit: res?.limit ?? PAGE_SIZE,
      };
    },
    getNextPageParam: (lastPage, allPages) => {
      const loadedCount = allPages.reduce((sum, p) => sum + p.orders.length, 0);
      if (lastPage.total <= loadedCount || lastPage.orders.length === 0) {
        return undefined;
      }
      if (allPages.length > 1) {
        const prevIds = new Set(
          allPages
            .slice(0, -1)
            .flatMap((p) => p.orders)
            .map((o) => o?.id)
            .filter(Boolean)
        );
        const hasNew = lastPage.orders.some((o) => o?.id && !prevIds.has(o.id));
        if (!hasNew) return undefined;
      }
      return lastPage.page + 1;
    },
    enabled: !!activeStoreId,
    refetchInterval: 15_000,
  });

  const transitionMutation = useMutation({
    mutationFn: ({
      orderId,
      toStatus,
      payload,
    }: {
      orderId: string;
      toStatus: string;
      payload?: Record<string, any>;
    }) => merchantApi.transitionStoreOrder(activeStoreId!, orderId, { to_status: toStatus, ...payload }),
    onSuccess: () => {
      setSelectedOrder(null);
      void queryClient.invalidateQueries({ queryKey: ['orders-paginated', activeStoreId] });
      void queryClient.invalidateQueries({ queryKey: ['today', activeStoreId] });
      void queryClient.invalidateQueries({ queryKey: ['inbox-summary', activeStoreId] });
      void queryClient.invalidateQueries({ queryKey: ['approvals-badge', activeStoreId] });
    },
    onError: (err: any) => {
      Alert.alert('Order Update Failed', err?.message || 'Could not update order status.');
    },
  });

  const orders = useMemo(() => {
    if (!data?.pages) return [];
    const seen = new Set<string>();
    const out: StoreOrder[] = [];
    for (const page of data.pages) {
      for (const o of page.orders) {
        const id = o?.id ? String(o.id) : '';
        if (id) {
          if (seen.has(id)) continue;
          seen.add(id);
        }
        out.push(o);
      }
    }
    return out;
  }, [data]);
  const totalCount = data?.pages?.[0]?.total ?? orders.length;
  const activeCount = (inbox?.waiting ?? 0) + (inbox?.packing ?? 0) + (inbox?.ready ?? 0);
  const readyCount = inbox?.ready ?? 0;

  const handleTransition = (order: StoreOrder) => {
    const action = getNextAction(order);
    if (!action || transitionMutation.isPending) return;
    transitionMutation.mutate({
      orderId: order.id,
      toStatus: action.toStatus,
      payload: action.payload,
    });
  };

  if (!activeStoreId) {
    return (
      <View style={styles.centered}>
        <Text style={styles.mutedText}>Select an active store first.</Text>
      </View>
    );
  }

  return (
    <View style={styles.screen}>
      {/* Search + Segmented Filters */}
      <View style={styles.topBar}>
        <View style={styles.searchWrap}>
          <Ionicons name="search" size={17} color={THEME.textMuted} />
          <TextInput
            style={styles.searchInput}
            placeholder="Search order code, customer, phone..."
            placeholderTextColor={THEME.textLight}
            value={search}
            onChangeText={setSearch}
          />
          {search ? (
            <Pressable onPress={() => setSearch('')}>
              <Ionicons name="close-circle" size={18} color={THEME.textLight} />
            </Pressable>
          ) : null}
        </View>

        <View style={styles.segmentWrap}>
          {(
            [
              { key: 'active', label: `Active${activeCount ? ` (${activeCount})` : ''}` },
              { key: 'ready', label: `Ready${readyCount ? ` (${readyCount})` : ''}` },
              { key: 'completed', label: 'History' },
            ] as const
          ).map((t) => (
            <Pressable
              key={t.key}
              onPress={() => setTab(t.key)}
              style={[styles.segmentBtn, tab === t.key && styles.segmentBtnActive]}
            >
              <Text style={[styles.segmentText, tab === t.key && styles.segmentTextActive]}>
                {t.label}
              </Text>
            </Pressable>
          ))}
        </View>
      </View>

      {error ? (
        <View style={styles.errorBox}>
          <Text style={styles.errorText}>{(error as Error).message}</Text>
        </View>
      ) : null}

      {/* Table Header */}
      <View style={styles.tableHeader}>
        <Text style={[styles.th, { flex: 1.25 }]}>Order</Text>
        <Text style={[styles.th, { flex: 1.35 }]}>Customer</Text>
        <Text style={[styles.th, { flex: 0.95 }]}>Stage</Text>
        <Text style={[styles.th, { width: 68, textAlign: 'right' }]}>Total</Text>
        <Text style={[styles.th, { width: 60, textAlign: 'right' }]}>Next</Text>
      </View>

      {isLoading && !data ? (
        <View style={styles.centered}>
          <ActivityIndicator size="large" color={THEME.primary} />
        </View>
      ) : (
        <FlatList
          data={orders}
          keyExtractor={(item, idx) => (item?.id ? `${item.id}-${idx}` : `ord-${idx}`)}
          refreshControl={
            <RefreshControl
              refreshing={isRefetching && !isFetchingNextPage}
              onRefresh={() => {
                void refetch();
              }}
              tintColor={THEME.primary}
            />
          }
          onEndReached={() => {
            if (hasNextPage && !isFetchingNextPage) {
              void fetchNextPage();
            }
          }}
          onEndReachedThreshold={0.35}
          ListEmptyComponent={
            <View style={styles.emptyBox}>
              <Ionicons name="receipt-outline" size={38} color={THEME.textLight} />
              <Text style={styles.emptyTitle}>No orders in this tab</Text>
              <Text style={styles.mutedText}>Pull down to refresh live orders.</Text>
            </View>
          }
          ListFooterComponent={
            isFetchingNextPage ? (
              <View style={styles.footerLoader}>
                <ActivityIndicator size="small" color={THEME.primary} />
                <Text style={styles.footerText}>Loading more orders...</Text>
              </View>
            ) : orders.length > 0 ? (
              <View style={styles.footerLoader}>
                <Text style={styles.footerText}>
                  Showing {orders.length} of {totalCount} orders
                </Text>
              </View>
            ) : undefined
          }
          renderItem={({ item: order, index }) => {
            const stage = STAGE_META[order.status] || {
              label: order.status,
              bg: '#f1f5f9',
              fg: '#334155',
              accent: '#64748b',
            };
            const age = formatTimeAgo(order.created_at);
            const nextAction = getNextAction(order);

            return (
              <Pressable
                onPress={() => setSelectedOrder(order)}
                style={[styles.tableRow, index % 2 === 1 && styles.tableRowAlt]}
              >
                <View style={{ flex: 1.25, paddingRight: 6 }}>
                  <Text style={styles.cellCode} numberOfLines={1}>
                    {formatOrderDisplayId(order, activeStore?.name)}
                  </Text>
                  <Text style={styles.cellSub} numberOfLines={1}>
                    {age.label}
                  </Text>
                </View>

                <View style={{ flex: 1.35, paddingRight: 6 }}>
                  <Text style={styles.cellCustomer} numberOfLines={1}>
                    {order.customer_name || 'Customer'}
                  </Text>
                  <Text style={styles.cellSub} numberOfLines={1}>
                    {order.payment_status === 'paid' ? 'Paid' : 'COD/Store'}
                  </Text>
                </View>

                <View style={{ flex: 0.95, paddingRight: 4, alignItems: 'flex-start' }}>
                  <View style={[styles.stagePill, { backgroundColor: stage.bg }]}>
                    <Text style={[styles.stageText, { color: stage.fg }]} numberOfLines={1}>
                      {stage.label}
                    </Text>
                  </View>
                </View>

                <Text style={styles.cellTotal} numberOfLines={1}>
                  {formatRupees(order.total_paise)}
                </Text>

                <View style={{ width: 60, alignItems: 'flex-end' }}>
                  {nextAction ? (
                    <ScalePressable
                      onPress={() => handleTransition(order)}
                      disabled={transitionMutation.isPending}
                      style={styles.miniActionBtn}
                    >
                      <Text style={styles.miniActionText}>{nextAction.short}</Text>
                    </ScalePressable>
                  ) : (
                    <Ionicons name="chevron-forward" size={16} color={THEME.textLight} />
                  )}
                </View>
              </Pressable>
            );
          }}
        />
      )}

      {/* Order Detail Modal */}
      <Modal
        visible={!!selectedOrder}
        transparent
        animationType="slide"
        onRequestClose={() => setSelectedOrder(null)}
      >
        <Pressable style={styles.modalBackdrop} onPress={() => setSelectedOrder(null)}>
          <Pressable style={styles.modalCard} onPress={() => {}}>
            <View style={styles.modalHeader}>
              <View>
                <Text style={styles.modalTitle}>
                  {selectedOrder ? formatOrderDisplayId(selectedOrder, activeStore?.name) : 'Order'}
                </Text>
                <Text style={styles.modalSub}>
                  {selectedOrder?.customer_name || 'Customer'} ·{' '}
                  {(selectedOrder?.fulfillment_type || selectedOrder?.fulfillment || 'pickup').toUpperCase()}
                </Text>
              </View>
              <Pressable onPress={() => setSelectedOrder(null)}>
                <Ionicons name="close" size={22} color={THEME.textMuted} />
              </Pressable>
            </View>

            {selectedOrder?.customer_phone ? (
              <ScalePressable
                style={styles.callRow}
                onPress={() => void Linking.openURL(`tel:${selectedOrder.customer_phone}`)}
              >
                <Ionicons name="call-outline" size={16} color={THEME.primary} />
                <Text style={styles.callRowText}>{selectedOrder.customer_phone} · Tap to Call</Text>
              </ScalePressable>
            ) : null}

            <ScrollView style={{ maxHeight: 240 }}>
              {(selectedOrder?.items || []).map((it, i) => (
                <View key={i} style={styles.detailItemRow}>
                  <Text style={styles.detailItemName} numberOfLines={1}>
                    {it.product_name || it.name || 'Item'}
                  </Text>
                  <Text style={styles.detailItemQty}>
                    × {it.pack_label || formatQty(it.qty, it.unit)}
                  </Text>
                </View>
              ))}
            </ScrollView>

            <View style={styles.modalFooterRow}>
              <View>
                <Text style={styles.modalTotalLabel}>Order Total</Text>
                <Text style={styles.modalTotalValue}>
                  {formatRupees(selectedOrder?.total_paise ?? 0)}
                </Text>
              </View>
              {selectedOrder && getNextAction(selectedOrder) ? (
                <ScalePressable
                  style={styles.modalActionBtn}
                  onPress={() => handleTransition(selectedOrder)}
                  disabled={transitionMutation.isPending}
                >
                  <Text style={styles.modalActionBtnText}>
                    {getNextAction(selectedOrder)!.label}
                  </Text>
                  <Ionicons name="arrow-forward" size={15} color="#ffffff" />
                </ScalePressable>
              ) : null}
            </View>
          </Pressable>
        </Pressable>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: THEME.surface },
  centered: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24 },
  topBar: {
    backgroundColor: THEME.surface,
    padding: 12,
    borderBottomWidth: 1,
    borderBottomColor: THEME.border,
    gap: 10,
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
    paddingVertical: 8,
  },
  searchInput: { flex: 1, fontSize: 14, color: THEME.text, paddingVertical: 2 },
  segmentWrap: {
    flexDirection: 'row',
    backgroundColor: '#e2e8f0',
    borderRadius: 10,
    padding: 3,
    gap: 3,
  },
  segmentBtn: { flex: 1, paddingVertical: 7, borderRadius: 8, alignItems: 'center' },
  segmentBtnActive: { backgroundColor: THEME.surface, ...cardShadow },
  segmentText: { fontSize: 12, fontWeight: '700', color: THEME.textMuted },
  segmentTextActive: { color: THEME.text },
  tableHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: THEME.surfaceMuted,
    borderBottomWidth: 1,
    borderBottomColor: THEME.border,
    paddingHorizontal: 12,
    paddingVertical: 9,
  },
  th: { fontSize: 10.5, fontWeight: '800', color: THEME.textMuted, textTransform: 'uppercase' },
  tableRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 12,
    paddingVertical: 11,
    borderBottomWidth: 1,
    borderBottomColor: THEME.borderSubtle,
    backgroundColor: THEME.surface,
  },
  tableRowAlt: { backgroundColor: '#fafafa' },
  cellCode: { fontSize: 12.5, fontWeight: '800', color: THEME.text },
  cellCustomer: { fontSize: 12.5, fontWeight: '700', color: THEME.text },
  cellSub: { fontSize: 11, color: THEME.textMuted, marginTop: 1 },
  stagePill: { paddingHorizontal: 7, paddingVertical: 3, borderRadius: 999 },
  stageText: { fontSize: 10.5, fontWeight: '700' },
  cellTotal: { width: 68, textAlign: 'right', fontSize: 13, fontWeight: '800', color: THEME.text },
  miniActionBtn: {
    backgroundColor: THEME.primary,
    paddingHorizontal: 9,
    paddingVertical: 5,
    borderRadius: 7,
  },
  miniActionText: { color: '#ffffff', fontSize: 11, fontWeight: '800' },
  footerLoader: {
    paddingVertical: 16,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  footerText: { fontSize: 12, color: THEME.textMuted, fontWeight: '600' },
  emptyBox: { alignItems: 'center', marginTop: 64, gap: 8 },
  emptyTitle: { fontSize: 16, fontWeight: '700', color: THEME.textSecondary },
  mutedText: { fontSize: 13, color: THEME.textMuted },
  errorBox: { margin: 12, padding: 12, backgroundColor: THEME.dangerLight, borderRadius: 12 },
  errorText: { color: THEME.danger, fontSize: 13 },
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.5)',
    justifyContent: 'flex-end',
  },
  modalCard: {
    backgroundColor: THEME.surface,
    borderTopLeftRadius: 22,
    borderTopRightRadius: 22,
    padding: 18,
    gap: 12,
  },
  modalHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start' },
  modalTitle: { fontSize: 18, fontWeight: '800', color: THEME.text },
  modalSub: { fontSize: 13, color: THEME.textMuted, marginTop: 2 },
  callRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: THEME.primaryLight,
    borderWidth: 1,
    borderColor: THEME.primaryBorder,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 9,
  },
  callRowText: { fontSize: 13, fontWeight: '700', color: THEME.primary },
  detailItemRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingVertical: 8,
    borderBottomWidth: 1,
    borderBottomColor: THEME.borderSubtle,
  },
  detailItemName: { flex: 1, fontSize: 13.5, color: THEME.text, marginRight: 8 },
  detailItemQty: { fontSize: 13, fontWeight: '700', color: THEME.textSecondary },
  modalFooterRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingTop: 10,
    borderTopWidth: 1,
    borderTopColor: THEME.border,
  },
  modalTotalLabel: { fontSize: 11.5, color: THEME.textMuted, fontWeight: '600' },
  modalTotalValue: { fontSize: 20, fontWeight: '800', color: THEME.text },
  modalActionBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: THEME.primary,
    paddingHorizontal: 14,
    paddingVertical: 11,
    borderRadius: 11,
  },
  modalActionBtnText: { color: '#ffffff', fontSize: 13.5, fontWeight: '700' },
});
