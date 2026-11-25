import { Ionicons } from '@expo/vector-icons';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Stack, useRouter } from 'expo-router';
import React, { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { ScalePressable } from '@/components/Motion';
import { THEME, cardShadow } from '@/constants/theme';
import { useCart } from '@/contexts/CartContext';
import { useCustomerAuth } from '@/contexts/CustomerAuthContext';
import { useCustomerLocation } from '@/contexts/LocationContext';
import { shopperApi } from '@/lib/shopperApi';
import { formatINR } from '@/lib/shopperFormat';

function newIdemKey(): string {
  if (typeof globalThis.crypto !== 'undefined' && typeof globalThis.crypto.randomUUID === 'function') {
    return `ord_${globalThis.crypto.randomUUID()}`;
  }
  return `ord_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
}

export default function CheckoutScreen() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { cart, subtotalPaise, clearCart } = useCart();
  const { customer, isAuthenticated } = useCustomerAuth();
  const { location } = useCustomerLocation();

  const { data: storeProfile } = useQuery({
    queryKey: ['checkout-store', cart?.storeSlug],
    queryFn: () => shopperApi.getStoreProfile(cart!.storeSlug),
    enabled: !!cart?.storeSlug,
  });

  const { data: addrData } = useQuery({
    queryKey: ['customer-addresses'],
    queryFn: () => shopperApi.getSavedAddresses(),
    enabled: isAuthenticated,
  });

  const deliveryFeePaise = storeProfile?.delivery_fee_paise ?? cart?.deliveryFeePaise ?? 0;
  const deliveryOffered = storeProfile
    ? storeProfile.delivery_fee_paise !== null
    : cart?.deliveryFeePaise !== null;

  const [fulfillment, setFulfillment] = useState<'delivery' | 'pickup'>(
    deliveryOffered ? 'delivery' : 'pickup'
  );
  const [address, setAddress] = useState(
    customer?.default_address?.line1 || customer?.default_address?.address || location.address
  );
  const [pincode, setPincode] = useState(
    customer?.default_address?.pincode || location.pincode
  );
  const [phone, setPhone] = useState(customer?.phone || '');
  const [notes, setNotes] = useState('');
  const [paymentMode, setPaymentMode] = useState<'cash' | 'online'>('online');
  const [submitting, setSubmitting] = useState(false);
  const [idemKey] = useState(newIdemKey);

  useEffect(() => {
    if (customer?.phone && !phone) setPhone(customer.phone);
  }, [customer?.phone, phone]);

  if (!cart || cart.items.length === 0) {
    return (
      <View style={styles.centered}>
        <Stack.Screen options={{ title: 'Checkout' }} />
        <Text style={styles.muted}>Your cart is empty.</Text>
      </View>
    );
  }

  const effectiveDeliveryFee = fulfillment === 'delivery' ? deliveryFeePaise || 0 : 0;
  const estimatedTotal = subtotalPaise + effectiveDeliveryFee;
  const savedAddresses = addrData?.addresses || [];

  const handlePlaceOrder = async () => {
    if (!isAuthenticated) {
      router.push('/shop-login' as any);
      return;
    }
    if (!phone.trim()) {
      Alert.alert('Phone Required', 'Please enter a contact phone number.');
      return;
    }
    if (fulfillment === 'delivery' && (!address.trim() || !pincode.trim())) {
      Alert.alert('Address Required', 'Please enter delivery address and pincode.');
      return;
    }

    setSubmitting(true);
    try {
      const res = await shopperApi.createCheckoutOrder({
        store_slug: cart.storeSlug,
        store_id: cart.storeId,
        fulfillment,
        payment_method: paymentMode === 'online' ? 'online' : 'pay_at_store',
        items: cart.items.map((it) => ({
          product_id: it.productId,
          qty: it.qty,
          pack_qty: it.packQty,
        })),
        idempotency_key: idemKey,
        phone: phone.trim(),
        notes: notes.trim() || undefined,
        delivery_address:
          fulfillment === 'delivery'
            ? {
                address: address.trim(),
                pincode: pincode.trim(),
                lat: location.lat,
                lng: location.lng,
              }
            : undefined,
      });

      const orderId = res.order?.id;
      if (orderId && paymentMode === 'online') {
        try {
          await shopperApi.confirmTestPayment(orderId);
        } catch {
          // Order placed even if test-pay confirmation is skipped
        }
      }

      clearCart();
      void queryClient.invalidateQueries({ queryKey: ['customer-orders'] });
      if (orderId) {
        router.replace(`/order/${orderId}` as any);
      } else {
        router.replace('/(tabs)/slot4' as any);
      }
    } catch (err: any) {
      Alert.alert('Checkout Failed', err?.message || 'Could not place order. Please try again.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <View style={styles.screen}>
      <Stack.Screen options={{ title: 'Checkout' }} />
      <ScrollView contentContainerStyle={styles.content}>
        <View style={styles.card}>
          <Text style={styles.sectionTitle}>Fulfillment</Text>
          <View style={styles.toggleRow}>
            <Pressable
              onPress={() => deliveryOffered && setFulfillment('delivery')}
              style={[
                styles.modeBtn,
                fulfillment === 'delivery' && styles.modeBtnActive,
                !deliveryOffered && { opacity: 0.45 },
              ]}
            >
              <Ionicons
                name="bicycle-outline"
                size={18}
                color={fulfillment === 'delivery' ? '#ffffff' : THEME.text}
              />
              <Text style={[styles.modeText, fulfillment === 'delivery' && { color: '#ffffff' }]}>
                Delivery
              </Text>
            </Pressable>
            <Pressable
              onPress={() => setFulfillment('pickup')}
              style={[styles.modeBtn, fulfillment === 'pickup' && styles.modeBtnActive]}
            >
              <Ionicons
                name="bag-handle-outline"
                size={18}
                color={fulfillment === 'pickup' ? '#ffffff' : THEME.text}
              />
              <Text style={[styles.modeText, fulfillment === 'pickup' && { color: '#ffffff' }]}>
                Store Pickup
              </Text>
            </Pressable>
          </View>
        </View>

        {fulfillment === 'delivery' ? (
          <View style={styles.card}>
            <Text style={styles.sectionTitle}>Delivery Address</Text>
            {savedAddresses.length > 0 ? (
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }}>
                {savedAddresses.map((addr) => (
                  <Pressable
                    key={addr.id}
                    onPress={() => {
                      setAddress(addr.line1);
                      setPincode(addr.pincode);
                    }}
                    style={styles.savedChip}
                  >
                    <Text style={styles.savedLabel}>{addr.label}</Text>
                    <Text style={styles.savedSub} numberOfLines={1}>
                      {addr.line1}
                    </Text>
                  </Pressable>
                ))}
              </ScrollView>
            ) : null}

            <TextInput
              style={styles.input}
              placeholder="House / Flat / Street address"
              placeholderTextColor={THEME.textLight}
              value={address}
              onChangeText={setAddress}
            />
            <TextInput
              style={styles.input}
              placeholder="Pincode (e.g. 560038)"
              placeholderTextColor={THEME.textLight}
              keyboardType="number-pad"
              value={pincode}
              onChangeText={setPincode}
            />
          </View>
        ) : null}

        <View style={styles.card}>
          <Text style={styles.sectionTitle}>Contact & Instructions</Text>
          <TextInput
            style={styles.input}
            placeholder="Mobile Number"
            placeholderTextColor={THEME.textLight}
            keyboardType="phone-pad"
            value={phone}
            onChangeText={setPhone}
          />
          <TextInput
            style={styles.input}
            placeholder="Delivery / packing note (optional)"
            placeholderTextColor={THEME.textLight}
            value={notes}
            onChangeText={setNotes}
          />
        </View>

        <View style={styles.card}>
          <Text style={styles.sectionTitle}>Payment Method</Text>
          <View style={styles.toggleRow}>
            <Pressable
              onPress={() => setPaymentMode('online')}
              style={[styles.modeBtn, paymentMode === 'online' && styles.modeBtnActive]}
            >
              <Ionicons
                name="card-outline"
                size={18}
                color={paymentMode === 'online' ? '#ffffff' : THEME.text}
              />
              <Text style={[styles.modeText, paymentMode === 'online' && { color: '#ffffff' }]}>
                Pay Online
              </Text>
            </Pressable>
            <Pressable
              onPress={() => setPaymentMode('cash')}
              style={[styles.modeBtn, paymentMode === 'cash' && styles.modeBtnActive]}
            >
              <Ionicons
                name="cash-outline"
                size={18}
                color={paymentMode === 'cash' ? '#ffffff' : THEME.text}
              />
              <Text style={[styles.modeText, paymentMode === 'cash' && { color: '#ffffff' }]}>
                Pay at Store / Cash
              </Text>
            </Pressable>
          </View>
        </View>

        <View style={styles.card}>
          <Text style={styles.sectionTitle}>Order Summary ({cart.storeName})</Text>
          <View style={styles.sumRow}>
            <Text style={styles.sumLabel}>Items Subtotal</Text>
            <Text style={styles.sumVal}>{formatINR(subtotalPaise)}</Text>
          </View>
          <View style={styles.sumRow}>
            <Text style={styles.sumLabel}>Delivery Fee</Text>
            <Text style={styles.sumVal}>
              {effectiveDeliveryFee === 0 ? 'FREE' : formatINR(effectiveDeliveryFee)}
            </Text>
          </View>
          <View style={[styles.sumRow, styles.sumTotalRow]}>
            <Text style={styles.sumTotalLabel}>Total Payable</Text>
            <Text style={styles.sumTotalVal}>{formatINR(estimatedTotal)}</Text>
          </View>
        </View>
      </ScrollView>

      <View style={styles.dock}>
        <ScalePressable
          onPress={() => void handlePlaceOrder()}
          disabled={submitting}
          style={[styles.placeBtn, submitting && { opacity: 0.65 }]}
        >
          {submitting ? (
            <ActivityIndicator color="#ffffff" size="small" />
          ) : (
            <>
              <Ionicons name="shield-checkmark-outline" size={19} color="#ffffff" />
              <Text style={styles.placeBtnText}>Place Order · {formatINR(estimatedTotal)}</Text>
            </>
          )}
        </ScalePressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: THEME.bg },
  centered: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  muted: { color: THEME.textMuted, fontSize: 14 },
  content: { padding: 14, gap: 12, paddingBottom: 28 },
  card: {
    backgroundColor: THEME.surface,
    borderRadius: 16,
    padding: 15,
    borderWidth: 1,
    borderColor: THEME.border,
    gap: 10,
    ...cardShadow,
  },
  sectionTitle: { fontSize: 13.5, fontWeight: '800', color: THEME.text },
  toggleRow: { flexDirection: 'row', gap: 8 },
  modeBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 11,
    borderRadius: 11,
    borderWidth: 1,
    borderColor: THEME.border,
    backgroundColor: THEME.surfaceMuted,
  },
  modeBtnActive: { backgroundColor: THEME.primary, borderColor: THEME.primary },
  modeText: { fontSize: 13, fontWeight: '700', color: THEME.text },
  savedChip: {
    maxWidth: 170,
    backgroundColor: THEME.primaryLight,
    borderWidth: 1,
    borderColor: THEME.primaryBorder,
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 7,
  },
  savedLabel: { fontSize: 11.5, fontWeight: '800', color: THEME.primary },
  savedSub: { fontSize: 11, color: THEME.textSecondary },
  input: {
    backgroundColor: THEME.surfaceMuted,
    borderWidth: 1,
    borderColor: THEME.border,
    borderRadius: 11,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 14,
    color: THEME.text,
  },
  sumRow: { flexDirection: 'row', justifyContent: 'space-between' },
  sumLabel: { fontSize: 13.5, color: THEME.textMuted },
  sumVal: { fontSize: 13.5, fontWeight: '700', color: THEME.text },
  sumTotalRow: { paddingTop: 8, borderTopWidth: 1, borderTopColor: THEME.borderSubtle },
  sumTotalLabel: { fontSize: 15, fontWeight: '800', color: THEME.text },
  sumTotalVal: { fontSize: 18, fontWeight: '800', color: THEME.primary },
  dock: {
    backgroundColor: THEME.surface,
    borderTopWidth: 1,
    borderTopColor: THEME.border,
    padding: 14,
  },
  placeBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    backgroundColor: THEME.primary,
    borderRadius: 14,
    paddingVertical: 14,
  },
  placeBtnText: { color: '#ffffff', fontSize: 15.5, fontWeight: '800' },
});
