import { Ionicons } from '@expo/vector-icons';
import { StoreRole } from '@/lib/api';

export type PageId =
  | 'today'
  | 'billing'
  | 'orders'
  | 'copilot'
  | 'stock'
  | 'sales'
  | 'stock-ledger'
  | 'purchase'
  | 'online-shop'
  | 'staff'
  | 'settings';

export type PageMeta = {
  id: PageId;
  label: string;
  tabLabel?: string;
  icon: keyof typeof Ionicons.glyphMap;
  minRole: StoreRole;
  stackRoute:
    | '/today'
    | '/billing'
    | '/orders'
    | '/copilot'
    | '/stock'
    | '/sales'
    | '/stock-ledger'
    | '/purchase'
    | '/online-shop'
    | '/staff'
    | '/settings';
};

export const ALL_PAGES: PageMeta[] = [
  { id: 'today', label: 'Today', icon: 'calendar-outline', minRole: 'staff', stackRoute: '/today' },
  { id: 'billing', label: 'Billing', icon: 'barcode-outline', minRole: 'staff', stackRoute: '/billing' },
  { id: 'orders', label: 'Orders', icon: 'clipboard-outline', minRole: 'staff', stackRoute: '/orders' },
  { id: 'copilot', label: 'Copilot', icon: 'sparkles-outline', minRole: 'staff', stackRoute: '/copilot' },
  { id: 'stock', label: 'Stock', icon: 'cube-outline', minRole: 'staff', stackRoute: '/stock' },
  { id: 'sales', label: 'Sales', icon: 'trending-up-outline', minRole: 'manager', stackRoute: '/sales' },
  {
    id: 'stock-ledger',
    label: 'Stock ledger',
    tabLabel: 'Ledger',
    icon: 'document-text-outline',
    minRole: 'manager',
    stackRoute: '/stock-ledger',
  },
  { id: 'purchase', label: 'Purchase', icon: 'car-outline', minRole: 'manager', stackRoute: '/purchase' },
  {
    id: 'online-shop',
    label: 'Online shop',
    tabLabel: 'Online',
    icon: 'globe-outline',
    minRole: 'manager',
    stackRoute: '/online-shop',
  },
  { id: 'staff', label: 'Staff', icon: 'people-outline', minRole: 'manager', stackRoute: '/staff' },
  { id: 'settings', label: 'Settings', icon: 'settings-outline', minRole: 'owner', stackRoute: '/settings' },
];

export const PAGE_MAP: Record<PageId, PageMeta> = ALL_PAGES.reduce(
  (acc, item) => {
    acc[item.id] = item;
    return acc;
  },
  {} as Record<PageId, PageMeta>
);

export const DEFAULT_MAIN_TABS: [PageId, PageId, PageId, PageId] = [
  'today',
  'billing',
  'orders',
  'copilot',
];

export const TAB_SLOT_ROUTES = [
  '/(tabs)',
  '/(tabs)/slot2',
  '/(tabs)/slot3',
  '/(tabs)/slot4',
] as const;

export function isValidPageId(value: string): value is PageId {
  return value in PAGE_MAP;
}
