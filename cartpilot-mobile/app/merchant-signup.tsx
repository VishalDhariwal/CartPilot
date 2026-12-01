import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import React, { useState } from 'react';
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
import { THEME } from '@/constants/theme';
import { useAppMode } from '@/contexts/AppModeContext';
import { useStaffAuth } from '@/contexts/StaffAuthContext';

export default function MerchantSignupScreen() {
  const router = useRouter();
  const { setAppMode } = useAppMode();
  const { signup } = useStaffAuth();

  const [businessName, setBusinessName] = useState('');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [gstin, setGstin] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSignup = async () => {
    if (!businessName.trim() || !name.trim() || !email.trim()) {
      setError('Please enter your business name, full name, and work email.');
      return;
    }
    if (password.length < 8) {
      setError('Password must be at least 8 characters.');
      return;
    }

    setError(null);
    setSubmitting(true);
    try {
      await signup({
        business_name: businessName.trim(),
        name: name.trim(),
        email: email.trim(),
        password,
        phone: phone.trim() || undefined,
        gstin: gstin.trim() || undefined,
      });
    } catch (err: any) {
      setError(err?.message || 'Registration failed. Please check your details and try again.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <SafeAreaView style={styles.safeArea}>
      <AuthTopBar
        title="Register Business"
        onBack={() => router.replace('/login')}
        actionLabel="Shopper App"
        actionIcon="basket-outline"
        onAction={() => void setAppMode('shopper')}
      />

      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        style={{ flex: 1 }}
      >
        <ScrollView contentContainerStyle={styles.container} keyboardShouldPersistTaps="handled">
          <View style={styles.header}>
            <View style={styles.badge}>
              <Ionicons name="business" size={26} color="#ffffff" />
            </View>
            <Text style={styles.title}>Create Business Account</Text>
            <Text style={styles.subtitle}>
              For new store owners registering on CartPilot
            </Text>
          </View>

          <View style={styles.card}>
            {error ? (
              <View style={styles.errorBox}>
                <Ionicons name="alert-circle" size={18} color="#b91c1c" />
                <Text style={styles.errorText}>{error}</Text>
              </View>
            ) : null}

            <Text style={styles.label}>Business / Shop Name *</Text>
            <TextInput
              style={styles.input}
              placeholder="e.g. Sharma Super Kirana"
              placeholderTextColor="#94a3b8"
              value={businessName}
              onChangeText={setBusinessName}
            />

            <Text style={styles.label}>Your Name *</Text>
            <TextInput
              style={styles.input}
              placeholder="e.g. Rajesh Sharma"
              placeholderTextColor="#94a3b8"
              value={name}
              onChangeText={setName}
            />

            <Text style={styles.label}>Work Email *</Text>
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

            <Text style={styles.label}>Mobile Number (optional)</Text>
            <TextInput
              style={styles.input}
              placeholder="98765 43210"
              placeholderTextColor="#94a3b8"
              keyboardType="phone-pad"
              value={phone}
              onChangeText={setPhone}
            />

            <Text style={styles.label}>Password (at least 8 characters) *</Text>
            <View style={styles.passwordWrap}>
              <TextInput
                style={[styles.input, { flex: 1, marginBottom: 0, borderWidth: 0 }]}
                placeholder="Min 8 characters"
                placeholderTextColor="#94a3b8"
                secureTextEntry={!showPassword}
                value={password}
                onChangeText={setPassword}
              />
              <Pressable onPress={() => setShowPassword((v) => !v)} style={styles.eyeBtn}>
                <Ionicons name={showPassword ? 'eye-off-outline' : 'eye-outline'} size={20} color="#64748b" />
              </Pressable>
            </View>

            <Text style={styles.label}>GSTIN (optional)</Text>
            <TextInput
              style={styles.input}
              placeholder="27AAAAA0000A1Z5"
              placeholderTextColor="#94a3b8"
              autoCapitalize="characters"
              value={gstin}
              onChangeText={(v) => setGstin(v.toUpperCase())}
            />

            <Pressable
              style={({ pressed }) => [
                styles.primaryBtn,
                submitting && styles.disabledBtn,
                pressed && { opacity: 0.9 },
              ]}
              onPress={() => void handleSignup()}
              disabled={submitting}
            >
              {submitting ? (
                <ActivityIndicator color="#ffffff" />
              ) : (
                <Text style={styles.primaryBtnText}>Create Business Account</Text>
              )}
            </Pressable>

            <Pressable
              onPress={() => router.replace('/login')}
              style={styles.footerLinkWrap}
            >
              <Text style={styles.footerMuted}>
                Already have a store account? <Text style={styles.footerLink}>Log in</Text>
              </Text>
            </Pressable>
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: '#f8fafc' },
  container: { flexGrow: 1, padding: 20, paddingBottom: 36 },
  header: { alignItems: 'center', marginBottom: 20, marginTop: 8 },
  badge: {
    width: 58,
    height: 58,
    borderRadius: 16,
    backgroundColor: '#0f766e',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 12,
  },
  title: { fontSize: 22, fontWeight: '800', color: '#0f172a' },
  subtitle: { fontSize: 13.5, color: '#64748b', textAlign: 'center', marginTop: 4 },
  card: {
    backgroundColor: '#ffffff',
    borderRadius: 16,
    padding: 18,
    borderWidth: 1,
    borderColor: '#e2e8f0',
  },
  label: { fontSize: 13, fontWeight: '600', color: '#334155', marginBottom: 6 },
  input: {
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 11,
    fontSize: 15,
    color: '#0f172a',
    backgroundColor: '#ffffff',
    marginBottom: 12,
  },
  passwordWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 12,
    marginBottom: 12,
    backgroundColor: '#ffffff',
  },
  eyeBtn: { paddingHorizontal: 12, paddingVertical: 10 },
  primaryBtn: {
    backgroundColor: '#0f766e',
    borderRadius: 12,
    paddingVertical: 14,
    alignItems: 'center',
    marginTop: 6,
  },
  disabledBtn: { opacity: 0.7 },
  primaryBtnText: { color: '#ffffff', fontSize: 15.5, fontWeight: '700' },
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
  footerLinkWrap: { alignItems: 'center', marginTop: 14 },
  footerMuted: { fontSize: 13, color: '#475569' },
  footerLink: { fontWeight: '700', color: THEME.primary },
});
