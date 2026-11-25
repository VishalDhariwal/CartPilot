import { Platform, StyleSheet } from 'react-native';

export const THEME = {
  bg: '#f4f7f9',
  surface: '#ffffff',
  surfaceMuted: '#f8fafc',
  border: '#e2e8f0',
  borderSubtle: '#f1f5f9',
  primary: '#0f766e',
  primaryLight: '#f0fdfa',
  primaryBorder: '#99f6e4',
  danger: '#e11d48',
  dangerLight: '#fff1f2',
  dangerBorder: '#fecdd3',
  warning: '#d97706',
  warningLight: '#fffbeb',
  warningBorder: '#fde68a',
  success: '#059669',
  successLight: '#ecfdf5',
  successBorder: '#a7f3d0',
  text: '#0f172a',
  textSecondary: '#475569',
  textMuted: '#64748b',
  textLight: '#94a3b8',
} as const;

export const cardShadow = Platform.select({
  ios: {
    shadowColor: '#0f172a',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.05,
    shadowRadius: 8,
  },
  android: {
    elevation: 2,
  },
  default: {},
});

export const sharedStyles = StyleSheet.create({
  card: {
    backgroundColor: THEME.surface,
    borderRadius: 18,
    padding: 16,
    borderWidth: 1,
    borderColor: THEME.border,
    ...cardShadow,
  },
});
