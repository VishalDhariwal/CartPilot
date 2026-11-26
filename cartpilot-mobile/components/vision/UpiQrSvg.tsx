import QRCode from 'qrcode';
import React, { useMemo } from 'react';
import { StyleSheet, View } from 'react-native';
import Svg, { Path, Rect } from 'react-native-svg';

export function UpiQrSvg({ value, size = 180 }: { value: string; size?: number }) {
  const qrData = useMemo(() => {
    try {
      const qr = QRCode.create(value, { errorCorrectionLevel: 'M' });
      const count = qr.modules.size;
      const data = qr.modules.data;
      const parts: string[] = [];
      for (let r = 0; r < count; r++) {
        for (let c = 0; c < count; c++) {
          if (data[r * count + c]) {
            parts.push(`M${c},${r}h1v1h-1z`);
          }
        }
      }
      return { count, path: parts.join('') };
    } catch {
      return null;
    }
  }, [value]);

  if (!qrData) return null;
  const pad = 2;
  const viewSize = qrData.count + pad * 2;

  return (
    <View style={[styles.wrap, { width: size + 16, height: size + 16 }]}>
      <Svg
        width={size}
        height={size}
        viewBox={`-${pad} -${pad} ${viewSize} ${viewSize}`}
      >
        <Rect x={-pad} y={-pad} width={viewSize} height={viewSize} fill="#ffffff" />
        <Path d={qrData.path} fill="#0f172a" />
      </Svg>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    backgroundColor: '#ffffff',
    borderRadius: 14,
    padding: 8,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: '#e2e8f0',
    alignSelf: 'center',
  },
});
