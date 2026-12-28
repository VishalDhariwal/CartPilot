import { Ionicons } from '@expo/vector-icons';
import { useQuery } from '@tanstack/react-query';
import { Tabs } from 'expo-router';
import React, { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { MorePagesSheet } from '@/components/MorePagesSheet';
import { StoreHeader } from '@/components/StoreHeader';
import { PAGE_MAP, PageId } from '@/constants/pages';
import { THEME } from '@/constants/theme';
import { useAppMode } from '@/contexts/AppModeContext';
import { useCustomerAuth } from '@/contexts/CustomerAuthContext';
import { useStaffAuth } from '@/contexts/StaffAuthContext';
import { useTabConfig } from '@/contexts/TabConfigContext';
import { merchantApi } from '@/lib/api';

const SLOT_NAMES = ['index', 'slot2', 'slot3', 'slot4'] as const;

const SHOPPER_TABS: Array<{
  name: (typeof SLOT_NAMES)[number] | 'more';
  title: string;
  icon: keyof typeof Ionicons.glyphMap;
  activeIcon: keyof typeof Ionicons.glyphMap;
}> = [
  { name: 'index', title: 'Home', icon: 'home-outline', activeIcon: 'home' },
  { name: 'slot2', title: 'Search', icon: 'search-outline', activeIcon: 'search' },
  { name: 'slot3', title: 'Assistant', icon: 'sparkles-outline', activeIcon: 'sparkles' },
  { name: 'slot4', title: 'Orders', icon: 'receipt-outline', activeIcon: 'receipt' },
  { name: 'more', title: 'Account', icon: 'person-outline', activeIcon: 'person' },
];

export default function TabLayout() {
  const { appMode } = useAppMode();
  const { isAuthenticated: isCustomerAuthenticated } = useCustomerAuth();
  const { activeStoreId } = useStaffAuth();
  const { effectiveTabs } = useTabConfig();
  const [moreOpen, setMoreOpen] = useState(false);

  const isMerchant = appMode === 'merchant';

  const { data: inbox } = useQuery({
    queryKey: ['inbox-summary', activeStoreId],
    queryFn: () => merchantApi.getInboxSummary(activeStoreId!),
    enabled: isMerchant && !!activeStoreId,
    refetchInterval: 15_000,
  });

  const { data: todayData } = useQuery({
    queryKey: ['today', activeStoreId],
    queryFn: () => merchantApi.getToday(activeStoreId!),
    enabled: isMerchant && !!activeStoreId,
    refetchInterval: 30_000,
  });

  const waitingOrders =
    inbox != null
      ? (inbox.waiting ?? 0) + (inbox.packing ?? 0)
      : (todayData?.orders?.not_ready ?? ((todayData?.orders?.waiting ?? 0) + (todayData?.orders?.packing ?? 0)));
  const stockAlerts = (todayData?.stock?.low ?? 0) + (todayData?.stock?.out ?? 0);
  const onlinePaused = Boolean(todayData?.store?.online_paused);
  const ordersPinned = effectiveTabs.includes('orders');

  const renderMerchantIcon = (pageId: PageId, focused: boolean) => {
    const meta = PAGE_MAP[pageId];
    const color = focused ? THEME.primary : THEME.textMuted;
    const badgeCount = pageId === 'orders' ? waitingOrders : 0;

    return (
      <View style={styles.iconWrap}>
        <Ionicons name={meta.icon} size={22} color={color} />
        {badgeCount > 0 ? (
          <View style={styles.countBadge}>
            <Text style={styles.countBadgeText}>
              {badgeCount > 99 ? '99+' : String(badgeCount)}
            </Text>
          </View>
        ) : pageId === 'stock' && stockAlerts > 0 ? (
          <View style={styles.dotBadge} />
        ) : null}
      </View>
    );
  };

  return (
    <>
      <Tabs
        screenOptions={{
          headerShown: isMerchant,
          tabBarActiveTintColor: THEME.primary,
          tabBarInactiveTintColor: THEME.textMuted,
          tabBarLabelStyle: {
            fontSize: 11,
            fontWeight: '600',
            marginBottom: 2,
          },
          tabBarStyle: {
            backgroundColor: THEME.surface,
            borderTopColor: THEME.border,
            height: 62,
            paddingTop: 4,
          },
          header: ({ options }) => <StoreHeader title={options.title || 'Today'} />,
        }}
      >
        {isMerchant
          ? [
              ...SLOT_NAMES.map((slotName, idx) => {
                const pageId = effectiveTabs[idx] || 'today';
                const meta = PAGE_MAP[pageId];
                return (
                  <Tabs.Screen
                    key={slotName}
                    name={slotName}
                    options={{
                      title: meta.label,
                      tabBarLabel: meta.tabLabel || meta.label,
                      tabBarIcon: ({ focused }) => renderMerchantIcon(pageId, focused),
                    }}
                  />
                );
              }),
              <Tabs.Screen
                key="more"
                name="more"
                options={{
                  title: 'More',
                  tabBarLabel: 'More',
                  tabBarIcon: ({ focused }) => (
                    <View style={styles.iconWrap}>
                      <Ionicons
                        name="ellipsis-horizontal"
                        size={22}
                        color={focused ? THEME.primary : THEME.textMuted}
                      />
                      {stockAlerts > 0 || (!ordersPinned && waitingOrders > 0) ? (
                        <View style={styles.dotBadge} />
                      ) : null}
                    </View>
                  ),
                }}
                listeners={{
                  tabPress: (e) => {
                    e.preventDefault();
                    setMoreOpen(true);
                  },
                }}
              />,
            ]
          : SHOPPER_TABS.map((t) => (
              <Tabs.Screen
                key={t.name}
                name={t.name}
                options={{
                  title: t.title,
                  tabBarLabel: t.title,
                  headerShown: false,
                  href: t.name === 'slot3' && !isCustomerAuthenticated ? null : undefined,
                  tabBarIcon: ({ focused }) => (
                    <Ionicons
                      name={focused ? t.activeIcon : t.icon}
                      size={22}
                      color={focused ? THEME.primary : THEME.textMuted}
                    />
                  ),
                }}
              />
            ))}
      </Tabs>

      {isMerchant ? (
        <MorePagesSheet
          visible={moreOpen}
          onClose={() => setMoreOpen(false)}
          stockAlertsCount={stockAlerts}
          waitingOrders={waitingOrders}
          onlinePaused={onlinePaused}
        />
      ) : null}
    </>
  );
}

const styles = StyleSheet.create({
  iconWrap: {
    position: 'relative',
    width: 28,
    height: 24,
    alignItems: 'center',
    justifyContent: 'center',
  },
  countBadge: {
    position: 'absolute',
    top: -4,
    right: -10,
    minWidth: 18,
    height: 18,
    borderRadius: 9,
    backgroundColor: '#e11d48',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 4,
  },
  countBadgeText: {
    color: '#ffffff',
    fontSize: 10,
    fontWeight: '800',
  },
  dotBadge: {
    position: 'absolute',
    top: -1,
    right: -3,
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: '#e11d48',
  },
});
