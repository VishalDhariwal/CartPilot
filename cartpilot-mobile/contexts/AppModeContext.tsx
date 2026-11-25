import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { secureStorage } from '@/lib/storage';

export type AppMode = 'shopper' | 'merchant';

interface AppModeContextValue {
  appMode: AppMode;
  isLoaded: boolean;
  setAppMode: (mode: AppMode) => Promise<void>;
  toggleAppMode: () => Promise<void>;
}

const AppModeContext = createContext<AppModeContextValue | null>(null);

export function AppModeProvider({ children }: { children: React.ReactNode }) {
  const [appMode, setAppModeState] = useState<AppMode>('shopper');
  const [isLoaded, setIsLoaded] = useState(false);

  useEffect(() => {
    let mounted = true;
    void (async () => {
      try {
        const [savedMode, staffToken] = await Promise.all([
          secureStorage.getAppMode(),
          secureStorage.getToken(),
        ]);
        if (!mounted) return;
        if (savedMode === 'merchant' || savedMode === 'shopper') {
          setAppModeState(savedMode);
        } else if (staffToken) {
          setAppModeState('merchant');
        }
      } finally {
        if (mounted) setIsLoaded(true);
      }
    })();
    return () => {
      mounted = false;
    };
  }, []);

  const setAppMode = useCallback(async (mode: AppMode) => {
    setAppModeState(mode);
    await secureStorage.setAppMode(mode);
  }, []);

  const toggleAppMode = useCallback(async () => {
    const next: AppMode = appMode === 'shopper' ? 'merchant' : 'shopper';
    setAppModeState(next);
    await secureStorage.setAppMode(next);
  }, [appMode]);

  return (
    <AppModeContext.Provider value={{ appMode, isLoaded, setAppMode, toggleAppMode }}>
      {children}
    </AppModeContext.Provider>
  );
}

export function useAppMode(): AppModeContextValue {
  const ctx = useContext(AppModeContext);
  if (!ctx) throw new Error('useAppMode must be used inside AppModeProvider');
  return ctx;
}
