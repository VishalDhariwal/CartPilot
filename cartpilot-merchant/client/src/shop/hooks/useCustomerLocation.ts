import { useState, useEffect, useCallback } from "react";
import {
  StoredLocation,
  getStoredLocation,
  setStoredLocation,
  DEFAULT_LOCATION,
} from "../lib/storage";

export function useCustomerLocation() {
  const [location, setLocState] = useState<StoredLocation>(getStoredLocation);
  const [isLocating, setIsLocating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const updateLocation = useCallback((newLoc: StoredLocation) => {
    setLocState(newLoc);
    setStoredLocation(newLoc);
  }, []);

  const requestBrowserLocation = useCallback(() => {
    if (!navigator.geolocation) {
      setError("Geolocation is not supported by your browser");
      return;
    }

    setIsLocating(true);
    setError(null);

    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setIsLocating(false);
        const newLoc: StoredLocation = {
          lat: Number(pos.coords.latitude.toFixed(4)),
          lng: Number(pos.coords.longitude.toFixed(4)),
          address: "Current GPS Location",
          area: "Near you",
        };
        updateLocation(newLoc);
      },
      (err) => {
        setIsLocating(false);
        setError(err.message || "Failed to retrieve location");
      },
      { timeout: 10000, enableHighAccuracy: true }
    );
  }, [updateLocation]);

  return {
    location,
    updateLocation,
    requestBrowserLocation,
    isLocating,
    error,
  };
}
