import { Ionicons } from '@expo/vector-icons';
import React from 'react';
import { Alert, Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ALL_PAGES, PageId } from '@/constants/pages';
import { useAppMode } from '@/contexts/AppModeContext';
import { hasRole, useStaffAuth } from '@/contexts/StaffAuthContext';
import { useTabConfig } from '@/contexts/TabConfigContext';

interface MorePagesSheetProps {
  visible: boolean;
  onClose: () => void;
  stockAlertsCount?: number;
  waitingOrders?: number;
  onlinePaused?: boolean;
}

export function MorePagesSheet({
  visible,
  onClose,
  stockAlertsCount = 0,
  waitingOrders = 0,
  onlinePaused = false,
}: MorePagesSheetProps) {
  const insets = useSafeAreaInsets();
  const { setAppMode } = useAppMode();
  const { staff, activeStore, logout } = useStaffAuth();
  const { effectiveTabs, navigateToPage } = useTabConfig();
  const role = activeStore?.role;

  // Show every role-permitted page not currently pinned to one of the 4 bottom tabs
  const visibleItems = ALL_PAGES.filter(
    (item) => !effectiveTabs.includes(item.id) && hasRole(role, item.minRole)
  );
  const userInitial = (staff?.name || staff?.email || 'U').slice(0, 1).toUpperCase();
  const roleLabel = role ? role.charAt(0).toUpperCase() + role.slice(1) : 'Staff';

  const handleNavigate = (pageId: PageId) => {
    onClose();
    navigateToPage(pageId);
  };

  const handleSignOut = () => {
    Alert.alert('Sign Out', 'Do you want to sign out of CartPilot Merchant?', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Sign out',
        style: 'destructive',
        onPress: () => {
          onClose();
          void logout();
        },
      },
    ]);
  };

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <View style={styles.root}>
        <Pressable style={styles.backdrop} onPress={onClose} />

        <View style={[styles.sheet, { paddingBottom: Math.max(insets.bottom, 10) }]}>
          <View style={styles.handle} />

          <View style={styles.header}>
            <View>
              <Text style={styles.title}>More Pages</Text>
              <Text style={styles.subtitle}>Store management, reports & settings</Text>
            </View>
            <Pressable onPress={onClose} style={styles.closeBtn} hitSlop={10}>
              <Ionicons name="close" size={20} color="#64748b" />
            </Pressable>
          </View>

          <ScrollView contentContainerStyle={styles.gridScroll}>
            <View style={styles.grid}>
              {visibleItems.map((item) => {
                const roleCaption =
                  item.minRole === 'owner'
                    ? 'Owner Only'
                    : item.minRole === 'manager'
                    ? 'Manager'
                    : 'Staff';

                return (
                  <Pressable
                    key={item.id}
                    onPress={() => handleNavigate(item.id)}
                    style={({ pressed }) => [styles.tile, pressed && styles.tilePressed]}
                  >
                    <View style={styles.tileIconBox}>
                      <Ionicons name={item.icon} size={20} color="#334155" />
                    </View>
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5 }}>
                        <Text style={styles.tileLabel} numberOfLines={1}>
                          {item.label}
                        </Text>
                        {item.id === 'stock' && stockAlertsCount > 0 ? (
                          <View style={styles.alertDot} />
                        ) : null}
                        {item.id === 'orders' && waitingOrders > 0 ? (
                          <View style={styles.alertDot} />
                        ) : null}
                        {item.id === 'online-shop' && onlinePaused ? (
                          <View style={[styles.alertDot, { backgroundColor: '#d97706' }]} />
                        ) : null}
                      </View>
                      <Text style={styles.tileRole}>{roleCaption}</Text>
                    </View>
                  </Pressable>
                );
              })}
            </View>
          </ScrollView>

          <Pressable
            onPress={() => {
              onClose();
              void setAppMode('shopper');
            }}
            style={styles.switchShopperRow}
          >
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
              <Ionicons name="basket-outline" size={18} color="#0f766e" />
              <Text style={styles.switchShopperText}>Switch to Shopper App</Text>
            </View>
            <Ionicons name="arrow-forward" size={16} color="#0f766e" />
          </Pressable>

          <View style={styles.footer}>
            <View style={styles.userRow}>
              <View style={styles.userAvatar}>
                <Text style={styles.userAvatarText}>{userInitial}</Text>
              </View>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={styles.userName} numberOfLines={1}>
                  {staff?.name || 'Store Staff'}
                </Text>
                <Text style={styles.userRole}>{roleLabel}</Text>
              </View>
            </View>

            <Pressable onPress={handleSignOut} style={styles.signOutBtn}>
              <Ionicons name="log-out-outline" size={18} color="#e11d48" />
              <Text style={styles.signOutText}>Sign out</Text>
            </Pressable>
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, justifyContent: 'flex-end' },
  backdrop: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    backgroundColor: 'rgba(15, 23, 42, 0.45)',
  },
  sheet: {
    backgroundColor: '#ffffff',
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    maxHeight: '82%',
    borderTopWidth: 1,
    borderColor: '#e2e8f0',
    overflow: 'hidden',
  },
  handle: {
    width: 42,
    height: 4,
    borderRadius: 2,
    backgroundColor: '#cbd5e1',
    alignSelf: 'center',
    marginTop: 10,
    marginBottom: 6,
  },
  header: {
    paddingHorizontal: 18,
    paddingTop: 4,
    paddingBottom: 14,
    borderBottomWidth: 1,
    borderBottomColor: '#f1f5f9',
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
  },
  title: { fontSize: 18, fontWeight: '800', color: '#0f172a' },
  subtitle: { fontSize: 13, color: '#64748b', marginTop: 2 },
  closeBtn: { padding: 4 },
  gridScroll: { padding: 16 },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  tile: {
    width: '48.5%',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 11,
    backgroundColor: '#f8fafc',
    borderWidth: 1,
    borderColor: '#e2e8f0',
    borderRadius: 16,
    padding: 12,
  },
  tilePressed: { backgroundColor: '#f0fdfa', borderColor: '#99f6e4' },
  tileIconBox: {
    width: 40,
    height: 40,
    borderRadius: 12,
    backgroundColor: '#ffffff',
    borderWidth: 1,
    borderColor: '#e2e8f0',
    alignItems: 'center',
    justifyContent: 'center',
  },
  tileLabel: { fontSize: 14, fontWeight: '700', color: '#0f172a', flexShrink: 1 },
  tileRole: { fontSize: 11, color: '#94a3b8', marginTop: 2, fontWeight: '500' },
  alertDot: { width: 7, height: 7, borderRadius: 4, backgroundColor: '#e11d48' },
  switchShopperRow: {
    marginHorizontal: 16,
    marginBottom: 12,
    paddingHorizontal: 14,
    paddingVertical: 11,
    borderRadius: 12,
    backgroundColor: '#f0fdfa',
    borderWidth: 1,
    borderColor: '#ccfbf1',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  switchShopperText: { fontSize: 13.5, fontWeight: '700', color: '#0f766e' },
  footer: {
    borderTopWidth: 1,
    borderTopColor: '#f1f5f9',
    backgroundColor: '#f8fafc',
    paddingHorizontal: 16,
    paddingVertical: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  userRow: { flexDirection: 'row', alignItems: 'center', gap: 10, flex: 1, minWidth: 0 },
  userAvatar: {
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: '#e2e8f0',
    alignItems: 'center',
    justifyContent: 'center',
  },
  userAvatarText: { fontSize: 13, fontWeight: '800', color: '#334155' },
  userName: { fontSize: 14, fontWeight: '700', color: '#0f172a' },
  userRole: { fontSize: 11, color: '#64748b' },
  signOutBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: 10,
  },
  signOutText: { fontSize: 13, fontWeight: '700', color: '#e11d48' },
});
