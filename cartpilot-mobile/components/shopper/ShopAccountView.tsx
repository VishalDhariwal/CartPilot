import { Ionicons } from '@expo/vector-icons';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import React, { useEffect, useState } from 'react';
import {
  Alert,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ScalePressable } from '@/components/Motion';
import { THEME, cardShadow } from '@/constants/theme';
import { useAppMode } from '@/contexts/AppModeContext';
import { useCustomerAuth } from '@/contexts/CustomerAuthContext';
import { getDefaultApiUrl, getEffectiveApiUrl } from '@/lib/api';
import { shopperApi } from '@/lib/shopperApi';
import { formatINR } from '@/lib/shopperFormat';
import { secureStorage } from '@/lib/storage';

export function ShopAccountView() {
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { setAppMode } = useAppMode();
  const { customer, isAuthenticated, logout } = useCustomerAuth();

  const [apiUrl, setApiUrl] = useState('');
  const [pingResult, setPingResult] = useState<string | null>(null);
  const [addrModalOpen, setAddrModalOpen] = useState(false);
  const [addrForm, setAddrForm] = useState({
    label: 'Home',
    line1: '',
    city: 'Bengaluru',
    pincode: '',
  });

  useEffect(() => {
    void getEffectiveApiUrl().then(setApiUrl);
  }, []);

  const { data: addrData } = useQuery({
    queryKey: ['customer-addresses'],
    queryFn: () => shopperApi.getSavedAddresses(),
    enabled: isAuthenticated,
  });

  const { data: regularsData } = useQuery({
    queryKey: ['customer-regulars'],
    queryFn: () => shopperApi.getCustomerRegulars(),
    enabled: isAuthenticated,
  });

  const addAddrMutation = useMutation({
    mutationFn: () =>
      shopperApi.addSavedAddress({
        label: addrForm.label.trim() || 'Home',
        line1: addrForm.line1.trim(),
        city: addrForm.city.trim() || 'Bengaluru',
        pincode: addrForm.pincode.trim(),
        is_default: true,
      }),
    onSuccess: () => {
      setAddrModalOpen(false);
      setAddrForm({ label: 'Home', line1: '', city: 'Bengaluru', pincode: '' });
      void queryClient.invalidateQueries({ queryKey: ['customer-addresses'] });
    },
    onError: (err: any) => Alert.alert('Save Failed', err?.message || 'Could not add address.'),
  });

  const deleteAddrMutation = useMutation({
    mutationFn: (id: string) => shopperApi.deleteSavedAddress(id),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['customer-addresses'] });
    },
  });

  const handleSaveApiUrl = async () => {
    const cleaned = apiUrl.trim().replace(/\/+$/, '');
    if (!cleaned) {
      await secureStorage.setApiBaseUrl(null);
      const def = getDefaultApiUrl();
      setApiUrl(def);
      setPingResult(`Reset to default: ${def}`);
      return;
    }
    await secureStorage.setApiBaseUrl(cleaned);
    setApiUrl(cleaned);
    setPingResult('Server URL saved.');
  };

  const handleTestServer = async () => {
    const target = (apiUrl.trim() || getDefaultApiUrl()).replace(/\/+$/, '');
    try {
      const res = await fetch(`${target}/healthz`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();
      setPingResult(`Connected (${json?.service || 'ok'})`);
    } catch (err: any) {
      setPingResult(`Error: ${err?.message || 'Unreachable'}`);
    }
  };

  const addresses = addrData?.addresses || [];
  const regulars = regularsData?.items || [];

  return (
    <View style={[styles.screen, { paddingTop: Math.max(insets.top, 6) }]}>
      <View style={styles.headerBar}>
        <Text style={styles.headerTitle}>Account</Text>
      </View>

      <ScrollView contentContainerStyle={styles.content}>
        {isAuthenticated && customer ? (
          <>
            <View style={styles.card}>
              <View style={styles.profileRow}>
                <View style={styles.avatar}>
                  <Text style={styles.avatarText}>
                    {(customer.name || customer.phone || 'C').slice(0, 1).toUpperCase()}
                  </Text>
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={styles.name}>{customer.name || 'CartPilot Shopper'}</Text>
                  <Text style={styles.phone}>{customer.phone}</Text>
                </View>
              </View>
            </View>

            {regulars.length > 0 ? (
              <View style={styles.card}>
                <Text style={styles.sectionTitle}>Your Regulars</Text>
                {regulars.slice(0, 5).map((item: any) => (
                  <Pressable
                    key={item.product_id}
                    onPress={() => router.push(`/product/${item.product_id}` as any)}
                    style={styles.regularRow}
                  >
                    <View style={{ flex: 1 }}>
                      <Text style={styles.regularName} numberOfLines={1}>
                        {item.name}
                      </Text>
                      <Text style={styles.regularMeta}>
                        Ordered {item.order_count} times
                      </Text>
                    </View>
                    <Text style={styles.regularPrice}>{formatINR(item.unit_price_paise)}</Text>
                  </Pressable>
                ))}
              </View>
            ) : null}

            <View style={styles.card}>
              <View style={styles.rowBetween}>
                <Text style={styles.sectionTitle}>Saved Addresses</Text>
                <Pressable onPress={() => setAddrModalOpen(true)}>
                  <Text style={styles.addLink}>+ Add New</Text>
                </Pressable>
              </View>

              {addresses.length === 0 ? (
                <Text style={styles.muted}>No saved delivery addresses yet.</Text>
              ) : (
                addresses.map((addr) => (
                  <View key={addr.id} style={styles.addrRow}>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.addrLabel}>{addr.label}</Text>
                      <Text style={styles.addrText}>
                        {addr.line1}, {addr.city} - {addr.pincode}
                      </Text>
                    </View>
                    <Pressable onPress={() => deleteAddrMutation.mutate(addr.id)} hitSlop={8}>
                      <Ionicons name="trash-outline" size={18} color={THEME.danger} />
                    </Pressable>
                  </View>
                ))
              )}
            </View>
          </>
        ) : (
          <View style={styles.card}>
            <Text style={styles.name}>Welcome to CartPilot</Text>
            <Text style={styles.muted}>
              Sign in with your mobile number to save addresses, track orders, and check out.
            </Text>
            <ScalePressable onPress={() => router.push('/shop-login' as any)} style={styles.primaryBtn}>
              <Text style={styles.primaryBtnText}>Log in / Create Account</Text>
            </ScalePressable>
          </View>
        )}

        {/* Mode Switcher Card -> Merchant Store Portal */}
        <View style={styles.switchCard}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
            <View style={styles.switchIcon}>
              <Ionicons name="storefront" size={20} color={THEME.primary} />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={styles.switchTitle}>Store Owner or Staff?</Text>
              <Text style={styles.switchSub}>
                Switch to Merchant Portal for Billing, Stock & Orders.
              </Text>
            </View>
          </View>
          <ScalePressable
            onPress={() => void setAppMode('merchant')}
            style={styles.switchBtn}
          >
            <Text style={styles.switchBtnText}>Switch to Merchant Mode</Text>
            <Ionicons name="arrow-forward" size={15} color="#ffffff" />
          </ScalePressable>
        </View>

        <View style={styles.card}>
          <Text style={styles.sectionTitle}>Backend Server URL</Text>
          <Text style={styles.helper}>
            Use your Mac LAN IP (http://192.168.x.x:8000) in Expo Go or your Azure HTTPS URL.
          </Text>
          <TextInput
            style={styles.input}
            value={apiUrl}
            onChangeText={setApiUrl}
            autoCapitalize="none"
            autoCorrect={false}
          />
          <View style={styles.btnRow}>
            <Pressable style={styles.secondaryBtn} onPress={() => void handleSaveApiUrl()}>
              <Text style={styles.secondaryBtnText}>Save URL</Text>
            </Pressable>
            <Pressable
              style={[styles.secondaryBtn, { backgroundColor: '#ecfdf5', borderColor: '#a7f3d0' }]}
              onPress={() => void handleTestServer()}
            >
              <Text style={[styles.secondaryBtnText, { color: '#047857' }]}>Test /healthz</Text>
            </Pressable>
          </View>
          {pingResult ? <Text style={styles.pingText}>{pingResult}</Text> : null}
        </View>

        {isAuthenticated ? (
          <Pressable
            onPress={() =>
              Alert.alert('Sign Out', 'Do you want to sign out?', [
                { text: 'Cancel', style: 'cancel' },
                { text: 'Sign Out', style: 'destructive', onPress: () => void logout() },
              ])
            }
            style={styles.logoutBtn}
          >
            <Ionicons name="log-out-outline" size={18} color={THEME.danger} />
            <Text style={styles.logoutText}>Sign Out</Text>
          </Pressable>
        ) : null}
      </ScrollView>

      <Modal
        visible={addrModalOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setAddrModalOpen(false)}
      >
        <Pressable style={styles.backdrop} onPress={() => setAddrModalOpen(false)}>
          <Pressable style={styles.modalCard} onPress={() => {}}>
            <Text style={styles.modalTitle}>Add Delivery Address</Text>
            <TextInput
              style={styles.input}
              placeholder="Label (Home, Work)"
              value={addrForm.label}
              onChangeText={(v) => setAddrForm((p) => ({ ...p, label: v }))}
            />
            <TextInput
              style={styles.input}
              placeholder="Street / House / Flat *"
              value={addrForm.line1}
              onChangeText={(v) => setAddrForm((p) => ({ ...p, line1: v }))}
            />
            <TextInput
              style={styles.input}
              placeholder="City"
              value={addrForm.city}
              onChangeText={(v) => setAddrForm((p) => ({ ...p, city: v }))}
            />
            <TextInput
              style={styles.input}
              placeholder="Pincode *"
              keyboardType="number-pad"
              value={addrForm.pincode}
              onChangeText={(v) => setAddrForm((p) => ({ ...p, pincode: v }))}
            />
            <Pressable
              onPress={() => addAddrMutation.mutate()}
              disabled={!addrForm.line1.trim() || !addrForm.pincode.trim() || addAddrMutation.isPending}
              style={[
                styles.primaryBtn,
                (!addrForm.line1.trim() || !addrForm.pincode.trim()) && { opacity: 0.5 },
              ]}
            >
              <Text style={styles.primaryBtnText}>
                {addAddrMutation.isPending ? 'Saving...' : 'Save Address'}
              </Text>
            </Pressable>
          </Pressable>
        </Pressable>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: THEME.bg },
  headerBar: {
    backgroundColor: THEME.surface,
    paddingHorizontal: 16,
    paddingBottom: 12,
    borderBottomWidth: 1,
    borderBottomColor: THEME.border,
  },
  headerTitle: { fontSize: 19, fontWeight: '800', color: THEME.text },
  content: { padding: 14, gap: 14, paddingBottom: 36 },
  card: {
    backgroundColor: THEME.surface,
    borderRadius: 16,
    padding: 16,
    borderWidth: 1,
    borderColor: THEME.border,
    gap: 10,
    ...cardShadow,
  },
  switchCard: {
    backgroundColor: THEME.primaryLight,
    borderRadius: 16,
    padding: 15,
    borderWidth: 1,
    borderColor: THEME.primaryBorder,
    gap: 12,
  },
  switchIcon: {
    width: 40,
    height: 40,
    borderRadius: 12,
    backgroundColor: THEME.surface,
    alignItems: 'center',
    justifyContent: 'center',
  },
  switchTitle: { fontSize: 15, fontWeight: '800', color: THEME.text },
  switchSub: { fontSize: 12, color: THEME.textSecondary, marginTop: 1 },
  switchBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    backgroundColor: THEME.primary,
    borderRadius: 11,
    paddingVertical: 11,
  },
  switchBtnText: { color: '#ffffff', fontSize: 13.5, fontWeight: '800' },
  profileRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  avatar: {
    width: 46,
    height: 46,
    borderRadius: 23,
    backgroundColor: THEME.primaryLight,
    borderWidth: 1,
    borderColor: THEME.primaryBorder,
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarText: { fontSize: 18, fontWeight: '800', color: THEME.primary },
  name: { fontSize: 17, fontWeight: '800', color: THEME.text },
  phone: { fontSize: 13.5, color: THEME.textMuted, marginTop: 1 },
  sectionTitle: { fontSize: 12.5, fontWeight: '800', color: '#64748b', textTransform: 'uppercase' },
  rowBetween: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  addLink: { fontSize: 13, fontWeight: '700', color: THEME.primary },
  muted: { fontSize: 13, color: THEME.textMuted, lineHeight: 19 },
  regularRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 6,
    borderBottomWidth: 1,
    borderBottomColor: THEME.borderSubtle,
  },
  regularName: { fontSize: 13.5, fontWeight: '700', color: THEME.text },
  regularMeta: { fontSize: 11.5, color: THEME.textMuted },
  regularPrice: { fontSize: 14, fontWeight: '800', color: THEME.primary },
  addrRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: THEME.surfaceMuted,
    padding: 12,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: THEME.border,
  },
  addrLabel: { fontSize: 13.5, fontWeight: '800', color: THEME.text },
  addrText: { fontSize: 12, color: THEME.textMuted, marginTop: 2 },
  primaryBtn: {
    backgroundColor: THEME.primary,
    borderRadius: 12,
    paddingVertical: 13,
    alignItems: 'center',
  },
  primaryBtnText: { color: '#ffffff', fontSize: 14, fontWeight: '800' },
  helper: { fontSize: 12, color: THEME.textMuted, lineHeight: 17 },
  input: {
    backgroundColor: THEME.surfaceMuted,
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 14,
    color: THEME.text,
  },
  btnRow: { flexDirection: 'row', gap: 10 },
  secondaryBtn: {
    flex: 1,
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 10,
    paddingVertical: 10,
    alignItems: 'center',
    backgroundColor: '#f8fafc',
  },
  secondaryBtnText: { fontSize: 13, fontWeight: '600', color: '#334155' },
  pingText: { fontSize: 12, color: THEME.primary, fontWeight: '600' },
  logoutBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    backgroundColor: THEME.dangerLight,
    borderWidth: 1,
    borderColor: THEME.dangerBorder,
    borderRadius: 14,
    paddingVertical: 14,
  },
  logoutText: { fontSize: 15, fontWeight: '700', color: THEME.danger },
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.5)',
    justifyContent: 'center',
    padding: 20,
  },
  modalCard: { backgroundColor: THEME.surface, borderRadius: 18, padding: 18, gap: 10 },
  modalTitle: { fontSize: 17, fontWeight: '800', color: THEME.text },
});
