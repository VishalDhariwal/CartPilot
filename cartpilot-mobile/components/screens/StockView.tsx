import { Ionicons } from '@expo/vector-icons';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import React, { useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Modal,
  Pressable,
  RefreshControl,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { THEME, cardShadow } from '@/constants/theme';
import { ProductPhotoEnrollModal } from '@/components/vision/ProductPhotoEnrollModal';
import { useStaffAuth } from '@/contexts/StaffAuthContext';
import { merchantApi, StockItem } from '@/lib/api';
import { formatQty, formatRupees } from '@/lib/format';

type StockFilter = 'all' | 'low' | 'out' | 'online_off';

export function StockView() {
  const { activeStoreId } = useStaffAuth();
  const queryClient = useQueryClient();

  const [filter, setFilter] = useState<StockFilter>('all');
  const [search, setSearch] = useState('');

  const [editingItem, setEditingItem] = useState<StockItem | null>(null);
  const [countedQty, setCountedQty] = useState('');
  const [fixReason, setFixReason] = useState('Physical stock count');
  const [enrollProduct, setEnrollProduct] = useState<StockItem | null>(null);

  const { data: visionStatus, refetch: refetchVisionStatus } = useQuery({
    queryKey: ['vision-status', activeStoreId],
    queryFn: () => merchantApi.visionGetStatus(activeStoreId!),
    enabled: !!activeStoreId,
    retry: false,
  });

  const { data, isLoading, isRefetching, refetch, error } = useQuery({
    queryKey: ['stock', activeStoreId, filter, search],
    queryFn: () =>
      merchantApi.getStockOverview(activeStoreId!, {
        filter,
        q: search.trim() || undefined,
        limit: 100,
      }),
    enabled: !!activeStoreId,
  });

  const fixMutation = useMutation({
    mutationFn: (payload: { product_id: string; qty: number; reason: string }) =>
      merchantApi.fixStock(activeStoreId!, {
        product_id: payload.product_id,
        mode: 'counted',
        qty: payload.qty,
        reason: payload.reason,
      }),
    onSuccess: () => {
      setEditingItem(null);
      void queryClient.invalidateQueries({ queryKey: ['stock', activeStoreId] });
      void queryClient.invalidateQueries({ queryKey: ['today', activeStoreId] });
      Alert.alert('Updated', 'Stock count saved.');
    },
    onError: (err: any) => {
      Alert.alert('Update Failed', err?.message || 'Could not update stock count.');
    },
  });

  const openFixModal = (item: StockItem) => {
    setEditingItem(item);
    setCountedQty(String(item.on_hand ?? 0));
    setFixReason('Physical stock count');
  };

  const submitFix = () => {
    if (!editingItem) return;
    const parsed = parseInt(countedQty, 10);
    if (Number.isNaN(parsed) || parsed < 0) {
      Alert.alert('Invalid Quantity', 'Please enter a valid non-negative integer.');
      return;
    }
    fixMutation.mutate({
      product_id: editingItem.product_id,
      qty: parsed,
      reason: fixReason.trim() || 'Physical stock count',
    });
  };

  if (!activeStoreId) {
    return (
      <View style={styles.centered}>
        <Text style={styles.mutedText}>Select an active store first.</Text>
      </View>
    );
  }

  const tiles = data?.tiles || {};
  const items = data?.items || [];

  return (
    <View style={styles.screen}>
      <View style={styles.topBar}>
        <View style={styles.searchWrap}>
          <Ionicons name="search" size={17} color={THEME.textMuted} />
          <TextInput
            style={styles.searchInput}
            placeholder="Search product name, brand, EAN..."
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

        <View style={styles.filterRow}>
          {(
            [
              { key: 'all', label: 'All' },
              { key: 'low', label: `Low (${tiles.low ?? 0})` },
              { key: 'out', label: `Out (${tiles.out ?? 0})` },
              { key: 'online_off', label: `Hidden (${tiles.online_off ?? 0})` },
            ] as const
          ).map((f) => (
            <Pressable
              key={f.key}
              onPress={() => setFilter(f.key)}
              style={[styles.chip, filter === f.key && styles.chipActive]}
            >
              <Text style={[styles.chipText, filter === f.key && styles.chipTextActive]}>
                {f.label}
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

      {isLoading && !data ? (
        <View style={styles.centered}>
          <ActivityIndicator size="large" color={THEME.primary} />
        </View>
      ) : (
        <FlatList
          data={items}
          keyExtractor={(it) => it.product_id}
          contentContainerStyle={styles.listContent}
          refreshControl={
            <RefreshControl
              refreshing={isRefetching}
              onRefresh={() => {
                void refetch();
              }}
              tintColor={THEME.primary}
            />
          }
          ListEmptyComponent={
            <View style={styles.emptyBox}>
              <Ionicons name="cube-outline" size={38} color={THEME.textLight} />
              <Text style={styles.emptyTitle}>No matching stock items</Text>
            </View>
          }
          renderItem={({ item }) => {
            const isOut = (item.on_hand ?? 0) <= 0;
            return (
              <View style={styles.card}>
                <View style={{ flex: 1, gap: 3 }}>
                  <Text style={styles.itemName} numberOfLines={2}>
                    {item.name}
                  </Text>
                  <Text style={styles.itemSub}>
                    {[item.brand, item.category_name].filter(Boolean).join(' · ') || 'General'}
                  </Text>
                  <View style={styles.priceRow}>
                    <Text style={styles.priceText}>{formatRupees(item.price_paise)}</Text>
                    {item.mrp_paise ? (
                      <Text style={styles.mrpText}>MRP {formatRupees(item.mrp_paise)}</Text>
                    ) : null}
                  </View>
                </View>

                <View style={styles.rightCol}>
                  <View style={[styles.qtyBadge, isOut ? styles.qtyOut : styles.qtyOk]}>
                    <Text style={[styles.qtyText, { color: isOut ? THEME.danger : '#065f46' }]}>
                      {formatQty(item.on_hand ?? 0, item.unit)}
                    </Text>
                  </View>
                  <View style={{ flexDirection: 'row', gap: 6 }}>
                    <Pressable style={styles.fixBtn} onPress={() => setEnrollProduct(item)}>
                      <Text style={styles.fixBtnText}>
                        Photos ({visionStatus?.by_product?.[item.product_id] ?? 0})
                      </Text>
                    </Pressable>
                    <Pressable style={styles.fixBtn} onPress={() => openFixModal(item)}>
                      <Text style={styles.fixBtnText}>Fix Count</Text>
                    </Pressable>
                  </View>
                </View>
              </View>
            );
          }}
        />
      )}

      <Modal
        visible={!!editingItem}
        transparent
        animationType="fade"
        onRequestClose={() => setEditingItem(null)}
      >
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle}>Update Stock Count</Text>
            <Text style={styles.modalSub}>{editingItem?.name}</Text>

            <Text style={styles.modalLabel}>
              Physical Count ({editingItem?.unit || 'pc'})
            </Text>
            <TextInput
              style={styles.modalInput}
              keyboardType="number-pad"
              value={countedQty}
              onChangeText={setCountedQty}
            />

            <Text style={styles.modalLabel}>Reason</Text>
            <TextInput
              style={styles.modalInput}
              value={fixReason}
              onChangeText={setFixReason}
            />

            <View style={styles.modalActions}>
              <Pressable
                style={styles.cancelBtn}
                onPress={() => setEditingItem(null)}
                disabled={fixMutation.isPending}
              >
                <Text style={styles.cancelBtnText}>Cancel</Text>
              </Pressable>
              <Pressable
                style={styles.saveBtn}
                onPress={submitFix}
                disabled={fixMutation.isPending}
              >
                <Text style={styles.saveBtnText}>
                  {fixMutation.isPending ? 'Saving...' : 'Save Count'}
                </Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>

      {activeStoreId ? (
        <ProductPhotoEnrollModal
          visible={!!enrollProduct}
          storeId={activeStoreId}
          product={enrollProduct}
          existingCount={enrollProduct ? visionStatus?.by_product?.[enrollProduct.product_id] ?? 0 : 0}
          onClose={() => setEnrollProduct(null)}
          onEnrolled={() => {
            void refetchVisionStatus();
          }}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: THEME.bg },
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
  filterRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 999,
    backgroundColor: THEME.surfaceMuted,
    borderWidth: 1,
    borderColor: THEME.border,
  },
  chipActive: { backgroundColor: THEME.primary, borderColor: THEME.primary },
  chipText: { fontSize: 12, fontWeight: '700', color: THEME.textSecondary },
  chipTextActive: { color: '#ffffff' },
  listContent: { padding: 14, gap: 10, paddingBottom: 30 },
  card: {
    backgroundColor: THEME.surface,
    borderRadius: 16,
    padding: 14,
    borderWidth: 1,
    borderColor: THEME.border,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    ...cardShadow,
  },
  itemName: { fontSize: 14.5, fontWeight: '700', color: THEME.text },
  itemSub: { fontSize: 12, color: THEME.textMuted },
  priceRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 4 },
  priceText: { fontSize: 14, fontWeight: '800', color: THEME.text },
  mrpText: { fontSize: 12, color: THEME.textLight, textDecorationLine: 'line-through' },
  rightCol: { alignItems: 'flex-end', gap: 8 },
  qtyBadge: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: 8 },
  qtyOk: { backgroundColor: THEME.successLight },
  qtyOut: { backgroundColor: THEME.dangerLight },
  qtyText: { fontSize: 13, fontWeight: '700' },
  fixBtn: {
    borderWidth: 1,
    borderColor: THEME.primaryBorder,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 6,
    backgroundColor: THEME.primaryLight,
  },
  fixBtnText: { fontSize: 12, fontWeight: '700', color: THEME.primary },
  emptyBox: { alignItems: 'center', marginTop: 60, gap: 8 },
  emptyTitle: { fontSize: 16, fontWeight: '700', color: THEME.textSecondary },
  mutedText: { fontSize: 13, color: THEME.textMuted },
  errorBox: { margin: 12, padding: 12, backgroundColor: THEME.dangerLight, borderRadius: 12 },
  errorText: { color: THEME.danger, fontSize: 13 },
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.5)',
    justifyContent: 'center',
    padding: 20,
  },
  modalCard: { backgroundColor: THEME.surface, borderRadius: 18, padding: 20, gap: 10 },
  modalTitle: { fontSize: 18, fontWeight: '800', color: THEME.text },
  modalSub: { fontSize: 13, color: THEME.textMuted, marginBottom: 4 },
  modalLabel: { fontSize: 13, fontWeight: '600', color: THEME.textSecondary },
  modalInput: {
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 15,
    color: THEME.text,
  },
  modalActions: { flexDirection: 'row', gap: 10, marginTop: 8 },
  cancelBtn: {
    flex: 1,
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 10,
    paddingVertical: 12,
    alignItems: 'center',
  },
  cancelBtnText: { fontSize: 14, fontWeight: '600', color: THEME.textSecondary },
  saveBtn: {
    flex: 1,
    backgroundColor: THEME.primary,
    borderRadius: 10,
    paddingVertical: 12,
    alignItems: 'center',
  },
  saveBtnText: { fontSize: 14, fontWeight: '700', color: '#ffffff' },
});
