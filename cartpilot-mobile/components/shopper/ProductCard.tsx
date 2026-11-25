import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import React from 'react';
import { Image, Pressable, StyleSheet, Text, View } from 'react-native';
import { THEME, cardShadow } from '@/constants/theme';
import { cartLineKey, useCart } from '@/contexts/CartContext';
import { ListingCard } from '@/lib/shopperApi';
import {
  formatDiscount,
  formatINR,
  isLoose,
  packLabel,
  packOptionsOf,
  packPricePaise,
  perUnitLabel,
} from '@/lib/shopperFormat';

interface ProductCardProps {
  item: ListingCard;
  compact?: boolean;
}

export function ProductCard({ item, compact }: ProductCardProps) {
  const router = useRouter();
  const { cart, addToCart, updateQty } = useCart();

  const loose = isLoose(item.unit);
  const packs = packOptionsOf(item.pack_options);
  const defaultPackQty = loose ? packs[0] ?? (item.price_unit_qty || 1000) : undefined;
  const effectivePricePaise =
    loose && defaultPackQty
      ? packPricePaise(defaultPackQty, item.price_paise, item.price_unit_qty || 1000)
      : item.price_paise;
  const effectivePackLabel =
    loose && defaultPackQty ? packLabel(defaultPackQty, item.unit) : undefined;

  const lineKey = cartLineKey({ productId: item.product_id, packQty: defaultPackQty });
  const inCartLine =
    cart && cart.storeSlug === item.store_slug
      ? cart.items.find((it) => cartLineKey(it) === lineKey)
      : undefined;
  const qtyInCart = inCartLine?.qty || 0;
  const outOfStock = item.availability === 'out_of_stock';
  const discountTag = formatDiscount(item.price_paise, item.mrp_paise);
  const imgUri = item.image_url || item.images?.[0];

  const handleAdd = () => {
    if (outOfStock) return;
    addToCart(
      {
        slug: item.store_slug,
        name: item.store_name,
        id: item.store_id,
      },
      {
        productId: item.product_id,
        name: item.name || item.product_name || 'Product',
        brand: item.brand,
        pricePaise: effectivePricePaise,
        packQty: defaultPackQty,
        packLabel: effectivePackLabel,
        unit: item.unit,
        imageUrl: imgUri,
      },
      1
    );
  };

  return (
    <Pressable
      onPress={() => router.push(`/product/${item.product_id}` as any)}
      style={[styles.card, compact && styles.cardCompact]}
    >
      <View style={styles.imgBox}>
        {imgUri ? (
          <Image source={{ uri: imgUri }} style={styles.img} resizeMode="contain" />
        ) : (
          <Ionicons name="basket-outline" size={30} color={THEME.textLight} />
        )}
        {discountTag ? (
          <View style={styles.discountBadge}>
            <Text style={styles.discountText}>{discountTag}</Text>
          </View>
        ) : null}
        {item.availability === 'few_left' ? (
          <View style={styles.fewBadge}>
            <Text style={styles.fewText}>Few left</Text>
          </View>
        ) : null}
      </View>

      <View style={styles.body}>
        <Text style={styles.storeLabel} numberOfLines={1}>
          {item.store_name}
        </Text>
        <Text style={styles.name} numberOfLines={2}>
          {item.name || item.product_name}
        </Text>
        <Text style={styles.packMeta} numberOfLines={1}>
          {loose && effectivePackLabel
            ? `${effectivePackLabel} pack · ${formatINR(item.price_paise)}${perUnitLabel(item.unit)}`
            : item.brand || item.category_name || 'Standard pack'}
        </Text>

        <View style={styles.bottomRow}>
          <View>
            <Text style={styles.price}>{formatINR(effectivePricePaise)}</Text>
            {!loose && item.mrp_paise && item.mrp_paise > item.price_paise ? (
              <Text style={styles.mrp}>{formatINR(item.mrp_paise)}</Text>
            ) : null}
          </View>

          {outOfStock ? (
            <View style={styles.oosPill}>
              <Text style={styles.oosText}>Out</Text>
            </View>
          ) : qtyInCart > 0 ? (
            <View style={styles.stepper}>
              <Pressable onPress={() => updateQty(lineKey, qtyInCart - 1)} style={styles.stepBtn}>
                <Ionicons name="remove" size={14} color="#ffffff" />
              </Pressable>
              <Text style={styles.stepQty}>{qtyInCart}</Text>
              <Pressable onPress={() => updateQty(lineKey, qtyInCart + 1)} style={styles.stepBtn}>
                <Ionicons name="add" size={14} color="#ffffff" />
              </Pressable>
            </View>
          ) : (
            <Pressable onPress={handleAdd} style={styles.addBtn}>
              <Ionicons name="add" size={15} color={THEME.primary} />
              <Text style={styles.addText}>Add</Text>
            </Pressable>
          )}
        </View>
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card: {
    flex: 1,
    backgroundColor: THEME.surface,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: THEME.border,
    overflow: 'hidden',
    ...cardShadow,
  },
  cardCompact: { width: 158, flex: undefined },
  imgBox: {
    height: 108,
    backgroundColor: THEME.surfaceMuted,
    alignItems: 'center',
    justifyContent: 'center',
    position: 'relative',
    padding: 8,
  },
  img: { width: '100%', height: '100%' },
  discountBadge: {
    position: 'absolute',
    top: 7,
    left: 7,
    backgroundColor: THEME.primary,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
  },
  discountText: { color: '#ffffff', fontSize: 9.5, fontWeight: '800' },
  fewBadge: {
    position: 'absolute',
    bottom: 6,
    left: 7,
    backgroundColor: '#fef3c7',
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
  },
  fewText: { color: '#92400e', fontSize: 9.5, fontWeight: '700' },
  body: { padding: 10, gap: 4, flex: 1, justifyContent: 'space-between' },
  storeLabel: { fontSize: 10.5, fontWeight: '700', color: THEME.primary },
  name: { fontSize: 13, fontWeight: '700', color: THEME.text, lineHeight: 17, minHeight: 34 },
  packMeta: { fontSize: 11, color: THEME.textMuted },
  bottomRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 6,
    gap: 6,
  },
  price: { fontSize: 15, fontWeight: '800', color: THEME.text },
  mrp: { fontSize: 11, color: THEME.textLight, textDecorationLine: 'line-through' },
  addBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
    borderWidth: 1.5,
    borderColor: THEME.primary,
    backgroundColor: THEME.primaryLight,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 9,
  },
  addText: { fontSize: 12, fontWeight: '800', color: THEME.primary },
  stepper: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: THEME.primary,
    borderRadius: 9,
    paddingHorizontal: 4,
    paddingVertical: 4,
    gap: 6,
  },
  stepBtn: { paddingHorizontal: 3 },
  stepQty: { color: '#ffffff', fontSize: 12.5, fontWeight: '800', minWidth: 14, textAlign: 'center' },
  oosPill: {
    backgroundColor: THEME.surfaceMuted,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 7,
  },
  oosText: { fontSize: 11, fontWeight: '700', color: THEME.textLight },
});
