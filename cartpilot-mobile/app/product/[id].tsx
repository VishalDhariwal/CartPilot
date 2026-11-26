import { Ionicons } from '@expo/vector-icons';
import { useQuery } from '@tanstack/react-query';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import React, { useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Image,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { ScalePressable } from '@/components/Motion';
import { CartFloatingBar } from '@/components/shopper/CartFloatingBar';
import { ProductCard } from '@/components/shopper/ProductCard';
import { THEME, cardShadow } from '@/constants/theme';
import { cartLineKey, useCart } from '@/contexts/CartContext';
import { useCustomerLocation } from '@/contexts/LocationContext';
import { ListingOffer, shopperApi } from '@/lib/shopperApi';
import {
  availablePacksFor,
  formatDiscount,
  formatDistance,
  formatINR,
  isLoose,
  packLabel,
  packPricePaise,
  perUnitLabel,
} from '@/lib/shopperFormat';

export default function ProductDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const { location } = useCustomerLocation();
  const { cart, addToCart, updateQty } = useCart();

  const [selectedOfferIdx, setSelectedOfferIdx] = useState(0);
  const [selectedPackIdx, setSelectedPackIdx] = useState(0);

  const { data, isLoading, error } = useQuery({
    queryKey: ['product-details', id, location.lat, location.lng],
    queryFn: () => shopperApi.getProductDetails(id!, { lat: location.lat, lng: location.lng }),
    enabled: !!id,
  });

  const bestOffer: ListingOffer | undefined = data?.offers?.[selectedOfferIdx] || data?.offers?.[0];

  const { data: subsData } = useQuery({
    queryKey: ['product-subs', id, bestOffer?.store_slug],
    queryFn: () => shopperApi.getProductSubstitutes(id!, bestOffer!.store_slug),
    enabled: !!id && !!bestOffer?.store_slug,
  });

  const prod = data?.product;
  const loose = isLoose(bestOffer?.unit || prod?.unit);
  const packOptions = useMemo(() => {
    if (!loose) return [];
    return availablePacksFor(bestOffer?.pack_options, bestOffer?.available_qty);
  }, [bestOffer?.pack_options, bestOffer?.available_qty, loose]);

  const safePackIdx = selectedPackIdx < packOptions.length ? selectedPackIdx : 0;
  const activePackQty = loose ? packOptions[safePackIdx] : undefined;
  const activeUnitQty = bestOffer?.price_unit_qty || prod?.price_unit_qty || 1000;
  const displayPricePaise = bestOffer
    ? loose && activePackQty
      ? packPricePaise(activePackQty, bestOffer.price_paise, activeUnitQty)
      : bestOffer.price_paise
    : 0;
  const activePackLabel =
    loose && activePackQty ? packLabel(activePackQty, bestOffer?.unit || prod?.unit) : undefined;

  const lineKey = prod ? cartLineKey({ productId: prod.id, packQty: activePackQty }) : '';
  const inCart =
    prod && bestOffer && cart?.storeSlug === bestOffer.store_slug
      ? cart.items.find((it) => cartLineKey(it) === lineKey)
      : undefined;

  if (isLoading && !data) {
    return (
      <View style={styles.centered}>
        <Stack.Screen options={{ title: 'Product' }} />
        <ActivityIndicator size="large" color={THEME.primary} />
      </View>
    );
  }

  if (error || !prod) {
    return (
      <View style={styles.centered}>
        <Stack.Screen options={{ title: 'Product' }} />
        <Text style={styles.errorText}>Product details could not be loaded.</Text>
      </View>
    );
  }

  const imgUri = prod.images?.[0];
  const discount = bestOffer ? formatDiscount(bestOffer.price_paise, bestOffer.mrp_paise) : null;
  const substitutes = subsData?.substitutes || [];

  const handleAdd = () => {
    if (!bestOffer || bestOffer.availability === 'out_of_stock') return;
    if (loose && !activePackQty) return;
    addToCart(
      {
        slug: bestOffer.store_slug,
        name: bestOffer.store_name,
        id: bestOffer.store_id,
      },
      {
        productId: prod.id,
        name: prod.name,
        brand: prod.brand,
        pricePaise: displayPricePaise,
        packQty: activePackQty,
        packLabel: activePackLabel,
        unit: bestOffer.unit || prod.unit,
        imageUrl: imgUri,
      },
      1
    );
  };

  return (
    <View style={styles.screen}>
      <Stack.Screen options={{ title: prod.name }} />
      <ScrollView contentContainerStyle={styles.content}>
        <View style={styles.imageCard}>
          {imgUri ? (
            <Image source={{ uri: imgUri }} style={styles.image} resizeMode="contain" />
          ) : (
            <Ionicons name="basket-outline" size={58} color={THEME.textLight} />
          )}
          {discount ? (
            <View style={styles.discountBadge}>
              <Text style={styles.discountText}>{discount}</Text>
            </View>
          ) : null}
        </View>

        <View style={styles.card}>
          {prod.brand ? <Text style={styles.brand}>{prod.brand}</Text> : null}
          <Text style={styles.title}>{prod.name}</Text>

          {bestOffer ? (
            <>
              <View style={styles.priceRow}>
                <Text style={styles.price}>{formatINR(displayPricePaise)}</Text>
                {!loose && bestOffer.mrp_paise && bestOffer.mrp_paise > bestOffer.price_paise ? (
                  <Text style={styles.mrp}>{formatINR(bestOffer.mrp_paise)}</Text>
                ) : null}
                {loose ? (
                  <Text style={styles.rateCaption}>
                    ({formatINR(bestOffer.price_paise)}
                    {perUnitLabel(bestOffer.unit || prod.unit)})
                  </Text>
                ) : null}
              </View>

              {loose && packOptions.length > 0 ? (
                <View style={styles.packSection}>
                  <Text style={styles.packTitle}>Choose Pack Size</Text>
                  <View style={styles.packRow}>
                    {packOptions.map((qty, idx) => {
                      const active = idx === selectedPackIdx;
                      return (
                        <Pressable
                          key={qty}
                          onPress={() => setSelectedPackIdx(idx)}
                          style={[styles.packChip, active && styles.packChipActive]}
                        >
                          <Text style={[styles.packChipText, active && styles.packChipTextActive]}>
                            {packLabel(qty, bestOffer.unit || prod.unit)} ·{' '}
                            {formatINR(packPricePaise(qty, bestOffer.price_paise, activeUnitQty))}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>
                </View>
              ) : null}

              <View style={styles.ctaWrap}>
                {bestOffer.availability === 'out_of_stock' ? (
                  <View style={styles.oosBtn}>
                    <Text style={styles.oosBtnText}>Out of Stock at {bestOffer.store_name}</Text>
                  </View>
                ) : loose && packOptions.length === 0 ? (
                  <View style={styles.oosBtn}>
                    <Text style={styles.oosBtnText}>
                      Available only at {bestOffer.store_name} store counter
                    </Text>
                  </View>
                ) : inCart ? (
                  <View style={styles.stepperRow}>
                    <Pressable
                      onPress={() => updateQty(lineKey, inCart.qty - 1)}
                      style={styles.stepperBtn}
                    >
                      <Ionicons name="remove" size={20} color="#ffffff" />
                    </Pressable>
                    <Text style={styles.stepperVal}>{inCart.qty} in cart</Text>
                    <Pressable
                      onPress={() => updateQty(lineKey, inCart.qty + 1)}
                      style={styles.stepperBtn}
                    >
                      <Ionicons name="add" size={20} color="#ffffff" />
                    </Pressable>
                  </View>
                ) : (
                  <ScalePressable onPress={handleAdd} style={styles.addBtn}>
                    <Ionicons name="bag-add-outline" size={19} color="#ffffff" />
                    <Text style={styles.addBtnText}>
                      Add to Cart · {formatINR(displayPricePaise)}
                    </Text>
                  </ScalePressable>
                )}
              </View>
            </>
          ) : (
            <Text style={styles.muted}>No store offers available nearby right now.</Text>
          )}
        </View>

        {data.offers.length > 0 ? (
          <View style={styles.card}>
            <Text style={styles.sectionTitle}>Available at {data.offers.length} Store(s)</Text>
            {data.offers.map((offer, idx) => {
              const selected = idx === selectedOfferIdx;
              return (
                <Pressable
                  key={offer.store_id}
                  onPress={() => {
                    setSelectedOfferIdx(idx);
                    setSelectedPackIdx(0);
                  }}
                  style={[styles.offerRow, selected && styles.offerRowSelected]}
                >
                  <View style={{ flex: 1 }}>
                    <Text style={styles.offerStore}>{offer.store_name}</Text>
                    <Text style={styles.offerMeta}>
                      {offer.distance_km != null ? `${formatDistance(offer.distance_km)} · ` : ''}
                      {offer.availability === 'out_of_stock' ? 'Out of stock' : 'In stock'}
                    </Text>
                  </View>
                  <View style={{ alignItems: 'flex-end', gap: 2 }}>
                    <Text style={styles.offerPrice}>{formatINR(offer.price_paise)}</Text>
                    <Pressable onPress={() => router.push(`/store/${offer.store_slug}` as any)}>
                      <Text style={styles.visitLink}>Visit store →</Text>
                    </Pressable>
                  </View>
                </Pressable>
              );
            })}
          </View>
        ) : null}

        {substitutes.length > 0 ? (
          <View style={{ gap: 10 }}>
            <Text style={styles.sectionTitle}>Similar Items</Text>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 10 }}>
              {substitutes.map((sub) => (
                <ProductCard key={sub.product_id} item={sub} compact />
              ))}
            </ScrollView>
          </View>
        ) : null}
      </ScrollView>

      <CartFloatingBar />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: THEME.bg },
  centered: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24 },
  content: { padding: 14, gap: 14, paddingBottom: 96 },
  imageCard: {
    height: 220,
    backgroundColor: THEME.surface,
    borderRadius: 20,
    borderWidth: 1,
    borderColor: THEME.border,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 18,
    position: 'relative',
    ...cardShadow,
  },
  image: { width: '100%', height: '100%' },
  discountBadge: {
    position: 'absolute',
    top: 12,
    left: 12,
    backgroundColor: THEME.primary,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 8,
  },
  discountText: { color: '#ffffff', fontSize: 11.5, fontWeight: '800' },
  card: {
    backgroundColor: THEME.surface,
    borderRadius: 18,
    padding: 16,
    borderWidth: 1,
    borderColor: THEME.border,
    gap: 10,
    ...cardShadow,
  },
  brand: { fontSize: 12, fontWeight: '800', color: THEME.primary, textTransform: 'uppercase' },
  title: { fontSize: 20, fontWeight: '800', color: THEME.text },
  priceRow: { flexDirection: 'row', alignItems: 'baseline', gap: 8 },
  price: { fontSize: 24, fontWeight: '800', color: THEME.text },
  mrp: { fontSize: 15, color: THEME.textLight, textDecorationLine: 'line-through' },
  rateCaption: { fontSize: 13, color: THEME.textMuted, fontWeight: '600' },
  packSection: { gap: 8, marginTop: 4 },
  packTitle: { fontSize: 13, fontWeight: '700', color: THEME.textSecondary },
  packRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  packChip: {
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: THEME.border,
    backgroundColor: THEME.surfaceMuted,
  },
  packChipActive: { backgroundColor: THEME.primaryLight, borderColor: THEME.primary },
  packChipText: { fontSize: 12.5, fontWeight: '700', color: THEME.textSecondary },
  packChipTextActive: { color: THEME.primary },
  ctaWrap: { marginTop: 6 },
  addBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    backgroundColor: THEME.primary,
    borderRadius: 13,
    paddingVertical: 14,
  },
  addBtnText: { color: '#ffffff', fontSize: 15, fontWeight: '800' },
  stepperRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: THEME.primary,
    borderRadius: 13,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  stepperBtn: { padding: 4 },
  stepperVal: { color: '#ffffff', fontSize: 15, fontWeight: '800' },
  oosBtn: {
    backgroundColor: THEME.surfaceMuted,
    borderRadius: 13,
    paddingVertical: 14,
    alignItems: 'center',
  },
  oosBtnText: { fontSize: 14, fontWeight: '700', color: THEME.textMuted },
  sectionTitle: { fontSize: 15.5, fontWeight: '800', color: THEME.text },
  offerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    padding: 12,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: THEME.border,
    backgroundColor: THEME.surfaceMuted,
  },
  offerRowSelected: { borderColor: THEME.primary, backgroundColor: THEME.primaryLight },
  offerStore: { fontSize: 14, fontWeight: '700', color: THEME.text },
  offerMeta: { fontSize: 12, color: THEME.textMuted, marginTop: 2 },
  offerPrice: { fontSize: 15, fontWeight: '800', color: THEME.text },
  visitLink: { fontSize: 11.5, fontWeight: '700', color: THEME.primary },
  muted: { fontSize: 13.5, color: THEME.textMuted },
  errorText: { fontSize: 14, color: THEME.danger },
});
