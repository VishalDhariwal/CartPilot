import { useRouter } from 'expo-router';
import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { DEFAULT_MAIN_TABS, PAGE_MAP, PageId, TAB_SLOT_ROUTES, isValidPageId } from '@/constants/pages';
import { hasRole, useStaffAuth } from '@/contexts/StaffAuthContext';
import { secureStorage } from '@/lib/storage';

type TabTuple = [PageId, PageId, PageId, PageId];

interface TabConfigContextValue {
  mainTabs: TabTuple;
  effectiveTabs: TabTuple;
  isLoaded: boolean;
  setMainTabs: (tabs: TabTuple) => Promise<void>;
  resetMainTabs: () => Promise<void>;
  getRouteForPage: (pageId: PageId) => string;
  navigateToPage: (pageId: PageId) => void;
}

const TabConfigContext = createContext<TabConfigContextValue | null>(null);

function sanitizeTabs(raw: unknown): TabTuple {
  if (!Array.isArray(raw)) return [...DEFAULT_MAIN_TABS] as TabTuple;
  const unique: PageId[] = [];
  for (const item of raw) {
    if (typeof item === 'string' && isValidPageId(item) && !unique.includes(item)) {
      unique.push(item);
    }
    if (unique.length === 4) break;
  }
  for (const fallback of DEFAULT_MAIN_TABS) {
    if (unique.length >= 4) break;
    if (!unique.includes(fallback)) unique.push(fallback);
  }
  return unique.slice(0, 4) as TabTuple;
}

export function TabConfigProvider({ children }: { children: React.ReactNode }) {
  const { activeStore } = useStaffAuth();
  const router = useRouter();
  const [mainTabs, setMainTabsState] = useState<TabTuple>([...DEFAULT_MAIN_TABS] as TabTuple);
  const [isLoaded, setIsLoaded] = useState(false);

  useEffect(() => {
    let mounted = true;
    void (async () => {
      try {
        const raw = await secureStorage.getMainTabs();
        if (raw && mounted) {
          setMainTabsState(sanitizeTabs(JSON.parse(raw)));
        }
      } catch {
        // Fallback to defaults if storage cannot be parsed
      } finally {
        if (mounted) setIsLoaded(true);
      }
    })();
    return () => {
      mounted = false;
    };
  }, []);

  // Ensure every tab slot respects the signed-in user's store role; replace restricted slots with allowed defaults
  const effectiveTabs = useMemo<TabTuple>(() => {
    const role = activeStore?.role;
    const allowed: PageId[] = [];
    for (const id of mainTabs) {
      const meta = PAGE_MAP[id];
      if (meta && hasRole(role, meta.minRole) && !allowed.includes(id)) {
        allowed.push(id);
      }
    }
    for (const fallback of DEFAULT_MAIN_TABS) {
      if (allowed.length >= 4) break;
      const meta = PAGE_MAP[fallback];
      if (meta && hasRole(role, meta.minRole) && !allowed.includes(fallback)) {
        allowed.push(fallback);
      }
    }
    return allowed.slice(0, 4) as TabTuple;
  }, [mainTabs, activeStore?.role]);

  const setMainTabs = useCallback(async (tabs: TabTuple) => {
    const clean = sanitizeTabs(tabs);
    setMainTabsState(clean);
    await secureStorage.setMainTabs(JSON.stringify(clean));
  }, []);

  const resetMainTabs = useCallback(async () => {
    const def = [...DEFAULT_MAIN_TABS] as TabTuple;
    setMainTabsState(def);
    await secureStorage.setMainTabs(null);
  }, []);

  const getRouteForPage = useCallback(
    (pageId: PageId): string => {
      const idx = effectiveTabs.indexOf(pageId);
      if (idx >= 0 && idx < TAB_SLOT_ROUTES.length) {
        return TAB_SLOT_ROUTES[idx];
      }
      return PAGE_MAP[pageId].stackRoute;
    },
    [effectiveTabs]
  );

  const navigateToPage = useCallback(
    (pageId: PageId) => {
      const target = getRouteForPage(pageId);
      router.push(target as any);
    },
    [getRouteForPage, router]
  );

  return (
    <TabConfigContext.Provider
      value={{
        mainTabs,
        effectiveTabs,
        isLoaded,
        setMainTabs,
        resetMainTabs,
        getRouteForPage,
        navigateToPage,
      }}
    >
      {children}
    </TabConfigContext.Provider>
  );
}

export function useTabConfig(): TabConfigContextValue {
  const ctx = useContext(TabConfigContext);
  if (!ctx) {
    throw new Error('useTabConfig must be used inside TabConfigProvider');
  }
  return ctx;
}

export function useNavigateToPage() {
  return useTabConfig().navigateToPage;
}
