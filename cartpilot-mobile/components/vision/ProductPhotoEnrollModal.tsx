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
  Text,
  View,
} from 'react-native';
import { THEME } from '@/constants/theme';
import { merchantApi } from '@/lib/api';

const ANGLE_GUIDES = ['Front', 'Back', 'Top', 'Left Side', 'Right Side', 'Angled'];

type CapturedShot = {
  uri: string;
  b64: string;
  tag: string;
};

export function ProductPhotoEnrollModal({
  visible,
  storeId,
  product,
  existingCount = 0,
  onClose,
  onEnrolled,
}: {
  visible: boolean;
  storeId: string;
  product: { product_id: string; name: string } | null;
  existingCount?: number;
  onClose: () => void;
  onEnrolled?: (addedCount: number) => void;
}) {
  const [permission, requestPermission] = useCameraPermissions();
  const cameraRef = useRef<CameraView | null>(null);
  const [shots, setShots] = useState<CapturedShot[]>([]);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!visible) setShots([]);
  }, [visible]);

  const currentTag = ANGLE_GUIDES[Math.min(shots.length, ANGLE_GUIDES.length - 1)];

  const takeShot = async () => {
    if (!cameraRef.current || busy || shots.length >= 6) return;
    try {
      const pic = await cameraRef.current.takePictureAsync({ quality: 0.78 });
      if (!pic?.uri) return;
      const resized = await ImageManipulator.manipulateAsync(
        pic.uri,
        [{ resize: { width: 800 } }],
        { compress: 0.82, format: ImageManipulator.SaveFormat.JPEG, base64: true }
      );
      if (!resized.base64) return;
      setShots((prev) => [...prev, { uri: resized.uri, b64: resized.base64!, tag: currentTag.toLowerCase().replace(' ', '_') }]);
    } catch {
      Alert.alert('Capture Error', 'Could not take photo.');
    }
  };

  const handleSave = async () => {
    if (!product || shots.length === 0 || busy) return;
    setBusy(true);
    try {
      const res = await merchantApi.visionEnrollProduct(storeId, product.product_id, {
        images_b64: shots.map((s) => s.b64),
        angle_tags: shots.map((s) => s.tag),
      });
      Alert.alert(
        'Photos Enrolled!',
        `${res.enrolled_count} photos indexed for ${product.name}. Ready for vision billing immediately.`
      );
      onEnrolled?.(res.enrolled_count);
      onClose();
    } catch (err: any) {
      Alert.alert('Enrollment Failed', err?.message || 'Ensure vision worker is running.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <View style={styles.screen}>
        <View style={styles.header}>
          <Pressable onPress={onClose} style={{ padding: 6 }}>
            <Ionicons name="close" size={22} color="#ffffff" />
          </Pressable>
          <View style={{ flex: 1, marginLeft: 8 }}>
            <Text style={styles.title} numberOfLines={1}>
              {product?.name || 'Product Photos'}
            </Text>
            <Text style={styles.sub}>
              Snap 5–6 angles ({shots.length}/6 taken · {existingCount} already saved)
            </Text>
          </View>
        </View>

        {!permission?.granted ? (
          <View style={styles.permWrap}>
            <Text style={styles.permText}>Allow camera access to capture product photos.</Text>
            <Pressable style={styles.permBtn} onPress={() => void requestPermission()}>
              <Text style={styles.permBtnText}>Allow Camera</Text>
            </Pressable>
          </View>
        ) : (
          <View style={{ flex: 1 }}>
            <View style={styles.cameraBox}>
              <CameraView ref={cameraRef} style={StyleSheet.absoluteFill} facing="back" />
              <View style={styles.guidePill}>
                <Text style={styles.guideText}>
                  {shots.length < 6 ? `Next shot: ${currentTag} view` : '6/6 ready to save!'}
                </Text>
              </View>
              {shots.length < 6 && (
                <Pressable onPress={() => void takeShot()} style={styles.captureBtn}>
                  <View style={styles.captureInner} />
                </Pressable>
              )}
            </View>

            <View style={styles.bottomSheet}>
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.thumbStrip}>
                {shots.map((s, idx) => (
                  <View key={`${s.uri}-${idx}`} style={styles.thumbCard}>
                    <Image source={{ uri: s.uri }} style={styles.thumbImg} />
                    <Pressable
                      onPress={() => setShots((prev) => prev.filter((_, i) => i !== idx))}
                      style={styles.removeBadge}
                    >
                      <Ionicons name="close" size={12} color="#ffffff" />
                    </Pressable>
                  </View>
                ))}
              </ScrollView>

              <Pressable
                disabled={shots.length === 0 || busy}
                onPress={() => void handleSave()}
                style={[styles.saveBtn, (shots.length === 0 || busy) && { opacity: 0.5 }]}
              >
                {busy ? (
                  <ActivityIndicator color="#ffffff" />
                ) : (
                  <Text style={styles.saveBtnText}>
                    Save & Index {shots.length} Photo{shots.length === 1 ? '' : 's'}
                  </Text>
                )}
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
    paddingBottom: 12,
    paddingHorizontal: 14,
    flexDirection: 'row',
    alignItems: 'center',
  },
  title: { color: '#ffffff', fontSize: 15.5, fontWeight: '800' },
  sub: { color: '#cbd5e1', fontSize: 12 },
  permWrap: { flex: 1, backgroundColor: '#ffffff', alignItems: 'center', justifyContent: 'center', padding: 24, gap: 12 },
  permText: { fontSize: 14, color: THEME.text },
  permBtn: { backgroundColor: THEME.primary, paddingHorizontal: 20, paddingVertical: 12, borderRadius: 12 },
  permBtnText: { color: '#ffffff', fontWeight: '700' },
  cameraBox: { flex: 1, position: 'relative' },
  guidePill: {
    position: 'absolute',
    top: 16,
    alignSelf: 'center',
    backgroundColor: 'rgba(15,23,42,0.75)',
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: 999,
  },
  guideText: { color: '#ffffff', fontSize: 13, fontWeight: '700' },
  captureBtn: {
    position: 'absolute',
    bottom: 24,
    alignSelf: 'center',
    width: 72,
    height: 72,
    borderRadius: 36,
    borderWidth: 4,
    borderColor: '#ffffff',
    backgroundColor: 'rgba(15,118,110,0.85)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  captureInner: { width: 54, height: 54, borderRadius: 27, backgroundColor: '#ffffff' },
  bottomSheet: { backgroundColor: '#ffffff', padding: 14, paddingBottom: 28, gap: 12 },
  thumbStrip: { gap: 10, minHeight: 74, alignItems: 'center' },
  thumbCard: { position: 'relative' },
  thumbImg: { width: 68, height: 68, borderRadius: 10, backgroundColor: '#f1f5f9' },
  removeBadge: {
    position: 'absolute',
    top: -6,
    right: -6,
    width: 20,
    height: 20,
    borderRadius: 10,
    backgroundColor: THEME.danger,
    alignItems: 'center',
    justifyContent: 'center',
  },
  saveBtn: { backgroundColor: THEME.primary, borderRadius: 12, paddingVertical: 14, alignItems: 'center' },
  saveBtnText: { color: '#ffffff', fontWeight: '800', fontSize: 15 },
});
