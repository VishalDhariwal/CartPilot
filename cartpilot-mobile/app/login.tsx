import { Ionicons } from '@expo/vector-icons';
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
import { SafeAreaView } from 'react-native-safe-area-context';
import { useAppMode } from '@/contexts/AppModeContext';
import { useStaffAuth } from '@/contexts/StaffAuthContext';
import { getDefaultApiUrl, getEffectiveApiUrl } from '@/lib/api';
import { secureStorage } from '@/lib/storage';

export default function LoginScreen() {
  const { setAppMode } = useAppMode();
  const { login } = useStaffAuth();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Server URL config for local Wi-Fi testing vs Azure deployment
  const [serverOpen, setServerOpen] = useState(false);
  const [serverUrl, setServerUrl] = useState('');
  const [serverStatus, setServerStatus] = useState<string | null>(null);
  const [checkingServer, setCheckingServer] = useState(false);

  useEffect(() => {
    void getEffectiveApiUrl().then(setServerUrl);
  }, []);

  const handleLogin = async () => {
    if (!email.trim() || !password) {
      setError('Please enter both email and password.');
      return;
    }
    setError(null);
    setSubmitting(true);
    try {
      await login(email.trim(), password);
    } catch (err: any) {
      setError(err?.message || 'Sign-in failed. Please verify your credentials and server URL.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSaveServerUrl = async () => {
    const cleaned = serverUrl.trim().replace(/\/+$/, '');
    if (!cleaned) {
      await secureStorage.setApiBaseUrl(null);
      const fallback = getDefaultApiUrl();
      setServerUrl(fallback);
      setServerStatus(`Reset to default: ${fallback}`);
      return;
    }
    await secureStorage.setApiBaseUrl(cleaned);
    setServerUrl(cleaned);
    setServerStatus('Saved server URL.');
  };

  const handleTestServer = async () => {
    const target = (serverUrl.trim() || getDefaultApiUrl()).replace(/\/+$/, '');
    setCheckingServer(true);
    setServerStatus(null);
    try {
      const res = await fetch(`${target}/healthz`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();
      setServerStatus(`Connected! Service: ${json?.service || 'ok'}`);
    } catch (err: any) {
      setServerStatus(`Connection failed: ${err?.message || 'Unreachable'}`);
    } finally {
      setCheckingServer(false);
    }
  };

  return (
    <SafeAreaView style={styles.safeArea}>
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        style={{ flex: 1 }}
      >
        <ScrollView contentContainerStyle={styles.container} keyboardShouldPersistTaps="handled">
          <View style={styles.header}>
            <View style={styles.badge}>
              <Ionicons name="storefront" size={28} color="#ffffff" />
            </View>
            <Text style={styles.title}>CartPilot Merchant</Text>
            <Text style={styles.subtitle}>
              Sign in with your store owner, manager, or staff account
            </Text>
          </View>

          <View style={styles.card}>
            {error ? (
              <View style={styles.errorBox}>
                <Ionicons name="alert-circle" size={18} color="#b91c1c" />
                <Text style={styles.errorText}>{error}</Text>
              </View>
            ) : null}

            <Text style={styles.label}>Staff Email</Text>
            <TextInput
              style={styles.input}
              placeholder="owner@store.com"
              placeholderTextColor="#94a3b8"
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="email-address"
              value={email}
              onChangeText={setEmail}
            />

            <Text style={styles.label}>Password</Text>
            <View style={styles.passwordWrap}>
              <TextInput
                style={[styles.input, { flex: 1, marginBottom: 0, borderWidth: 0 }]}
                placeholder="••••••••"
                placeholderTextColor="#94a3b8"
                secureTextEntry={!showPassword}
                value={password}
                onChangeText={setPassword}
                onSubmitEditing={handleLogin}
              />
              <Pressable onPress={() => setShowPassword((v) => !v)} style={styles.eyeBtn}>
                <Ionicons name={showPassword ? 'eye-off-outline' : 'eye-outline'} size={20} color="#64748b" />
              </Pressable>
            </View>

            <Pressable
              style={({ pressed }) => [
                styles.primaryBtn,
                submitting && styles.disabledBtn,
                pressed && { opacity: 0.9 },
              ]}
              onPress={handleLogin}
              disabled={submitting}
            >
              {submitting ? (
                <ActivityIndicator color="#ffffff" />
              ) : (
                <Text style={styles.primaryBtnText}>Sign In to Store</Text>
              )}
            </Pressable>
          </View>

          {/* Developer / Deployment Server URL Switcher */}
          <View style={styles.serverCard}>
            <Pressable
              onPress={() => setServerOpen((v) => !v)}
              style={styles.serverHeader}
            >
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                <Ionicons name="server-outline" size={18} color="#475569" />
                <Text style={styles.serverTitle}>Backend Server Settings</Text>
              </View>
              <Ionicons name={serverOpen ? 'chevron-up' : 'chevron-down'} size={18} color="#64748b" />
            </Pressable>

            {serverOpen ? (
              <View style={styles.serverBody}>
                <Text style={styles.helperText}>
                  On a real phone, use your Mac Wi-Fi IP (e.g. http://192.168.1.10:8000) or your deployed Azure HTTPS URL.
                </Text>
                <TextInput
                  style={styles.input}
                  value={serverUrl}
                  onChangeText={setServerUrl}
                  placeholder="http://192.168.1.10:8000"
                  placeholderTextColor="#94a3b8"
                  autoCapitalize="none"
                  autoCorrect={false}
                />
                <View style={styles.rowBtns}>
                  <Pressable style={styles.secondaryBtn} onPress={handleSaveServerUrl}>
                    <Text style={styles.secondaryBtnText}>Save URL</Text>
                  </Pressable>
                  <Pressable
                    style={[styles.secondaryBtn, { backgroundColor: '#ecfdf5', borderColor: '#a7f3d0' }]}
                    onPress={handleTestServer}
                    disabled={checkingServer}
                  >
                    <Text style={[styles.secondaryBtnText, { color: '#047857' }]}>
                      {checkingServer ? 'Testing...' : 'Test /healthz'}
                    </Text>
                  </Pressable>
                </View>
                {serverStatus ? <Text style={styles.statusText}>{serverStatus}</Text> : null}
              </View>
            ) : null}
          </View>

          <Pressable
            onPress={() => void setAppMode('shopper')}
            style={{
              marginTop: 14,
              paddingVertical: 12,
              borderRadius: 12,
              backgroundColor: '#f0fdfa',
              borderWidth: 1,
              borderColor: '#ccfbf1',
              alignItems: 'center',
            }}
          >
            <Text style={{ fontSize: 13.5, fontWeight: '700', color: '#0f766e' }}>
              Looking to buy groceries? Switch to Shopper App →
            </Text>
          </Pressable>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: '#f8fafc' },
  container: { flexGrow: 1, padding: 20, justifyContent: 'center' },
  header: { alignItems: 'center', marginBottom: 24 },
  badge: {
    width: 60,
    height: 60,
    borderRadius: 16,
    backgroundColor: '#0f766e',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 14,
  },
  title: { fontSize: 24, fontWeight: '800', color: '#0f172a' },
  subtitle: { fontSize: 14, color: '#64748b', textAlign: 'center', marginTop: 6 },
  card: {
    backgroundColor: '#ffffff',
    borderRadius: 16,
    padding: 20,
    borderWidth: 1,
    borderColor: '#e2e8f0',
  },
  label: { fontSize: 13, fontWeight: '600', color: '#334155', marginBottom: 6 },
  input: {
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontSize: 15,
    color: '#0f172a',
    backgroundColor: '#ffffff',
    marginBottom: 14,
  },
  passwordWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 12,
    marginBottom: 18,
    backgroundColor: '#ffffff',
  },
  eyeBtn: { paddingHorizontal: 12, paddingVertical: 10 },
  primaryBtn: {
    backgroundColor: '#0f766e',
    borderRadius: 12,
    paddingVertical: 14,
    alignItems: 'center',
  },
  disabledBtn: { opacity: 0.7 },
  primaryBtnText: { color: '#ffffff', fontSize: 16, fontWeight: '700' },
  errorBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: '#fef2f2',
    borderColor: '#fecaca',
    borderWidth: 1,
    borderRadius: 10,
    padding: 12,
    marginBottom: 14,
  },
  errorText: { color: '#b91c1c', fontSize: 13, flex: 1 },
  serverCard: {
    marginTop: 18,
    backgroundColor: '#ffffff',
    borderRadius: 14,
    borderWidth: 1,
    borderColor: '#e2e8f0',
    padding: 14,
  },
  serverHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  serverTitle: { fontSize: 14, fontWeight: '600', color: '#334155' },
  serverBody: { marginTop: 12 },
  helperText: { fontSize: 12, color: '#64748b', marginBottom: 10, lineHeight: 17 },
  rowBtns: { flexDirection: 'row', gap: 10 },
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
  statusText: { marginTop: 10, fontSize: 12, color: '#0f766e', fontWeight: '500' },
});
