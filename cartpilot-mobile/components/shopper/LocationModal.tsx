import { Ionicons } from '@expo/vector-icons';
import React from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { THEME } from '@/constants/theme';
import { PRESET_AREAS, useCustomerLocation } from '@/contexts/LocationContext';

interface LocationModalProps {
  visible: boolean;
  onClose: () => void;
}

export function LocationModal({ visible, onClose }: LocationModalProps) {
  const { location, setLocation } = useCustomerLocation();

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <Pressable style={styles.backdrop} onPress={onClose}>
        <Pressable style={styles.sheet} onPress={() => {}}>
          <View style={styles.header}>
            <View>
              <Text style={styles.title}>Select Delivery Area</Text>
              <Text style={styles.subtitle}>See open stores and live shelf stock near you</Text>
            </View>
            <Pressable onPress={onClose} hitSlop={8}>
              <Ionicons name="close" size={22} color={THEME.textMuted} />
            </Pressable>
          </View>

          <ScrollView contentContainerStyle={styles.list}>
            {PRESET_AREAS.map((area) => {
              const active = location.pincode === area.pincode && !location.isDefault;
              return (
                <Pressable
                  key={area.pincode}
                  onPress={() => {
                    void setLocation(area).then(onClose);
                  }}
                  style={[styles.row, active && styles.rowActive]}
                >
                  <Ionicons
                    name="location"
                    size={20}
                    color={active ? THEME.primary : THEME.textMuted}
                  />
                  <View style={{ flex: 1 }}>
                    <Text style={styles.areaLabel}>{area.label}</Text>
                    <Text style={styles.areaAddress}>
                      {area.address} · {area.pincode}
                    </Text>
                  </View>
                  {active ? (
                    <Ionicons name="checkmark-circle" size={20} color={THEME.primary} />
                  ) : null}
                </Pressable>
              );
            })}
          </ScrollView>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.45)',
    justifyContent: 'flex-end',
  },
  sheet: {
    backgroundColor: THEME.surface,
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    padding: 18,
    maxHeight: '72%',
    gap: 14,
  },
  header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start' },
  title: { fontSize: 18, fontWeight: '800', color: THEME.text },
  subtitle: { fontSize: 12.5, color: THEME.textMuted, marginTop: 2 },
  list: { gap: 10, paddingBottom: 12 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    padding: 13,
    borderRadius: 14,
    backgroundColor: THEME.surfaceMuted,
    borderWidth: 1,
    borderColor: THEME.border,
  },
  rowActive: { backgroundColor: THEME.primaryLight, borderColor: THEME.primaryBorder },
  areaLabel: { fontSize: 14.5, fontWeight: '700', color: THEME.text },
  areaAddress: { fontSize: 12, color: THEME.textMuted, marginTop: 2 },
});
