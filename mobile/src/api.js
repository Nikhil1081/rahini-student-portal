import { Platform } from 'react-native';
import * as SecureStore from 'expo-secure-store';

// Set EXPO_PUBLIC_API_URL to the Render API, e.g. https://rahini-api.onrender.com/api
export const API_URL = process.env.EXPO_PUBLIC_API_URL || 'http://localhost:4000/api';

const TOKEN_KEY = 'rp_token';
const isWeb = Platform.OS === 'web';
let token = null;

// Phones keep the token in secure storage. Browsers use localStorage instead.
const storage = {
  async get() {
    if (isWeb) return window.localStorage.getItem(TOKEN_KEY);
    return SecureStore.getItemAsync(TOKEN_KEY);
  },
  async set(value) {
    if (isWeb) return window.localStorage.setItem(TOKEN_KEY, value);
    return SecureStore.setItemAsync(TOKEN_KEY, value);
  },
  async remove() {
    if (isWeb) return window.localStorage.removeItem(TOKEN_KEY);
    return SecureStore.deleteItemAsync(TOKEN_KEY);
  }
};

export const session = {
  async load() {
    token = await storage.get();
    return token;
  },
  async save(value) {
    token = value;
    await storage.set(value);
  },
  async clear() {
    token = null;
    await storage.remove();
  },
  get token() {
    return token;
  }
};

export async function api(method, path, body) {
  let res;
  try {
    res = await fetch(API_URL + path, {
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {})
      },
      body: body ? JSON.stringify(body) : undefined
    });
  } catch {
    throw new Error('Cannot reach the server. Check your connection and try again.');
  }
  let data = null;
  try {
    data = await res.json();
  } catch {
    /* empty response */
  }
  if (!res.ok) {
    const err = new Error((data && data.error) || 'Something went wrong. Please try again.');
    err.status = res.status;
    throw err;
  }
  return data;
}

// Text download (CSV exports). Uses the same login token; the server decides access.
export async function apiText(path) {
  let res;
  try {
    res = await fetch(API_URL + path, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
  } catch {
    throw new Error('Cannot reach the server. Check your connection and try again.');
  }
  const text = await res.text();
  if (!res.ok) {
    let msg = 'Something went wrong. Please try again.';
    try { msg = JSON.parse(text).error || msg; } catch { /* not JSON */ }
    throw new Error(msg);
  }
  return text;
}
