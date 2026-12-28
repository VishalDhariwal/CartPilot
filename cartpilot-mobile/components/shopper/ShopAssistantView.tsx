import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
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
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ProductCard } from '@/components/shopper/ProductCard';
import { THEME, cardShadow } from '@/constants/theme';
import { CartItem, useCart } from '@/contexts/CartContext';
import { useCustomerAuth } from '@/contexts/CustomerAuthContext';
import { useCustomerLocation } from '@/contexts/LocationContext';
import { AssistantBlock, shopperApi } from '@/lib/shopperApi';
import {
  availablePacksFor,
  formatINR,
  isLoose,
  packLabel,
  packPricePaise,
} from '@/lib/shopperFormat';

const TAB_BAR_HEIGHT = 62;

type ChatMessage = {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  blocks?: AssistantBlock[];
};

const STARTER_PROMPTS = [
  'Ingredients for Paneer Butter Masala',
  'Breakfast essentials under ₹250',
  'Healthy snacks and cold drinks',
  'Weekly dal, rice and cooking oil',
];

export function ShopAssistantView() {
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { isAuthenticated } = useCustomerAuth();
  const { location, selectedStore } = useCustomerLocation();
  const { cart, replaceItems } = useCart();
  const scrollRef = useRef<ComponentRef<typeof ScrollView>>(null);

  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);

  const baseHeightRef = useRef(0);
  const currentHeightRef = useRef(0);
  const [androidOffset, setAndroidOffset] = useState(0);

  const handleLayout = (e: LayoutChangeEvent) => {
    const h = e.nativeEvent.layout.height;
    currentHeightRef.current = h;
    if (baseHeightRef.current === 0 || h > baseHeightRef.current) {
      baseHeightRef.current = h;
    }
  };

  useEffect(() => {
    if (Platform.OS !== 'android') return;
    const onShow = Keyboard.addListener('keyboardDidShow', (e) => {
      const kb = e.endCoordinates?.height || 0;
      const shrank = Math.max(0, baseHeightRef.current - currentHeightRef.current);
      setAndroidOffset(shrank < kb * 0.4 ? Math.max(0, kb - TAB_BAR_HEIGHT + 8) : 0);
      setTimeout(() => scrollRef.current?.scrollToEnd({ animated: true }), 80);
    });
    const onHide = Keyboard.addListener('keyboardDidHide', () => setAndroidOffset(0));
    return () => {
      onShow.remove();
      onHide.remove();
    };
  }, []);

  const sendMessage = async (textOverride?: string) => {
    const msg = (textOverride ?? input).trim();
    if (!msg || sending) return;

    const userMsg: ChatMessage = { id: `u-${Date.now()}`, role: 'user', text: msg };
    const nextHistory = [...messages, userMsg].map((m) => ({ role: m.role, content: m.text }));
    setMessages((prev) => [...prev, userMsg]);
    if (!textOverride) setInput('');
    setSending(true);
    setTimeout(() => scrollRef.current?.scrollToEnd({ animated: true }), 100);

    try {
      const res = await shopperApi.chatWithAssistant({
        message: msg,
        history: nextHistory.slice(-8),
        store_slug: selectedStore?.slug || null,
        lat: location.lat,
        lng: location.lng,
        cart: cart
          ? {
              store_slug: cart.storeSlug,
              items: cart.items.map((it) => ({ product_id: it.productId, qty: it.qty })),
            }
          : undefined,
      });

      setMessages((prev) => [
        ...prev,
        {
          id: `a-${Date.now()}`,
          role: 'assistant',
          text: res.reply || 'Here are some suggestions for you.',
          blocks: res.blocks || [],
        },
      ]);
    } catch (err: any) {
      setMessages((prev) => [
        ...prev,
        {
          id: `e-${Date.now()}`,
          role: 'assistant',
          text: err?.message || 'Could not reach CartPilot Assistant. Please try again.',
        },
      ]);
    } finally {
      setSending(false);
      setTimeout(() => scrollRef.current?.scrollToEnd({ animated: true }), 120);
    }
  };

  const applyProposedBasket = (block: Extract<AssistantBlock, { type: 'basket' }>) => {
    const cartItems: CartItem[] = [];
    for (const l of block.lines) {
      if (l.product.availability === 'out_of_stock') continue;
      const loose = isLoose(l.product.unit);
      const validPacks = loose
        ? availablePacksFor(l.product.pack_options, l.product.available_qty)
        : [];
      const chosenPack = loose ? validPacks[0] : undefined;
      if (loose && !chosenPack) continue;
      cartItems.push({
        productId: l.product.product_id,
        name: l.product.name || l.product.product_name || 'Item',
        brand: l.product.brand,
        pricePaise: chosenPack
          ? packPricePaise(chosenPack, l.product.price_paise, l.product.price_unit_qty || 1000)
          : l.product.price_paise,
        qty: l.qty || 1,
        packQty: chosenPack,
        packLabel: chosenPack ? packLabel(chosenPack, l.product.unit) : undefined,
        unit: l.product.unit,
        imageUrl: l.product.image_url || l.product.images?.[0],
      });
    }
    if (!cartItems.length) return;
    const ok = replaceItems({ slug: block.store_slug, name: block.store_name }, cartItems);
    if (ok) router.push('/cart' as any);
  };

  if (!isAuthenticated) {
    return (
      <View style={[styles.authGateScreen, { paddingTop: Math.max(insets.top, 6) }]}>
        <View style={styles.authGateCard}>
          <Ionicons name="sparkles-outline" size={44} color={THEME.primary} />
          <Text style={styles.authGateTitle}>Sign in to use CartPilot Assistant</Text>
          <Text style={styles.authGateSub}>
            Log in to your shopper account to plan baskets, find substitutes, and shop with AI help.
          </Text>
          <Pressable
            onPress={() => router.push('/shop-login' as any)}
            style={styles.authLoginBtn}
          >
            <Text style={styles.authLoginBtnText}>Log in</Text>
          </Pressable>
          <Pressable
            onPress={() => router.push('/shop-signup' as any)}
            style={styles.authSignupLink}
          >
            <Text style={styles.authSignupLinkText}>Create an account</Text>
          </Pressable>
        </View>
      </View>
    );
  }

  const isEmpty = messages.length === 0;

  return (
    <KeyboardAvoidingView
      style={[styles.screen, { paddingTop: Math.max(insets.top, 6) }]}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      keyboardVerticalOffset={Platform.OS === 'ios' ? 92 : 0}
      onLayout={handleLayout}
    >
      <View style={styles.headerBar}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <View style={styles.sparkIcon}>
            <Ionicons name="sparkles" size={16} color={THEME.primary} />
          </View>
          <View>
            <Text style={styles.headerTitle}>Shopping Assistant</Text>
            <Text style={styles.headerSub}>
              {selectedStore ? `Searching in ${selectedStore.name}` : `Near ${location.label}`}
            </Text>
          </View>
        </View>
        {!isEmpty ? (
          <Pressable onPress={() => setMessages([])} style={styles.newBtn}>
            <Text style={styles.newBtnText}>New chat</Text>
          </Pressable>
        ) : null}
      </View>

      <ScrollView
        ref={scrollRef}
        style={{ flex: 1 }}
        contentContainerStyle={[styles.chatContent, isEmpty && styles.emptyCenter]}
        keyboardShouldPersistTaps="handled"
      >
        {isEmpty ? (
          <View style={styles.heroBox}>
            <View style={styles.heroBadge}>
              <Ionicons name="sparkles" size={28} color={THEME.primary} />
            </View>
            <Text style={styles.heroTitle}>What are you cooking or shopping for?</Text>
            <Text style={styles.heroSub}>
              Ask for recipes, weekly groceries, or budget baskets from nearby kiranas.
            </Text>
            <View style={styles.promptsWrap}>
              {STARTER_PROMPTS.map((p) => (
                <Pressable key={p} onPress={() => void sendMessage(p)} style={styles.promptChip}>
                  <Ionicons name="sparkles-outline" size={14} color={THEME.primary} />
                  <Text style={styles.promptText}>{p}</Text>
                </Pressable>
              ))}
            </View>
          </View>
        ) : (
          messages.map((m) =>
            m.role === 'user' ? (
              <View key={m.id} style={styles.userRow}>
                <View style={styles.userBubble}>
                  <Text style={styles.userText}>{m.text}</Text>
                </View>
              </View>
            ) : (
              <View key={m.id} style={styles.assistantTurn}>
                <Text style={styles.assistantText}>{m.text}</Text>

                {(m.blocks || []).map((b, bIdx) => {
                  if (b.type === 'products' && b.items?.length) {
                    return (
                      <View key={bIdx} style={{ gap: 8 }}>
                        <Text style={styles.blockTitle}>{b.title}</Text>
                        <ScrollView
                          horizontal
                          showsHorizontalScrollIndicator={false}
                          contentContainerStyle={{ gap: 10 }}
                        >
                          {b.items.map((it) => (
                            <ProductCard key={`${it.store_id}-${it.product_id}`} item={it} compact />
                          ))}
                        </ScrollView>
                      </View>
                    );
                  }

                  if (b.type === 'basket') {
                    return (
                      <View key={bIdx} style={styles.basketCard}>
                        <View style={styles.basketHeader}>
                          <View>
                            <Text style={styles.basketTitle}>Suggested Basket</Text>
                            <Text style={styles.basketStore}>{b.store_name}</Text>
                          </View>
                          <Text style={styles.basketTotal}>{formatINR(b.subtotal_paise)}</Text>
                        </View>
                        {b.lines.slice(0, 6).map((l, idx) => {
                          const loose = isLoose(l.product.unit);
                          const pack = loose
                            ? availablePacksFor(l.product.pack_options, l.product.available_qty)[0]
                            : undefined;
                          const unitPrice = pack
                            ? packPricePaise(pack, l.product.price_paise, l.product.price_unit_qty || 1000)
                            : l.product.price_paise;
                          return (
                            <View key={idx} style={styles.basketLine}>
                              <Text style={styles.basketItemName} numberOfLines={1}>
                                {l.product.name || l.product.product_name}
                                {pack ? ` (${packLabel(pack, l.product.unit)})` : ''} × {l.qty}
                              </Text>
                              <Text style={styles.basketItemPrice}>
                                {formatINR(unitPrice * l.qty)}
                              </Text>
                            </View>
                          );
                        })}
                        <Pressable
                          onPress={() => applyProposedBasket(b)}
                          style={styles.applyBasketBtn}
                        >
                          <Ionicons name="bag-check-outline" size={16} color="#ffffff" />
                          <Text style={styles.applyBasketText}>Add Basket to Cart</Text>
                        </Pressable>
                      </View>
                    );
                  }

                  if (b.type === 'choices' && b.options?.length) {
                    return (
                      <View key={bIdx} style={styles.choicesWrap}>
                        {b.options.map((opt) => (
                          <Pressable
                            key={opt}
                            onPress={() => void sendMessage(opt)}
                            style={styles.choiceChip}
                          >
                            <Text style={styles.choiceText}>{opt}</Text>
                          </Pressable>
                        ))}
                      </View>
                    );
                  }

                  return null;
                })}
              </View>
            )
          )
        )}

        {sending ? (
          <View style={styles.thinkingRow}>
            <ActivityIndicator size="small" color={THEME.primary} />
            <Text style={styles.thinkingText}>Finding best local matches...</Text>
          </View>
        ) : null}
      </ScrollView>

      <View style={[styles.composerWrap, { marginBottom: androidOffset }]}>
        <View style={styles.composerBox}>
          <TextInput
            style={styles.input}
            placeholder="Ask for items, meals, or prices..."
            placeholderTextColor={THEME.textLight}
            value={input}
            onChangeText={setInput}
            multiline
            maxLength={400}
          />
          <Pressable
            onPress={() => void sendMessage()}
            disabled={sending || !input.trim()}
            style={[styles.sendBtn, (!input.trim() || sending) && { backgroundColor: '#e2e8f0' }]}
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
  headerBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 14,
    paddingBottom: 10,
    borderBottomWidth: 1,
    borderBottomColor: THEME.border,
  },
  sparkIcon: {
    width: 32,
    height: 32,
    borderRadius: 10,
    backgroundColor: THEME.primaryLight,
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerTitle: { fontSize: 15, fontWeight: '800', color: THEME.text },
  headerSub: { fontSize: 11.5, color: THEME.textMuted },
  newBtn: {
    backgroundColor: THEME.primaryLight,
    borderWidth: 1,
    borderColor: THEME.primaryBorder,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
  },
  newBtnText: { fontSize: 12, fontWeight: '700', color: THEME.primary },
  chatContent: { padding: 14, gap: 16, paddingBottom: 20 },
  emptyCenter: { flexGrow: 1, justifyContent: 'center' },
  heroBox: { alignItems: 'center', gap: 10 },
  heroBadge: {
    width: 56,
    height: 56,
    borderRadius: 18,
    backgroundColor: THEME.primaryLight,
    borderWidth: 1,
    borderColor: THEME.primaryBorder,
    alignItems: 'center',
    justifyContent: 'center',
  },
  heroTitle: { fontSize: 20, fontWeight: '800', color: THEME.text, textAlign: 'center' },
  heroSub: { fontSize: 13.5, color: THEME.textMuted, textAlign: 'center', maxWidth: 300 },
  promptsWrap: { width: '100%', gap: 8, marginTop: 10 },
  promptChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: THEME.surfaceMuted,
    borderWidth: 1,
    borderColor: THEME.border,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 11,
  },
  promptText: { fontSize: 13.5, fontWeight: '600', color: THEME.textSecondary, flex: 1 },
  userRow: { alignItems: 'flex-end' },
  userBubble: {
    backgroundColor: THEME.primary,
    borderRadius: 16,
    borderBottomRightRadius: 4,
    paddingHorizontal: 14,
    paddingVertical: 10,
    maxWidth: '85%',
  },
  userText: { color: '#ffffff', fontSize: 14, fontWeight: '500' },
  assistantTurn: { gap: 10 },
  assistantText: { fontSize: 14.5, color: THEME.text, lineHeight: 21 },
  blockTitle: { fontSize: 13, fontWeight: '800', color: THEME.textSecondary },
  basketCard: {
    backgroundColor: THEME.surfaceMuted,
    borderWidth: 1,
    borderColor: THEME.border,
    borderRadius: 16,
    padding: 14,
    gap: 8,
  },
  basketHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  basketTitle: { fontSize: 14, fontWeight: '800', color: THEME.text },
  basketStore: { fontSize: 12, color: THEME.primary, fontWeight: '600' },
  basketTotal: { fontSize: 18, fontWeight: '800', color: THEME.text },
  basketLine: { flexDirection: 'row', justifyContent: 'space-between', gap: 8 },
  basketItemName: { flex: 1, fontSize: 13, color: THEME.textSecondary },
  basketItemPrice: { fontSize: 13, fontWeight: '700', color: THEME.text },
  applyBasketBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    backgroundColor: THEME.primary,
    borderRadius: 11,
    paddingVertical: 11,
    marginTop: 4,
  },
  applyBasketText: { color: '#ffffff', fontSize: 13.5, fontWeight: '800' },
  choicesWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 7 },
  choiceChip: {
    backgroundColor: THEME.surfaceMuted,
    borderWidth: 1,
    borderColor: THEME.border,
    borderRadius: 10,
    paddingHorizontal: 11,
    paddingVertical: 7,
  },
  choiceText: { fontSize: 12.5, fontWeight: '600', color: THEME.textSecondary },
  thinkingRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  thinkingText: { fontSize: 13, color: THEME.textMuted },
  composerWrap: {
    paddingHorizontal: 12,
    paddingVertical: 8,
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
    paddingLeft: 14,
    paddingRight: 6,
    paddingVertical: 5,
    ...cardShadow,
  },
  input: {
    flex: 1,
    fontSize: 14.5,
    color: THEME.text,
    maxHeight: 100,
    paddingVertical: Platform.OS === 'ios' ? 7 : 5,
  },
  sendBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: THEME.primary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  authGateScreen: {
    flex: 1,
    backgroundColor: THEME.bg,
    justifyContent: 'center',
    padding: 24,
  },
  authGateCard: {
    backgroundColor: THEME.surface,
    borderRadius: 18,
    padding: 26,
    alignItems: 'center',
    gap: 10,
    borderWidth: 1,
    borderColor: THEME.border,
  },
  authGateTitle: {
    fontSize: 17,
    fontWeight: '800',
    color: THEME.text,
    textAlign: 'center',
  },
  authGateSub: {
    fontSize: 13,
    color: THEME.textMuted,
    textAlign: 'center',
    lineHeight: 19,
  },
  authLoginBtn: {
    marginTop: 6,
    backgroundColor: THEME.primary,
    paddingHorizontal: 24,
    paddingVertical: 11,
    borderRadius: 12,
  },
  authLoginBtnText: {
    color: '#ffffff',
    fontSize: 14,
    fontWeight: '800',
  },
  authSignupLink: {
    marginTop: 2,
    paddingVertical: 4,
  },
  authSignupLinkText: {
    color: THEME.primary,
    fontWeight: '700',
    fontSize: 13,
  },
});
