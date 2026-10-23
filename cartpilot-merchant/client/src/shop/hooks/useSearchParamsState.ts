import { useLocation } from "wouter";
import { useCallback, useMemo } from "react";

export function useSearchParamsState() {
  const [location, setLocation] = useLocation();

  const searchParams = useMemo(() => {
    return new URLSearchParams(window.location.search);
  }, [location, window.location.search]);

  const setParam = useCallback(
    (key: string, value: string | null | undefined) => {
      const current = new URLSearchParams(window.location.search);
      if (value === null || value === undefined || value === "") {
        current.delete(key);
      } else {
        current.set(key, value);
      }
      const qs = current.toString();
      const base = location.split("?")[0];
      setLocation(qs ? `${base}?${qs}` : base);
    },
    [location, setLocation]
  );

  const setParams = useCallback(
    (updates: Record<string, string | null | undefined | string[]>) => {
      const current = new URLSearchParams(window.location.search);
      Object.entries(updates).forEach(([k, v]) => {
        if (v === null || v === undefined || v === "") {
          current.delete(k);
        } else if (Array.isArray(v)) {
          current.delete(k);
          v.forEach((item) => current.append(k, item));
        } else {
          current.set(k, v);
        }
      });
      const qs = current.toString();
      const base = location.split("?")[0];
      setLocation(qs ? `${base}?${qs}` : base);
    },
    [location, setLocation]
  );

  return {
    searchParams,
    setParam,
    setParams,
  };
}
