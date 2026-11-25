import React from 'react';
import { View } from 'react-native';
import { ShopAccountView } from '@/components/shopper/ShopAccountView';
import { useAppMode } from '@/contexts/AppModeContext';

export default function TabSlot5MoreOrAccount() {
  const { appMode } = useAppMode();
  if (appMode === 'shopper') return <ShopAccountView />;
  return <View />;
}
