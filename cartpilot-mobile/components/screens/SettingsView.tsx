import { Ionicons } from '@expo/vector-icons';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import React, { useEffect, useState } from 'react';
import {
  Alert,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from 'react-native';
import { ALL_PAGES, DEFAULT_MAIN_TABS, PAGE_MAP, PageId } from '@/constants/pages';
import { THEME, cardShadow } from '@/constants/theme';
import { useAppMode } from '@/contexts/AppModeContext';
import { hasRole, useStaffAuth } from '@/contexts/StaffAuthContext';
import { useTabConfig } from '@/contexts/TabConfigContext';
import { getDefaultApiUrl, getEffectiveApiUrl, merchantApi } from '@/lib/api';
import {
  DAY_KEYS,
  DAY_SHORT_LABELS,
  DayKey,
  WeekOpeningHours,
  createDefaultWeekHours,
  parseOpeningHours,
  serializeOpeningHours,
  validateWeekHours,
} from '@/lib/openingHours';
import { secureStorage } from '@/lib/storage';

export function SettingsView() {
  const { setAppMode } = useAppMode();
  const { staff, stores, activeStore, activeStoreId, setActiveStoreId, logout } = useStaffAuth();
  const { mainTabs, setMainTabs, resetMainTabs } = useTabConfig();
  const queryClient = useQueryClient();

  const [apiUrl, setApiUrl] = useState('');
  const [pingResult, setPingResult] = useState<string | null>(null);
  const [draftTabs, setDraftTabs] = useState<PageId[]>(mainTabs);
  const [savingTabs, setSavingTabs] = useState(false);

  const isOwner = hasRole(activeStore?.role, 'owner');
  const [openingHours, setOpeningHours] = useState<WeekOpeningHours>(() => createDefaultWeekHours());
  const [bulkOpenTime, setBulkOpenTime] = useState('08:00');
  const [bulkCloseTime, setBulkCloseTime] = useState('22:00');
  const [savingHours, setSavingHours] = useState(false);

  const { data: storeRes } = useQuery({
    queryKey: ['store-details', activeStoreId],
    queryFn: () => merchantApi.getStore(activeStoreId!),
    enabled: !!activeStoreId && isOwner,
  });

  useEffect(() => {
    const storeObj = storeRes?.store || storeRes;
    if (storeObj) {
      setOpeningHours(parseOpeningHours(storeObj.opening_hours));
    }
  }, [storeRes]);

  useEffect(() => {
    void getEffectiveApiUrl().then(setApiUrl);
  }, []);

  useEffect(() => {
    setDraftTabs(mainTabs);
  }, [mainTabs]);

  const toggleDraftTab = (id: PageId) => {
    setDraftTabs((prev) => {
      if (prev.includes(id)) {
        if (prev.length <= 1) return prev;
        return prev.filter((x) => x !== id);
      }
      if (prev.length >= 4) {
        Alert.alert('4 Tabs Selected', 'Tap one of the active pills above to remove it first.');
        return prev;
      }
      return [...prev, id];
    });
  };

  const moveTab = (idx: number, dir: -1 | 1) => {
    setDraftTabs((prev) => {
      const target = idx + dir;
      if (target < 0 || target >= prev.length) return prev;
      const next = [...prev];
      const temp = next[idx];
      next[idx] = next[target];
      next[target] = temp;
      return next;
    });
  };

  const handleSaveTabs = async () => {
    if (draftTabs.length !== 4) {
      Alert.alert('Select 4 Tabs', 'Please select exactly 4 main tabs.');
      return;
    }
    setSavingTabs(true);
    try {
      await setMainTabs(draftTabs as [PageId, PageId, PageId, PageId]);
      Alert.alert('Saved', 'Bottom bar updated with your 4 chosen tabs.');
    } finally {
      setSavingTabs(false);
    }
  };

  const handleResetTabs = async () => {
    await resetMainTabs();
    setDraftTabs([...DEFAULT_MAIN_TABS]);
    Alert.alert('Reset', 'Bottom tabs restored to Today, Billing, Orders, Copilot.');
  };

  const handleSaveOpeningHours = async () => {
    if (!activeStoreId || !isOwner || savingHours) return;
    const err = validateWeekHours(openingHours);
    if (err) {
      Alert.alert('Invalid Timing', err);
      return;
    }
    setSavingHours(true);
    try {
      await merchantApi.updateStore(activeStoreId, {
        opening_hours: serializeOpeningHours(openingHours),
      });
      await queryClient.invalidateQueries({ queryKey: ['store-details', activeStoreId] });
      await queryClient.invalidateQueries({ queryKey: ['today', activeStoreId] });
      Alert.alert('Saved', 'Store opening and closing timings updated.');
    } catch (e: any) {
      Alert.alert('Save Failed', e?.message || 'Could not update store timings.');
    } finally {
      setSavingHours(false);
    }
  };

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

  const confirmLogout = () => {
    Alert.alert('Sign Out', 'Do you want to sign out of CartPilot Merchant?', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Sign Out', style: 'destructive', onPress: () => void logout() },
    ]);
  };

  const tabsDirty =
    draftTabs.length !== mainTabs.length || draftTabs.some((t, i) => t !== mainTabs[i]);

  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.content}>
      {/* Profile */}
      <View style={styles.card}>
        <Text style={styles.sectionTitle}>Staff Profile</Text>
        <Text style={styles.userName}>{staff?.name || 'Store Staff'}</Text>
        <Text style={styles.userEmail}>{staff?.email || staff?.phone || '—'}</Text>
      </View>

      {/* Switch to Shopper Mode */}
      <View style={styles.card}>
        <Text style={styles.sectionTitle}>App Mode</Text>
        <Text style={styles.helper}>
          You are currently in Merchant Store Portal. Switch anytime to browse or buy as a Shopper.
        </Text>
        <Pressable
          style={[styles.primaryBtn, { flexDirection: 'row', justifyContent: 'center', gap: 6 }]}
          onPress={() => void setAppMode('shopper')}
        >
          <Ionicons name="basket-outline" size={16} color="#ffffff" />
          <Text style={styles.primaryBtnText}>Switch to Shopper App</Text>
        </Pressable>
      </View>

      {/* Owner-only Store Opening & Closing Timing */}
      {isOwner ? (
        <View style={styles.card}>
          <Text style={styles.sectionTitle}>Store Opening &amp; Closing Timing</Text>
          <Text style={styles.helper}>
            Set daily opening and closing times (24h HH:MM, e.g. 08:00 to 22:00).
          </Text>

          <View style={styles.bulkHoursRow}>
            <TextInput
              style={styles.timeInput}
              value={bulkOpenTime}
              onChangeText={setBulkOpenTime}
              placeholder="08:00"
              maxLength={5}
              keyboardType="numbers-and-punctuation"
            />
            <Text style={styles.timeSep}>to</Text>
            <TextInput
              style={styles.timeInput}
              value={bulkCloseTime}
              onChangeText={setBulkCloseTime}
              placeholder="22:00"
              maxLength={5}
              keyboardType="numbers-and-punctuation"
            />
            <Pressable
              style={[styles.secondaryBtn, { paddingVertical: 8, flex: 1.2 }]}
              onPress={() =>
                setOpeningHours(
                  DAY_KEYS.reduce((acc, day) => {
                    acc[day] = { closed: false, open: bulkOpenTime, close: bulkCloseTime };
                    return acc;
                  }, {} as WeekOpeningHours)
                )
              }
            >
              <Text style={styles.secondaryBtnText}>Apply All</Text>
            </Pressable>
          </View>

          <View style={styles.hoursList}>
            {DAY_KEYS.map((day: DayKey) => {
              const row = openingHours[day];
              return (
                <View key={day} style={styles.dayRow}>
                  <View style={styles.dayLeft}>
                    <Switch
                      value={!row.closed}
                      onValueChange={(openChecked) =>
                        setOpeningHours((prev) => ({
                          ...prev,
                          [day]: { ...prev[day], closed: !openChecked },
                        }))
                      }
                      trackColor={{ false: '#cbd5e1', true: THEME.primary }}
                    />
                    <Text style={styles.dayLabel}>{DAY_SHORT_LABELS[day]}</Text>
                  </View>

                  {row.closed ? (
                    <Text style={styles.closedBadge}>Closed</Text>
                  ) : (
                    <View style={styles.dayInputs}>
                      <TextInput
                        style={styles.timeInput}
                        value={row.open}
                        onChangeText={(val) =>
                          setOpeningHours((prev) => ({
                            ...prev,
                            [day]: { ...prev[day], open: val },
                          }))
                        }
                        maxLength={5}
                        keyboardType="numbers-and-punctuation"
                      />
                      <Text style={styles.timeSep}>–</Text>
                      <TextInput
                        style={styles.timeInput}
                        value={row.close}
                        onChangeText={(val) =>
                          setOpeningHours((prev) => ({
                            ...prev,
                            [day]: { ...prev[day], close: val },
                          }))
                        }
                        maxLength={5}
                        keyboardType="numbers-and-punctuation"
                      />
                    </View>
                  )}
                </View>
              );
            })}
          </View>

          <Pressable
            style={[styles.primaryBtn, savingHours && { opacity: 0.6 }]}
            disabled={savingHours}
            onPress={() => void handleSaveOpeningHours()}
          >
            <Text style={styles.primaryBtnText}>
              {savingHours ? 'Saving...' : 'Save Store Timings'}
            </Text>
          </Pressable>
        </View>
      ) : null}

      {/* Owner-only Main 4 Tabs Customizer */}
      {isOwner ? (
        <View style={styles.card}>
          <View style={styles.titleRow}>
            <Text style={styles.sectionTitle}>Main 4 Bottom Tabs</Text>
            <Text style={styles.tabCounter}>{draftTabs.length} / 4</Text>
          </View>
          <Text style={styles.helper}>
            Choose which 4 pages appear directly in the bottom bar. Remaining pages stay inside More.
          </Text>

          {/* Current Slot Order Preview */}
          <View style={styles.slotPreviewWrap}>
            {draftTabs.map((id, idx) => {
              const meta = PAGE_MAP[id];
              return (
                <View key={id} style={styles.slotChip}>
                  <Text style={styles.slotIndex}>{idx + 1}</Text>
                  <Ionicons name={meta.icon} size={14} color={THEME.primary} />
                  <Text style={styles.slotLabel} numberOfLines={1}>
                    {meta.tabLabel || meta.label}
                  </Text>
                  <Pressable onPress={() => moveTab(idx, -1)} disabled={idx === 0} hitSlop={6}>
                    <Ionicons
                      name="chevron-back"
                      size={14}
                      color={idx === 0 ? THEME.textLight : THEME.textSecondary}
                    />
                  </Pressable>
                  <Pressable
                    onPress={() => moveTab(idx, 1)}
                    disabled={idx === draftTabs.length - 1}
                    hitSlop={6}
                  >
                    <Ionicons
                      name="chevron-forward"
                      size={14}
                      color={idx === draftTabs.length - 1 ? THEME.textLight : THEME.textSecondary}
                    />
                  </Pressable>
                </View>
              );
            })}
          </View>

          {/* Selectable Page Grid */}
          <View style={styles.pageGrid}>
            {ALL_PAGES.map((page) => {
              const selected = draftTabs.includes(page.id);
              return (
                <Pressable
                  key={page.id}
                  onPress={() => toggleDraftTab(page.id)}
                  style={[styles.pageTile, selected && styles.pageTileSelected]}
                >
                  <Ionicons
                    name={page.icon}
                    size={16}
                    color={selected ? THEME.primary : THEME.textSecondary}
                  />
                  <Text
                    style={[styles.pageTileText, selected && styles.pageTileTextSelected]}
                    numberOfLines={1}
                  >
                    {page.label}
                  </Text>
                  <Ionicons
                    name={selected ? 'checkmark-circle' : 'add-circle-outline'}
                    size={16}
                    color={selected ? THEME.primary : THEME.textLight}
                  />
                </Pressable>
              );
            })}
          </View>

          <View style={styles.btnRow}>
            <Pressable
              style={[
                styles.primaryBtn,
                (!tabsDirty || draftTabs.length !== 4 || savingTabs) && { opacity: 0.5 },
              ]}
              disabled={!tabsDirty || draftTabs.length !== 4 || savingTabs}
              onPress={() => void handleSaveTabs()}
            >
              <Text style={styles.primaryBtnText}>
                {savingTabs ? 'Saving...' : 'Save 4 Tabs'}
              </Text>
            </Pressable>
            <Pressable style={styles.secondaryBtn} onPress={() => void handleResetTabs()}>
              <Text style={styles.secondaryBtnText}>Reset Default</Text>
            </Pressable>
          </View>
        </View>
      ) : null}

      {/* Store Switcher */}
      <View style={styles.card}>
        <Text style={styles.sectionTitle}>Active Store ({stores.length})</Text>
        {stores.map((s) => {
          const isSelected = s.id === activeStoreId;
          return (
            <Pressable
              key={s.id}
              onPress={() => void setActiveStoreId(s.id)}
              style={[styles.storeRow, isSelected && styles.storeRowSelected]}
            >
              <View style={{ flex: 1 }}>
                <Text style={styles.storeName}>{s.name}</Text>
                <Text style={styles.storeRole}>
                  {s.role.toUpperCase()} · {s.status}
                </Text>
              </View>
              {isSelected ? (
                <Ionicons name="checkmark-circle" size={22} color={THEME.primary} />
              ) : (
                <Ionicons name="ellipse-outline" size={22} color="#cbd5e1" />
              )}
            </Pressable>
          );
        })}
      </View>

      {/* API Endpoint Config */}
      <View style={styles.card}>
        <Text style={styles.sectionTitle}>Backend Server URL</Text>
        <Text style={styles.helper}>
          Point to your Mac's LAN IP (http://192.168.x.x:8000) for Expo Go or your Azure HTTPS URL.
        </Text>
        <TextInput
          style={styles.input}
          value={apiUrl}
          onChangeText={setApiUrl}
          autoCapitalize="none"
          autoCorrect={false}
        />
        <View style={styles.btnRow}>
          <Pressable style={styles.secondaryBtn} onPress={handleSaveApiUrl}>
            <Text style={styles.secondaryBtnText}>Save URL</Text>
          </Pressable>
          <Pressable
            style={[styles.secondaryBtn, { backgroundColor: '#ecfdf5', borderColor: '#a7f3d0' }]}
            onPress={handleTestServer}
          >
            <Text style={[styles.secondaryBtnText, { color: '#047857' }]}>Test /healthz</Text>
          </Pressable>
        </View>
        {pingResult ? <Text style={styles.pingText}>{pingResult}</Text> : null}
      </View>

      {/* Sign Out */}
      <Pressable style={styles.logoutBtn} onPress={confirmLogout}>
        <Ionicons name="log-out-outline" size={18} color="#dc2626" />
        <Text style={styles.logoutText}>Sign Out</Text>
      </Pressable>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: THEME.bg },
  content: { padding: 16, gap: 14, paddingBottom: 36 },
  card: {
    backgroundColor: THEME.surface,
    borderRadius: 16,
    padding: 16,
    borderWidth: 1,
    borderColor: THEME.border,
    gap: 10,
    ...cardShadow,
  },
  titleRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  sectionTitle: { fontSize: 13, fontWeight: '700', color: '#64748b', textTransform: 'uppercase' },
  tabCounter: { fontSize: 12, fontWeight: '800', color: THEME.primary },
  userName: { fontSize: 18, fontWeight: '800', color: THEME.text },
  userEmail: { fontSize: 14, color: '#475569' },
  slotPreviewWrap: { gap: 7 },
  slotChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    backgroundColor: THEME.primaryLight,
    borderWidth: 1,
    borderColor: THEME.primaryBorder,
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 7,
  },
  slotIndex: {
    width: 18,
    height: 18,
    borderRadius: 9,
    backgroundColor: THEME.primary,
    color: '#ffffff',
    fontSize: 11,
    fontWeight: '800',
    textAlign: 'center',
    lineHeight: 18,
  },
  slotLabel: { flex: 1, fontSize: 13, fontWeight: '700', color: THEME.text },
  pageGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 2 },
  pageTile: {
    width: '48.5%',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    backgroundColor: THEME.surfaceMuted,
    borderWidth: 1,
    borderColor: THEME.border,
    borderRadius: 11,
    paddingHorizontal: 10,
    paddingVertical: 9,
  },
  pageTileSelected: { backgroundColor: THEME.primaryLight, borderColor: THEME.primaryBorder },
  pageTileText: { flex: 1, fontSize: 12.5, fontWeight: '600', color: THEME.textSecondary },
  pageTileTextSelected: { color: THEME.text, fontWeight: '700' },
  primaryBtn: {
    flex: 1.2,
    backgroundColor: THEME.primary,
    borderRadius: 10,
    paddingVertical: 10,
    alignItems: 'center',
  },
  primaryBtnText: { fontSize: 13, fontWeight: '700', color: '#ffffff' },
  storeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 12,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#e2e8f0',
    backgroundColor: '#f8fafc',
  },
  storeRowSelected: {
    borderColor: THEME.primary,
    backgroundColor: '#f0fdfa',
  },
  storeName: { fontSize: 15, fontWeight: '700', color: THEME.text },
  storeRole: { fontSize: 12, color: '#64748b', marginTop: 2 },
  helper: { fontSize: 12, color: '#64748b', lineHeight: 17 },
  input: {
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
  bulkHoursRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  hoursList: { gap: 8, marginTop: 2 },
  dayRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 4,
    borderBottomWidth: 1,
    borderBottomColor: '#f1f5f9',
  },
  dayLeft: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  dayLabel: { fontSize: 13, fontWeight: '700', color: THEME.text, width: 34 },
  dayInputs: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  timeInput: {
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 8,
    paddingHorizontal: 8,
    paddingVertical: 6,
    fontSize: 13,
    fontWeight: '600',
    color: THEME.text,
    width: 64,
    textAlign: 'center',
    backgroundColor: '#ffffff',
  },
  timeSep: { fontSize: 12, color: '#64748b', fontWeight: '600' },
  closedBadge: {
    fontSize: 12,
    fontWeight: '700',
    color: '#e11d48',
    backgroundColor: '#fff1f2',
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 6,
  },
  logoutBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    backgroundColor: '#fef2f2',
    borderWidth: 1,
    borderColor: '#fecaca',
    borderRadius: 14,
    paddingVertical: 14,
  },
  logoutText: { fontSize: 15, fontWeight: '700', color: '#dc2626' },
});
