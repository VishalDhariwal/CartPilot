import { useState, useCallback, useMemo, useSyncExternalStore } from "react";
import {
  StoredLocation,
  LOCATION_KEY,
  DEFAULT_LOCATION,
  readShopStorageRaw,
  setStoredLocation,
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

  const isDefaultLocation = raw === null;

  const updateLocation = useCallback((newLoc: StoredLocation) => {
    setStoredLocation(newLoc);
  }, []);

  const requestBrowserLocation = useCallback(() => {
    if (!navigator.geolocation) {
      setError("Location isn't available in this browser. Enter your area instead.");
      return;
    }

    setIsLocating(true);
    setError(null);

    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setIsLocating(false);
        updateLocation({
          lat: Number(pos.coords.latitude.toFixed(4)),
          lng: Number(pos.coords.longitude.toFixed(4)),
          address: "Current location",
          area: "Near you",
        });
      },
      (err) => {
        setIsLocating(false);
        setError(err.message || "Couldn't get your location. Enter your area instead.");
      },
      { timeout: 10000, enableHighAccuracy: true }
    );
  }, [updateLocation]);

  return {
    location,
    isDefaultLocation,
    updateLocation,
    requestBrowserLocation,
    isLocating,
    error,
  };
}
