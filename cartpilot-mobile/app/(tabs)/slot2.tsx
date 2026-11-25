import React from 'react';
import { PageRenderer } from '@/components/screens/PageRenderer';
import { ShopSearchView } from '@/components/shopper/ShopSearchView';
import { useAppMode } from '@/contexts/AppModeContext';
import { useTabConfig } from '@/contexts/TabConfigContext';

export default function TabSlot2() {
  const { appMode } = useAppMode();
  const { effectiveTabs } = useTabConfig();
  if (appMode === 'shopper') return <ShopSearchView />;
  return <PageRenderer pageId={effectiveTabs[1]} />;
}
