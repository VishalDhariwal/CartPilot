import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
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
import { AuthTopBar, ServerSettingsCard } from '@/components/auth/AuthChrome';
import { THEME, cardShadow } from '@/constants/theme';
import { useAppMode } from '@/contexts/AppModeContext';
import { useCustomerAuth } from '@/contexts/CustomerAuthContext';

export default function ShopperLoginScreen() {
  const router = useRouter();
  const { setAppMode } = useAppMode();
  const { login, isAuthenticated } = useCustomerAuth();

  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (isAuthenticated) {
      if (router.canGoBack()) router.back();
      else router.replace('/(tabs)');
    }
  }, [isAuthenticated, router]);

  const handleLogin = async () => {
    const cleanPhone = phone.trim();
    if (!cleanPhone || !password.trim()) {
      setError('Enter mobile number and password.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await login(cleanPhone, password);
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

  return (
    <SafeAreaView style={styles.safeArea}>
      <AuthTopBar
        title="Shopper Log in"
        onBack={() => (router.canGoBack() ? router.back() : router.replace('/(tabs)'))}
        actionLabel={!isAuthenticated ? 'Merchant' : undefined}
        actionIcon="storefront-outline"
        onAction={() => void setAppMode('merchant')}
      />

      <KeyboardAvoidingView
        style={styles.screen}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
          <View style={styles.brandBox}>
            <View style={styles.logoBadge}>
              <Ionicons name="basket" size={30} color="#ffffff" />
            </View>
            <Text style={styles.title}>Log in to Shop</Text>
            <Text style={styles.subtitle}>
              Sign in with your registered mobile number & password to place orders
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
              <View style={styles.passwordWrap}>
                <TextInput
                  style={[styles.input, { flex: 1, borderWidth: 0, marginBottom: 0 }]}
                  placeholder="Enter password"
                  placeholderTextColor={THEME.textLight}
                  secureTextEntry={!showPassword}
                  value={password}
                  onChangeText={setPassword}
                  onSubmitEditing={() => void handleLogin()}
                />
                <Pressable onPress={() => setShowPassword((v) => !v)} style={styles.eyeBtn}>
                  <Ionicons
                    name={showPassword ? 'eye-off-outline' : 'eye-outline'}
                    size={20}
                    color={THEME.textMuted}
                  />
                </Pressable>
              </View>
            </View>

            <Pressable
              onPress={() => void handleLogin()}
              disabled={busy || !phone.trim() || !password.trim()}
              style={[styles.submitBtn, (busy || !phone.trim() || !password.trim()) && { opacity: 0.55 }]}
            >
              {busy ? (
                <ActivityIndicator color="#ffffff" size="small" />
              ) : (
                <Text style={styles.submitText}>Log in</Text>
              )}
            </Pressable>

            <Pressable
              onPress={() => router.replace('/shop-signup' as any)}
              style={styles.footerRow}
            >
              <Text style={styles.footerMuted}>
                New to CartPilot? <Text style={styles.footerLink}>Create an account</Text>
              </Text>
            </Pressable>
          </View>

          <ServerSettingsCard />
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: THEME.bg },
  screen: { flex: 1 },
  content: { padding: 18, gap: 16, paddingTop: 22, paddingBottom: 32 },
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
  subtitle: { fontSize: 13.5, color: THEME.textMuted, textAlign: 'center', maxWidth: 290 },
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
  passwordWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: THEME.surfaceMuted,
    borderWidth: 1,
    borderColor: THEME.border,
    borderRadius: 11,
  },
  eyeBtn: { paddingHorizontal: 12, paddingVertical: 10 },
  submitBtn: {
    backgroundColor: THEME.primary,
    borderRadius: 12,
    paddingVertical: 13,
    alignItems: 'center',
    marginTop: 4,
  },
  submitText: { color: '#ffffff', fontSize: 15, fontWeight: '800' },
  footerRow: { alignItems: 'center', paddingTop: 6 },
  footerMuted: { fontSize: 13, color: THEME.textSecondary },
  footerLink: { fontWeight: '800', color: THEME.primary },
});
