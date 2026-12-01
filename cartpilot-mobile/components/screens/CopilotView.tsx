import { Ionicons } from '@expo/vector-icons';
import { useQuery } from '@tanstack/react-query';
import React, { ComponentRef, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Keyboard,
  KeyboardAvoidingView,
  LayoutChangeEvent,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { THEME, cardShadow } from '@/constants/theme';
import { hasRole, useStaffAuth } from '@/contexts/StaffAuthContext';
import { merchantApi } from '@/lib/api';

const TAB_BAR_HEIGHT = 62;

type TableData = {
  columns?: Array<string | { key: string; label?: string }>;
  rows?: Array<Record<string, any> | any[]>;
};

type ChatTurn = {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  bigValue?: string;
  table?: TableData;
  suggestions?: string[];
  meta?: string;
};

const OPS_STARTER_PROMPTS = [
  'Which items are running out of stock?',
  'Which items are out of stock right now?',
  'Summarize pending online orders',
  'Which batches are expiring soon?',
];

const MONEY_STARTER_PROMPTS = [
  'How are sales doing today?',
  'Which items are running out of stock?',
  'Show top selling items this week',
  'Summarize pending online orders',
];

function cleanMarkdown(text: string): string {
  return text
    .replace(/\*\*(.*?)\*\*/g, '$1')
    .replace(/__(.*?)__/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .trim();
}

export function CopilotView() {
  const { activeStoreId, activeStore } = useStaffAuth();
  const scrollRef = useRef<ComponentRef<typeof ScrollView>>(null);

  const { data: todayData } = useQuery({
    queryKey: ['today', activeStoreId],
    queryFn: () => merchantApi.getToday(activeStoreId!),
    enabled: !!activeStoreId,
    staleTime: 30_000,
  });
  const canSeeMoney = todayData?.viewer?.can_see_money ?? hasRole(activeStore?.role, 'manager');
  const starterPrompts = canSeeMoney ? MONEY_STARTER_PROMPTS : OPS_STARTER_PROMPTS;

  const [turns, setTurns] = useState<ChatTurn[]>([]);
  const [input, setInput] = useState('');
  const [conversationId, setConversationId] = useState<string | undefined>(undefined);
  const [sending, setSending] = useState(false);

  const baseHeightRef = useRef<number>(0);
  const currentHeightRef = useRef<number>(0);
  const [androidKeyboardOffset, setAndroidKeyboardOffset] = useState(0);

  const handleContainerLayout = (e: LayoutChangeEvent) => {
    const h = e.nativeEvent.layout.height;
    currentHeightRef.current = h;
    if (baseHeightRef.current === 0 || h > baseHeightRef.current) {
      baseHeightRef.current = h;
    }
  };

  useEffect(() => {
    if (Platform.OS !== 'android') return;

    const onShow = Keyboard.addListener('keyboardDidShow', (e) => {
      const kbHeight = e.endCoordinates?.height || 0;
      const shrankBy = Math.max(0, baseHeightRef.current - currentHeightRef.current);
      if (shrankBy < kbHeight * 0.4) {
        setAndroidKeyboardOffset(Math.max(0, kbHeight - TAB_BAR_HEIGHT + 8));
      } else {
        setAndroidKeyboardOffset(0);
      }
      setTimeout(() => scrollRef.current?.scrollToEnd({ animated: true }), 80);
    });

    const onHide = Keyboard.addListener('keyboardDidHide', () => {
      setAndroidKeyboardOffset(0);
    });

    return () => {
      onShow.remove();
      onHide.remove();
    };
  }, []);

  const scrollToBottom = () => {
    setTimeout(() => scrollRef.current?.scrollToEnd({ animated: true }), 100);
  };

  const resetChat = () => {
    setTurns([]);
    setConversationId(undefined);
    setInput('');
  };

  const sendQuestion = async (qText?: string) => {
    const q = (qText ?? input).trim();
    if (!q || !activeStoreId || sending) return;

    const userTurn: ChatTurn = { id: `u-${Date.now()}`, role: 'user', text: q };
    setTurns((prev) => [...prev, userTurn]);
    if (!qText) setInput('');
    setSending(true);
    scrollToBottom();

    try {
      const res = await merchantApi.askCopilot(activeStoreId, q, conversationId);
      if (res?.conversation_id) setConversationId(res.conversation_id);

      const rawAns = res?.answer;
      let bigValue: string | undefined;
      let bodyText = '';

      if (typeof rawAns === 'string') {
        bodyText = rawAns;
      } else if (rawAns && typeof rawAns === 'object') {
        if (rawAns.big_value) bigValue = String(rawAns.big_value);
        if (rawAns.text) bodyText = String(rawAns.text);
      } else if (typeof res?.reply === 'string') {
        bodyText = res.reply;
      } else if (typeof res?.message === 'string') {
        bodyText = res.message;
      }

      if (!bodyText && !bigValue) {
        bodyText = 'Here is what I found.';
      }

      const metaParts: string[] = [];
      if (typeof res?.how?.row_count === 'number') {
        metaParts.push(`${res.how.row_count} result${res.how.row_count === 1 ? '' : 's'}`);
      }
      if (typeof res?.how?.duration_ms === 'number') {
        metaParts.push(`${res.how.duration_ms} ms`);
      }

      setTurns((prev) => [
        ...prev,
        {
          id: `a-${Date.now()}`,
          role: 'assistant',
          text: cleanMarkdown(bodyText),
          bigValue,
          table: res?.table,
          suggestions: Array.isArray(res?.suggestions) ? res.suggestions : undefined,
          meta: metaParts.length ? metaParts.join(' · ') : undefined,
        },
      ]);
    } catch (err: any) {
      setTurns((prev) => [
        ...prev,
        {
          id: `e-${Date.now()}`,
          role: 'assistant',
          text: err?.message || 'Could not reach Copilot. Please check your connection.',
        },
      ]);
    } finally {
      setSending(false);
      scrollToBottom();
    }
  };

  const renderTable = (table: TableData) => {
    const cols = table.columns || [];
    const rows = (table.rows || []).slice(0, 12);
    if (!cols.length || !rows.length) return null;

    const normalizedCols = cols.map((c, idx) =>
      typeof c === 'string'
        ? { key: c, label: c }
        : { key: c.key || String(idx), label: c.label || c.key || String(idx) }
    );

    return (
      <ScrollView horizontal showsHorizontalScrollIndicator style={styles.tableScroll}>
        <View style={styles.tableBox}>
          <View style={styles.tableHeaderRow}>
            {normalizedCols.map((col) => (
              <Text key={col.key} style={styles.tableHeaderCell} numberOfLines={1}>
                {col.label}
              </Text>
            ))}
          </View>
          {rows.map((row, rIdx) => (
            <View
              key={rIdx}
              style={[styles.tableRow, rIdx % 2 === 1 && { backgroundColor: '#f8fafc' }]}
            >
              {normalizedCols.map((col, cIdx) => {
                const rawVal = Array.isArray(row) ? row[cIdx] : row[col.key];
                const display = rawVal == null ? '—' : String(rawVal);
                return (
                  <Text key={col.key} style={styles.tableCell} numberOfLines={2}>
                    {display}
                  </Text>
                );
              })}
            </View>
          ))}
        </View>
      </ScrollView>
    );
  };

  const isEmpty = turns.length === 0;

  return (
    <KeyboardAvoidingView
      style={styles.screen}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      keyboardVerticalOffset={Platform.OS === 'ios' ? 96 : 0}
      onLayout={handleContainerLayout}
    >
      {!isEmpty ? (
        <View style={styles.subHeader}>
          <Text style={styles.subHeaderTitle} numberOfLines={1}>
            {activeStore?.name || 'Store'} Copilot
          </Text>
          <Pressable onPress={resetChat} style={styles.newChatBtn}>
            <Ionicons name="add" size={16} color={THEME.primary} />
            <Text style={styles.newChatText}>New chat</Text>
          </Pressable>
        </View>
      ) : null}

      <ScrollView
        ref={scrollRef}
        style={{ flex: 1 }}
        contentContainerStyle={[styles.chatContent, isEmpty && styles.emptyCenterContent]}
        keyboardShouldPersistTaps="handled"
        onContentSizeChange={() => {
          if (!isEmpty) scrollRef.current?.scrollToEnd({ animated: true });
        }}
      >
        {isEmpty ? (
          <View style={styles.heroBox}>
            <View style={styles.heroIcon}>
              <Ionicons name="sparkles" size={26} color={THEME.primary} />
            </View>
            <Text style={styles.heroTitle}>Ask anything about your store</Text>
            <Text style={styles.heroSub}>
              {canSeeMoney
                ? `Get instant answers on sales, low stock, bills, and online orders for ${activeStore?.name || 'your shop'}.`
                : `Get instant answers on stock levels, expiry dates, and online orders for ${activeStore?.name || 'your shop'}.`}
            </Text>

            <View style={styles.starterGrid}>
              {starterPrompts.map((prompt) => (
                <Pressable
                  key={prompt}
                  onPress={() => void sendQuestion(prompt)}
                  style={({ pressed }) => [styles.starterChip, pressed && styles.starterChipPressed]}
                >
                  <Ionicons name="sparkles-outline" size={15} color={THEME.primary} />
                  <Text style={styles.starterText}>{prompt}</Text>
                </Pressable>
              ))}
            </View>
          </View>
        ) : (
          turns.map((turn) => {
            if (turn.role === 'user') {
              return (
                <View key={turn.id} style={styles.userRow}>
                  <View style={styles.userPill}>
                    <Text style={styles.userText}>{turn.text}</Text>
                  </View>
                </View>
              );
            }

            return (
              <View key={turn.id} style={styles.assistantTurn}>
                <View style={styles.assistantHeader}>
                  <View style={styles.miniSparkle}>
                    <Ionicons name="sparkles" size={13} color={THEME.primary} />
                  </View>
                  <Text style={styles.assistantLabel}>CartPilot Copilot</Text>
                </View>

                {turn.bigValue ? (
                  <View style={styles.bigValueCard}>
                    <Text style={styles.bigValueText}>{turn.bigValue}</Text>
                  </View>
                ) : null}

                {turn.text ? <Text style={styles.assistantText}>{turn.text}</Text> : null}

                {turn.table ? renderTable(turn.table) : null}

                {turn.meta ? <Text style={styles.metaText}>{turn.meta}</Text> : null}

                {turn.suggestions && turn.suggestions.length > 0 ? (
                  <View style={styles.suggestionsWrap}>
                    {turn.suggestions.slice(0, 4).map((s) => (
                      <Pressable
                        key={s}
                        onPress={() => void sendQuestion(s)}
                        style={styles.suggestionPill}
                      >
                        <Text style={styles.suggestionText}>{s}</Text>
                      </Pressable>
                    ))}
                  </View>
                ) : null}
              </View>
            );
          })
        )}

        {sending ? (
          <View style={styles.thinkingRow}>
            <ActivityIndicator size="small" color={THEME.primary} />
            <Text style={styles.thinkingText}>Analyzing store data...</Text>
          </View>
        ) : null}
      </ScrollView>

      <View style={[styles.composerWrap, { marginBottom: androidKeyboardOffset }]}>
        <View style={styles.composerBox}>
          <TextInput
            style={styles.input}
            placeholder="Ask about sales, items, stock, orders…"
            placeholderTextColor={THEME.textLight}
            value={input}
            onChangeText={setInput}
            multiline
            maxLength={500}
            onFocus={scrollToBottom}
          />
          <Pressable
            onPress={() => void sendQuestion()}
            disabled={sending || !input.trim()}
            style={[
              styles.sendBtn,
              (!input.trim() || sending) && { backgroundColor: '#e2e8f0' },
            ]}
          >
            <Ionicons
              name="arrow-up"
              size={18}
              color={!input.trim() || sending ? '#94a3b8' : '#ffffff'}
            />
          </Pressable>
        </View>
      </View>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: THEME.surface },
  subHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderBottomColor: THEME.borderSubtle,
    backgroundColor: THEME.surface,
  },
  subHeaderTitle: { fontSize: 13, fontWeight: '700', color: THEME.textMuted },
  newChatBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: THEME.primaryLight,
    borderWidth: 1,
    borderColor: THEME.primaryBorder,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
  },
  newChatText: { fontSize: 12, fontWeight: '700', color: THEME.primary },
  chatContent: { padding: 16, gap: 18, paddingBottom: 24 },
  emptyCenterContent: { flexGrow: 1, justifyContent: 'center' },
  heroBox: { alignItems: 'center', paddingVertical: 12, gap: 10 },
  heroIcon: {
    width: 54,
    height: 54,
    borderRadius: 18,
    backgroundColor: THEME.primaryLight,
    borderWidth: 1,
    borderColor: THEME.primaryBorder,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 4,
  },
  heroTitle: {
    fontSize: 22,
    fontWeight: '800',
    color: THEME.text,
    textAlign: 'center',
    letterSpacing: -0.3,
  },
  heroSub: {
    fontSize: 13.5,
    color: THEME.textMuted,
    textAlign: 'center',
    lineHeight: 20,
    maxWidth: 320,
  },
  starterGrid: { width: '100%', gap: 8, marginTop: 12 },
  starterChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: THEME.surfaceMuted,
    borderWidth: 1,
    borderColor: THEME.border,
    borderRadius: 14,
    paddingHorizontal: 14,
    paddingVertical: 12,
  },
  starterChipPressed: { backgroundColor: THEME.primaryLight, borderColor: THEME.primaryBorder },
  starterText: { fontSize: 13.5, fontWeight: '600', color: THEME.textSecondary, flex: 1 },
  userRow: { alignItems: 'flex-end' },
  userPill: {
    backgroundColor: THEME.primary,
    borderRadius: 18,
    borderBottomRightRadius: 4,
    paddingHorizontal: 15,
    paddingVertical: 10,
    maxWidth: '85%',
  },
  userText: { color: '#ffffff', fontSize: 14.5, lineHeight: 20, fontWeight: '500' },
  assistantTurn: { gap: 10, paddingBottom: 6, borderBottomWidth: 1, borderBottomColor: '#f1f5f9' },
  assistantHeader: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  miniSparkle: {
    width: 24,
    height: 24,
    borderRadius: 8,
    backgroundColor: THEME.primaryLight,
    alignItems: 'center',
    justifyContent: 'center',
  },
  assistantLabel: { fontSize: 12, fontWeight: '700', color: THEME.textMuted },
  bigValueCard: {
    backgroundColor: THEME.surfaceMuted,
    borderWidth: 1,
    borderColor: THEME.border,
    borderRadius: 14,
    paddingHorizontal: 14,
    paddingVertical: 12,
    alignSelf: 'flex-start',
  },
  bigValueText: { fontSize: 26, fontWeight: '800', color: THEME.text, letterSpacing: -0.5 },
  assistantText: { fontSize: 14.5, color: THEME.text, lineHeight: 22 },
  tableScroll: { marginTop: 2 },
  tableBox: {
    borderWidth: 1,
    borderColor: THEME.border,
    borderRadius: 12,
    overflow: 'hidden',
    backgroundColor: THEME.surface,
  },
  tableHeaderRow: {
    flexDirection: 'row',
    backgroundColor: THEME.surfaceMuted,
    borderBottomWidth: 1,
    borderBottomColor: THEME.border,
  },
  tableHeaderCell: {
    width: 115,
    paddingHorizontal: 10,
    paddingVertical: 8,
    fontSize: 11.5,
    fontWeight: '700',
    color: THEME.textSecondary,
  },
  tableRow: { flexDirection: 'row', borderBottomWidth: 1, borderBottomColor: '#f1f5f9' },
  tableCell: {
    width: 115,
    paddingHorizontal: 10,
    paddingVertical: 8,
    fontSize: 12.5,
    color: THEME.text,
  },
  metaText: { fontSize: 11, color: THEME.textLight, fontWeight: '500' },
  suggestionsWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 2 },
  suggestionPill: {
    backgroundColor: THEME.surfaceMuted,
    borderWidth: 1,
    borderColor: THEME.border,
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  suggestionText: { fontSize: 12, fontWeight: '600', color: THEME.textSecondary },
  thinkingRow: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 6 },
  thinkingText: { fontSize: 13, color: THEME.textMuted, fontWeight: '500' },
  composerWrap: {
    paddingHorizontal: 12,
    paddingTop: 8,
    paddingBottom: 10,
    backgroundColor: THEME.surface,
    borderTopWidth: 1,
    borderTopColor: THEME.borderSubtle,
  },
  composerBox: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: 8,
    backgroundColor: THEME.surface,
    borderWidth: 1.5,
    borderColor: '#cbd5e1',
    borderRadius: 22,
    paddingLeft: 16,
    paddingRight: 6,
    paddingVertical: 6,
    ...cardShadow,
  },
  input: {
    flex: 1,
    fontSize: 15,
    color: THEME.text,
    maxHeight: 110,
    paddingTop: Platform.OS === 'ios' ? 7 : 5,
    paddingBottom: Platform.OS === 'ios' ? 7 : 5,
    lineHeight: 20,
  },
  sendBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: THEME.primary,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
