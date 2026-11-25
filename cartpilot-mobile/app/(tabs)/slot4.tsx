import React from 'react';
import { PageRenderer } from '@/components/screens/PageRenderer';
import { ShopOrdersView } from '@/components/shopper/ShopOrdersView';
import { useAppMode } from '@/contexts/AppModeContext';
import { useTabConfig } from '@/contexts/TabConfigContext';

export default function TabSlot4() {
  const { appMode } = useAppMode();
  const { effectiveTabs } = useTabConfig();
  if (appMode === 'shopper') return <ShopOrdersView />;
  return <PageRenderer pageId={effectiveTabs[3]} />;
}
