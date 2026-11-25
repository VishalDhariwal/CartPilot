import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';

const KEYS = {
  STAFF_TOKEN: 'cp_staff_token',
  CUSTOMER_TOKEN: 'cp_customer_token',
  ACTIVE_STORE_ID: 'cp_active_store_id',
  API_BASE_URL: 'cp_api_base_url',
  MAIN_TABS: 'cp_main_tabs_v1',
  APP_MODE: 'cp_app_mode_v1',
  CART: 'cp_customer_cart_v1',
  LOCATION: 'cp_customer_loc_v1',
  SELECTED_STORE: 'cp_customer_selected_store_v1',
} as const;

async function getItem(key: string): Promise<string | null> {
  if (Platform.OS === 'web') {
    try {
      return typeof localStorage !== 'undefined' ? localStorage.getItem(key) : null;
    } catch {
      return null;
    }
  }
  return SecureStore.getItemAsync(key);
}

async function setItem(key: string, value: string | null): Promise<void> {
  if (Platform.OS === 'web') {
    try {
      if (typeof localStorage !== 'undefined') {
        if (value === null) localStorage.removeItem(key);
        else localStorage.setItem(key, value);
      }
    } catch {}
    return;
  }
  if (value === null) {
    await SecureStore.deleteItemAsync(key);
  } else {
    await SecureStore.setItemAsync(key, value);
  }
}

export const secureStorage = {
  getToken: () => getItem(KEYS.STAFF_TOKEN),
  setToken: (token: string | null) => setItem(KEYS.STAFF_TOKEN, token),
  getCustomerToken: () => getItem(KEYS.CUSTOMER_TOKEN),
  setCustomerToken: (token: string | null) => setItem(KEYS.CUSTOMER_TOKEN, token),
  getActiveStoreId: () => getItem(KEYS.ACTIVE_STORE_ID),
  setActiveStoreId: (storeId: string | null) => setItem(KEYS.ACTIVE_STORE_ID, storeId),
  getApiBaseUrl: () => getItem(KEYS.API_BASE_URL),
  setApiBaseUrl: (url: string | null) => setItem(KEYS.API_BASE_URL, url),
  getMainTabs: () => getItem(KEYS.MAIN_TABS),
  setMainTabs: (tabsJson: string | null) => setItem(KEYS.MAIN_TABS, tabsJson),
  getAppMode: () => getItem(KEYS.APP_MODE),
  setAppMode: (mode: string | null) => setItem(KEYS.APP_MODE, mode),
  getCartJson: () => getItem(KEYS.CART),
  setCartJson: (json: string | null) => setItem(KEYS.CART, json),
  getLocationJson: () => getItem(KEYS.LOCATION),
  setLocationJson: (json: string | null) => setItem(KEYS.LOCATION, json),
  getSelectedStoreJson: () => getItem(KEYS.SELECTED_STORE),
  setSelectedStoreJson: (json: string | null) => setItem(KEYS.SELECTED_STORE, json),
};
