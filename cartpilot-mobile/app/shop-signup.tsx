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
import { AuthTopBar } from '@/components/auth/AuthChrome';
import { THEME, cardShadow } from '@/constants/theme';
import { useAppMode } from '@/contexts/AppModeContext';
import { useCustomerAuth } from '@/contexts/CustomerAuthContext';

export default function ShopperSignupScreen() {
  const router = useRouter();
  const { setAppMode } = useAppMode();
  const { signup, isAuthenticated } = useCustomerAuth();

  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (isAuthenticated) {
      if (router.canGoBack()) router.back();
      else router.replace('/(tabs)');
    }
  }, [isAuthenticated, router]);

  const handleSignup = async () => {
    const cleanName = name.trim();
    const cleanPhone = phone.trim();
    if (!cleanName) {
      setError('Please enter your full name.');
      return;
    }
    if (!cleanPhone) {
      setError('Please enter a valid mobile number.');
      return;
    }
    if (password.trim().length < 6) {
      setError('Password must be at least 6 characters.');
      return;
    }
    if (password !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }

    setBusy(true);
    setError(null);
    try {
      await signup(cleanName, cleanPhone, password);
      if (router.canGoBack()) {
        router.back();
      } else {
        router.replace('/(tabs)');
      }
    } catch (err: any) {
      setError(err?.message || 'Could not create shopper account.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <SafeAreaView style={styles.safeArea}>
      <AuthTopBar
        title="Shopper Sign Up"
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
              <Ionicons name="person-add" size={26} color="#ffffff" />
            </View>
            <Text style={styles.title}>Create Shopper Account</Text>
            <Text style={styles.subtitle}>
              Sign up once to order groceries, save addresses, and track deliveries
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
              <Text style={styles.label}>Full Name</Text>
              <TextInput
                style={styles.input}
                placeholder="e.g. Ananya Rao"
                placeholderTextColor={THEME.textLight}
                autoCapitalize="words"
                value={name}
                onChangeText={setName}
              />
            </View>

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
              <Text style={styles.label}>Password (min 6 characters)</Text>
              <View style={styles.passwordWrap}>
                <TextInput
                  style={[styles.input, { flex: 1, borderWidth: 0, marginBottom: 0 }]}
                  placeholder="Create password"
                  placeholderTextColor={THEME.textLight}
                  secureTextEntry={!showPassword}
                  value={password}
                  onChangeText={setPassword}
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

            <View style={styles.field}>
              <Text style={styles.label}>Confirm Password</Text>
              <TextInput
                style={styles.input}
                placeholder="Re-enter password"
                placeholderTextColor={THEME.textLight}
                secureTextEntry={!showPassword}
                value={confirmPassword}
                onChangeText={setConfirmPassword}
                onSubmitEditing={() => void handleSignup()}
              />
            </View>

            <Pressable
              onPress={() => void handleSignup()}
              disabled={busy || !name.trim() || !phone.trim() || !password.trim()}
              style={[
                styles.submitBtn,
                (busy || !name.trim() || !phone.trim() || !password.trim()) && { opacity: 0.55 },
              ]}
            >
              {busy ? (
                <ActivityIndicator color="#ffffff" size="small" />
              ) : (
                <Text style={styles.submitText}>Create Account</Text>
              )}
            </Pressable>

            <Pressable
              onPress={() => router.replace('/shop-login' as any)}
              style={styles.footerRow}
            >
              <Text style={styles.footerMuted}>
                Already have an account? <Text style={styles.footerLink}>Log in</Text>
              </Text>
            </Pressable>
          </View>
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
    width: 58,
    height: 58,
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
