import { useState, useCallback, useMemo, useSyncExternalStore } from "react";
import {
  StoredLocation,
  LOCATION_KEY,
  RECENT_LOCATIONS_KEY,
  DEFAULT_LOCATION,
  readShopStorageRaw,
  setStoredLocation,
  removeRecentLocation as removeStoredRecentLocation,
  clearRecentLocations as clearStoredRecentLocations,
  subscribeShopStorage,
} from "../lib/storage";

/**
 * Customer location shared across the page. `isDefaultLocation` is true until the customer
 * picks a location or allows GPS, so screens can avoid presenting distances as real.
 */
export function useCustomerLocation() {
  const raw = useSyncExternalStore(
    subscribeShopStorage,
    () => readShopStorageRaw(LOCATION_KEY),
    () => null
  );
  const recentRaw = useSyncExternalStore(
    subscribeShopStorage,
    () => readShopStorageRaw(RECENT_LOCATIONS_KEY),
    () => null
  );
  const [isLocating, setIsLocating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const location = useMemo<StoredLocation>(() => {
    if (!raw) return DEFAULT_LOCATION;
    try {
      return JSON.parse(raw);
    } catch {
      return DEFAULT_LOCATION;
    }
  }, [raw]);

  const recentLocations = useMemo<StoredLocation[]>(() => {
    if (!recentRaw) return [];
    try {
      const parsed = JSON.parse(recentRaw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }, [recentRaw]);

  const isDefaultLocation = raw === null;

  const updateLocation = useCallback((newLoc: StoredLocation) => {
    setStoredLocation(newLoc);
    setError(null);
  }, []);

  const removeRecentLocation = useCallback((loc: StoredLocation) => {
    removeStoredRecentLocation(loc);
  }, []);

  const clearRecentLocations = useCallback(() => {
    clearStoredRecentLocations();
  }, []);

  const requestBrowserLocation = useCallback((): Promise<boolean> => {
    return new Promise((resolve) => {
      if (!navigator.geolocation) {
        setError("Location isn't available in this browser. Search for your area instead.");
        resolve(false);
        return;
      }

      setIsLocating(true);
      setError(null);

      navigator.geolocation.getCurrentPosition(
        async (pos) => {
          const lat = Number(pos.coords.latitude.toFixed(4));
          const lng = Number(pos.coords.longitude.toFixed(4));

          let address = "Current location";
          let area = "Near you";
          let pincode: string | undefined;

          try {
            const res = await fetch(
              `https://nominatim.openstreetmap.org/reverse?format=jsonv2&addressdetails=1&lat=${lat}&lon=${lng}`,
              { headers: { "Accept-Language": "en" } }
            );
            if (res.ok) {
              const data = await res.json();
              const addr = data?.address || {};
              const localArea =
                addr.suburb ||
                addr.neighbourhood ||
                addr.quarter ||
                addr.city_district ||
                addr.town ||
                addr.village ||
                addr.city;
              const city = addr.city || addr.town || addr.state_district || addr.state;
              if (localArea && city && localArea !== city) {
                address = `${localArea}, ${city}`;
                area = localArea;
              } else if (localArea) {
                address = localArea;
                area = localArea;
              } else if (data?.display_name) {
                const parts = String(data.display_name).split(",").map((p) => p.trim());
                area = parts[0] || area;
                address = parts.slice(0, 2).join(", ") || address;
              }
              if (addr.postcode) pincode = String(addr.postcode);
            }
          } catch {
            // Keep generic "Current location" fallback when reverse geocoding fails
          }

          setIsLocating(false);
          updateLocation({ lat, lng, address, area, pincode });
          resolve(true);
        },
        (err) => {
          setIsLocating(false);
          setError(err.message || "Couldn't get your location. Search for your area instead.");
          resolve(false);
        },
        { timeout: 10000, enableHighAccuracy: true }
      );
    });
  }, [updateLocation]);

  return {
    location,
    recentLocations,
    isDefaultLocation,
    updateLocation,
    removeRecentLocation,
    clearRecentLocations,
    requestBrowserLocation,
    isLocating,
    error,
  };
}
