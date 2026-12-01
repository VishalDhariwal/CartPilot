import { Ionicons } from '@expo/vector-icons';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import React, { useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Linking,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { TopSellingPieChart } from '@/components/Charts';
import { MotionCard, ScalePressable } from '@/components/Motion';
import { THEME, cardShadow } from '@/constants/theme';
import { hasRole, useStaffAuth } from '@/contexts/StaffAuthContext';
import { useNavigateToPage } from '@/contexts/TabConfigContext';
import { merchantApi } from '@/lib/api';
import { formatQty, formatRupees } from '@/lib/format';

function getGreeting(): string {
  const h = new Date().getHours();
  if (h < 12) return 'Good morning';
  if (h < 17) return 'Good afternoon';
  return 'Good evening';
}

function getActionLabel(item: { kind?: string; button_text?: string }): string {
  if (item.button_text) {
    const t = item.button_text.trim().toLowerCase();
    if (t.includes('pay')) return 'Pay';
    if (t.includes('approve') || t.includes('review')) return 'Approve';
    if (t.includes('buy')) return 'Buy';
    if (t.includes('resolve')) return 'Resolve';
    return 'View';
  }
  if (item.kind === 'supplier_due') return 'Pay';
  if (item.kind === 'pending_approvals') return 'Approve';
  if (item.kind === 'running_out' || item.kind === 'buying') return 'Buy';
  return 'View';
}

function formatMoneyTwoDecimals(paise?: number | null): string {
  const safePaise = paise == null || Number.isNaN(paise) ? 0 : paise;
  return `₹${(safePaise / 100).toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

export function TodayView() {
  const { activeStore, activeStoreId, staff } = useStaffAuth();
  const queryClient = useQueryClient();
  const navigateToPage = useNavigateToPage();
  const [togglingShop, setTogglingShop] = useState(false);

  const { data, isLoading, isRefetching, refetch, error } = useQuery({
    queryKey: ['today', activeStoreId],
    queryFn: () => merchantApi.getToday(activeStoreId!),
    enabled: !!activeStoreId,
    refetchInterval: 30_000,
  });

  const isOwnerOrManager = hasRole(activeStore?.role, 'manager');
  const canSeeMoney = data?.viewer?.can_see_money ?? isOwnerOrManager;

  const approvalMutation = useMutation({
    mutationFn: ({ id, decision }: { id: string; decision: 'approved' | 'rejected' }) =>
      merchantApi.decideApproval(activeStoreId!, id, decision),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['today', activeStoreId] });
      void queryClient.invalidateQueries({ queryKey: ['approvals-badge', activeStoreId] });
    },
    onError: (err: any) => {
      Alert.alert('Action Failed', err?.message || 'Could not update approval.');
    },
  });

  const isOnlinePaused = Boolean(data?.store?.online_paused);

  const handleToggleOnlineShop = async () => {
    if (!activeStoreId || !isOwnerOrManager || togglingShop) return;
    setTogglingShop(true);
    try {
      if (isOnlinePaused) {
        await merchantApi.resumeStore(activeStoreId);
      } else {
        await merchantApi.pauseStore(activeStoreId);
      }
      await refetch();
    } catch (err: any) {
      Alert.alert('Could not update store status', err?.message || 'Please try again.');
    } finally {
      setTogglingShop(false);
    }
  };

  const handleActionPress = (item: { kind?: string; text?: string }) => {
    const kind = item.kind || '';
    const txt = (item.text || '').toLowerCase();
    if (kind === 'orders_waiting' || kind === 'pickup_uncollected' || kind === 'order_issue' || txt.includes('order')) {
      navigateToPage('orders');
    } else if (kind === 'supplier_due' || kind === 'running_out' || kind === 'buying' || txt.includes('due')) {
      navigateToPage(isOwnerOrManager ? 'purchase' : 'stock');
    } else if (kind === 'flagged_bills' || txt.includes('bill')) {
      navigateToPage(canSeeMoney ? 'sales' : 'billing');
    } else {
      navigateToPage('stock');
    }
  };

  const shareEveningSummary = () => {
    const storeName = data?.store?.name || activeStore?.name || 'CartPilot Store';
    const dStr = new Date().toLocaleDateString('en-IN', {
      weekday: 'short',
      day: 'numeric',
      month: 'short',
    });
    const lines = [
      `${storeName} · ${dStr}`,
      `Sales ₹${((data?.today?.sales_paise || 0) / 100).toLocaleString('en-IN')} (${data?.today?.bills || 0} bills)`,
      data?.stock?.out ? `Out of stock: ${data.stock.out} items` : null,
    ].filter(Boolean);
    void Linking.openURL(`https://wa.me/?text=${encodeURIComponent(lines.join('\n'))}`);
  };

  if (!activeStoreId) {
    return (
      <View style={styles.centered}>
        <Ionicons name="storefront-outline" size={42} color={THEME.textLight} />
        <Text style={styles.emptyTitle}>No Store Assigned</Text>
        <Text style={styles.emptySub}>Your staff account doesn't have an active store yet.</Text>
      </View>
    );
  }

  if (isLoading && !data) {
    return (
      <View style={styles.centered}>
        <ActivityIndicator size="large" color={THEME.primary} />
      </View>
    );
  }

  const needsYou = (data?.needs_you || []).filter(
    (it) => it.kind !== 'running_out' && it.kind !== 'yesterday_unclosed'
  );
  const runningOut = (data?.running_out || []).filter((it) => (it.open_po_qty || 0) <= 0);
  const topSellingToday = data?.top_selling_today || [];
  const recentActivity = data?.activity || [];
  const approvals = data?.approvals || [];
  const stockAlertsCount = (data?.stock?.low ?? 0) + (data?.stock?.out ?? 0);
  const dateString = new Date().toLocaleDateString('en-IN', {
    weekday: 'long',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });

  return (
    <ScrollView
      style={styles.screen}
      contentContainerStyle={styles.content}
      refreshControl={
        <RefreshControl
          refreshing={isRefetching}
          onRefresh={() => {
            void refetch();
          }}
          tintColor={THEME.primary}
        />
      }
    >
      {/* 1. Greeting & Store Status (Online chip removed) */}
      <MotionCard index={0} style={styles.headerCard}>
        <Text style={styles.greeting}>
          {getGreeting()}, {staff?.name || 'Team'}
        </Text>
        <Text style={styles.storeMeta}>
          {data?.store?.name || activeStore?.name || 'Your Kirana'} · {dateString}
        </Text>

        <View style={styles.statusRow}>
          <ScalePressable
            onPress={handleToggleOnlineShop}
            disabled={!isOwnerOrManager || togglingShop}
            style={[
              styles.statusPill,
              isOnlinePaused ? styles.statusPaused : styles.statusOpen,
            ]}
          >
            <View
              style={[
                styles.dot,
                { backgroundColor: isOnlinePaused ? THEME.warning : THEME.success },
              ]}
            />
            <Text style={[styles.statusText, { color: isOnlinePaused ? '#92400e' : '#065f46' }]}>
              Online shop: {isOnlinePaused ? 'Paused' : 'Open'}
            </Text>
          </ScalePressable>
        </View>
      </MotionCard>

      {error ? (
        <View style={styles.errorBanner}>
          <Text style={styles.errorBannerText}>{(error as Error).message}</Text>
        </View>
      ) : null}

      {/* 2. 2x2 KPI Grid */}
      <MotionCard index={1} style={styles.kpiGrid}>
        {canSeeMoney ? (
          <>
            <ScalePressable style={styles.kpiCard} onPress={() => navigateToPage('sales')}>
              <View style={styles.kpiTopRow}>
                <Text style={styles.kpiLabel}>Sales today</Text>
                <View style={[styles.kpiIcon, { backgroundColor: '#ecfdf5' }]}>
                  <Ionicons name="cash-outline" size={14} color="#059669" />
                </View>
              </View>
              <Text style={styles.kpiValue}>
                {formatMoneyTwoDecimals(data?.today?.sales_paise)}
              </Text>
            </ScalePressable>

            <ScalePressable style={styles.kpiCard} onPress={() => navigateToPage('sales')}>
              <View style={styles.kpiTopRow}>
                <Text style={styles.kpiLabel}>Bills today</Text>
                <View style={[styles.kpiIcon, { backgroundColor: '#eff6ff' }]}>
                  <Ionicons name="receipt-outline" size={14} color="#2563eb" />
                </View>
              </View>
              <Text style={styles.kpiValue}>{String(data?.today?.bills ?? 0)}</Text>
            </ScalePressable>
          </>
        ) : (
          <>
            <ScalePressable style={styles.kpiCard} onPress={() => navigateToPage('billing')}>
              <View style={styles.kpiTopRow}>
                <Text style={styles.kpiLabel}>Bills today</Text>
                <View style={[styles.kpiIcon, { backgroundColor: '#eff6ff' }]}>
                  <Ionicons name="receipt-outline" size={14} color="#2563eb" />
                </View>
              </View>
              <Text style={styles.kpiValue}>{String(data?.today?.bills ?? 0)}</Text>
            </ScalePressable>

            <ScalePressable style={styles.kpiCard} onPress={() => navigateToPage('orders')}>
              <View style={styles.kpiTopRow}>
                <Text style={styles.kpiLabel}>Completed today</Text>
                <View style={[styles.kpiIcon, { backgroundColor: '#ecfdf5' }]}>
                  <Ionicons name="checkmark-done-outline" size={14} color="#059669" />
                </View>
              </View>
              <Text style={styles.kpiValue}>{String(data?.orders?.done_today ?? 0)}</Text>
            </ScalePressable>
          </>
        )}

        <ScalePressable style={styles.kpiCard} onPress={() => navigateToPage('orders')}>
          <View style={styles.kpiTopRow}>
            <Text style={styles.kpiLabel}>Online orders</Text>
            {(data?.orders?.not_ready ?? ((data?.orders?.waiting || 0) + (data?.orders?.packing || 0))) > 0 ? (
              <View style={styles.alertDot} />
            ) : (
              <View style={[styles.kpiIcon, { backgroundColor: '#f5f3ff' }]}>
                <Ionicons name="bag-handle-outline" size={14} color="#7c3aed" />
              </View>
            )}
          </View>
          <Text style={styles.kpiValue}>
            {String(data?.orders?.not_ready ?? ((data?.orders?.waiting || 0) + (data?.orders?.packing || 0)))}
          </Text>
        </ScalePressable>

        <ScalePressable style={styles.kpiCard} onPress={() => navigateToPage('stock')}>
          <View style={styles.kpiTopRow}>
            <Text style={styles.kpiLabel}>Stock alerts</Text>
            <View style={[styles.kpiIcon, { backgroundColor: '#fffbeb' }]}>
              <Ionicons name="cube-outline" size={14} color="#d97706" />
            </View>
          </View>
          <Text style={styles.kpiValue}>{String(stockAlertsCount)}</Text>
        </ScalePressable>
      </MotionCard>

      {/* 3. Needs You Now */}
      {needsYou.length > 0 ? (
        <MotionCard index={2} style={styles.sectionCard}>
          <View style={styles.needsHeader}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <View style={styles.alertDot} />
              <Text style={styles.sectionTitle}>Needs you now</Text>
            </View>
            <Text style={styles.actionCount}>{needsYou.length} action items</Text>
          </View>

          <View style={styles.dividerList}>
            {needsYou.slice(0, 6).map((item, idx) => {
              const isRed = item.severity === 'red';
              const actionText = getActionLabel(item);
              return (
                <View
                  key={idx}
                  style={[
                    styles.needsRow,
                    idx === needsYou.slice(0, 6).length - 1 && { borderBottomWidth: 0, paddingBottom: 2 },
                  ]}
                >
                  <View style={styles.needsLeft}>
                    <View
                      style={[
                        styles.severityDot,
                        { backgroundColor: isRed ? THEME.danger : '#f59e0b' },
                      ]}
                    />
                    <Text style={styles.needsText} numberOfLines={2}>
                      {item.text}
                    </Text>
                  </View>

                  <ScalePressable
                    onPress={() => handleActionPress(item)}
                    style={[
                      styles.compactActionBtn,
                      { backgroundColor: isRed ? THEME.danger : THEME.primary },
                    ]}
                  >
                    <Text style={styles.compactActionText}>{actionText}</Text>
                    <Ionicons name="arrow-forward" size={12} color="#ffffff" />
                  </ScalePressable>
                </View>
              );
            })}
          </View>
        </MotionCard>
      ) : null}

      {/* 4. Pending Approvals */}
      {isOwnerOrManager && approvals.length > 0 ? (
        <MotionCard index={3} style={styles.sectionCard}>
          <View style={styles.sectionHeaderRow}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 7 }}>
              <Ionicons name="shield-checkmark-outline" size={18} color={THEME.warning} />
              <Text style={styles.sectionTitle}>Pending Approvals</Text>
            </View>
            <View style={styles.waitingBadge}>
              <Text style={styles.waitingBadgeText}>{approvals.length} waiting</Text>
            </View>
          </View>

          {approvals.slice(0, 3).map((appr) => (
            <View key={appr.id} style={styles.approvalBox}>
              <Text style={styles.approvalKind}>{appr.kind.replace(/_/g, ' ')}</Text>
              <Text style={styles.approvalTitle}>{appr.title}</Text>
              {appr.subtitle ? <Text style={styles.approvalSub}>{appr.subtitle}</Text> : null}
              <View style={styles.approvalBtns}>
                <ScalePressable
                  onPress={() => approvalMutation.mutate({ id: appr.id, decision: 'approved' })}
                  style={styles.approveBtn}
                >
                  <Text style={styles.approveText}>Approve</Text>
                </ScalePressable>
                <ScalePressable
                  onPress={() => approvalMutation.mutate({ id: appr.id, decision: 'rejected' })}
                  style={styles.rejectBtn}
                >
                  <Text style={styles.rejectText}>Reject</Text>
                </ScalePressable>
              </View>
            </View>
          ))}
        </MotionCard>
      ) : null}

      {/* 5. Top Selling Items Today */}
      <MotionCard index={4} style={styles.sectionCard}>
        <View style={styles.sectionHeaderRow}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            <View style={[styles.kpiIcon, { backgroundColor: THEME.primaryLight }]}>
              <Ionicons name="pie-chart-outline" size={15} color={THEME.primary} />
            </View>
            <View>
              <Text style={styles.sectionTitle}>Top selling items today</Text>
              <Text style={styles.subCaption}>
                {topSellingToday.length > 0
                  ? canSeeMoney
                    ? `Top ${topSellingToday.length} gross sales today`
                    : `Top ${topSellingToday.length} fast-moving items (by qty)`
                  : 'No sales recorded yet today'}
              </Text>
            </View>
          </View>
          {canSeeMoney ? (
            <Pressable onPress={() => navigateToPage('sales')}>
              <Text style={styles.seeAll}>Sales details →</Text>
            </Pressable>
          ) : null}
        </View>

        {topSellingToday.length > 0 ? (
          <TopSellingPieChart items={topSellingToday} canSeeMoney={canSeeMoney} />
        ) : (
          <View style={styles.emptyChartBox}>
            <Ionicons name="trending-up-outline" size={24} color={THEME.textLight} />
            <Text style={styles.emptyChartTitle}>No sales recorded yet today</Text>
            <Text style={styles.emptyChartSub}>
              Counter and online bills will update this chart automatically.
            </Text>
          </View>
        )}
      </MotionCard>

      {/* 6. Running Out Soon */}
      <MotionCard index={5} style={styles.sectionCard}>
        <View style={styles.sectionHeaderRow}>
          <Text style={styles.sectionTitle}>Running out soon</Text>
          <Pressable onPress={() => navigateToPage(isOwnerOrManager ? 'purchase' : 'stock')}>
            <Text style={styles.seeAll}>{isOwnerOrManager ? 'Make shopping list →' : 'View stock →'}</Text>
          </Pressable>
        </View>
        {runningOut.length === 0 ? (
          <Text style={styles.mutedText}>All fast-selling items have healthy stock levels.</Text>
        ) : (
          runningOut.slice(0, 5).map((item, idx) => (
            <Pressable
              key={item.product_id}
              onPress={() => navigateToPage(isOwnerOrManager ? 'purchase' : 'stock')}
              style={[
                styles.stockRow,
                idx === Math.min(4, runningOut.length - 1) && { borderBottomWidth: 0 },
              ]}
            >
              <View style={{ flex: 1, marginRight: 10 }}>
                <Text style={styles.stockName} numberOfLines={1}>
                  {item.name}
                </Text>
                <Text style={styles.stockSub}>
                  {item.on_hand != null ? `${formatQty(item.on_hand, item.unit)} left` : 'Low stock'}
                  {item.per_day != null ? ` · sells ~${formatQty(item.per_day, item.unit)}/day` : ''}
                </Text>
              </View>
              <View style={styles.stockQtyPill}>
                <Text style={styles.stockQty}>
                  {item.days_left != null ? `~${Number(item.days_left).toFixed(1)}d` : 'Low'}
                </Text>
              </View>
            </Pressable>
          ))
        )}
      </MotionCard>

      {/* 7. Recent Activity */}
      <MotionCard index={6} style={styles.sectionCard}>
        <View style={styles.sectionHeaderRow}>
          <Text style={styles.sectionTitle}>Recent Activity</Text>
          {isOwnerOrManager ? (
            <Pressable onPress={() => navigateToPage('staff')}>
              <Text style={styles.seeAll}>Staff trail →</Text>
            </Pressable>
          ) : null}
        </View>

        {recentActivity.length === 0 ? (
          <Text style={styles.mutedText}>No recent activity logged today.</Text>
        ) : (
          recentActivity.slice(0, 5).map((act, idx) => (
            <View
              key={act.id || idx}
              style={[
                styles.activityRow,
                idx === Math.min(4, recentActivity.length - 1) && { borderBottomWidth: 0 },
              ]}
            >
              <View style={styles.actAvatar}>
                <Text style={styles.actAvatarText}>
                  {(act.actor_name || 'S').slice(0, 1).toUpperCase()}
                </Text>
              </View>
              <Text style={styles.actSummary} numberOfLines={2}>
                {act.summary}
              </Text>
              <View style={{ alignItems: 'flex-end' }}>
                {canSeeMoney && act.amount_paise != null ? (
                  <Text style={styles.actAmount}>{formatRupees(act.amount_paise)}</Text>
                ) : null}
                <Text style={styles.actTime}>
                  {new Date(act.created_at).toLocaleTimeString([], {
                    hour: '2-digit',
                    minute: '2-digit',
                  })}
                </Text>
              </View>
            </View>
          ))
        )}
      </MotionCard>

      {/* 8. Evening Summary Banner */}
      {canSeeMoney ? (
        <MotionCard index={7} style={styles.summaryBanner}>
          <Text style={styles.summaryTitle}>Daily sales & evening summary</Text>
          <Text style={styles.summarySub}>
            Review today's total revenue, charts, and share your evening WhatsApp summary.
          </Text>
          <View style={styles.summaryBtns}>
            <ScalePressable style={styles.summaryPrimaryBtn} onPress={() => navigateToPage('sales')}>
              <Ionicons name="trending-up" size={15} color="#ffffff" />
              <Text style={styles.summaryPrimaryText}>View sales</Text>
            </ScalePressable>
            <ScalePressable style={styles.summaryOutlineBtn} onPress={shareEveningSummary}>
              <Ionicons name="share-social-outline" size={15} color={THEME.text} />
              <Text style={styles.summaryOutlineText}>WhatsApp</Text>
            </ScalePressable>
          </View>
        </MotionCard>
      ) : null}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: THEME.bg },
  content: { padding: 14, gap: 13, paddingBottom: 30 },
  centered: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24, backgroundColor: THEME.bg },
  emptyTitle: { fontSize: 18, fontWeight: '700', color: THEME.text, marginTop: 12 },
  emptySub: { fontSize: 14, color: THEME.textMuted, textAlign: 'center', marginTop: 6 },
  headerCard: {
    backgroundColor: THEME.surface,
    borderRadius: 18,
    padding: 16,
    borderWidth: 1,
    borderColor: THEME.border,
    ...cardShadow,
  },
  greeting: { fontSize: 20, fontWeight: '800', color: THEME.text, letterSpacing: -0.3 },
  storeMeta: { fontSize: 13, color: THEME.textMuted, marginTop: 3 },
  statusRow: { flexDirection: 'row', alignItems: 'center', marginTop: 12 },
  statusPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 10,
    borderWidth: 1,
  },
  statusOpen: { backgroundColor: THEME.successLight, borderColor: THEME.successBorder },
  statusPaused: { backgroundColor: THEME.warningLight, borderColor: THEME.warningBorder },
  dot: { width: 8, height: 8, borderRadius: 4 },
  statusText: { fontSize: 12, fontWeight: '700' },
  errorBanner: {
    backgroundColor: THEME.dangerLight,
    borderColor: THEME.dangerBorder,
    borderWidth: 1,
    borderRadius: 12,
    padding: 12,
  },
  errorBannerText: { color: THEME.danger, fontSize: 13 },
  kpiGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  kpiCard: {
    width: '48.5%',
    backgroundColor: THEME.surface,
    borderRadius: 16,
    padding: 14,
    borderWidth: 1,
    borderColor: THEME.border,
    ...cardShadow,
  },
  kpiTopRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  kpiIcon: {
    width: 26,
    height: 26,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  kpiLabel: { fontSize: 12, color: THEME.textMuted, fontWeight: '600' },
  kpiValue: { fontSize: 22, fontWeight: '800', color: THEME.text, marginTop: 6 },
  alertDot: { width: 8, height: 8, borderRadius: 4, backgroundColor: '#f43f5e' },
  sectionCard: {
    backgroundColor: THEME.surface,
    borderRadius: 18,
    padding: 16,
    borderWidth: 1,
    borderColor: THEME.border,
    gap: 10,
    ...cardShadow,
  },
  needsHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  actionCount: { fontSize: 12, color: THEME.textLight, fontWeight: '600' },
  dividerList: { gap: 2 },
  needsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderBottomColor: THEME.borderSubtle,
  },
  needsLeft: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 9 },
  severityDot: { width: 7, height: 7, borderRadius: 4 },
  needsText: { flex: 1, fontSize: 13, fontWeight: '600', color: THEME.text, lineHeight: 18 },
  compactActionBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 11,
    paddingVertical: 6,
    borderRadius: 9,
  },
  compactActionText: { color: '#ffffff', fontSize: 12, fontWeight: '700' },
  sectionHeaderRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  sectionTitle: { fontSize: 15.5, fontWeight: '800', color: THEME.text },
  subCaption: { fontSize: 11, color: THEME.textMuted },
  seeAll: { fontSize: 12.5, fontWeight: '700', color: THEME.primary },
  waitingBadge: { backgroundColor: THEME.warningLight, paddingHorizontal: 8, paddingVertical: 3, borderRadius: 999 },
  waitingBadgeText: { fontSize: 11, fontWeight: '700', color: '#92400e' },
  approvalBox: {
    backgroundColor: THEME.surfaceMuted,
    borderWidth: 1,
    borderColor: THEME.border,
    borderRadius: 12,
    padding: 12,
    gap: 4,
  },
  approvalKind: { fontSize: 10, fontWeight: '700', color: THEME.textLight, textTransform: 'uppercase' },
  approvalTitle: { fontSize: 13.5, fontWeight: '700', color: THEME.text },
  approvalSub: { fontSize: 12, color: THEME.textSecondary },
  approvalBtns: { flexDirection: 'row', gap: 8, marginTop: 8 },
  approveBtn: {
    flex: 1,
    backgroundColor: THEME.success,
    paddingVertical: 7,
    borderRadius: 8,
    alignItems: 'center',
  },
  approveText: { color: '#ffffff', fontSize: 12, fontWeight: '700' },
  rejectBtn: {
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: THEME.border,
    backgroundColor: THEME.surface,
  },
  rejectText: { color: THEME.danger, fontSize: 12, fontWeight: '700' },
  emptyChartBox: { alignItems: 'center', paddingVertical: 18, gap: 4 },
  emptyChartTitle: { fontSize: 13.5, fontWeight: '700', color: THEME.textSecondary, marginTop: 4 },
  emptyChartSub: { fontSize: 11.5, color: THEME.textLight, textAlign: 'center', maxWidth: 260 },
  mutedText: { fontSize: 13, color: THEME.textMuted },
  stockRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 8,
    borderBottomWidth: 1,
    borderBottomColor: THEME.borderSubtle,
  },
  stockName: { fontSize: 13.5, color: THEME.text, fontWeight: '600' },
  stockSub: { fontSize: 11.5, color: THEME.textMuted, marginTop: 1 },
  stockQtyPill: {
    backgroundColor: THEME.dangerLight,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 999,
  },
  stockQty: { fontSize: 11.5, fontWeight: '800', color: THEME.danger },
  activityRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingVertical: 8,
    borderBottomWidth: 1,
    borderBottomColor: THEME.borderSubtle,
  },
  actAvatar: {
    width: 28,
    height: 28,
    borderRadius: 14,
    backgroundColor: THEME.borderSubtle,
    alignItems: 'center',
    justifyContent: 'center',
  },
  actAvatarText: { fontSize: 11, fontWeight: '800', color: THEME.textSecondary },
  actSummary: { flex: 1, fontSize: 12.5, fontWeight: '500', color: THEME.text },
  actAmount: { fontSize: 12.5, fontWeight: '800', color: THEME.text },
  actTime: { fontSize: 10.5, color: THEME.textLight },
  summaryBanner: {
    backgroundColor: '#f0fdfa',
    borderRadius: 18,
    padding: 16,
    borderWidth: 1,
    borderColor: THEME.primaryBorder,
    gap: 8,
  },
  summaryTitle: { fontSize: 15, fontWeight: '800', color: THEME.text },
  summarySub: { fontSize: 12.5, color: THEME.textSecondary, lineHeight: 18 },
  summaryBtns: { flexDirection: 'row', gap: 10, marginTop: 4 },
  summaryPrimaryBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: THEME.primary,
    paddingHorizontal: 14,
    paddingVertical: 9,
    borderRadius: 10,
  },
  summaryPrimaryText: { color: '#ffffff', fontSize: 12.5, fontWeight: '700' },
  summaryOutlineBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: THEME.surface,
    borderWidth: 1,
    borderColor: THEME.border,
    paddingHorizontal: 14,
    paddingVertical: 9,
    borderRadius: 10,
  },
  summaryOutlineText: { color: THEME.text, fontSize: 12.5, fontWeight: '700' },
});
