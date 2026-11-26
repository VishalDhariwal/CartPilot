import React from 'react';
import { PageId } from '@/constants/pages';
import { BillingView } from './BillingView';
import { CopilotView } from './CopilotView';
import { OnlineShopView } from './OnlineShopView';
import { OrdersView } from './OrdersView';
import { PurchaseView } from './PurchaseView';
import { SalesView } from './SalesView';
import { SettingsView } from './SettingsView';
import { StaffView } from './StaffView';
import { StockLedgerView } from './StockLedgerView';
import { StockView } from './StockView';
import { TodayView } from './TodayView';

export function PageRenderer({ pageId }: { pageId: PageId }) {
  switch (pageId) {
    case 'today':
      return <TodayView />;
    case 'billing':
      return <BillingView />;
    case 'orders':
      return <OrdersView />;
    case 'copilot':
      return <CopilotView />;
    case 'stock':
      return <StockView />;
    case 'sales':
      return <SalesView />;
    case 'stock-ledger':
      return <StockLedgerView />;
    case 'purchase':
      return <PurchaseView />;
    case 'online-shop':
      return <OnlineShopView />;
    case 'staff':
      return <StaffView />;
    case 'settings':
      return <SettingsView />;
    default:
      return <TodayView />;
  }
}
