import { Ionicons } from '@expo/vector-icons';
import { CameraView, useCameraPermissions } from 'expo-camera';
import * as ImageManipulator from 'expo-image-manipulator';
import React, { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Image,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from 'react-native';
import { THEME } from '@/constants/theme';
import { merchantApi } from '@/lib/api';
import { formatQty, formatRupees } from '@/lib/format';

export type StagedVisionBillItem = {
  product: any;
  qty: number;
  enteredAs: 'qty' | 'weight';
  needsReview: boolean;
  confidence: number;
  doubtReason?: string | null;
  cropB64?: string | null;
  boxId?: string;
  candidates?: any[];
};

type ReviewDetection = {
  boxId: string;
  boxNorm: [number, number, number, number];
  cropB64?: string | null;
  confidence: number;
  tier: 'high' | 'low_confidence' | 'unmatched';
  doubtReason?: string | null;
  selectedProduct: any | null;
  originalProductId?: string | null;
  candidates: any[];
  qty: number;
  confirmed: boolean;
  rememberOnSave: boolean;
  action: 'confirm' | 'swap' | 'assign' | 'remove';
};

export function CounterVisionModal({
  visible,
  storeId,
  onClose,
  onBarcodeHit,
  onApplyScanned,
}: {
  visible: boolean;
  storeId: string;
  onClose: () => void;
  onBarcodeHit: (product: any) => void;
  onApplyScanned: (items: StagedVisionBillItem[], scanId?: string) => void;
}) {
  const [permission, requestPermission] = useCameraPermissions();
  const cameraRef = useRef<CameraView | null>(null);
  const barcodeCooldownRef = useRef<number>(0);

  const [scanning, setScanning] = useState(false);
  const [capturedUri, setCapturedUri] = useState<string | null>(null);
  const [scanId, setScanId] = useState<string | undefined>(undefined);
  const [latencyMs, setLatencyMs] = useState<number>(0);
  const [rows, setRows] = useState<ReviewDetection[]>([]);
  const [focusedBoxId, setFocusedBoxId] = useState<string | null>(null);

  // Manual search picker for swapping a doubtful/unmatched item
  const [pickerBoxId, setPickerBoxId] = useState<string | null>(null);
  const [pickerQuery, setPickerQuery] = useState('');
  const [pickerResults, setPickerResults] = useState<any[]>([]);
  const [pickerBusy, setPickerBusy] = useState(false);

  useEffect(() => {
    if (!visible) {
      setCapturedUri(null);
      setRows([]);
      setScanId(undefined);
      setPickerBoxId(null);
      setPickerQuery('');
      setFocusedBoxId(null);
    }
  }, [visible]);

  useEffect(() => {
    if (!pickerBoxId || !pickerQuery.trim()) {
      setPickerResults([]);
      return;
    }
    const timer = setTimeout(async () => {
      setPickerBusy(true);
      try {
        const res = await merchantApi.posLookup(storeId, { q: pickerQuery.trim() });
        setPickerResults(res?.results || res?.items || []);
      } catch {
        setPickerResults([]);
      } finally {
        setPickerBusy(false);
      }
    }, 200);
    return () => clearTimeout(timer);
  }, [pickerBoxId, pickerQuery, storeId]);

  const handleBarcodeScanned = async ({ data }: { data: string }) => {
    const now = Date.now();
    if (!data || scanning || capturedUri || now - barcodeCooldownRef.current < 1600) return;
    barcodeCooldownRef.current = now;
    try {
      const res = await merchantApi.posLookup(storeId, { ean: data.trim() });
      const list = res?.results || res?.items || [];
      if (list.length > 0) {
        onBarcodeHit(list[0]);
        onClose();
      }
    } catch {
      // Ignore unknown barcode and allow full counter photo capture
    }
  };

  const handleCaptureAndScan = async () => {
    if (!cameraRef.current || scanning) return;
    setScanning(true);
    try {
      const photo = await cameraRef.current.takePictureAsync({ quality: 0.8 });
      if (!photo?.uri) throw new Error('Could not capture photo');
      const manipulated = await ImageManipulator.manipulateAsync(
        photo.uri,
        [{ resize: { width: 1200 } }],
        { compress: 0.82, format: ImageManipulator.SaveFormat.JPEG, base64: true }
      );
      if (!manipulated.base64) throw new Error('Image compression failed');

      setCapturedUri(manipulated.uri);
      const res = await merchantApi.visionScanCounter(storeId, { image_b64: manipulated.base64 });
      setScanId(res.scan_id);
      setLatencyMs(res.latency_ms || 0);

      const mapped: ReviewDetection[] = (res.detections || []).map((d: any, i: number) => {
        const tier = d.confidence_tier || 'unmatched';
        const primary = d.primary || null;
        const unit = String(primary?.unit || 'piece').toLowerCase();
        const defaultLoose =
          Array.isArray(primary?.quick_weights) && primary.quick_weights.length
            ? Number(primary.quick_weights[0])
            : 500;

        return {
          boxId: d.box_id || `box_${i + 1}`,
          boxNorm: (d.box_norm || [0.1, 0.1, 0.9, 0.9]) as [number, number, number, number],
          cropB64: d.crop_b64 || null,
          confidence: Number(d.confidence || 0),
          tier,
          doubtReason: d.doubt_reason || null,
          selectedProduct: primary,
          originalProductId: primary?.product_id || null,
          candidates: d.candidates || [],
          qty: unit === 'piece' ? 1 : defaultLoose,
          confirmed: tier === 'high',
          rememberOnSave: tier !== 'high',
          action: tier === 'high' ? 'confirm' : primary ? 'confirm' : 'assign',
        };
      });

      // Pin doubtful & unmatched boxes to top so owner immediately sees highlighted warnings
      mapped.sort((a, b) => {
        const rank = { unmatched: 0, low_confidence: 1, high: 2 };
        return rank[a.tier] - rank[b.tier];
      });
      setRows(mapped);
    } catch (err: any) {
      Alert.alert('Vision Scan Failed', err?.message || 'Ensure vision worker is running.');
      setCapturedUri(null);
    } finally {
      setScanning(false);
    }
  };

  const confirmRow = (boxId: string) => {
    setRows((prev) =>
      prev.map((r) => (r.boxId === boxId ? { ...r, confirmed: true, action: 'confirm' } : r))
    );
  };

  const swapRowProduct = (boxId: string, prod: any, isAssign = false) => {
    const unit = String(prod.unit || 'piece').toLowerCase();
    const defaultLoose =
      Array.isArray(prod.quick_weights) && prod.quick_weights.length
        ? Number(prod.quick_weights[0])
        : 500;
    setRows((prev) =>
      prev.map((r) =>
        r.boxId === boxId
          ? {
              ...r,
              selectedProduct: prod,
              tier: unit === 'piece' ? 'high' : 'low_confidence',
              qty: unit === 'piece' ? 1 : defaultLoose,
              confirmed: unit === 'piece',
              action: isAssign ? 'assign' : 'swap',
              rememberOnSave: true,
              doubtReason: unit === 'piece' ? null : 'Loose item — confirm weight',
            }
          : r
      )
    );
    setPickerBoxId(null);
    setPickerQuery('');
  };

  const updateLooseWeight = (boxId: string, grams: number) => {
    setRows((prev) =>
      prev.map((r) => (r.boxId === boxId ? { ...r, qty: grams, confirmed: true } : r))
    );
  };

  const removeRow = (boxId: string) => {
    setRows((prev) => prev.filter((r) => r.boxId !== boxId));
  };

  const handleAddToBill = async () => {
    const active = rows.filter((r) => r.selectedProduct);
    if (active.length === 0) {
      Alert.alert('No Items Selected', 'Assign at least one item before adding to bill.');
      return;
    }

    // Send owner corrections & confirmations asynchronously to active learning index
    const corrections = active
      .filter((r) => r.action === 'swap' || r.action === 'assign' || r.tier !== 'high')
      .map((r) => ({
        box_id: r.boxId,
        detected_product_id: r.originalProductId || undefined,
        confirmed_product_id: r.selectedProduct?.product_id,
        action: r.action,
        crop_b64: r.rememberOnSave ? r.cropB64 || undefined : undefined,
        save_crop_as_ref: r.rememberOnSave,
      }));
    if (corrections.length > 0) {
      void merchantApi.visionSubmitFeedback(storeId, { scan_id: scanId, corrections }).catch(() => {});
    }

    const staged: StagedVisionBillItem[] = active.map((r) => {
      const unit = String(r.selectedProduct.unit || 'piece').toLowerCase();
      return {
        product: r.selectedProduct,
        qty: r.qty,
        enteredAs: unit === 'piece' ? 'qty' : 'weight',
        needsReview: !r.confirmed,
        confidence: r.confidence,
        doubtReason: r.doubtReason,
        cropB64: r.cropB64,
        boxId: r.boxId,
        candidates: r.candidates,
      };
    });
    onApplyScanned(staged, scanId);
    onClose();
  };

  const unconfirmedCount = rows.filter((r) => !r.confirmed || !r.selectedProduct).length;

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <View style={styles.screen}>
        <View style={styles.header}>
          <Pressable onPress={onClose} style={styles.closeBtn}>
            <Ionicons name="close" size={22} color="#ffffff" />
          </Pressable>
          <Text style={styles.headerTitle}>
            {capturedUri ? `Scanned Items (${rows.length})` : 'Counter Vision Scanner'}
          </Text>
          {capturedUri ? (
            <Pressable
              onPress={() => {
                setCapturedUri(null);
                setRows([]);
              }}
              style={styles.retakeBtn}
            >
              <Text style={styles.retakeText}>Retake</Text>
            </Pressable>
          ) : (
            <View style={{ width: 60 }} />
          )}
        </View>

        {!permission?.granted ? (
          <View style={styles.permWrap}>
            <Ionicons name="camera-outline" size={44} color={THEME.primary} />
            <Text style={styles.permTitle}>Camera Permission Required</Text>
            <Text style={styles.permSub}>
              Needed to scan counter items, barcodes, and product training photos.
            </Text>
            <Pressable style={styles.permBtn} onPress={() => void requestPermission()}>
              <Text style={styles.permBtnText}>Allow Camera Access</Text>
            </Pressable>
          </View>
        ) : !capturedUri ? (
          <View style={styles.cameraContainer}>
            <CameraView
              ref={cameraRef}
              style={StyleSheet.absoluteFill}
              facing="back"
              onBarcodeScanned={handleBarcodeScanned}
            />
            <View style={styles.cameraHintOverlay}>
              <Text style={styles.cameraHintText}>
                Place items on counter & tap Capture (or aim at barcode for instant scan)
              </Text>
            </View>
            <View style={styles.shutterRow}>
              <Pressable
                onPress={() => void handleCaptureAndScan()}
                disabled={scanning}
                style={[styles.shutterBtn, scanning && { opacity: 0.6 }]}
              >
                {scanning ? (
                  <ActivityIndicator color="#ffffff" size="large" />
                ) : (
                  <View style={styles.shutterInner} />
                )}
              </Pressable>
            </View>
          </View>
        ) : (
          <View style={{ flex: 1, backgroundColor: THEME.bg }}>
            {/* Captured Photo with Color-Coded Bounding Boxes (Green / Amber / Red) */}
            <View style={styles.previewWrap}>
              <Image source={{ uri: capturedUri }} style={styles.previewImg} resizeMode="contain" />
              {rows.map((r) => {
                const [x1, y1, x2, y2] = r.boxNorm;
                const color =
                  !r.selectedProduct || r.tier === 'unmatched'
                    ? '#ef4444'
                    : !r.confirmed || r.tier === 'low_confidence'
                    ? '#f59e0b'
                    : '#10b981';
                const focused = focusedBoxId === r.boxId;
                return (
                  <Pressable
                    key={r.boxId}
                    onPress={() => setFocusedBoxId(r.boxId)}
                    style={[
                      styles.bbox,
                      {
                        left: `${x1 * 100}%`,
                        top: `${y1 * 100}%`,
                        width: `${Math.max(4, (x2 - x1) * 100)}%`,
                        height: `${Math.max(4, (y2 - y1) * 100)}%`,
                        borderColor: color,
                        borderWidth: focused ? 3 : 2,
                        borderStyle: r.selectedProduct ? 'solid' : 'dashed',
                      },
                    ]}
                  >
                    <View style={[styles.bboxBadge, { backgroundColor: color }]}>
                      <Text style={styles.bboxBadgeText} numberOfLines={1}>
                        {!r.selectedProduct
                          ? 'Unknown'
                          : !r.confirmed
                          ? `Check? ${Math.round(r.confidence * 100)}%`
                          : r.selectedProduct.name.slice(0, 14)}
                      </Text>
                    </View>
                  </Pressable>
                );
              })}
              {scanning && (
                <View style={styles.scanningOverlay}>
                  <ActivityIndicator size="large" color="#ffffff" />
                  <Text style={{ color: '#ffffff', fontWeight: '700', marginTop: 8 }}>
                    Identifying items...
                  </Text>
                </View>
              )}
            </View>

            {unconfirmedCount > 0 && (
              <View style={styles.warnBanner}>
                <Ionicons name="alert-circle" size={18} color="#b45309" />
                <Text style={styles.warnBannerText}>
                  {unconfirmedCount} highlighted item{unconfirmedCount === 1 ? '' : 's'} need quick confirmation
                </Text>
              </View>
            )}

            <ScrollView contentContainerStyle={styles.listContent}>
              {rows.map((r) => {
                const isDoubt = !r.confirmed || r.tier !== 'high' || !r.selectedProduct;
                const isUnmatched = !r.selectedProduct;
                const unit = String(r.selectedProduct?.unit || 'piece').toLowerCase();
                const isLoose = r.selectedProduct && unit !== 'piece';
                const weights: number[] =
                  Array.isArray(r.selectedProduct?.quick_weights) && r.selectedProduct.quick_weights.length
                    ? r.selectedProduct.quick_weights
                    : [100, 250, 500, 1000];

                return (
                  <View
                    key={r.boxId}
                    style={[
                      styles.card,
                      isUnmatched
                        ? styles.cardUnmatched
                        : isDoubt
                        ? styles.cardDoubt
                        : styles.cardOk,
                      focusedBoxId === r.boxId && { borderWidth: 2.5 },
                    ]}
                  >
                    <View style={styles.cardTopRow}>
                      {r.cropB64 ? (
                        <Image
                          source={{ uri: `data:image/jpeg;base64,${r.cropB64}` }}
                          style={styles.cropThumb}
                        />
                      ) : null}

                      <View style={{ flex: 1 }}>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                          <View
                            style={[
                              styles.tierPill,
                              isUnmatched
                                ? { backgroundColor: '#fee2e2' }
                                : isDoubt
                                ? { backgroundColor: '#fef3c7' }
                                : { backgroundColor: '#d1fae5' },
                            ]}
                          >
                            <Text
                              style={[
                                styles.tierPillText,
                                isUnmatched
                                  ? { color: '#b91c1c' }
                                  : isDoubt
                                  ? { color: '#b45309' }
                                  : { color: '#065f46' },
                              ]}
                            >
                              {isUnmatched
                                ? 'Unrecognized'
                                : isDoubt
                                ? `Needs Check · ${Math.round(r.confidence * 100)}%`
                                : `Confirmed · ${Math.round(r.confidence * 100)}%`}
                            </Text>
                          </View>
                        </View>

                        <Text style={styles.itemName}>
                          {r.selectedProduct ? r.selectedProduct.name : 'Tap below to assign product'}
                        </Text>

                        {r.selectedProduct ? (
                          <Text style={styles.itemPrice}>
                            {formatRupees(r.selectedProduct.price_paise)}
                            {isLoose
                              ? ` / ${formatQty(r.selectedProduct.price_unit_qty || 1000, unit)}`
                              : ''}
                          </Text>
                        ) : null}

                        {r.doubtReason && !r.confirmed ? (
                          <Text style={styles.doubtMsg}>{r.doubtReason}</Text>
                        ) : null}
                      </View>

                      <Pressable onPress={() => removeRow(r.boxId)} hitSlop={8}>
                        <Ionicons name="trash-outline" size={18} color={THEME.danger} />
                      </Pressable>
                    </View>

                    {/* Loose weight quick-pick chips */}
                    {isLoose && (
                      <View style={styles.chipsRow}>
                        {weights.slice(0, 5).map((w) => (
                          <Pressable
                            key={w}
                            onPress={() => updateLooseWeight(r.boxId, w)}
                            style={[styles.sugChip, r.qty === w && styles.sugChipActive]}
                          >
                            <Text
                              style={[
                                styles.sugChipText,
                                r.qty === w && { color: '#ffffff' },
                              ]}
                            >
                              {formatQty(w, unit)}
                            </Text>
                          </Pressable>
                        ))}
                      </View>
                    )}

                    {/* Quick alternative suggestions for doubtful matches */}
                    {r.candidates.length > 0 && isDoubt && (
                      <View style={styles.chipsRow}>
                        {r.candidates.map((cand) => {
                          const selected = cand.product_id === r.selectedProduct?.product_id;
                          return (
                            <Pressable
                              key={cand.product_id}
                              onPress={() => swapRowProduct(r.boxId, cand, isUnmatched)}
                              style={[styles.sugChip, selected && styles.sugChipActive]}
                            >
                              <Text
                                style={[
                                  styles.sugChipText,
                                  selected && { color: '#ffffff' },
                                ]}
                                numberOfLines={1}
                              >
                                {cand.name} · {formatRupees(cand.price_paise)}
                              </Text>
                            </Pressable>
                          );
                        })}
                      </View>
                    )}

                    {/* Owner confirm / change / remember row */}
                    <View style={styles.cardActions}>
                      {r.selectedProduct && !r.confirmed && (
                        <Pressable onPress={() => confirmRow(r.boxId)} style={styles.confirmBtn}>
                          <Ionicons name="checkmark" size={15} color="#ffffff" />
                          <Text style={styles.confirmBtnText}>Looks Right</Text>
                        </Pressable>
                      )}
                      <Pressable
                        onPress={() => {
                          setPickerBoxId(pickerBoxId === r.boxId ? null : r.boxId);
                          setPickerQuery('');
                        }}
                        style={styles.changeBtn}
                      >
                        <Ionicons name="search" size={14} color={THEME.textSecondary} />
                        <Text style={styles.changeBtnText}>
                          {r.selectedProduct ? 'Change' : 'Search Item'}
                        </Text>
                      </Pressable>
                      {(r.action === 'swap' || r.action === 'assign') && (
                        <View style={styles.rememberWrap}>
                          <Text style={styles.rememberText}>Remember</Text>
                          <Switch
                            value={r.rememberOnSave}
                            onValueChange={(val) =>
                              setRows((prev) =>
                                prev.map((x) =>
                                  x.boxId === r.boxId ? { ...x, rememberOnSave: val } : x
                                )
                              )
                            }
                          />
                        </View>
                      )}
                    </View>

                    {/* Inline catalog search picker */}
                    {pickerBoxId === r.boxId && (
                      <View style={styles.pickerBox}>
                        <TextInput
                          style={styles.pickerInput}
                          placeholder="Search store product by name or SKU..."
                          placeholderTextColor={THEME.textLight}
                          value={pickerQuery}
                          onChangeText={setPickerQuery}
                          autoFocus
                        />
                        {pickerBusy && <ActivityIndicator size="small" color={THEME.primary} />}
                        {pickerResults.slice(0, 6).map((p) => (
                          <Pressable
                            key={p.product_id}
                            onPress={() => swapRowProduct(r.boxId, p, isUnmatched)}
                            style={styles.pickerRow}
                          >
                            <Text style={{ fontWeight: '700', color: THEME.text, flex: 1 }}>
                              {p.name}
                            </Text>
                            <Text style={{ fontWeight: '800', color: THEME.primary }}>
                              {formatRupees(p.price_paise)}
                            </Text>
                          </Pressable>
                        ))}
                      </View>
                    )}
                  </View>
                );
              })}
            </ScrollView>

            <View style={styles.footerDock}>
              <Text style={styles.latencyText}>
                {latencyMs > 0 ? `Scan took ${(latencyMs / 1000).toFixed(2)}s · ` : ''}
                {rows.filter((r) => r.selectedProduct).length} ready
              </Text>
              <Pressable onPress={() => void handleAddToBill()} style={styles.applyBtn}>
                <Text style={styles.applyBtnText}>
                  Add {rows.filter((r) => r.selectedProduct).length} Items to Bill
                </Text>
              </Pressable>
            </View>
          </View>
        )}
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#0f172a' },
  header: {
    paddingTop: 50,
    paddingBottom: 14,
    paddingHorizontal: 14,
    backgroundColor: '#0f172a',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  closeBtn: { padding: 6 },
  headerTitle: { color: '#ffffff', fontSize: 16, fontWeight: '800' },
  retakeBtn: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 8,
    backgroundColor: 'rgba(255,255,255,0.16)',
  },
  retakeText: { color: '#ffffff', fontWeight: '700', fontSize: 13 },
  permWrap: { flex: 1, backgroundColor: '#ffffff', alignItems: 'center', justifyContent: 'center', padding: 28, gap: 10 },
  permTitle: { fontSize: 18, fontWeight: '800', color: THEME.text },
  permSub: { fontSize: 13.5, color: THEME.textMuted, textAlign: 'center' },
  permBtn: { marginTop: 8, backgroundColor: THEME.primary, paddingHorizontal: 20, paddingVertical: 12, borderRadius: 12 },
  permBtnText: { color: '#ffffff', fontWeight: '700' },
  cameraContainer: { flex: 1, position: 'relative' },
  cameraHintOverlay: {
    position: 'absolute',
    top: 20,
    left: 20,
    right: 20,
    backgroundColor: 'rgba(15,23,42,0.72)',
    borderRadius: 12,
    padding: 10,
    alignItems: 'center',
  },
  cameraHintText: { color: '#ffffff', fontSize: 13, fontWeight: '600', textAlign: 'center' },
  shutterRow: {
    position: 'absolute',
    bottom: 38,
    left: 0,
    right: 0,
    alignItems: 'center',
  },
  shutterBtn: {
    width: 76,
    height: 76,
    borderRadius: 38,
    borderWidth: 4,
    borderColor: '#ffffff',
    backgroundColor: 'rgba(15,118,110,0.85)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  shutterInner: { width: 58, height: 58, borderRadius: 29, backgroundColor: '#ffffff' },
  previewWrap: { height: 220, backgroundColor: '#0f172a', position: 'relative' },
  previewImg: { width: '100%', height: '100%' },
  bbox: { position: 'absolute', borderRadius: 6 },
  bboxBadge: { position: 'absolute', top: -18, left: 0, paddingHorizontal: 6, paddingVertical: 2, borderRadius: 4, maxWidth: 130 },
  bboxBadgeText: { color: '#ffffff', fontSize: 10, fontWeight: '800' },
  scanningOverlay: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: 'rgba(15,23,42,0.6)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  warnBanner: {
    backgroundColor: '#fef3c7',
    borderBottomWidth: 1,
    borderBottomColor: '#fcd34d',
    paddingHorizontal: 14,
    paddingVertical: 9,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  warnBannerText: { color: '#92400e', fontSize: 12.5, fontWeight: '700' },
  listContent: { padding: 12, gap: 10 },
  card: { backgroundColor: '#ffffff', borderRadius: 14, padding: 12, borderWidth: 1.5, gap: 8 },
  cardOk: { borderColor: '#bbf7d0' },
  cardDoubt: { backgroundColor: '#fffbeb', borderColor: '#f59e0b' },
  cardUnmatched: { backgroundColor: '#fef2f2', borderColor: '#ef4444' },
  cardTopRow: { flexDirection: 'row', gap: 10, alignItems: 'flex-start' },
  cropThumb: { width: 56, height: 56, borderRadius: 8, backgroundColor: '#e2e8f0' },
  tierPill: { paddingHorizontal: 8, paddingVertical: 2, borderRadius: 999 },
  tierPillText: { fontSize: 11, fontWeight: '800' },
  itemName: { fontSize: 14.5, fontWeight: '800', color: THEME.text, marginTop: 4 },
  itemPrice: { fontSize: 13, fontWeight: '700', color: THEME.primary, marginTop: 2 },
  doubtMsg: { fontSize: 12, color: '#b45309', fontWeight: '600', marginTop: 3 },
  chipsRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  sugChip: {
    backgroundColor: '#ffffff',
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 5,
    maxWidth: '100%',
  },
  sugChipActive: { backgroundColor: THEME.primary, borderColor: THEME.primary },
  sugChipText: { fontSize: 12, fontWeight: '700', color: THEME.text },
  cardActions: { flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
  confirmBtn: {
    backgroundColor: '#15803d',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
  },
  confirmBtnText: { color: '#ffffff', fontSize: 12, fontWeight: '700' },
  changeBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
    backgroundColor: '#ffffff',
    borderWidth: 1,
    borderColor: '#cbd5e1',
  },
  changeBtnText: { fontSize: 12, fontWeight: '700', color: THEME.textSecondary },
  rememberWrap: { flexDirection: 'row', alignItems: 'center', gap: 4, marginLeft: 'auto' },
  rememberText: { fontSize: 11.5, color: THEME.textMuted, fontWeight: '600' },
  pickerBox: { backgroundColor: '#ffffff', borderRadius: 10, borderWidth: 1, borderColor: '#cbd5e1', padding: 8, gap: 6 },
  pickerInput: {
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 7,
    fontSize: 13.5,
    color: THEME.text,
  },
  pickerRow: { flexDirection: 'row', alignItems: 'center', paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: '#f1f5f9' },
  footerDock: {
    backgroundColor: '#ffffff',
    borderTopWidth: 1,
    borderTopColor: THEME.border,
    padding: 14,
    paddingBottom: 26,
    gap: 8,
  },
  latencyText: { fontSize: 12, color: THEME.textMuted, textAlign: 'center' },
  applyBtn: { backgroundColor: THEME.primary, borderRadius: 12, paddingVertical: 14, alignItems: 'center' },
  applyBtnText: { color: '#ffffff', fontSize: 15, fontWeight: '800' },
});
