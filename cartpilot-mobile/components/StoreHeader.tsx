import { Ionicons } from '@expo/vector-icons';
import { useQuery } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { hasRole, useStaffAuth } from '@/contexts/StaffAuthContext';
import { useNavigateToPage } from '@/contexts/TabConfigContext';
import { merchantApi } from '@/lib/api';

interface StoreHeaderProps {
  title: string;
}

export function StoreHeader({ title }: StoreHeaderProps) {
  const insets = useSafeAreaInsets();
  const navigateToPage = useNavigateToPage();
  const { activeStore, activeStoreId } = useStaffAuth();

  const canSeeApprovals = hasRole(activeStore?.role, 'manager');
  const { data: approvalsData } = useQuery({
    queryKey: ['approvals-badge', activeStoreId],
    queryFn: () => merchantApi.getApprovals(activeStoreId!),
    enabled: !!activeStoreId && canSeeApprovals,
    refetchInterval: 30_000,
  });

  const pendingApprovals =
    approvalsData?.pending_count ??
    (Array.isArray(approvalsData?.approvals)
      ? approvalsData.approvals.filter((a: any) => a.status === 'pending').length
      : 0);

  return (
    <View style={[styles.wrapper, { paddingTop: Math.max(insets.top, 8) }]}>
      <View style={styles.bar}>
        <Text style={styles.title} numberOfLines={1}>
          {title}
        </Text>

        <Pressable
          onPress={() => navigateToPage('orders')}
          style={({ pressed }) => [styles.bellBtn, pressed && { backgroundColor: '#f1f5f9' }]}
          hitSlop={8}
        >
          <Ionicons name="notifications-outline" size={22} color="#0f172a" />
          {pendingApprovals > 0 ? (
            <View style={styles.bellBadge}>
              <Text style={styles.bellBadgeText}>
                {pendingApprovals > 99 ? '99+' : String(pendingApprovals)}
              </Text>
            </View>
          ) : null}
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrapper: {
    backgroundColor: '#ffffff',
    borderBottomWidth: 1,
    borderBottomColor: '#e2e8f0',
  },
  bar: {
    height: 50,
    paddingHorizontal: 16,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  title: {
    fontSize: 18,
    fontWeight: '800',
    color: '#0f172a',
    letterSpacing: -0.2,
  },
  bellBtn: {
    width: 38,
    height: 38,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    position: 'relative',
  },
  bellBadge: {
    position: 'absolute',
    top: 3,
    right: 3,
    minWidth: 17,
    height: 17,
    borderRadius: 9,
    backgroundColor: '#e11d48',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 4,
  },
  bellBadgeText: {
    color: '#ffffff',
    fontSize: 10,
    fontWeight: '800',
  },
});
