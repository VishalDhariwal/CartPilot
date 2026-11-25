import { Ionicons } from '@expo/vector-icons';
import { useQuery } from '@tanstack/react-query';
import React, { useState } from 'react';
import { ActivityIndicator, Alert, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useStaffAuth } from '@/contexts/StaffAuthContext';
import { merchantApi } from '@/lib/api';

export function OnlineShopView() {
  const { activeStoreId, activeStore } = useStaffAuth();
  const [updating, setUpdating] = useState(false);

  const { data, isLoading, refetch } = useQuery({
    queryKey: ['today', activeStoreId],
    queryFn: () => merchantApi.getToday(activeStoreId!),
    enabled: !!activeStoreId,
  });

  const isPaused = Boolean(data?.store?.online_paused);

  const toggleOnline = async () => {
    if (!activeStoreId || updating) return;
    setUpdating(true);
    try {
      if (isPaused) {
        await merchantApi.resumeStore(activeStoreId);
      } else {
        await merchantApi.pauseStore(activeStoreId);
      }
      await refetch();
    } catch (err: any) {
      Alert.alert('Update Failed', err?.message || 'Could not update online shop status.');
    } finally {
      setUpdating(false);
    }
  };

  if (isLoading && !data) {
    return (
      <View style={styles.centered}>
        <ActivityIndicator size="large" color="#0f766e" />
      </View>
    );
  }

  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.content}>
      <View style={styles.card}>
        <View style={styles.row}>
          <Ionicons
            name={isPaused ? 'pause-circle' : 'checkmark-circle'}
            size={32}
            color={isPaused ? '#d97706' : '#059669'}
          />
          <View style={{ flex: 1 }}>
            <Text style={styles.title}>
              {isPaused ? 'Online Shop is Paused' : 'Online Shop is Open'}
            </Text>
            <Text style={styles.sub}>
              {activeStore?.name} · Slug: /{activeStore?.slug}
            </Text>
          </View>
        </View>

        <Pressable
          onPress={toggleOnline}
          disabled={updating}
          style={[
            styles.btn,
            { backgroundColor: isPaused ? '#0f766e' : '#d97706' },
            updating && { opacity: 0.6 },
          ]}
        >
          <Text style={styles.btnText}>
            {updating ? 'Updating...' : isPaused ? 'Resume Online Orders' : 'Pause Online Orders'}
          </Text>
        </Pressable>
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#f8fafc' },
  content: { padding: 14 },
  centered: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  card: {
    backgroundColor: '#ffffff',
    borderRadius: 16,
    padding: 18,
    borderWidth: 1,
    borderColor: '#e2e8f0',
    gap: 16,
  },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  title: { fontSize: 17, fontWeight: '800', color: '#0f172a' },
  sub: { fontSize: 13, color: '#64748b', marginTop: 2 },
  btn: {
    borderRadius: 12,
    paddingVertical: 13,
    alignItems: 'center',
  },
  btnText: { color: '#ffffff', fontSize: 14, fontWeight: '700' },
});
