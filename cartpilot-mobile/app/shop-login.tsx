import { Ionicons } from '@expo/vector-icons';
import { Stack, useRouter } from 'expo-router';
import React, { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { THEME, cardShadow } from '@/constants/theme';
import { useAppMode } from '@/contexts/AppModeContext';
import { useCustomerAuth } from '@/contexts/CustomerAuthContext';
import { getDefaultApiUrl, getEffectiveApiUrl } from '@/lib/api';
import { secureStorage } from '@/lib/storage';

export default function ShopperLoginScreen() {
  const router = useRouter();
  const { setAppMode } = useAppMode();
  const { login } = useCustomerAuth();

  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [showName, setShowName] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [showServer, setShowServer] = useState(false);
  const [apiUrl, setApiUrl] = useState('');
  const [pingResult, setPingResult] = useState<string | null>(null);

  useEffect(() => {
    void getEffectiveApiUrl().then(setApiUrl);
  }, []);

  const handleLogin = async () => {
    const cleanPhone = phone.trim();
    if (!cleanPhone || !password.trim()) {
      setError('Enter mobile number and password.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await login(cleanPhone, password, name);
      if (router.canGoBack()) {
        router.back();
      } else {
        router.replace('/(tabs)');
      }
    } catch (err: any) {
      setError(err?.message || 'Could not sign in. Please check your credentials.');
    } finally {
      setBusy(false);
    }
  };

  const handleSaveServer = async () => {
    const cleaned = apiUrl.trim().replace(/\/+$/, '');
    await secureStorage.setApiBaseUrl(cleaned || null);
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
      setPingResult(`Failed: ${err?.message || 'Unreachable'}`);
    }
  };

  return (
    <KeyboardAvoidingView
      style={styles.screen}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      <Stack.Screen options={{ title: 'Shopper Log in' }} />
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <View style={styles.brandBox}>
          <View style={styles.logoBadge}>
            <Ionicons name="basket" size={30} color="#ffffff" />
          </View>
          <Text style={styles.title}>CartPilot Shopper</Text>
          <Text style={styles.subtitle}>
            Sign in with your mobile number & password to order from local stores
          </Text>
        </View>

        <View style={styles.card}>
          {error ? (
            <View style={styles.errorBanner}>
              <Ionicons name="alert-circle" size={16} color={THEME.danger} />
              <Text style={styles.errorText}>{error}</Text>
            </View>
          ) : null}

          <View style={styles.field}>
            <Text style={styles.label}>Mobile Number</Text>
            <TextInput
              style={styles.input}
              placeholder="98765 43210"
              placeholderTextColor={THEME.textLight}
              keyboardType="phone-pad"
              value={phone}
              onChangeText={setPhone}
            />
          </View>

          <View style={styles.field}>
            <Text style={styles.label}>Password</Text>
            <TextInput
              style={styles.input}
              placeholder="Enter password"
              placeholderTextColor={THEME.textLight}
              secureTextEntry
              value={password}
              onChangeText={setPassword}
            />
          </View>

          {showName ? (
            <View style={styles.field}>
              <Text style={styles.label}>Your Name (Optional)</Text>
              <TextInput
                style={styles.input}
                placeholder="e.g. Ananya Rao"
                placeholderTextColor={THEME.textLight}
                value={name}
                onChangeText={setName}
              />
            </View>
          ) : (
            <Pressable onPress={() => setShowName(true)}>
              <Text style={styles.linkText}>+ Add name for profile</Text>
            </Pressable>
          )}

          <Pressable
            onPress={() => void handleLogin()}
            disabled={busy || !phone.trim() || !password.trim()}
            style={[styles.submitBtn, (busy || !phone.trim() || !password.trim()) && { opacity: 0.55 }]}
          >
            {busy ? (
              <ActivityIndicator color="#ffffff" size="small" />
            ) : (
              <Text style={styles.submitText}>Continue</Text>
            )}
          </Pressable>

          <Pressable
            onPress={() => void setAppMode('merchant')}
            style={styles.merchantSwitchRow}
          >
            <Text style={styles.merchantSwitchText}>Store Owner or Staff? Switch to Merchant →</Text>
          </Pressable>
        </View>

        <View style={styles.card}>
          <Pressable
            onPress={() => setShowServer((v) => !v)}
            style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}
          >
            <Text style={styles.label}>Backend Server Settings</Text>
            <Ionicons name={showServer ? 'chevron-up' : 'chevron-down'} size={18} color={THEME.textMuted} />
          </Pressable>

          {showServer ? (
            <View style={{ gap: 10 }}>
              <TextInput
                style={styles.input}
                value={apiUrl}
                onChangeText={setApiUrl}
                autoCapitalize="none"
                autoCorrect={false}
              />
              <View style={{ flexDirection: 'row', gap: 8 }}>
                <Pressable style={styles.secBtn} onPress={() => void handleSaveServer()}>
                  <Text style={styles.secBtnText}>Save URL</Text>
                </Pressable>
                <Pressable style={styles.secBtn} onPress={() => void handleTestServer()}>
                  <Text style={[styles.secBtnText, { color: THEME.primary }]}>Test /healthz</Text>
                </Pressable>
              </View>
              {pingResult ? <Text style={styles.pingText}>{pingResult}</Text> : null}
            </View>
          ) : null}
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: THEME.bg },
  content: { padding: 18, gap: 16, paddingTop: 28 },
  brandBox: { alignItems: 'center', gap: 8 },
  logoBadge: {
    width: 60,
    height: 60,
    borderRadius: 18,
    backgroundColor: THEME.primary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  title: { fontSize: 22, fontWeight: '800', color: THEME.text },
  subtitle: { fontSize: 13.5, color: THEME.textMuted, textAlign: 'center', maxWidth: 280 },
  card: {
    backgroundColor: THEME.surface,
    borderRadius: 18,
    padding: 16,
    borderWidth: 1,
    borderColor: THEME.border,
    gap: 12,
    ...cardShadow,
  },
  errorBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: THEME.dangerLight,
    padding: 10,
    borderRadius: 10,
  },
  errorText: { color: THEME.danger, fontSize: 12.5, flex: 1 },
  field: { gap: 6 },
  label: { fontSize: 13, fontWeight: '700', color: THEME.textSecondary },
  input: {
    backgroundColor: THEME.surfaceMuted,
    borderWidth: 1,
    borderColor: THEME.border,
    borderRadius: 11,
    paddingHorizontal: 12,
    paddingVertical: 11,
    fontSize: 14.5,
    color: THEME.text,
  },
  linkText: { fontSize: 12.5, fontWeight: '700', color: THEME.primary },
  submitBtn: {
    backgroundColor: THEME.primary,
    borderRadius: 12,
    paddingVertical: 13,
    alignItems: 'center',
    marginTop: 4,
  },
  submitText: { color: '#ffffff', fontSize: 15, fontWeight: '800' },
  merchantSwitchRow: { alignItems: 'center', paddingTop: 6 },
  merchantSwitchText: { fontSize: 12.5, fontWeight: '700', color: THEME.primary },
  secBtn: {
    flex: 1,
    borderWidth: 1,
    borderColor: THEME.border,
    borderRadius: 10,
    paddingVertical: 9,
    alignItems: 'center',
    backgroundColor: THEME.surfaceMuted,
  },
  secBtnText: { fontSize: 12.5, fontWeight: '700', color: THEME.textSecondary },
  pingText: { fontSize: 12, color: THEME.primary, fontWeight: '600' },
});
