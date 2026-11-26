import React from 'react';
import { PageRenderer } from '@/components/screens/PageRenderer';
import { ShopHomeView } from '@/components/shopper/ShopHomeView';
import { useAppMode } from '@/contexts/AppModeContext';
import { useTabConfig } from '@/contexts/TabConfigContext';

export default function TabSlot1() {
  const { appMode } = useAppMode();
  const { effectiveTabs } = useTabConfig();
  if (appMode === 'shopper') return <ShopHomeView />;
  return <PageRenderer pageId={effectiveTabs[0]} />;
}
