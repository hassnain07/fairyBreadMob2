import { Platform } from 'react-native';
import * as Application from 'expo-application';
import { dataClient } from '@/lib/data/client';

/**
 * Push notifications via Firebase Cloud Messaging (@react-native-firebase/messaging).
 *
 * Works with BOTH library styles:
 *   - new modular API  (getMessaging(), getToken(m), onMessage(m, cb) …)  – current versions
 *   - old namespaced API (messaging().getToken() …)                         – older versions
 * The native module is loaded lazily so the app still starts when it is missing.
 */

export type PushState = 'unsupported' | 'denied' | 'default' | 'granted';
export type PushToast = { title: string; body: string; url?: string };

// Firebase's permission status codes
const AUTH = { NOT_DETERMINED: -1, DENIED: 0, AUTHORIZED: 1, PROVISIONAL: 2 };

type Api = {
  hasPermission(): Promise<number>;
  requestPermission(): Promise<number>;
  getToken(): Promise<string | null>;
  deleteToken(): Promise<void>;
  registerForRemote(): Promise<void>;
  onMessage(cb: (msg: any) => void): () => void;
  onOpened(cb: (msg: any) => void): () => void;
  getInitial(): Promise<any>;
  onTokenRefresh(cb: (t: string) => void): () => void;
};

let _api: Api | null | undefined;

function api(): Api | null {
  if (_api !== undefined) return _api;
  try {
    const mod = require('@react-native-firebase/messaging');

    if (typeof mod.getMessaging === 'function') {
      // ── modular API ──
      const m = mod.getMessaging();
      _api = {
        hasPermission: () => mod.hasPermission(m),
        requestPermission: () => mod.requestPermission(m),
        getToken: () => mod.getToken(m),
        deleteToken: () => mod.deleteToken(m),
        registerForRemote: () => (mod.registerDeviceForRemoteMessages ? mod.registerDeviceForRemoteMessages(m) : Promise.resolve()),
        onMessage: cb => mod.onMessage(m, cb),
        onOpened: cb => mod.onNotificationOpenedApp(m, cb),
        getInitial: () => mod.getInitialNotification(m),
        onTokenRefresh: cb => mod.onTokenRefresh(m, cb),
      };
    } else if (typeof mod.default === 'function') {
      // ── namespaced API (older versions) ──
      const m = mod.default();
      _api = {
        hasPermission: () => m.hasPermission(),
        requestPermission: () => m.requestPermission(),
        getToken: () => m.getToken(),
        deleteToken: () => m.deleteToken(),
        registerForRemote: () => m.registerDeviceForRemoteMessages(),
        onMessage: cb => m.onMessage(cb),
        onOpened: cb => m.onNotificationOpenedApp(cb),
        getInitial: () => m.getInitialNotification(),
        onTokenRefresh: cb => m.onTokenRefresh(cb),
      };
    } else {
      console.warn('[push] messaging module has no usable API. Its exports:', Object.keys(mod).join(', '));
      _api = null;
    }
  } catch (e) {
    console.warn('[push] could not load Firebase messaging:', String((e as any)?.message ?? e));
    _api = null;
  }
  return _api ?? null;
}

function platform(): 'ios' | 'android' | null {
  return Platform.OS === 'ios' ? 'ios' : Platform.OS === 'android' ? 'android' : null;
}

/** Kept for API compatibility. Android falls back to FCM's default channel (see PUSH_NOTIFICATIONS_SETUP.md). */
export async function ensureChannel() {}

export async function pushState(): Promise<PushState> {
  const a = api();
  if (!a || !platform()) return 'unsupported';
  try {
    const s = await a.hasPermission();
    if (s === AUTH.AUTHORIZED || s === AUTH.PROVISIONAL) return 'granted';
    if (s === AUTH.DENIED) return 'denied';
    return 'default'; // not asked yet
  } catch (e) {
    console.warn('[push] pushState error:', String((e as any)?.message ?? e));
    return 'unsupported';
  }
}

let lastToken: string | null = null;

/** Registers this device's FCM token with the backend (only when the user has allowed notifications). */
export async function syncPushToken(): Promise<string | null> {
  const a = api();
  const p = platform();
  if (!a || !p) return null;
  if ((await pushState()) !== 'granted') return null;
  try {
    if (Platform.OS === 'ios') await a.registerForRemote();
    const token = await a.getToken();
    if (!token) {
      console.warn('[push] Firebase returned no token');
      return null;
    }
    await dataClient.registerDevice(token, p, {
      appVersion: Application.nativeApplicationVersion ?? undefined,
      locale: Intl.DateTimeFormat().resolvedOptions().locale,
    });
    console.log('[push] device registered');
    lastToken = token;
    return token;
  } catch (e) {
    console.warn('[push] could not register device:', String((e as any)?.message ?? e));
    return null;
  }
}

/** Asks for permission (if needed) and registers the device. */
export async function enablePush(): Promise<'ok' | PushState> {
  const a = api();
  if (!a || !platform()) return 'unsupported';

  const state = await pushState();
  if (state === 'unsupported') return 'unsupported';
  if (state === 'denied') return 'denied'; // the user has to switch it on in the phone's settings

  if (state === 'default') {
    try {
      const s = await a.requestPermission();
      if (!(s === AUTH.AUTHORIZED || s === AUTH.PROVISIONAL)) return 'denied';
    } catch (e) {
      console.warn('[push] requestPermission error:', String((e as any)?.message ?? e));
      return 'denied';
    }
  }
  const token = await syncPushToken();
  return token ? 'ok' : 'unsupported';
}

/** Call before signing out: stops notifications for this account on this phone. */
export async function disablePushForThisDevice() {
  const a = api();
  if (!a) return;
  try {
    const token = lastToken ?? (await a.getToken());
    if (token) await dataClient.unregisterDevice(token);
    await a.deleteToken();
  } catch {
    /* best effort */
  }
  lastToken = null;
}

/**
 * Foreground messages -> onToast.  Taps on a notification (app in background OR closed) -> onOpen(action_url).
 * Returns an unsubscribe function.
 */
export function startPushListeners(onToast: (n: PushToast) => void, onOpen: (url?: string) => void) {
  const a = api();
  if (!a || !platform()) return () => {};

  const unsubs: Array<() => void> = [];
  try {
    // app is open: the system shows nothing, so we show our own banner
    unsubs.push(
      a.onMessage(msg => {
        onToast({
          title: msg?.notification?.title ?? '',
          body: msg?.notification?.body ?? '',
          url: msg?.data?.action_url || undefined,
        });
      })
    );
    // tapped while the app was in the background
    unsubs.push(a.onOpened(msg => onOpen(msg?.data?.action_url || undefined)));
    // tapped while the app was closed
    a.getInitial()
      .then(msg => {
        if (msg) onOpen(msg?.data?.action_url || undefined);
      })
      .catch(() => {});
    // FCM rotates tokens now and then
    unsubs.push(a.onTokenRefresh(() => void syncPushToken()));
  } catch (e) {
    console.warn('[push] listeners failed', e);
  }
  return () => unsubs.forEach(u => { try { u(); } catch { /* ignore */ } });
}