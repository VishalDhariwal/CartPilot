import { Ionicons } from '@expo/vector-icons';
import React, { useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { THEME } from '@/constants/theme';
import { getDefaultApiUrl, getEffectiveApiUrl } from '@/lib/api';
import { secureStorage } from '@/lib/storage';

interface AuthTopBarProps {
  title: string;
  onBack?: () => void;
  actionLabel?: string;
  actionIcon?: keyof typeof Ionicons.glyphMap;
  onAction?: () => void;
}

/**
 * Shared top navigation bar for Shopper and Merchant login/signup screens.
 * Places the Shopper <-> Merchant switcher consistently at the top of the screen.
 */
export function AuthTopBar({
  title,
  onBack,
  actionLabel,
  actionIcon = 'swap-horizontal-outline',
  onAction,
}: AuthTopBarProps) {
  return (
    <View style={styles.topBar}>
      <View style={styles.leftRow}>
        {onBack ? (
          <Pressable
            onPress={onBack}
            style={({ pressed }) => [styles.backBtn, pressed && { opacity: 0.7 }]}
            hitSlop={8}
          >
            <Ionicons name="arrow-back" size={20} color={THEME.text} />
          </Pressable>
        ) : null}
        <Text style={styles.topTitle} numberOfLines={1}>
          {title}
        </Text>
      </View>

      {actionLabel && onAction ? (
        <Pressable
          onPress={onAction}
          style={({ pressed }) => [styles.switchPill, pressed && { opacity: 0.8 }]}
        >
          <Ionicons name={actionIcon} size={15} color={THEME.primary} />
          <Text style={styles.switchPillText}>{actionLabel}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

/** Collapsible backend server URL override widget for local LAN / Azure switching. */
export function ServerSettingsCard() {
  const [open, setOpen] = useState(false);
  const [url, setUrl] = useState('');
  const [status, setStatus] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);

  useEffect(() => {
    void getEffectiveApiUrl().then(setUrl);
  }, []);

  const handleSave = async () => {
    const cleaned = url.trim().replace(/\/+$/, '');
    if (!cleaned) {
      await secureStorage.setApiBaseUrl(null);
      const fallback = getDefaultApiUrl();
      setUrl(fallback);
      setStatus(`Reset to default: ${fallback}`);
      return;
    }
    await secureStorage.setApiBaseUrl(cleaned);
    setUrl(cleaned);
    setStatus('Saved server URL.');
  };

  const handleTest = async () => {
    const target = (url.trim() || getDefaultApiUrl()).replace(/\/+$/, '');
    setChecking(true);
    setStatus(null);
    try {
      const res = await fetch(`${target}/healthz`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();
      setStatus(`Connected! Service: ${json?.service || 'ok'}`);
    } catch (err: any) {
      setStatus(`Connection failed: ${err?.message || 'Unreachable'}`);
    } finally {
      setChecking(false);
    }
  };

  return (
    <View style={styles.serverCard}>
      <Pressable onPress={() => setOpen((v) => !v)} style={styles.serverHeader}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <Ionicons name="server-outline" size={17} color="#475569" />
          <Text style={styles.serverTitle}>Backend Server Settings</Text>
        </View>
        <Ionicons name={open ? 'chevron-up' : 'chevron-down'} size={18} color="#64748b" />
      </Pressable>

      {open ? (
        <View style={styles.serverBody}>
          <Text style={styles.helperText}>
            On a real phone, use your Mac Wi-Fi IP (e.g. http://192.168.1.10:8000) or your Azure HTTPS URL.
          </Text>
          <TextInput
            style={styles.input}
            value={url}
            onChangeText={setUrl}
            placeholder="http://192.168.1.10:8000"
            placeholderTextColor="#94a3b8"
            autoCapitalize="none"
            autoCorrect={false}
          />
          <View style={styles.rowBtns}>
            <Pressable style={styles.secondaryBtn} onPress={() => void handleSave()}>
              <Text style={styles.secondaryBtnText}>Save URL</Text>
            </Pressable>
            <Pressable
              style={[styles.secondaryBtn, { backgroundColor: '#ecfdf5', borderColor: '#a7f3d0' }]}
              onPress={() => void handleTest()}
              disabled={checking}
            >
              <Text style={[styles.secondaryBtnText, { color: '#047857' }]}>
                {checking ? 'Testing...' : 'Test /healthz'}
              </Text>
            </Pressable>
          </View>
          {status ? <Text style={styles.statusText}>{status}</Text> : null}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 10,
    backgroundColor: '#ffffff',
    borderBottomWidth: 1,
    borderBottomColor: THEME.border,
  },
  leftRow: { flexDirection: 'row', alignItems: 'center', gap: 8, flex: 1 },
  backBtn: {
    width: 34,
    height: 34,
    borderRadius: 10,
    backgroundColor: '#f1f5f9',
    alignItems: 'center',
    justifyContent: 'center',
  },
  topTitle: { fontSize: 16, fontWeight: '800', color: THEME.text },
  switchPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 11,
    paddingVertical: 7,
    borderRadius: 999,
    backgroundColor: THEME.primaryLight,
    borderWidth: 1,
    borderColor: THEME.primaryBorder,
  },
  switchPillText: { fontSize: 12.5, fontWeight: '700', color: THEME.primary },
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
  serverBody: { marginTop: 12, gap: 10 },
  helperText: { fontSize: 12, color: '#64748b', lineHeight: 17 },
  input: {
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 13.5,
    color: '#0f172a',
    backgroundColor: '#ffffff',
  },
  rowBtns: { flexDirection: 'row', gap: 10 },
  secondaryBtn: {
    flex: 1,
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 10,
    paddingVertical: 9,
    alignItems: 'center',
    backgroundColor: '#f8fafc',
  },
  secondaryBtnText: { fontSize: 13, fontWeight: '600', color: '#334155' },
  statusText: { fontSize: 12, color: '#0f766e', fontWeight: '600' },
});
