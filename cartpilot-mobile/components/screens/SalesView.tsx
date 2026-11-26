import { Ionicons } from '@expo/vector-icons';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import React, { useMemo, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Modal,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SalesTrendChart, TopItemsBarChart, TrendPoint } from '@/components/Charts';
import { MotionCard, ScalePressable } from '@/components/Motion';
import { THEME, cardShadow } from '@/constants/theme';
import { useStaffAuth } from '@/contexts/StaffAuthContext';
import { merchantApi } from '@/lib/api';
import { formatQty, formatRupees, formatTimeAgo } from '@/lib/format';

type RangeKey = 'today' | 'week' | 'month' | '90d' | 'year';
type TopItemsRange = '7d' | '1m' | '3m' | '1y';

const PAGE_SIZE = 20;

function getRangeDates(daysBack: number): { from: string; to: string } {
  const now = new Date();
  const from = new Date(now);
  from.setDate(now.getDate() - daysBack);
  return {
    from: from.toISOString().slice(0, 10),
    to: now.toISOString().slice(0, 10),
  };
}

export function SalesView() {
  const { activeStoreId } = useStaffAuth();
  const [salesRange, setSalesRange] = useState<RangeKey>('week');
  const [chartStyle, setChartStyle] = useState<'area' | 'line'>('area');
  const [topItemsRange, setTopItemsRange] = useState<TopItemsRange>('7d');
  const [billSearch, setBillSearch] = useState('');
  const [selectedBill, setSelectedBill] = useState<any | null>(null);

  const mainDates = useMemo(() => {
    const days =
      salesRange === 'today' ? 0 : salesRange === 'week' ? 7 : salesRange === 'month' ? 30 : salesRange === '90d' ? 90 : 365;
    return getRangeDates(days);
  }, [salesRange]);

  const topDates = useMemo(() => {
    const days = topItemsRange === '7d' ? 7 : topItemsRange === '1m' ? 30 : topItemsRange === '3m' ? 90 : 365;
    return getRangeDates(days);
  }, [topItemsRange]);

  const {
    data: salesData,
    isLoading: loadingSales,
    isRefetching: refetchingSales,
    refetch: refetchSales,
  } = useQuery({
    queryKey: ['money-sales', activeStoreId, mainDates.from, mainDates.to],
    queryFn: () => merchantApi.getMoneySales(activeStoreId!, mainDates.from, mainDates.to),
    enabled: !!activeStoreId,
  });

  const { data: topData, refetch: refetchTop } = useQuery({
    queryKey: ['money-sales-top', activeStoreId, topDates.from, topDates.to],
    queryFn: () => merchantApi.getMoneySales(activeStoreId!, topDates.from, topDates.to),
    enabled: !!activeStoreId,
  });

  const {
    data: posBillsPages,
    isLoading: loadingBills,
    isRefetching: refetchingBills,
    isFetchingNextPage,
    hasNextPage,
    fetchNextPage,
    refetch: refetchBills,
  } = useInfiniteQuery({
    queryKey: ['pos-sales-paginated', activeStoreId],
    initialPageParam: 1,
    queryFn: async ({ pageParam }) => {
      const res = await merchantApi.posListSales(activeStoreId!, {
        page: pageParam,
        limit: PAGE_SIZE,
      });
      if (Array.isArray(res)) {
        return { sales: res, total: res.length, page: pageParam, hasMore: false };
      }
      const list = res?.sales || [];
      const total = typeof res?.total === 'number' ? res.total : undefined;
      const hasMore =
        typeof res?.has_more === 'boolean'
          ? res.has_more
          : total !== undefined
          ? pageParam * PAGE_SIZE < total
          : list.length === PAGE_SIZE;
      return {
        sales: list,
        total: total ?? list.length,
        page: res?.page ?? pageParam,
        hasMore,
      };
    },
    getNextPageParam: (lastPage, allPages) => {
      if (!lastPage.hasMore || lastPage.sales.length === 0) return undefined;
      if (allPages.length > 1) {
        const prevIds = new Set(
          allPages
            .slice(0, -1)
            .flatMap((p) => p.sales)
            .map((s: any) => s?.id)
            .filter(Boolean)
        );
        const hasNewItems = lastPage.sales.some((s: any) => s?.id && !prevIds.has(s.id));
        if (!hasNewItems) return undefined;
      }
      return lastPage.page + 1;
    },
    enabled: !!activeStoreId,
  });

  const totals = salesData?.totals || {};
  const byMode = salesData?.by_mode || {};
  const byDay: any[] = salesData?.by_day || [];
  const rawTopItems: any[] = topData?.top_items || salesData?.top_items || [];
  const recentBills: any[] = useMemo(() => {
    if (!posBillsPages?.pages) return [];
    const seen = new Set<string>();
    const out: any[] = [];
    for (const page of posBillsPages.pages) {
      for (const s of page.sales) {
        const id = s?.id ? String(s.id) : '';
        if (id) {
          if (seen.has(id)) continue;
          seen.add(id);
        }
        out.push(s);
      }
    }
    return out;
  }, [posBillsPages]);
  const totalBillsCount = posBillsPages?.pages?.[0]?.total ?? recentBills.length;

  const chartData: TrendPoint[] = useMemo(() => {
    if (salesRange === 'today') {
      const todayStr = new Date().toISOString().slice(0, 10);
      const hourly: Record<number, TrendPoint & { hour: number }> = {};
      for (let h = 8; h <= 22; h += 2) {
        const ampm = h >= 12 ? 'PM' : 'AM';
        const h12 = h % 12 === 0 ? 12 : h % 12;
        hourly[h] = {
          hour: h,
          label: `${h12}${ampm}`,
          fullLabel: `Today at ${h12}:00 ${ampm}`,
          netSales: 0,
          bills: 0,
        };
      }
      recentBills.forEach((s: any) => {
        const ts = s.sold_at || s.created_at;
        if (!ts) return;
        const d = new Date(ts);
        if (d.toISOString().slice(0, 10) === todayStr || Math.abs(Date.now() - d.getTime()) < 86400000) {
          const bucket = Math.floor(d.getHours() / 2) * 2;
          if (!hourly[bucket]) {
            const ampm = bucket >= 12 ? 'PM' : 'AM';
            const h12 = bucket % 12 === 0 ? 12 : bucket % 12;
            hourly[bucket] = {
              hour: bucket,
              label: `${h12}${ampm}`,
              fullLabel: `Today at ${h12}:00 ${ampm}`,
              netSales: 0,
              bills: 0,
            };
          }
          hourly[bucket].netSales += Math.round((s.total_paise || 0) / 100);
          hourly[bucket].bills += 1;
        }
      });
      return Object.values(hourly).sort((a, b) => a.hour - b.hour);
    }

    return byDay.map((d: any) => {
      const dateObj = new Date(`${d.date}T00:00:00`);
      const shortDate = dateObj.toLocaleDateString('en-IN', { month: 'short', day: 'numeric' });
      const weekday = dateObj.toLocaleDateString('en-IN', { weekday: 'short' });
      const counter = Math.round((d.counter || 0) / 100);
      const online = Math.round((d.online || 0) / 100);
      const refunds = Math.round((d.refunds || 0) / 100);
      const net = Math.max(0, counter + online - refunds);
      return {
        label: shortDate,
        fullLabel: `${weekday}, ${shortDate}`,
        netSales: net,
        bills: d.bills ?? (net > 0 ? 1 : 0),
      };
    });
  }, [salesRange, byDay, recentBills]);

  const chartStats = useMemo(() => {
    let peak = 0;
    let total = 0;
    chartData.forEach((p) => {
      total += p.netSales;
      if (p.netSales > peak) peak = p.netSales;
    });
    const avg = chartData.length ? Math.round(total / chartData.length) : 0;
    return { peak, avg, total };
  }, [chartData]);

  const processedTopItems = useMemo(
    () =>
      rawTopItems.slice(0, 10).map((it: any) => ({
        name: it.name || it.product_name || 'Item',
        revenuePaise: it.revenue_paise ?? it.sales_paise ?? 0,
        qtyLabel: `Sold: ${formatQty(it.qty_sold ?? it.qty ?? 0, it.unit)}`,
      })),
    [rawTopItems]
  );

  const filteredBills = useMemo(() => {
    const q = billSearch.trim().toLowerCase();
    if (!q) return recentBills;
    return recentBills.filter((b) => {
      const num = (b.bill_number || b.client_txn_id || b.id || '').toLowerCase();
      const mode = (b.payment_mode || b.payment_method || '').toLowerCase();
      return num.includes(q) || mode.includes(q);
    });
  }, [recentBills, billSearch]);

  const digitalPaise = (byMode.upi || 0) + (byMode.card || 0) + (byMode.online || 0);
  const cashPaise = byMode.cash || 0;
  const totalMode = Math.max(1, digitalPaise + cashPaise);

  const isLoading = (loadingSales || loadingBills) && !salesData;
  const isRefreshing = (refetchingSales || refetchingBills) && !isFetchingNextPage;

  if (isLoading) {
    return (
      <View style={styles.centered}>
        <ActivityIndicator size="large" color={THEME.primary} />
      </View>
    );
  }

  const listHeader = (
    <View style={styles.headerSections}>
      {/* 1. Date Range Filter Pills */}
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.rangeRow}>
        {(
          [
            { key: 'today', label: 'Today (Hourly)' },
            { key: 'week', label: 'This Week' },
            { key: 'month', label: 'This Month' },
            { key: '90d', label: 'Last 90 Days' },
            { key: 'year', label: '1 Year' },
          ] as const
        ).map((r) => (
          <ScalePressable
            key={r.key}
            onPress={() => setSalesRange(r.key)}
            style={[styles.rangeChip, salesRange === r.key && styles.rangeChipActive]}
          >
            <Text style={[styles.rangeText, salesRange === r.key && styles.rangeTextActive]}>
              {r.label}
            </Text>
          </ScalePressable>
        ))}
      </ScrollView>

      {/* 2. 2x2 KPI Grid */}
      <MotionCard index={0} style={styles.kpiGrid}>
        <View style={styles.kpiCard}>
          <View style={[styles.kpiIcon, { backgroundColor: '#ecfdf5' }]}>
            <Ionicons name="trending-up" size={16} color="#059669" />
          </View>
          <Text style={styles.kpiLabel}>Total Sales</Text>
          <Text style={styles.kpiValue}>{formatRupees(totals.sales_paise || 0)}</Text>
        </View>

        <View style={styles.kpiCard}>
          <View style={[styles.kpiIcon, { backgroundColor: '#eff6ff' }]}>
            <Ionicons name="receipt-outline" size={16} color="#2563eb" />
          </View>
          <Text style={styles.kpiLabel}>Bills & Orders</Text>
          <Text style={styles.kpiValue}>{String(totals.bills ?? recentBills.length)}</Text>
        </View>

        <View style={styles.kpiCard}>
          <View style={[styles.kpiIcon, { backgroundColor: '#f5f3ff' }]}>
            <Ionicons name="bag-outline" size={16} color="#7c3aed" />
          </View>
          <Text style={styles.kpiLabel}>Average Basket</Text>
          <Text style={styles.kpiValue}>
            {totals.avg_bill_paise != null ? formatRupees(totals.avg_bill_paise) : '—'}
          </Text>
        </View>

        <View style={styles.kpiCard}>
          <View style={[styles.kpiIcon, { backgroundColor: '#fffbeb' }]}>
            <Ionicons name="card-outline" size={16} color="#d97706" />
          </View>
          <Text style={styles.kpiLabel}>UPI / Card</Text>
          <Text style={styles.kpiValue}>{formatRupees(digitalPaise)}</Text>
        </View>
      </MotionCard>

      {/* 3. Sales Velocity & Trend Graph */}
      <MotionCard index={1} style={styles.card}>
        <View style={styles.cardHeaderRow}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            <View style={[styles.kpiIcon, { backgroundColor: '#ecfdf5', marginBottom: 0 }]}>
              <Ionicons name="pulse" size={15} color="#059669" />
            </View>
            <Text style={styles.cardTitle}>Sales Velocity & Trend</Text>
          </View>

          <View style={styles.miniToggle}>
            <Pressable
              onPress={() => setChartStyle('area')}
              style={[styles.miniBtn, chartStyle === 'area' && styles.miniBtnActive]}
            >
              <Text style={[styles.miniBtnText, chartStyle === 'area' && styles.miniBtnTextActive]}>
                Area
              </Text>
            </Pressable>
            <Pressable
              onPress={() => setChartStyle('line')}
              style={[styles.miniBtn, chartStyle === 'line' && styles.miniBtnActive]}
            >
              <Text style={[styles.miniBtnText, chartStyle === 'line' && styles.miniBtnTextActive]}>
                Line
              </Text>
            </Pressable>
          </View>
        </View>

        <View style={styles.statsStrip}>
          <View style={styles.statCell}>
            <Text style={styles.statLabel}>Peak</Text>
            <Text style={styles.statVal}>₹{chartStats.peak.toLocaleString('en-IN')}</Text>
          </View>
          <View style={styles.statCell}>
            <Text style={styles.statLabel}>Average</Text>
            <Text style={styles.statVal}>₹{chartStats.avg.toLocaleString('en-IN')}</Text>
          </View>
          <View style={styles.statCell}>
            <Text style={styles.statLabel}>Period Total</Text>
            <Text style={[styles.statVal, { color: THEME.success }]}>
              ₹{chartStats.total.toLocaleString('en-IN')}
            </Text>
          </View>
        </View>

        {chartData.length === 0 ? (
          <View style={styles.emptyChart}>
            <Ionicons name="analytics-outline" size={26} color={THEME.textLight} />
            <Text style={styles.emptyText}>No transactions recorded for this period</Text>
          </View>
        ) : (
          <SalesTrendChart data={chartData} styleType={chartStyle} />
        )}
      </MotionCard>

      {/* 4. Payment Channels Split */}
      <MotionCard index={2} style={styles.card}>
        <Text style={styles.cardTitle}>Payment Channels</Text>
        <View style={styles.barTrack}>
          <View style={[styles.barCash, { flex: Math.max(1, cashPaise) }]} />
          <View style={[styles.barDigital, { flex: Math.max(1, digitalPaise) }]} />
        </View>
        <View style={styles.legendRow}>
          <Text style={styles.legendText}>
            ● Cash: {formatRupees(cashPaise)} ({Math.round((cashPaise / totalMode) * 100)}%)
          </Text>
          <Text style={[styles.legendText, { color: '#2563eb' }]}>
            ● Digital: {formatRupees(digitalPaise)} ({Math.round((digitalPaise / totalMode) * 100)}%)
          </Text>
        </View>
      </MotionCard>

      {/* 5. Top 10 Items by Revenue */}
      <MotionCard index={3} style={styles.card}>
        <View style={styles.cardHeaderRow}>
          <Text style={styles.cardTitle}>Top Items by Revenue</Text>
          <View style={styles.miniToggle}>
            {(['7d', '1m', '3m', '1y'] as const).map((r) => (
              <Pressable
                key={r}
                onPress={() => setTopItemsRange(r)}
                style={[styles.miniBtn, topItemsRange === r && styles.miniBtnActive]}
              >
                <Text style={[styles.miniBtnText, topItemsRange === r && styles.miniBtnTextActive]}>
                  {r.toUpperCase()}
                </Text>
              </Pressable>
            ))}
          </View>
        </View>

        {processedTopItems.length === 0 ? (
          <Text style={styles.emptyText}>No item sales recorded for this range.</Text>
        ) : (
          <TopItemsBarChart items={processedTopItems} />
        )}
      </MotionCard>

      {/* 6. Counter Bills Table Header Card */}
      <View style={styles.tableTopCard}>
        <View style={styles.cardHeaderRow}>
          <Text style={styles.cardTitle}>Counter Bills</Text>
          <Text style={styles.countMeta}>
            Loaded {recentBills.length}
            {totalBillsCount > recentBills.length ? ` of ${totalBillsCount}` : ''}
          </Text>
        </View>

        <View style={styles.searchWrap}>
          <Ionicons name="search" size={16} color={THEME.textMuted} />
          <TextInput
            style={styles.searchInput}
            placeholder="Filter loaded bills by # or mode..."
            placeholderTextColor={THEME.textLight}
            value={billSearch}
            onChangeText={setBillSearch}
          />
          {billSearch ? (
            <Pressable onPress={() => setBillSearch('')}>
              <Ionicons name="close-circle" size={17} color={THEME.textLight} />
            </Pressable>
          ) : null}
        </View>

        <View style={styles.tableHeader}>
          <Text style={[styles.th, { flex: 1.3 }]}>Bill #</Text>
          <Text style={[styles.th, { flex: 1 }]}>Time</Text>
          <Text style={[styles.th, { width: 58 }]}>Mode</Text>
          <Text style={[styles.th, { width: 40, textAlign: 'center' }]}>Items</Text>
          <Text style={[styles.th, { width: 74, textAlign: 'right' }]}>Total</Text>
        </View>
      </View>
    </View>
  );

  return (
    <View style={styles.screen}>
      <FlatList
        data={filteredBills}
        keyExtractor={(b, idx) => (b?.id ? `${b.id}-${idx}` : `bill-${idx}`)}
        contentContainerStyle={styles.listContent}
        ListHeaderComponent={listHeader}
        refreshControl={
          <RefreshControl
            refreshing={isRefreshing}
            onRefresh={() => {
              void refetchSales();
              void refetchTop();
              void refetchBills();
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
          <View style={styles.tableEmptyBox}>
            <Text style={styles.emptyText}>No matching POS bills found.</Text>
          </View>
        }
        ListFooterComponent={
          <View style={styles.tableFooterBox}>
            {isFetchingNextPage ? (
              <View style={styles.footerLoader}>
                <ActivityIndicator size="small" color={THEME.primary} />
                <Text style={styles.footerText}>Loading more bills...</Text>
              </View>
            ) : recentBills.length > 0 ? (
              <Text style={styles.footerText}>
                {hasNextPage
                  ? 'Scroll down to load more bills'
                  : `All ${recentBills.length} bills loaded`}
              </Text>
            ) : null}
          </View>
        }
        renderItem={({ item: bill, index }) => {
          const mode = (bill.payment_mode || bill.payment_method || 'cash').toUpperCase();
          const itemCount = Array.isArray(bill.items) ? bill.items.length : 0;
          const timeLabel =
            bill.sold_at || bill.created_at
              ? formatTimeAgo(bill.sold_at || bill.created_at).label
              : 'Recent';

          return (
            <Pressable
              onPress={() => setSelectedBill(bill)}
              style={[styles.tableRow, index % 2 === 1 && styles.tableRowAlt]}
            >
              <Text style={[styles.tdBill, { flex: 1.3 }]} numberOfLines={1}>
                {bill.bill_number || `#${(bill.id || '').slice(-6).toUpperCase()}`}
              </Text>
              <Text style={[styles.tdTime, { flex: 1 }]} numberOfLines={1}>
                {timeLabel}
              </Text>
              <View style={{ width: 58 }}>
                <View style={styles.modeTag}>
                  <Text style={styles.modeTagText} numberOfLines={1}>
                    {mode}
                  </Text>
                </View>
              </View>
              <Text style={[styles.tdCount, { width: 40 }]} numberOfLines={1}>
                {itemCount || '—'}
              </Text>
              <Text style={[styles.tdAmount, { width: 74 }]} numberOfLines={1}>
                {formatRupees(bill.total_paise ?? 0)}
              </Text>
            </Pressable>
          );
        }}
      />

      {/* Bill Receipt Modal */}
      <Modal
        visible={!!selectedBill}
        transparent
        animationType="fade"
        onRequestClose={() => setSelectedBill(null)}
      >
        <Pressable style={styles.modalBackdrop} onPress={() => setSelectedBill(null)}>
          <Pressable style={styles.modalCard} onPress={() => {}}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>
                {selectedBill?.bill_number || 'Bill Details'}
              </Text>
              <Pressable onPress={() => setSelectedBill(null)}>
                <Ionicons name="close" size={22} color={THEME.textMuted} />
              </Pressable>
            </View>
            <ScrollView style={{ maxHeight: 260 }}>
              {(selectedBill?.items || []).map((it: any, i: number) => (
                <View key={i} style={styles.billLine}>
                  <Text style={styles.billItemName} numberOfLines={1}>
                    {it.product_name || it.name || 'Item'} × {formatQty(it.qty ?? 1, it.unit)}
                  </Text>
                  <Text style={styles.billItemAmt}>
                    {formatRupees(it.line_total_paise ?? it.unit_price_paise ?? 0)}
                  </Text>
                </View>
              ))}
            </ScrollView>
            <View style={styles.billTotalRow}>
              <Text style={styles.billTotalLabel}>Total</Text>
              <Text style={styles.billTotalVal}>
                {formatRupees(selectedBill?.total_paise ?? 0)}
              </Text>
            </View>
          </Pressable>
        </Pressable>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: THEME.bg },
  centered: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: THEME.bg },
  listContent: { padding: 14, paddingBottom: 36 },
  headerSections: { gap: 14 },
  rangeRow: { gap: 8, paddingVertical: 2 },
  rangeChip: {
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 999,
    backgroundColor: THEME.surface,
    borderWidth: 1,
    borderColor: THEME.border,
  },
  rangeChipActive: { backgroundColor: THEME.primary, borderColor: THEME.primary },
  rangeText: { fontSize: 12.5, fontWeight: '700', color: THEME.textSecondary },
  rangeTextActive: { color: '#ffffff' },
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
  kpiIcon: {
    width: 28,
    height: 28,
    borderRadius: 9,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 8,
  },
  kpiLabel: { fontSize: 12, color: THEME.textMuted, fontWeight: '600' },
  kpiValue: { fontSize: 20, fontWeight: '800', color: THEME.text, marginTop: 3 },
  card: {
    backgroundColor: THEME.surface,
    borderRadius: 18,
    padding: 16,
    borderWidth: 1,
    borderColor: THEME.border,
    gap: 12,
    ...cardShadow,
  },
  cardHeaderRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 },
  cardTitle: { fontSize: 15, fontWeight: '800', color: THEME.text },
  countMeta: { fontSize: 12, fontWeight: '700', color: THEME.textMuted },
  miniToggle: {
    flexDirection: 'row',
    backgroundColor: THEME.surfaceMuted,
    borderWidth: 1,
    borderColor: THEME.border,
    borderRadius: 9,
    padding: 2,
    gap: 2,
  },
  miniBtn: { paddingHorizontal: 8, paddingVertical: 4, borderRadius: 7 },
  miniBtnActive: { backgroundColor: THEME.surface, ...cardShadow },
  miniBtnText: { fontSize: 11, fontWeight: '700', color: THEME.textMuted },
  miniBtnTextActive: { color: THEME.text },
  statsStrip: {
    flexDirection: 'row',
    backgroundColor: THEME.surfaceMuted,
    borderRadius: 12,
    padding: 10,
    borderWidth: 1,
    borderColor: THEME.borderSubtle,
  },
  statCell: { flex: 1 },
  statLabel: { fontSize: 10.5, fontWeight: '600', color: THEME.textLight },
  statVal: { fontSize: 13.5, fontWeight: '800', color: THEME.text, marginTop: 2 },
  emptyChart: { alignItems: 'center', paddingVertical: 24, gap: 6 },
  barTrack: {
    height: 10,
    borderRadius: 5,
    overflow: 'hidden',
    flexDirection: 'row',
    backgroundColor: THEME.borderSubtle,
  },
  barCash: { backgroundColor: '#059669' },
  barDigital: { backgroundColor: '#2563eb' },
  legendRow: { flexDirection: 'row', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 },
  legendText: { fontSize: 12, fontWeight: '700', color: '#059669' },
  tableTopCard: {
    backgroundColor: THEME.surface,
    borderTopLeftRadius: 18,
    borderTopRightRadius: 18,
    paddingTop: 16,
    paddingHorizontal: 14,
    borderWidth: 1,
    borderBottomWidth: 0,
    borderColor: THEME.border,
    gap: 10,
  },
  searchWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: THEME.surfaceMuted,
    borderWidth: 1,
    borderColor: THEME.border,
    borderRadius: 11,
    paddingHorizontal: 11,
    paddingVertical: 8,
  },
  searchInput: { flex: 1, fontSize: 13.5, color: THEME.text },
  tableHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: THEME.surfaceMuted,
    borderTopWidth: 1,
    borderBottomWidth: 1,
    borderColor: THEME.border,
    marginHorizontal: -14,
    paddingHorizontal: 14,
    paddingVertical: 9,
  },
  th: { fontSize: 10.5, fontWeight: '800', color: THEME.textMuted, textTransform: 'uppercase' },
  tableRow: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: THEME.surface,
    borderLeftWidth: 1,
    borderRightWidth: 1,
    borderBottomWidth: 1,
    borderColor: THEME.border,
    paddingHorizontal: 14,
    paddingVertical: 11,
  },
  tableRowAlt: { backgroundColor: '#fafafa' },
  tdBill: { fontSize: 12.5, fontWeight: '700', color: THEME.text, paddingRight: 6 },
  tdTime: { fontSize: 11.5, color: THEME.textMuted, paddingRight: 6 },
  modeTag: {
    alignSelf: 'flex-start',
    backgroundColor: THEME.surfaceMuted,
    borderWidth: 1,
    borderColor: THEME.border,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 5,
  },
  modeTagText: { fontSize: 10, fontWeight: '700', color: THEME.textSecondary },
  tdCount: { textAlign: 'center', fontSize: 12, fontWeight: '600', color: THEME.textMuted },
  tdAmount: { textAlign: 'right', fontSize: 13.5, fontWeight: '800', color: THEME.text },
  tableEmptyBox: {
    backgroundColor: THEME.surface,
    borderWidth: 1,
    borderTopWidth: 0,
    borderColor: THEME.border,
    padding: 20,
    alignItems: 'center',
  },
  tableFooterBox: {
    backgroundColor: THEME.surface,
    borderWidth: 1,
    borderTopWidth: 0,
    borderColor: THEME.border,
    borderBottomLeftRadius: 18,
    borderBottomRightRadius: 18,
    paddingVertical: 12,
    alignItems: 'center',
  },
  footerLoader: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  footerText: { fontSize: 12, color: THEME.textMuted, fontWeight: '600' },
  emptyText: { fontSize: 12.5, color: THEME.textMuted, textAlign: 'center', paddingVertical: 8 },
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.5)',
    justifyContent: 'center',
    padding: 20,
  },
  modalCard: { backgroundColor: THEME.surface, borderRadius: 18, padding: 18, gap: 10 },
  modalHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  modalTitle: { fontSize: 17, fontWeight: '800', color: THEME.text },
  billLine: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingVertical: 7,
    borderBottomWidth: 1,
    borderBottomColor: THEME.borderSubtle,
  },
  billItemName: { flex: 1, fontSize: 13.5, color: THEME.text, marginRight: 8 },
  billItemAmt: { fontSize: 13.5, fontWeight: '700', color: THEME.text },
  billTotalRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingTop: 10,
    borderTopWidth: 1,
    borderTopColor: THEME.border,
  },
  billTotalLabel: { fontSize: 15, fontWeight: '800', color: THEME.text },
  billTotalVal: { fontSize: 18, fontWeight: '800', color: THEME.primary },
});
