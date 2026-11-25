import React from 'react';
import { PageRenderer } from '@/components/screens/PageRenderer';
import { ShopAssistantView } from '@/components/shopper/ShopAssistantView';
import { useAppMode } from '@/contexts/AppModeContext';
import { useTabConfig } from '@/contexts/TabConfigContext';

export default function TabSlot3() {
  const { appMode } = useAppMode();
  const { effectiveTabs } = useTabConfig();
  if (appMode === 'shopper') return <ShopAssistantView />;
  return <PageRenderer pageId={effectiveTabs[2]} />;
}
