import { useQuery } from '@tanstack/react-query';
import React from 'react';
import { ActivityIndicator, FlatList, RefreshControl, StyleSheet, Text, View } from 'react-native';
import { useStaffAuth } from '@/contexts/StaffAuthContext';
import { merchantApi } from '@/lib/api';

export function StaffView() {
  const { activeStoreId } = useStaffAuth();

  const { data, isLoading, isRefetching, refetch } = useQuery({
    queryKey: ['staff-members', activeStoreId],
    queryFn: async () => {
      const res = await merchantApi.getStoreMembers(activeStoreId!);
      return Array.isArray(res) ? res : res?.members || [];
    },
    enabled: !!activeStoreId,
  });

  if (isLoading && !data) {
    return (
      <View style={styles.centered}>
        <ActivityIndicator size="large" color="#0f766e" />
      </View>
    );
  }

  const members = data || [];

  return (
    <FlatList
      style={styles.screen}
      data={members}
      keyExtractor={(m: any, idx) => m.id || m.membership_id || String(idx)}
      contentContainerStyle={styles.list}
      refreshControl={
        <RefreshControl refreshing={isRefetching} onRefresh={() => { void refetch(); }} tintColor="#0f766e" />
      }
      ListEmptyComponent={<Text style={styles.empty}>No team members found.</Text>}
      renderItem={({ item }: { item: any }) => (
        <View style={styles.card}>
          <View style={styles.avatar}>
            <Text style={styles.avatarText}>
              {(item.name || item.email || 'S').slice(0, 1).toUpperCase()}
            </Text>
          </View>
          <View style={{ flex: 1 }}>
            <Text style={styles.name}>{item.name || 'Staff Member'}</Text>
            <Text style={styles.email}>{item.email || item.phone || '—'}</Text>
          </View>
          <View style={styles.roleBadge}>
            <Text style={styles.roleText}>{(item.role || 'staff').toUpperCase()}</Text>
          </View>
        </View>
      )}
    />
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#f8fafc' },
  centered: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  list: { padding: 14, gap: 10 },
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
  avatar: {
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: '#e2e8f0',
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarText: { fontSize: 15, fontWeight: '800', color: '#334155' },
  name: { fontSize: 14, fontWeight: '700', color: '#0f172a' },
  email: { fontSize: 12, color: '#64748b', marginTop: 2 },
  roleBadge: { backgroundColor: '#f0fdfa', paddingHorizontal: 10, paddingVertical: 5, borderRadius: 8 },
  roleText: { fontSize: 11, fontWeight: '700', color: '#0f766e' },
  empty: { textAlign: 'center', color: '#64748b', marginTop: 40 },
});
