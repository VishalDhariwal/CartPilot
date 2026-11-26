import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import React, { useEffect, useState } from 'react';
import { Image, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { THEME, cardShadow } from '@/constants/theme';
import { cartLineKey, useCart } from '@/contexts/CartContext';
import { ListingCard } from '@/lib/shopperApi';
import {
  availablePacksFor,
  formatDiscount,
  formatINR,
  isLoose,
  packLabel,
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
  const packs = loose ? availablePacksFor(item.pack_options, item.available_qty) : [];
  const [selectedPackIdx, setSelectedPackIdx] = useState(0);

  useEffect(() => {
    if (selectedPackIdx >= packs.length) {
      setSelectedPackIdx(0);
    }
  }, [packs.length, selectedPackIdx]);

  const activePackQty = loose ? packs[selectedPackIdx] ?? packs[0] : undefined;
  const effectivePricePaise =
    loose && activePackQty
      ? packPricePaise(activePackQty, item.price_paise, item.price_unit_qty || 1000)
      : item.price_paise;
  const effectivePackLabel =
    loose && activePackQty ? packLabel(activePackQty, item.unit) : undefined;

  const lineKey = cartLineKey({ productId: item.product_id, packQty: activePackQty });
  const inCartLine =
    cart && cart.storeSlug === item.store_slug
      ? cart.items.find((it) => cartLineKey(it) === lineKey)
      : undefined;
  const qtyInCart = inCartLine?.qty || 0;
  const outOfStock = item.availability === 'out_of_stock';
  const counterOnlyLoose = loose && packs.length === 0;
  const discountTag = formatDiscount(item.price_paise, item.mrp_paise);
  const imgUri = item.image_url || item.images?.[0];

  const handleAdd = () => {
    if (outOfStock || counterOnlyLoose) return;
    if (loose && !activePackQty) return;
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
        packQty: activePackQty,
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
        {item.availability === 'few_left' && !counterOnlyLoose ? (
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

        {loose && packs.length > 0 ? (
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.packChipsRow}
          >
            {packs.map((p, idx) => {
              const active = idx === selectedPackIdx;
              return (
                <Pressable
                  key={p}
                  onPress={(e) => {
                    e.stopPropagation();
                    setSelectedPackIdx(idx);
                  }}
                  style={[styles.packMiniChip, active && styles.packMiniChipActive]}
                >
                  <Text style={[styles.packMiniText, active && styles.packMiniTextActive]}>
                    {packLabel(p, item.unit)}
                  </Text>
                </Pressable>
              );
            })}
          </ScrollView>
        ) : (
          <Text style={styles.packMeta} numberOfLines={1}>
            {loose
              ? `${formatINR(item.price_paise)}${perUnitLabel(item.unit)} · Store counter`
              : item.brand || item.category_name || 'Standard pack'}
          </Text>
        )}

        <View style={styles.bottomRow}>
          <View>
            <Text style={styles.price}>
              {loose && !activePackQty
                ? `${formatINR(item.price_paise)}${perUnitLabel(item.unit)}`
                : formatINR(effectivePricePaise)}
            </Text>
            {!loose && item.mrp_paise && item.mrp_paise > item.price_paise ? (
              <Text style={styles.mrp}>{formatINR(item.mrp_paise)}</Text>
            ) : loose && activePackQty ? (
              <Text style={styles.rateSub}>
                {formatINR(item.price_paise)}{perUnitLabel(item.unit)}
              </Text>
            ) : null}
          </View>

          {outOfStock ? (
            <View style={styles.oosPill}>
              <Text style={styles.oosText}>Out</Text>
            </View>
          ) : counterOnlyLoose ? (
            <View style={styles.oosPill}>
              <Text style={styles.oosText}>In store</Text>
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
  packChipsRow: { gap: 4, paddingVertical: 2 },
  packMiniChip: {
    paddingHorizontal: 6,
    paddingVertical: 3,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: THEME.border,
    backgroundColor: THEME.surfaceMuted,
  },
  packMiniChipActive: { backgroundColor: THEME.primaryLight, borderColor: THEME.primary },
  packMiniText: { fontSize: 10, fontWeight: '700', color: THEME.textSecondary },
  packMiniTextActive: { color: THEME.primary },
  bottomRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 4,
    gap: 6,
  },
  price: { fontSize: 14.5, fontWeight: '800', color: THEME.text },
  rateSub: { fontSize: 10, color: THEME.textMuted },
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
  oosText: { fontSize: 10.5, fontWeight: '700', color: THEME.textMuted },
});
