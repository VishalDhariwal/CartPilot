import { Ionicons } from '@expo/vector-icons';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from 'react-native';
import { MotionCard, ScalePressable } from '@/components/Motion';
import { CounterVisionModal, StagedVisionBillItem } from '@/components/vision/CounterVisionModal';
import { UpiQrSvg } from '@/components/vision/UpiQrSvg';
import { THEME, cardShadow } from '@/constants/theme';
import { useStaffAuth } from '@/contexts/StaffAuthContext';
import { merchantApi } from '@/lib/api';
import { formatQty, formatRupees } from '@/lib/format';

type PaymentMode = 'cash' | 'upi' | 'card';

type CartLine = {
  lineId: string;
  productId: string;
  name: string;
  brand?: string;
  sku?: string;
  unit: string; // 'piece' | 'g' | 'kg' | 'ml' | 'l'
  pricePaise: number;
  priceUnitQty: number;
  qty: number; // pieces, grams, or ml
  enteredAs: 'qty' | 'weight';
  lineTotalPaise: number;
  needsReview?: boolean;
  confidence?: number;
  doubtReason?: string | null;
};

type HeldBill = {
  id: string;
  heldAt: string;
  items: CartLine[];
  discountRupees: string;
  totalPaise: number;
};

const QUICK_WEIGHTS = [100, 250, 500, 1000, 2000];

function newId(prefix = 'line'): string {
  if (typeof globalThis.crypto !== 'undefined' && typeof globalThis.crypto.randomUUID === 'function') {
    return `${prefix}-${globalThis.crypto.randomUUID()}`;
  }
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function calcLineTotal(qty: number, pricePaise: number, unitQty: number): number {
  return Math.round((qty * pricePaise) / Math.max(1, unitQty));
}

function roundToRupee(paise: number): number {
  return Math.round(paise / 100) * 100;
}

export function BillingView() {
  const { activeStoreId, stores } = useStaffAuth();
  const queryClient = useQueryClient();
  const activeStoreName = stores.find((s) => s.id === activeStoreId)?.name || 'CartPilot Store';

  const [query, setQuery] = useState('');
  const [searchResults, setSearchResults] = useState<any[]>([]);
  const [searching, setSearching] = useState(false);

  const [cart, setCart] = useState<CartLine[]>([]);
  const [heldBills, setHeldBills] = useState<HeldBill[]>([]);
  const [heldModalOpen, setHeldModalOpen] = useState(false);

  const [discountRupees, setDiscountRupees] = useState('');
  const [paymentMode, setPaymentMode] = useState<PaymentMode>('cash');
  const [upiConfirmed, setUpiConfirmed] = useState(false);
  const [upiRef, setUpiRef] = useState('');
  const [submitting, setSubmitting] = useState(false);

  // Loose-item modal state
  const [weighProduct, setWeighProduct] = useState<any | null>(null);
  const [weighValue, setWeighValue] = useState('500');
  const [visionModalOpen, setVisionModalOpen] = useState(false);

  // Quote & Completed bill receipt modal
  const [serverQuote, setServerQuote] = useState<any | null>(null);
  const [receiptSale, setReceiptSale] = useState<any | null>(null);

  const searchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const { data: posConfig } = useQuery({
    queryKey: ['pos-config', activeStoreId],
    queryFn: () => merchantApi.posGetConfig(activeStoreId!),
    enabled: !!activeStoreId,
  });

  // Debounced lookup ONLY when query is non-empty (no suggestions shown when empty)
  useEffect(() => {
    if (searchTimerRef.current) clearTimeout(searchTimerRef.current);
    const trimmed = query.trim();
    if (!trimmed || !activeStoreId) {
      setSearchResults([]);
      setSearching(false);
      return;
    }

    setSearching(true);
    searchTimerRef.current = setTimeout(async () => {
      try {
        const res = await merchantApi.posLookup(activeStoreId, { q: trimmed });
        const list = res?.results ?? res?.items ?? (Array.isArray(res) ? res : []);
        setSearchResults(list);
      } catch {
        setSearchResults([]);
      } finally {
        setSearching(false);
      }
    }, 220);

    return () => {
      if (searchTimerRef.current) clearTimeout(searchTimerRef.current);
    };
  }, [query, activeStoreId]);

  const localItemsTotal = useMemo(
    () => cart.reduce((sum, l) => sum + l.lineTotalPaise, 0),
    [cart]
  );

  const discountPaise = useMemo(() => {
    const val = parseFloat(discountRupees);
    if (!Number.isFinite(val) || val <= 0) return 0;
    return Math.min(localItemsTotal, Math.round(val * 100));
  }, [discountRupees, localItemsTotal]);

  const localNet = Math.max(0, localItemsTotal - discountPaise);

  // Sync live quote from backend when cart or discount changes
  useEffect(() => {
    if (!activeStoreId || cart.length === 0) {
      setServerQuote(null);
      return;
    }
    const timer = setTimeout(async () => {
      try {
        const res = await merchantApi.posQuote(activeStoreId, {
          items: cart.map((l) => ({
            product_id: l.productId,
            qty: l.qty,
            unit_price_paise: l.pricePaise,
            entered_as: l.enteredAs,
          })),
          discount_paise: discountPaise,
        });
        setServerQuote(res?.bill || null);
      } catch {
        setServerQuote(null);
      }
    }, 250);
    return () => clearTimeout(timer);
  }, [activeStoreId, cart, discountPaise]);

  const billItemsTotal = serverQuote?.items_total_paise ?? localItemsTotal;
  const billDiscount = serverQuote?.discount_paise ?? discountPaise;
  const billTotal = serverQuote?.total_paise ?? roundToRupee(localNet);
  const billRoundOff = serverQuote?.round_off_paise ?? billTotal - Math.max(0, billItemsTotal - billDiscount);

  const handleBarcodeOrSubmit = async () => {
    const trimmed = query.trim();
    if (!trimmed || !activeStoreId) return;
    const isBarcode = /^\d{6,14}$/.test(trimmed);
    if (isBarcode) {
      try {
        const res = await merchantApi.posLookup(activeStoreId, { ean: trimmed });
        const list = res?.results ?? res?.items ?? [];
        if (list.length > 0) {
          selectProduct(list[0]);
          return;
        }
      } catch {
        // Fall through to showing search results
      }
    }
    if (searchResults.length === 1) {
      selectProduct(searchResults[0]);
    }
  };

  const selectProduct = (product: any) => {
    setQuery('');
    setSearchResults([]);

    const unit = product.unit || 'piece';
    if (unit !== 'piece') {
      setWeighProduct(product);
      const presets: number[] =
        Array.isArray(product.quick_weights) && product.quick_weights.length
          ? product.quick_weights
          : QUICK_WEIGHTS;
      setWeighValue(String(presets.includes(500) ? 500 : presets[0]));
      return;
    }

    const pricePaise = Number(product.price_paise || 0);
    const unitQty = Number(product.price_unit_qty || 1);
    setCart((prev) => {
      const existing = prev.find((l) => l.productId === product.product_id && l.unit === 'piece');
      if (existing) {
        return prev.map((l) =>
          l.lineId === existing.lineId
            ? {
                ...l,
                qty: l.qty + 1,
                lineTotalPaise: calcLineTotal(l.qty + 1, l.pricePaise, l.priceUnitQty),
              }
            : l
        );
      }
      return [
        ...prev,
        {
          lineId: newId('line'),
          productId: product.product_id,
          name: product.name,
          brand: product.brand,
          sku: product.sku,
          unit: 'piece',
          pricePaise,
          priceUnitQty: unitQty,
          qty: 1,
          enteredAs: 'qty',
          lineTotalPaise: calcLineTotal(1, pricePaise, unitQty),
        },
      ];
    });
  };

  const confirmWeightAdd = () => {
    if (!weighProduct) return;
    const grams = Math.max(1, Math.round(Number(weighValue) || 0));
    const pricePaise = Number(weighProduct.price_paise || 0);
    const unitQty = Number(weighProduct.price_unit_qty || 1000);
    setCart((prev) => [
      ...prev,
      {
        lineId: newId('wt'),
        productId: weighProduct.product_id,
        name: weighProduct.name,
        brand: weighProduct.brand,
        sku: weighProduct.sku,
        unit: weighProduct.unit || 'g',
        pricePaise,
        priceUnitQty: unitQty,
        qty: grams,
        enteredAs: 'weight',
        lineTotalPaise: calcLineTotal(grams, pricePaise, unitQty),
      },
    ]);
    setWeighProduct(null);
  };

  const updateLineQty = (lineId: string, delta: number) => {
    setCart((prev) =>
      prev
        .map((l) => {
          if (l.lineId !== lineId) return l;
          const step = l.unit === 'piece' ? 1 : 50;
          const nextQty = l.qty + delta * step;
          if (nextQty <= 0) return null;
          return {
            ...l,
            qty: nextQty,
            lineTotalPaise: calcLineTotal(nextQty, l.pricePaise, l.priceUnitQty),
          };
        })
        .filter(Boolean) as CartLine[]
    );
  };

  const removeLine = (lineId: string) => {
    setCart((prev) => prev.filter((l) => l.lineId !== lineId));
  };

  const confirmLineReview = (lineId: string) => {
    setCart((prev) =>
      prev.map((l) => (l.lineId === lineId ? { ...l, needsReview: false, doubtReason: null } : l))
    );
  };

  const applyVisionItems = (staged: StagedVisionBillItem[]) => {
    setCart((prev) => {
      const next = [...prev];
      for (const s of staged) {
        const p = s.product;
        const unit = String(p.unit || 'piece');
        const pricePaise = Number(p.price_paise || 0);
        const unitQty = Number(p.price_unit_qty || (unit === 'piece' ? 1 : 1000));
        if (unit === 'piece' && !s.needsReview) {
          const existingIdx = next.findIndex((l) => l.productId === p.product_id && l.unit === 'piece' && !l.needsReview);
          if (existingIdx >= 0) {
            const ex = next[existingIdx];
            const newQty = ex.qty + s.qty;
            next[existingIdx] = {
              ...ex,
              qty: newQty,
              lineTotalPaise: calcLineTotal(newQty, ex.pricePaise, ex.priceUnitQty),
            };
            continue;
          }
        }
        next.push({
          lineId: newId('vis'),
          productId: p.product_id,
          name: p.name,
          brand: p.brand,
          sku: p.sku,
          unit,
          pricePaise,
          priceUnitQty: unitQty,
          qty: s.qty,
          enteredAs: s.enteredAs,
          lineTotalPaise: calcLineTotal(s.qty, pricePaise, unitQty),
          needsReview: s.needsReview,
          confidence: s.confidence,
          doubtReason: s.doubtReason,
        });
      }
      return next;
    });
  };

  const resetBill = () => {
    setCart([]);
    setDiscountRupees('');
    setUpiConfirmed(false);
    setUpiRef('');
    setServerQuote(null);
  };

  const handleHoldBill = () => {
    if (cart.length === 0) return;
    setHeldBills((prev) => [
      {
        id: newId('hold'),
        heldAt: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
        items: cart,
        discountRupees,
        totalPaise: billTotal,
      },
      ...prev,
    ]);
    resetBill();
  };

  const resumeHeldBill = (held: HeldBill) => {
    if (cart.length > 0) {
      Alert.alert(
        'Replace Current Bill?',
        'Resuming this held bill will replace items currently on screen.',
        [
          { text: 'Cancel', style: 'cancel' },
          {
            text: 'Resume',
            onPress: () => {
              setCart(held.items);
              setDiscountRupees(held.discountRupees);
              setHeldBills((prev) => prev.filter((h) => h.id !== held.id));
              setHeldModalOpen(false);
            },
          },
        ]
      );
      return;
    }
    setCart(held.items);
    setDiscountRupees(held.discountRupees);
    setHeldBills((prev) => prev.filter((h) => h.id !== held.id));
    setHeldModalOpen(false);
  };

  const executeSaleSubmission = async () => {
    if (!activeStoreId || cart.length === 0 || submitting) return;
    setSubmitting(true);
    try {
      const clientTxnId = newId('pos');
      const res = await merchantApi.createPosSale(activeStoreId, {
        client_txn_id: clientTxnId,
        payment_mode: paymentMode,
        discount_paise: billDiscount,
        expected_total_paise: billTotal,
        upi_confirmed: paymentMode === 'upi' ? upiConfirmed : false,
        payment_ref: paymentMode === 'upi' ? upiRef.trim() || undefined : undefined,
        items: cart.map((l) => ({
          product_id: l.productId,
          qty: l.qty,
          unit_price_paise: l.pricePaise,
          entered_as: l.enteredAs,
        })),
      });

      const sale = res?.sale || {
        bill_number: `#${clientTxnId.slice(-6).toUpperCase()}`,
        total_paise: billTotal,
        payment_mode: paymentMode,
        items: cart.map((l) => ({
          product_name: l.name,
          qty: l.qty,
          unit: l.unit,
          line_total_paise: l.lineTotalPaise,
        })),
      };

      setReceiptSale(sale);
      resetBill();
      void queryClient.invalidateQueries({ queryKey: ['today', activeStoreId] });
      void queryClient.invalidateQueries({ queryKey: ['pos-sales', activeStoreId] });
      void queryClient.invalidateQueries({ queryKey: ['money-sales', activeStoreId] });
      void queryClient.invalidateQueries({ queryKey: ['stock', activeStoreId] });
    } catch (err: any) {
      Alert.alert('Billing Failed', err?.message || 'Could not complete counter bill.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleCompleteSale = async () => {
    if (!activeStoreId || cart.length === 0 || submitting) return;
    if (paymentMode === 'upi' && !upiConfirmed) {
      Alert.alert('Confirm UPI Payment', 'Please toggle "UPI payment received" before completing.');
      return;
    }
    const unconfirmed = cart.filter((l) => l.needsReview).length;
    if (unconfirmed > 0) {
      Alert.alert(
        'Review Highlighted Items',
        `${unconfirmed} scanned item${unconfirmed === 1 ? ' has' : 's have'} low confidence and ${unconfirmed === 1 ? 'is' : 'are'} highlighted in yellow. Complete anyway?`,
        [
          { text: 'Review First', style: 'cancel' },
          { text: 'Complete Bill', onPress: () => void executeSaleSubmission() },
        ]
      );
      return;
    }
    await executeSaleSubmission();
  };

  const weighUnitLabel = weighProduct?.unit === 'ml' || weighProduct?.unit === 'l' ? 'ml' : 'g';
  const weighPresets: number[] =
    weighProduct && Array.isArray(weighProduct.quick_weights) && weighProduct.quick_weights.length
      ? weighProduct.quick_weights
      : QUICK_WEIGHTS;

  return (
    <KeyboardAvoidingView
      style={styles.screen}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      {/* Top Search & Action Bar */}
      <View style={styles.topPanel}>
        <View style={styles.searchBarRow}>
          <View style={styles.searchWrap}>
            <Ionicons name="barcode-outline" size={19} color={THEME.primary} />
            <TextInput
              style={styles.searchInput}
              placeholder="Search item, SKU or scan barcode..."
              placeholderTextColor={THEME.textLight}
              value={query}
              onChangeText={setQuery}
              onSubmitEditing={() => void handleBarcodeOrSubmit()}
              returnKeyType="search"
              autoCorrect={false}
            />
            {searching ? (
              <ActivityIndicator size="small" color={THEME.primary} />
            ) : query ? (
              <Pressable onPress={() => setQuery('')} hitSlop={8}>
                <Ionicons name="close-circle" size={18} color={THEME.textLight} />
              </Pressable>
            ) : null}
          </View>

          <Pressable
            onPress={() => setVisionModalOpen(true)}
            style={styles.scanCamBtn}
          >
            <Ionicons name="camera-outline" size={18} color="#ffffff" />
            <Text style={styles.scanCamText}>Scan</Text>
          </Pressable>

          {heldBills.length > 0 ? (
            <Pressable style={styles.heldBadgeBtn} onPress={() => setHeldModalOpen(true)}>
              <Ionicons name="pause-circle-outline" size={16} color="#b45309" />
              <Text style={styles.heldBadgeText}>Held ({heldBills.length})</Text>
            </Pressable>
          ) : null}
        </View>

        {/* Toolbar strip */}
        <View style={styles.actionStrip}>
          <Text style={styles.billCountText}>
            {cart.length === 0
              ? 'Counter POS · Ready'
              : `${cart.length} line${cart.length === 1 ? '' : 's'} in bill`}
          </Text>
          {cart.length > 0 ? (
            <View style={{ flexDirection: 'row', gap: 10 }}>
              <Pressable onPress={handleHoldBill} style={styles.miniActionBtn}>
                <Ionicons name="pause-outline" size={13} color={THEME.textSecondary} />
                <Text style={styles.miniActionText}>Hold</Text>
              </Pressable>
              <Pressable
                onPress={() =>
                  Alert.alert('Clear Bill?', 'Remove all items from current bill?', [
                    { text: 'Cancel', style: 'cancel' },
                    { text: 'Clear', style: 'destructive', onPress: resetBill },
                  ])
                }
                style={[styles.miniActionBtn, { borderColor: THEME.dangerBorder }]}
              >
                <Ionicons name="trash-outline" size={13} color={THEME.danger} />
                <Text style={[styles.miniActionText, { color: THEME.danger }]}>Clear</Text>
              </Pressable>
            </View>
          ) : null}
        </View>
      </View>

      {/* Live Search Dropdown ONLY while typing (zero suggestions upfront) */}
      {query.trim().length > 0 ? (
        <View style={styles.resultsPanel}>
          <ScrollView keyboardShouldPersistTaps="handled" style={{ maxHeight: 280 }}>
            {searchResults.length === 0 && !searching ? (
              <View style={styles.noResultRow}>
                <Text style={styles.noResultText}>No matching items found for "{query.trim()}"</Text>
              </View>
            ) : (
              searchResults.map((item) => {
                const stockLeft = Number(item.on_hand ?? 0);
                return (
                  <Pressable
                    key={item.product_id}
                    onPress={() => selectProduct(item)}
                    style={({ pressed }) => [
                      styles.resultRow,
                      pressed && { backgroundColor: THEME.primaryLight },
                    ]}
                  >
                    <View style={{ flex: 1, marginRight: 10 }}>
                      <Text style={styles.resultName} numberOfLines={1}>
                        {item.name}
                      </Text>
                      <Text style={styles.resultMeta}>
                        {[item.brand, item.unit !== 'piece' ? `Loose (${item.unit})` : 'Pack']
                          .filter(Boolean)
                          .join(' · ')}{' '}
                        · Stock: {formatQty(stockLeft, item.unit)}
                      </Text>
                    </View>
                    <View style={{ alignItems: 'flex-end' }}>
                      <Text style={styles.resultPrice}>{formatRupees(item.price_paise)}</Text>
                      {item.unit && item.unit !== 'piece' ? (
                        <Text style={styles.unitTag}>
                          per {formatQty(item.price_unit_qty || 1000, item.unit)}
                        </Text>
                      ) : null}
                    </View>
                  </Pressable>
                );
              })
            )}
          </ScrollView>
        </View>
      ) : null}

      {/* Main Content: Empty State OR Web-style Bill Table */}
      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={[
          styles.bodyContent,
          cart.length === 0 && styles.emptyScrollContainer,
        ]}
        keyboardShouldPersistTaps="handled"
      >
        {cart.length === 0 ? (
          <View style={styles.emptyBillCard}>
            <View style={styles.emptyIconCircle}>
              <Ionicons name="receipt-outline" size={30} color={THEME.primary} />
            </View>
            <Text style={styles.emptyTitle}>Bill is empty</Text>
            <Text style={styles.emptySubtitle}>
              Search by item name, scan a barcode, or snap a photo of items placed on the counter.
            </Text>
            <Pressable
              onPress={() => setVisionModalOpen(true)}
              style={styles.emptyScanBtn}
            >
              <Ionicons name="camera" size={17} color="#ffffff" />
              <Text style={styles.emptyScanBtnText}>Scan Counter Items</Text>
            </Pressable>
          </View>
        ) : (
          <MotionCard style={styles.tableCard}>
            {/* Table Header */}
            <View style={styles.tableHeader}>
              <Text style={[styles.th, { flex: 1.9 }]}>Item</Text>
              <Text style={[styles.th, { width: 88, textAlign: 'center' }]}>Qty</Text>
              <Text style={[styles.th, { width: 72, textAlign: 'right' }]}>Amount</Text>
              <View style={{ width: 26 }} />
            </View>

            {/* Table Rows */}
            {cart.map((line, idx) => (
              <View
                key={line.lineId}
                style={[
                  styles.tableRow,
                  idx % 2 === 1 && { backgroundColor: '#f8fafc' },
                  line.needsReview && styles.tableRowDoubt,
                ]}
              >
                <View style={{ flex: 1.9, paddingRight: 6 }}>
                  <Text style={styles.tdName} numberOfLines={2}>
                    {line.name}
                  </Text>
                  <Text style={styles.tdRate}>
                    {formatRupees(line.pricePaise)}
                    {line.unit !== 'piece'
                      ? ` / ${formatQty(line.priceUnitQty, line.unit)}`
                      : ' each'}
                  </Text>
                  {line.needsReview ? (
                    <View style={styles.doubtRowBadgeWrap}>
                      <Text style={styles.doubtRowReason} numberOfLines={1}>
                        ⚠ {line.doubtReason || 'Low confidence — verify'}
                      </Text>
                      <Pressable
                        onPress={() => confirmLineReview(line.lineId)}
                        style={styles.doubtRowConfirmBtn}
                      >
                        <Text style={styles.doubtRowConfirmText}>Looks Right</Text>
                      </Pressable>
                    </View>
                  ) : null}
                </View>

                <View style={styles.stepperCell}>
                  <Pressable onPress={() => updateLineQty(line.lineId, -1)} style={styles.stepBtn}>
                    <Ionicons name="remove" size={14} color={THEME.text} />
                  </Pressable>
                  <Text style={styles.stepQtyText} numberOfLines={1}>
                    {line.unit === 'piece' ? String(line.qty) : formatQty(line.qty, line.unit)}
                  </Text>
                  <Pressable onPress={() => updateLineQty(line.lineId, 1)} style={styles.stepBtn}>
                    <Ionicons name="add" size={14} color={THEME.text} />
                  </Pressable>
                </View>

                <Text style={styles.tdAmount}>{formatRupees(line.lineTotalPaise)}</Text>

                <Pressable
                  onPress={() => removeLine(line.lineId)}
                  style={styles.removeCell}
                  hitSlop={6}
                >
                  <Ionicons name="close" size={16} color={THEME.textLight} />
                </Pressable>
              </View>
            ))}
          </MotionCard>
        )}
      </ScrollView>

      {/* Bottom Checkout Panel */}
      {cart.length > 0 ? (
        <View style={styles.checkoutDock}>
          {/* Discount + Summary Breakdown */}
          <View style={styles.summaryRow}>
            <View style={styles.discountBox}>
              <Text style={styles.discountLabel}>Discount ₹</Text>
              <TextInput
                style={styles.discountInput}
                keyboardType="decimal-pad"
                placeholder="0"
                placeholderTextColor={THEME.textLight}
                value={discountRupees}
                onChangeText={setDiscountRupees}
              />
            </View>
            <View style={{ alignItems: 'flex-end' }}>
              <Text style={styles.subSummaryText}>
                Subtotal {formatRupees(billItemsTotal)}
                {billRoundOff !== 0
                  ? ` · Round ${billRoundOff > 0 ? '+' : ''}${(billRoundOff / 100).toFixed(2)}`
                  : ''}
              </Text>
              <Text style={styles.grandTotal}>{formatRupees(billTotal)}</Text>
            </View>
          </View>

          {/* Payment Mode Selector */}
          <View style={styles.modeRow}>
            {(['cash', 'upi', 'card'] as const).map((mode) => (
              <ScalePressable
                key={mode}
                onPress={() => setPaymentMode(mode)}
                style={[styles.modePill, paymentMode === mode && styles.modePillActive]}
              >
                <Ionicons
                  name={
                    mode === 'cash'
                      ? 'cash-outline'
                      : mode === 'upi'
                      ? 'qr-code-outline'
                      : 'card-outline'
                  }
                  size={15}
                  color={paymentMode === mode ? '#ffffff' : THEME.textSecondary}
                />
                <Text style={[styles.modeText, paymentMode === mode && styles.modeTextActive]}>
                  {mode.toUpperCase()}
                </Text>
              </ScalePressable>
            ))}
          </View>

          {/* UPI QR + Confirmation Strip */}
          {paymentMode === 'upi' ? (
            <View style={styles.upiBox}>
              {posConfig?.upi_vpa && billTotal > 0 ? (
                <UpiQrSvg
                  value={`upi://pay?pa=${encodeURIComponent(posConfig.upi_vpa)}&pn=${encodeURIComponent(activeStoreName)}&am=${(billTotal / 100).toFixed(2)}&cu=INR&tn=${encodeURIComponent('Counter Bill')}`}
                  size={148}
                />
              ) : (
                <Text style={styles.upiMissingNote}>
                  Configure store UPI ID in Settings to generate a scannable QR code.
                </Text>
              )}
              <View style={styles.upiTopRow}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.upiTitle}>
                    {posConfig?.upi_vpa ? `UPI: ${posConfig.upi_vpa}` : 'Store UPI Payment'}
                  </Text>
                  <Text style={styles.upiHint}>Ask customer to scan QR, then confirm received</Text>
                </View>
                <Switch
                  value={upiConfirmed}
                  onValueChange={setUpiConfirmed}
                  trackColor={{ false: '#cbd5e1', true: '#99f6e4' }}
                  thumbColor={upiConfirmed ? THEME.primary : '#f8fafc'}
                />
              </View>
              <TextInput
                style={styles.upiRefInput}
                placeholder="Optional UPI / UTR reference"
                placeholderTextColor={THEME.textLight}
                value={upiRef}
                onChangeText={setUpiRef}
              />
            </View>
          ) : null}

          <ScalePressable
            onPress={() => void handleCompleteSale()}
            disabled={submitting}
            style={[styles.completeBtn, submitting && { opacity: 0.65 }]}
          >
            {submitting ? (
              <ActivityIndicator color="#ffffff" size="small" />
            ) : (
              <>
                <Ionicons name="checkmark-circle-outline" size={20} color="#ffffff" />
                <Text style={styles.completeBtnText}>
                  {paymentMode === 'cash'
                    ? `Mark Paid (Cash) · ${formatRupees(billTotal)}`
                    : paymentMode === 'upi'
                    ? `Complete UPI Bill · ${formatRupees(billTotal)}`
                    : `Complete Bill · ${formatRupees(billTotal)}`}
                </Text>
              </>
            )}
          </ScalePressable>
        </View>
      ) : null}

      {/* Loose-Item Weight Modal */}
      <Modal
        visible={!!weighProduct}
        transparent
        animationType="fade"
        onRequestClose={() => setWeighProduct(null)}
      >
        <Pressable style={styles.modalBackdrop} onPress={() => setWeighProduct(null)}>
          <Pressable style={styles.modalCard} onPress={() => {}}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle} numberOfLines={1}>
                {weighProduct?.name}
              </Text>
              <Pressable onPress={() => setWeighProduct(null)}>
                <Ionicons name="close" size={22} color={THEME.textMuted} />
              </Pressable>
            </View>
            <Text style={styles.modalSub}>
              Rate: {formatRupees(weighProduct?.price_paise)} per{' '}
              {formatQty(weighProduct?.price_unit_qty || 1000, weighProduct?.unit)}
            </Text>

            <View style={styles.presetGrid}>
              {weighPresets.slice(0, 5).map((w) => (
                <Pressable
                  key={w}
                  onPress={() => setWeighValue(String(w))}
                  style={[styles.presetBtn, weighValue === String(w) && styles.presetBtnActive]}
                >
                  <Text
                    style={[
                      styles.presetText,
                      weighValue === String(w) && styles.presetTextActive,
                    ]}
                  >
                    {formatQty(w, weighProduct?.unit)}
                  </Text>
                </Pressable>
              ))}
            </View>

            <View style={styles.weightInputRow}>
              <TextInput
                style={styles.weightInput}
                keyboardType="number-pad"
                value={weighValue}
                onChangeText={setWeighValue}
              />
              <Text style={styles.weightUnitLabel}>{weighUnitLabel}</Text>
            </View>

            <Pressable style={styles.confirmWeightBtn} onPress={confirmWeightAdd}>
              <Text style={styles.confirmWeightText}>
                Add ·{' '}
                {formatRupees(
                  calcLineTotal(
                    Number(weighValue) || 0,
                    Number(weighProduct?.price_paise || 0),
                    Number(weighProduct?.price_unit_qty || 1000)
                  )
                )}
              </Text>
            </Pressable>
          </Pressable>
        </Pressable>
      </Modal>

      {/* Held Bills Modal */}
      <Modal
        visible={heldModalOpen}
        transparent
        animationType="slide"
        onRequestClose={() => setHeldModalOpen(false)}
      >
        <Pressable style={styles.modalBackdrop} onPress={() => setHeldModalOpen(false)}>
          <Pressable style={styles.modalCard} onPress={() => {}}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>Held Bills ({heldBills.length})</Text>
              <Pressable onPress={() => setHeldModalOpen(false)}>
                <Ionicons name="close" size={22} color={THEME.textMuted} />
              </Pressable>
            </View>
            <ScrollView style={{ maxHeight: 280 }}>
              {heldBills.map((h) => (
                <Pressable
                  key={h.id}
                  onPress={() => resumeHeldBill(h)}
                  style={styles.heldRow}
                >
                  <View>
                    <Text style={styles.heldRowTitle}>
                      {h.items.length} items · Held at {h.heldAt}
                    </Text>
                    <Text style={styles.heldRowSub}>Tap to resume this bill</Text>
                  </View>
                  <Text style={styles.heldRowTotal}>{formatRupees(h.totalPaise)}</Text>
                </Pressable>
              ))}
            </ScrollView>
          </Pressable>
        </Pressable>
      </Modal>

      {/* Sale Completed Receipt Modal */}
      <Modal
        visible={!!receiptSale}
        transparent
        animationType="fade"
        onRequestClose={() => setReceiptSale(null)}
      >
        <Pressable style={styles.modalBackdrop} onPress={() => setReceiptSale(null)}>
          <Pressable style={styles.modalCard} onPress={() => {}}>
            <View style={styles.receiptIconWrap}>
              <Ionicons name="checkmark-circle" size={40} color={THEME.success} />
              <Text style={styles.receiptHeading}>Bill Completed</Text>
              <Text style={styles.receiptBillNo}>
                {receiptSale?.bill_number || 'Counter Sale'} ·{' '}
                {(receiptSale?.payment_mode || 'cash').toUpperCase()}
              </Text>
            </View>

            <View style={styles.receiptTotalBox}>
              <Text style={styles.receiptTotalLabel}>Paid</Text>
              <Text style={styles.receiptTotalValue}>
                {formatRupees(receiptSale?.total_paise ?? 0)}
              </Text>
            </View>

            <Pressable style={styles.confirmWeightBtn} onPress={() => setReceiptSale(null)}>
              <Text style={styles.confirmWeightText}>Start Next Bill</Text>
            </Pressable>
          </Pressable>
        </Pressable>
      </Modal>
      {/* Vision Counter Scanner Modal */}
      {activeStoreId ? (
        <CounterVisionModal
          visible={visionModalOpen}
          storeId={activeStoreId}
          onClose={() => setVisionModalOpen(false)}
          onBarcodeHit={(prod) => selectProduct(prod)}
          onApplyScanned={(items) => applyVisionItems(items)}
        />
      ) : null}
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: THEME.bg },
  topPanel: {
    backgroundColor: THEME.surface,
    paddingHorizontal: 14,
    paddingTop: 12,
    paddingBottom: 10,
    borderBottomWidth: 1,
    borderBottomColor: THEME.border,
    gap: 8,
  },
  searchBarRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  searchWrap: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: THEME.surfaceMuted,
    borderWidth: 1,
    borderColor: THEME.border,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 9,
  },
  searchInput: { flex: 1, fontSize: 14.5, color: THEME.text, paddingVertical: 1 },
  heldBadgeBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: THEME.warningLight,
    borderWidth: 1,
    borderColor: '#fde68a',
    paddingHorizontal: 10,
    paddingVertical: 9,
    borderRadius: 11,
  },
  heldBadgeText: { fontSize: 12, fontWeight: '700', color: '#92400e' },
  actionStrip: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  billCountText: { fontSize: 12, fontWeight: '600', color: THEME.textMuted },
  miniActionBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    borderWidth: 1,
    borderColor: THEME.border,
    backgroundColor: THEME.surface,
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 8,
  },
  miniActionText: { fontSize: 11.5, fontWeight: '700', color: THEME.textSecondary },
  resultsPanel: {
    backgroundColor: THEME.surface,
    borderBottomWidth: 1,
    borderBottomColor: THEME.border,
    ...cardShadow,
  },
  noResultRow: { padding: 14, alignItems: 'center' },
  noResultText: { fontSize: 13, color: THEME.textMuted },
  resultRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 14,
    paddingVertical: 11,
    borderBottomWidth: 1,
    borderBottomColor: THEME.borderSubtle,
  },
  resultName: { fontSize: 14, fontWeight: '700', color: THEME.text },
  resultMeta: { fontSize: 11.5, color: THEME.textMuted, marginTop: 2 },
  resultPrice: { fontSize: 14.5, fontWeight: '800', color: THEME.primary },
  unitTag: { fontSize: 10.5, color: THEME.textLight },
  bodyContent: { padding: 14, paddingBottom: 24 },
  emptyScrollContainer: { flexGrow: 1, justifyContent: 'center' },
  emptyBillCard: {
    backgroundColor: THEME.surface,
    borderRadius: 20,
    borderWidth: 1,
    borderColor: THEME.border,
    padding: 28,
    alignItems: 'center',
    gap: 8,
    ...cardShadow,
  },
  emptyIconCircle: {
    width: 60,
    height: 60,
    borderRadius: 20,
    backgroundColor: THEME.primaryLight,
    borderWidth: 1,
    borderColor: THEME.primaryBorder,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 4,
  },
  emptyTitle: { fontSize: 18, fontWeight: '800', color: THEME.text },
  emptySubtitle: {
    fontSize: 13.5,
    color: THEME.textMuted,
    textAlign: 'center',
    lineHeight: 20,
    maxWidth: 280,
  },
  tableCard: {
    backgroundColor: THEME.surface,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: THEME.border,
    overflow: 'hidden',
    ...cardShadow,
  },
  tableHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: THEME.surfaceMuted,
    borderBottomWidth: 1,
    borderBottomColor: THEME.border,
    paddingHorizontal: 12,
    paddingVertical: 9,
  },
  th: { fontSize: 11, fontWeight: '800', color: THEME.textMuted, textTransform: 'uppercase' },
  tableRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderBottomColor: THEME.borderSubtle,
  },
  tdName: { fontSize: 13.5, fontWeight: '700', color: THEME.text },
  tdRate: { fontSize: 11.5, color: THEME.textMuted, marginTop: 1 },
  stepperCell: {
    width: 88,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: THEME.surfaceMuted,
    borderWidth: 1,
    borderColor: THEME.border,
    borderRadius: 9,
    paddingHorizontal: 4,
    paddingVertical: 3,
  },
  stepBtn: {
    width: 24,
    height: 24,
    borderRadius: 6,
    backgroundColor: THEME.surface,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stepQtyText: { fontSize: 12, fontWeight: '800', color: THEME.text, maxWidth: 34, textAlign: 'center' },
  tdAmount: {
    width: 72,
    textAlign: 'right',
    fontSize: 13.5,
    fontWeight: '800',
    color: THEME.text,
  },
  removeCell: { width: 26, alignItems: 'flex-end', justifyContent: 'center' },
  checkoutDock: {
    backgroundColor: THEME.surface,
    borderTopWidth: 1,
    borderTopColor: THEME.border,
    padding: 14,
    gap: 10,
  },
  summaryRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  discountBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: THEME.surfaceMuted,
    borderWidth: 1,
    borderColor: THEME.border,
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  discountLabel: { fontSize: 12, fontWeight: '700', color: THEME.textMuted },
  discountInput: {
    minWidth: 46,
    fontSize: 14,
    fontWeight: '700',
    color: THEME.text,
    paddingVertical: 1,
    textAlign: 'right',
  },
  subSummaryText: { fontSize: 11, color: THEME.textMuted, fontWeight: '600' },
  grandTotal: { fontSize: 22, fontWeight: '800', color: THEME.text },
  modeRow: { flexDirection: 'row', gap: 8 },
  modePill: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 9,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: THEME.border,
    backgroundColor: THEME.surfaceMuted,
  },
  modePillActive: { backgroundColor: THEME.text, borderColor: THEME.text },
  modeText: { fontSize: 12.5, fontWeight: '800', color: THEME.textSecondary },
  modeTextActive: { color: '#ffffff' },
  upiBox: {
    backgroundColor: '#f0fdfa',
    borderWidth: 1,
    borderColor: THEME.primaryBorder,
    borderRadius: 12,
    padding: 10,
    gap: 8,
  },
  upiTopRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  upiTitle: { fontSize: 12.5, fontWeight: '800', color: THEME.text },
  upiHint: { fontSize: 11, color: THEME.textMuted },
  upiRefInput: {
    backgroundColor: THEME.surface,
    borderWidth: 1,
    borderColor: THEME.border,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 6,
    fontSize: 12.5,
    color: THEME.text,
  },
  completeBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    backgroundColor: THEME.primary,
    borderRadius: 13,
    paddingVertical: 13,
  },
  completeBtnText: { color: '#ffffff', fontSize: 15, fontWeight: '800' },
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.5)',
    justifyContent: 'center',
    padding: 20,
  },
  modalCard: { backgroundColor: THEME.surface, borderRadius: 18, padding: 18, gap: 12 },
  modalHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 10 },
  modalTitle: { fontSize: 17, fontWeight: '800', color: THEME.text, flex: 1 },
  modalSub: { fontSize: 13, color: THEME.textMuted },
  presetGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  presetBtn: {
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: THEME.border,
    backgroundColor: THEME.surfaceMuted,
  },
  presetBtnActive: { backgroundColor: THEME.primary, borderColor: THEME.primary },
  presetText: { fontSize: 12.5, fontWeight: '700', color: THEME.textSecondary },
  presetTextActive: { color: '#ffffff' },
  weightInputRow: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    borderColor: THEME.border,
    borderRadius: 12,
    paddingHorizontal: 12,
    backgroundColor: THEME.surfaceMuted,
  },
  weightInput: { flex: 1, fontSize: 18, fontWeight: '800', color: THEME.text, paddingVertical: 10 },
  weightUnitLabel: { fontSize: 13, fontWeight: '700', color: THEME.textMuted },
  confirmWeightBtn: {
    backgroundColor: THEME.primary,
    borderRadius: 12,
    paddingVertical: 13,
    alignItems: 'center',
  },
  confirmWeightText: { color: '#ffffff', fontSize: 14.5, fontWeight: '800' },
  heldRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: THEME.borderSubtle,
  },
  heldRowTitle: { fontSize: 14, fontWeight: '700', color: THEME.text },
  heldRowSub: { fontSize: 12, color: THEME.primary, marginTop: 2 },
  heldRowTotal: { fontSize: 16, fontWeight: '800', color: THEME.text },
  receiptIconWrap: { alignItems: 'center', gap: 4 },
  receiptHeading: { fontSize: 18, fontWeight: '800', color: THEME.text },
  receiptBillNo: { fontSize: 13, color: THEME.textMuted, fontWeight: '600' },
  receiptTotalBox: {
    backgroundColor: THEME.surfaceMuted,
    borderRadius: 12,
    padding: 14,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  receiptTotalLabel: { fontSize: 14, fontWeight: '700', color: THEME.textSecondary },
  receiptTotalValue: { fontSize: 22, fontWeight: '800', color: THEME.primary },
  scanCamBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: THEME.primary,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 11,
  },
  scanCamText: { color: '#ffffff', fontSize: 12.5, fontWeight: '800' },
  emptyScanBtn: {
    marginTop: 8,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    backgroundColor: THEME.primary,
    paddingHorizontal: 16,
    paddingVertical: 11,
    borderRadius: 12,
  },
  emptyScanBtnText: { color: '#ffffff', fontWeight: '800', fontSize: 13.5 },
  tableRowDoubt: { backgroundColor: '#fffbeb', borderLeftWidth: 4, borderLeftColor: '#f59e0b' },
  doubtRowBadgeWrap: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 4, flexWrap: 'wrap' },
  doubtRowReason: { fontSize: 11, color: '#b45309', fontWeight: '700', flexShrink: 1 },
  doubtRowConfirmBtn: { backgroundColor: '#15803d', borderRadius: 6, paddingHorizontal: 7, paddingVertical: 2 },
  doubtRowConfirmText: { color: '#ffffff', fontSize: 10.5, fontWeight: '800' },
  upiMissingNote: { fontSize: 11.5, color: '#b45309', fontWeight: '600', textAlign: 'center', paddingVertical: 6 },
});
