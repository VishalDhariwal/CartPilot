import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { StoreProfile } from '@/lib/shopperApi';
import { secureStorage } from '@/lib/storage';

export interface CustomerLocation {
  label: string;
  address: string;
  pincode: string;
  lat: number;
  lng: number;
  isDefault: boolean;
}

const DEFAULT_LOCATION: CustomerLocation = {
  label: 'Indiranagar, Bengaluru',
  address: '100 Feet Road, Indiranagar',
  pincode: '560038',
  lat: 12.9716,
  lng: 77.6412,
  isDefault: true,
};

export const PRESET_AREAS: Array<Omit<CustomerLocation, 'isDefault'>> = [
  {
    label: 'Indiranagar, Bengaluru',
    address: '100 Feet Road, Indiranagar, Bengaluru',
    pincode: '560038',
    lat: 12.9716,
    lng: 77.6412,
  },
  {
    label: 'Koramangala 4th Block',
    address: '80 Feet Road, Koramangala, Bengaluru',
    pincode: '560034',
    lat: 12.9352,
    lng: 77.6245,
  },
  {
    label: 'HSR Layout Sector 2',
    address: '27th Main Road, HSR Layout, Bengaluru',
    pincode: '560102',
    lat: 12.9121,
    lng: 77.6446,
  },
  {
    label: 'Jayanagar 4th Block',
    address: '11th Main, Jayanagar, Bengaluru',
    pincode: '560011',
    lat: 12.9299,
    lng: 77.5838,
  },
];

interface LocationContextValue {
  location: CustomerLocation;
  selectedStore: StoreProfile | null;
  setLocation: (loc: Omit<CustomerLocation, 'isDefault'>) => Promise<void>;
  selectStore: (store: StoreProfile | null) => Promise<void>;
}

const LocationContext = createContext<LocationContextValue | null>(null);

export function LocationProvider({ children }: { children: React.ReactNode }) {
  const [location, setLocationState] = useState<CustomerLocation>(DEFAULT_LOCATION);
  const [selectedStore, setSelectedStoreState] = useState<StoreProfile | null>(null);

  useEffect(() => {
    void (async () => {
      try {
        const [locJson, storeJson] = await Promise.all([
          secureStorage.getLocationJson(),
          secureStorage.getSelectedStoreJson(),
        ]);
        if (locJson) setLocationState(JSON.parse(locJson));
        if (storeJson) setSelectedStoreState(JSON.parse(storeJson));
      } catch {
        // ignore invalid storage
      }
    })();
  }, []);

  const setLocation = useCallback(async (loc: Omit<CustomerLocation, 'isDefault'>) => {
    const next: CustomerLocation = { ...loc, isDefault: false };
    setLocationState(next);
    await secureStorage.setLocationJson(JSON.stringify(next));
  }, []);

  const selectStore = useCallback(async (store: StoreProfile | null) => {
    setSelectedStoreState(store);
    await secureStorage.setSelectedStoreJson(store ? JSON.stringify(store) : null);
  }, []);

  return (
    <LocationContext.Provider value={{ location, selectedStore, setLocation, selectStore }}>
      {children}
    </LocationContext.Provider>
  );
}

export function useCustomerLocation() {
  const ctx = useContext(LocationContext);
  if (!ctx) throw new Error('useCustomerLocation must be used inside LocationProvider');
  return ctx;
}
