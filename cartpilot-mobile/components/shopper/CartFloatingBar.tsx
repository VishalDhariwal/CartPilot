import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { ScalePressable } from '@/components/Motion';
import { THEME, cardShadow } from '@/constants/theme';
import { useCart } from '@/contexts/CartContext';
import { formatINR } from '@/lib/shopperFormat';

export function CartFloatingBar() {
  const { cart, itemCount, subtotalPaise } = useCart();
  const router = useRouter();

  if (!cart || itemCount === 0) return null;

  return (
    <View style={styles.wrap} pointerEvents="box-none">
      <ScalePressable onPress={() => router.push('/cart' as any)} style={styles.bar}>
        <View style={styles.left}>
          <View style={styles.iconBox}>
            <Ionicons name="bag-handle" size={18} color="#ffffff" />
          </View>
          <View style={{ flex: 1 }}>
            <Text style={styles.countText} numberOfLines={1}>
              {itemCount} item{itemCount === 1 ? '' : 's'} · {formatINR(subtotalPaise)}
            </Text>
            <Text style={styles.storeText} numberOfLines={1}>
              From {cart.storeName}
            </Text>
          </View>
        </View>
        <View style={styles.ctaPill}>
          <Text style={styles.ctaText}>View Cart</Text>
          <Ionicons name="arrow-forward" size={14} color={THEME.primary} />
        </View>
      </ScalePressable>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    position: 'absolute',
    left: 12,
    right: 12,
    bottom: 10,
    zIndex: 40,
  },
  bar: {
    backgroundColor: THEME.primary,
    borderRadius: 16,
    paddingHorizontal: 14,
    paddingVertical: 11,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    ...cardShadow,
  },
  left: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 10 },
  iconBox: {
    width: 34,
    height: 34,
    borderRadius: 10,
    backgroundColor: 'rgba(255,255,255,0.18)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  countText: { color: '#ffffff', fontSize: 14, fontWeight: '800' },
  storeText: { color: '#ccfbf1', fontSize: 11.5, fontWeight: '600' },
  ctaPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: '#ffffff',
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 10,
  },
  ctaText: { color: THEME.primary, fontSize: 12.5, fontWeight: '800' },
});
