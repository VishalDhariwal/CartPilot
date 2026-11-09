export interface StoredLocation {
  lat: number;
  lng: number;
  address: string;
  pincode?: string;
  area?: string;
}

export interface StoredStore {
  slug: string;
  name: string;
}

export const LOCATION_KEY = "cartpilot_customer_location";
export const STORE_KEY = "cartpilot_selected_store";

// Tiny pub/sub so every component reading location / selected store updates together
// (same tab via notify(), other tabs via the browser "storage" event).
type StorageListener = () => void;
const storageListeners = new Set<StorageListener>();

export function subscribeShopStorage(listener: StorageListener): () => void {
  storageListeners.add(listener);
  const onStorage = (e: StorageEvent) => {
    if (!e.key || e.key === LOCATION_KEY || e.key === STORE_KEY) listener();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    storageListeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

function notifyShopStorage() {
  storageListeners.forEach((l) => l());
}

export function readShopStorageRaw(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
const SESSIONS_KEY = "cartpilot_assistant_sessions";

export const DEFAULT_LOCATION: StoredLocation = {
  lat: 26.9124,
  lng: 75.7873,
  address: "C-Scheme, Jaipur",
  pincode: "302001",
  area: "C-Scheme",
};

export function getStoredLocation(): StoredLocation {
  try {
    const raw = localStorage.getItem(LOCATION_KEY);
    return raw ? JSON.parse(raw) : DEFAULT_LOCATION;
  } catch {
    return DEFAULT_LOCATION;
  }
}

export function setStoredLocation(loc: StoredLocation): void {
  try {
    localStorage.setItem(LOCATION_KEY, JSON.stringify(loc));
  } catch {}
  notifyShopStorage();
}

export function getStoredSelectedStore(): StoredStore | null {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function setStoredSelectedStore(store: StoredStore | null): void {
  try {
    if (store) {
      localStorage.setItem(STORE_KEY, JSON.stringify(store));
    } else {
      localStorage.removeItem(STORE_KEY);
    }
  } catch {}
  notifyShopStorage();
}

export interface AssistantStoredSession {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  messages: Array<{
    id: string;
    role: "user" | "assistant";
    content: string;
    blocks?: any[];
    createdAt: number;
  }>;
}

export function getStoredAssistantSessions(): AssistantStoredSession[] {
  try {
    const raw = localStorage.getItem(SESSIONS_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

export function saveStoredAssistantSessions(sessions: AssistantStoredSession[]): void {
  try {
    // Keep max 20 sessions, each up to 50 messages (§4.4)
    const trimmed = sessions.slice(0, 20).map((s) => ({
      ...s,
      messages: s.messages.slice(-50),
    }));
    localStorage.setItem(SESSIONS_KEY, JSON.stringify(trimmed));
  } catch {}
}
