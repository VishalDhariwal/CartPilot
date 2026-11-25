import { Ionicons } from '@expo/vector-icons';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Stack, useLocalSearchParams } from 'expo-router';
import React, { useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Modal,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { THEME, cardShadow } from '@/constants/theme';
import { formatQty } from '@/lib/format';
import { shopperApi } from '@/lib/shopperApi';
import { formatCustomerOrderId, formatDate, formatINR } from '@/lib/shopperFormat';

const TIMELINE_STEPS = [
  { key: 'placed', label: 'Order Placed' },
  { key: 'accepted', label: 'Confirmed by Store' },
  { key: 'packed', label: 'Packed' },
  { key: 'out_for_delivery', label: 'Ready / Out for Delivery' },
  { key: 'completed', label: 'Completed' },
];

function getStepIndex(status: string): number {
  const s = (status || '').toLowerCase();
  if (s === 'completed') return 4;
  if (s === 'out_for_delivery' || s === 'ready_for_pickup') return 3;
  if (s === 'picking' || s === 'packed') return 2;
  if (s === 'accepted' || s === 'confirmed') return 1;
  return 0;
}

export default function OrderTrackingScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const queryClient = useQueryClient();

  const [stars, setStars] = useState(5);
  const [comment, setComment] = useState('');
  const [issueOpen, setIssueOpen] = useState(false);
  const [issueKind, setIssueKind] = useState('missing_item');
  const [issueMsg, setIssueMsg] = useState('');

  const { data: order, isLoading, isRefetching, refetch } = useQuery({
    queryKey: ['order-detail', id],
    queryFn: () => shopperApi.getOrderDetails(id!),
    enabled: !!id,
    refetchInterval: 15_000,
  });

  const cancelMutation = useMutation({
    mutationFn: () => shopperApi.cancelOrder(id!),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['order-detail', id] });
      void queryClient.invalidateQueries({ queryKey: ['customer-orders'] });
      Alert.alert('Cancelled', 'Your order has been cancelled.');
    },
    onError: (err: any) => Alert.alert('Cannot Cancel', err?.message || 'Unable to cancel.'),
  });

  const rateMutation = useMutation({
    mutationFn: () => shopperApi.rateOrder(id!, { stars, comment: comment.trim() || undefined }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['order-detail', id] });
      Alert.alert('Thank You!', 'Your rating was submitted.');
    },
    onError: (err: any) => Alert.alert('Error', err?.message || 'Could not save rating.'),
  });

  const issueMutation = useMutation({
    mutationFn: () => shopperApi.reportOrderIssue(id!, { kind: issueKind, message: issueMsg.trim() }),
    onSuccess: () => {
      setIssueOpen(false);
      setIssueMsg('');
      Alert.alert('Reported', 'Store team has received your issue report.');
    },
    onError: (err: any) => Alert.alert('Error', err?.message || 'Could not report issue.'),
  });

  if (isLoading && !order) {
    return (
      <View style={styles.centered}>
        <Stack.Screen options={{ title: 'Order Tracking' }} />
        <ActivityIndicator size="large" color={THEME.primary} />
      </View>
    );
  }

  if (!order) {
    return (
      <View style={styles.centered}>
        <Stack.Screen options={{ title: 'Order Tracking' }} />
        <Text style={styles.muted}>Order not found.</Text>
      </View>
    );
  }

  const lines = order.lines || order.items || [];
  const currentStep = getStepIndex(order.status);
  const isCancelled = order.status?.toLowerCase() === 'cancelled';
  const isCompleted = order.status?.toLowerCase() === 'completed';

  return (
    <View style={styles.screen}>
      <Stack.Screen options={{ title: formatCustomerOrderId(order) }} />
      <ScrollView
        contentContainerStyle={styles.content}
        refreshControl={
          <RefreshControl refreshing={isRefetching} onRefresh={() => void refetch()} tintColor={THEME.primary} />
        }
      >
        <View style={styles.card}>
          <Text style={styles.storeName}>{order.store_name || 'Neighborhood Store'}</Text>
          <Text style={styles.orderMeta}>
            Placed {formatDate(order.created_at)} · {(order.fulfillment_mode || order.fulfillment_type || 'pickup').toUpperCase()}
          </Text>

          {order.pickup_code ? (
            <View style={styles.pickupBox}>
              <Text style={styles.pickupLabel}>PICKUP CODE</Text>
              <Text style={styles.pickupCode}>{order.pickup_code}</Text>
            </View>
          ) : null}

          {isCancelled ? (
            <View style={styles.cancelledBanner}>
              <Ionicons name="close-circle" size={20} color={THEME.danger} />
              <Text style={styles.cancelledText}>Order Cancelled</Text>
            </View>
          ) : (
            <View style={styles.timeline}>
              {TIMELINE_STEPS.map((st, idx) => {
                const done = idx <= currentStep;
                return (
                  <View key={st.key} style={styles.stepRow}>
                    <View style={[styles.stepDot, done && styles.stepDotDone]}>
                      {done ? <Ionicons name="checkmark" size={12} color="#ffffff" /> : null}
                    </View>
                    <Text style={[styles.stepLabel, done && styles.stepLabelDone]}>{st.label}</Text>
                  </View>
                );
              })}
            </View>
          )}
        </View>

        <View style={styles.card}>
          <Text style={styles.sectionTitle}>Items ({lines.length})</Text>
          {lines.map((l, i) => (
            <View key={i} style={styles.lineRow}>
              <Text style={styles.lineName} numberOfLines={1}>
                {l.product_name} × {l.pack_label || formatQty(l.qty, l.unit)}
              </Text>
              <Text style={styles.lineTotal}>
                {formatINR(l.total_paise ?? l.unit_price_paise * l.qty)}
              </Text>
            </View>
          ))}
          <View style={styles.totalRow}>
            <Text style={styles.totalLabel}>Total Paid / Payable</Text>
            <Text style={styles.totalVal}>{formatINR(order.total_paise)}</Text>
          </View>
        </View>

        {isCompleted && !order.rating ? (
          <View style={styles.card}>
            <Text style={styles.sectionTitle}>Rate Your Order</Text>
            <View style={{ flexDirection: 'row', gap: 10 }}>
              {[1, 2, 3, 4, 5].map((n) => (
                <Pressable key={n} onPress={() => setStars(n)}>
                  <Ionicons
                    name={n <= stars ? 'star' : 'star-outline'}
                    size={26}
                    color={n <= stars ? '#f59e0b' : THEME.textLight}
                  />
                </Pressable>
              ))}
            </View>
            <TextInput
              style={styles.input}
              placeholder="Write a quick review (optional)"
              placeholderTextColor={THEME.textLight}
              value={comment}
              onChangeText={setComment}
            />
            <Pressable
              onPress={() => rateMutation.mutate()}
              disabled={rateMutation.isPending}
              style={styles.primaryBtn}
            >
              <Text style={styles.primaryBtnText}>
                {rateMutation.isPending ? 'Submitting...' : 'Submit Rating'}
              </Text>
            </Pressable>
          </View>
        ) : null}

        <View style={styles.actionRow}>
          {!isCompleted && !isCancelled && currentStep <= 1 ? (
            <Pressable
              onPress={() =>
                Alert.alert('Cancel Order?', 'Are you sure you want to cancel this order?', [
                  { text: 'No', style: 'cancel' },
                  { text: 'Yes, Cancel', style: 'destructive', onPress: () => cancelMutation.mutate() },
                ])
              }
              style={styles.cancelBtn}
            >
              <Text style={styles.cancelBtnText}>Cancel Order</Text>
            </Pressable>
          ) : null}

          <Pressable onPress={() => setIssueOpen(true)} style={styles.issueBtn}>
            <Ionicons name="alert-circle-outline" size={16} color={THEME.textSecondary} />
            <Text style={styles.issueBtnText}>Report Issue</Text>
          </Pressable>
        </View>
      </ScrollView>

      <Modal visible={issueOpen} transparent animationType="fade" onRequestClose={() => setIssueOpen(false)}>
        <Pressable style={styles.backdrop} onPress={() => setIssueOpen(false)}>
          <Pressable style={styles.modalCard} onPress={() => {}}>
            <Text style={styles.modalTitle}>Report an Issue</Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
              {(['missing_item', 'wrong_item', 'damaged_item', 'late', 'other'] as const).map((k) => (
                <Pressable
                  key={k}
                  onPress={() => setIssueKind(k)}
                  style={[styles.kindChip, issueKind === k && styles.kindChipActive]}
                >
                  <Text style={[styles.kindText, issueKind === k && { color: '#ffffff' }]}>
                    {k.replace('_', ' ')}
                  </Text>
                </Pressable>
              ))}
            </View>
            <TextInput
              style={[styles.input, { minHeight: 74, textAlignVertical: 'top' }]}
              placeholder="Describe what went wrong..."
              placeholderTextColor={THEME.textLight}
              multiline
              value={issueMsg}
              onChangeText={setIssueMsg}
            />
            <Pressable
              onPress={() => issueMutation.mutate()}
              disabled={issueMsg.trim().length < 3 || issueMutation.isPending}
              style={[styles.primaryBtn, issueMsg.trim().length < 3 && { opacity: 0.5 }]}
            >
              <Text style={styles.primaryBtnText}>Send Report</Text>
            </Pressable>
          </Pressable>
        </Pressable>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: THEME.bg },
  centered: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  muted: { color: THEME.textMuted },
  content: { padding: 14, gap: 12, paddingBottom: 32 },
  card: {
    backgroundColor: THEME.surface,
    borderRadius: 16,
    padding: 15,
    borderWidth: 1,
    borderColor: THEME.border,
    gap: 10,
    ...cardShadow,
  },
  storeName: { fontSize: 17, fontWeight: '800', color: THEME.text },
  orderMeta: { fontSize: 12, color: THEME.textMuted },
  pickupBox: {
    backgroundColor: THEME.primaryLight,
    borderWidth: 1,
    borderColor: THEME.primaryBorder,
    borderRadius: 12,
    padding: 12,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  pickupLabel: { fontSize: 11, fontWeight: '800', color: THEME.primary },
  pickupCode: { fontSize: 20, fontWeight: '800', color: THEME.text, letterSpacing: 2 },
  cancelledBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: THEME.dangerLight,
    padding: 12,
    borderRadius: 10,
  },
  cancelledText: { color: THEME.danger, fontWeight: '800', fontSize: 14 },
  timeline: { gap: 10, marginTop: 4 },
  stepRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  stepDot: {
    width: 22,
    height: 22,
    borderRadius: 11,
    borderWidth: 2,
    borderColor: '#cbd5e1',
    alignItems: 'center',
    justifyContent: 'center',
  },
  stepDotDone: { backgroundColor: THEME.primary, borderColor: THEME.primary },
  stepLabel: { fontSize: 13.5, fontWeight: '600', color: THEME.textMuted },
  stepLabelDone: { color: THEME.text, fontWeight: '800' },
  sectionTitle: { fontSize: 14, fontWeight: '800', color: THEME.text },
  lineRow: { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 4 },
  lineName: { flex: 1, fontSize: 13.5, color: THEME.textSecondary, marginRight: 8 },
  lineTotal: { fontSize: 13.5, fontWeight: '700', color: THEME.text },
  totalRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingTop: 10,
    borderTopWidth: 1,
    borderTopColor: THEME.border,
  },
  totalLabel: { fontSize: 14, fontWeight: '700', color: THEME.text },
  totalVal: { fontSize: 18, fontWeight: '800', color: THEME.primary },
  input: {
    backgroundColor: THEME.surfaceMuted,
    borderWidth: 1,
    borderColor: THEME.border,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 14,
    color: THEME.text,
  },
  primaryBtn: {
    backgroundColor: THEME.primary,
    borderRadius: 11,
    paddingVertical: 12,
    alignItems: 'center',
  },
  primaryBtnText: { color: '#ffffff', fontSize: 14, fontWeight: '800' },
  actionRow: { flexDirection: 'row', gap: 10 },
  cancelBtn: {
    flex: 1,
    backgroundColor: THEME.dangerLight,
    borderWidth: 1,
    borderColor: THEME.dangerBorder,
    borderRadius: 12,
    paddingVertical: 12,
    alignItems: 'center',
  },
  cancelBtnText: { color: THEME.danger, fontSize: 13.5, fontWeight: '700' },
  issueBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    backgroundColor: THEME.surface,
    borderWidth: 1,
    borderColor: THEME.border,
    borderRadius: 12,
    paddingVertical: 12,
  },
  issueBtnText: { color: THEME.textSecondary, fontSize: 13.5, fontWeight: '700' },
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.5)',
    justifyContent: 'center',
    padding: 20,
  },
  modalCard: { backgroundColor: THEME.surface, borderRadius: 18, padding: 18, gap: 12 },
  modalTitle: { fontSize: 17, fontWeight: '800', color: THEME.text },
  kindChip: {
    backgroundColor: THEME.surfaceMuted,
    borderWidth: 1,
    borderColor: THEME.border,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  kindChipActive: { backgroundColor: THEME.primary, borderColor: THEME.primary },
  kindText: { fontSize: 12, fontWeight: '700', color: THEME.textSecondary, textTransform: 'capitalize' },
});
