import { Platform } from 'react-native';
import * as Application from 'expo-application';
import { dataClient } from '@/lib/data/client';

/**
 * Push notifications via Firebase Cloud Messaging (@react-native-firebase/messaging).
 *
 * The native Firebase module is loaded lazily, so the app still starts (push simply reports
 * 'unsupported') in builds that do not contain it yet, e.g. Expo Go or an older dev build.
 */

export type PushState = 'unsupported' | 'denied' | 'default' | 'granted';
export type PushToast = { title: string; body: string; url?: string };

let _messaging: any;
function fb(): any | null {
  if (_messaging !== undefined) return _messaging || null;
  try {
    _messaging = require('@react-native-firebase/messaging').default;
  } catch {
    _messaging = null;
  }
  return _messaging || null;
}

function platform(): 'ios' | 'android' | null {
  return Platform.OS === 'ios' ? 'ios' : Platform.OS === 'android' ? 'android' : null;
}

/** Kept for API compatibility. Android falls back to FCM's default channel (see PUSH_NOTIFICATIONS_SETUP.md). */
export async function ensureChannel() {}

export async function pushState(): Promise<PushState> {
  const m = fb();
  if (!m || !platform()) return 'unsupported';
  try {
    const s = await m().hasPermission();
    const A = m.AuthorizationStatus;
    if (s === A.AUTHORIZED || s === A.PROVISIONAL) return 'granted';
    if (s === A.DENIED) return 'denied';
    return 'default'; // not asked yet
  } catch {
    return 'unsupported';
  }
}

let lastToken: string | null = null;

/** Registers this device's FCM token with the backend (only when the user has allowed notifications). */
export async function syncPushToken(): Promise<string | null> {
  const m = fb();
  const p = platform();
  if (!m || !p) return null;
  if ((await pushState()) !== 'granted') return null;
  try {
    if (Platform.OS === 'ios') await m().registerDeviceForRemoteMessages();
    const token: string | null = await m().getToken();
    if (!token) return null;
    await dataClient.registerDevice(token, p, {
      appVersion: Application.nativeApplicationVersion ?? undefined,
      locale: Intl.DateTimeFormat().resolvedOptions().locale,
    });
    lastToken = token;
    return token;
  } catch (e) {
    console.warn('[push] could not register device', e);
    return null;
  }
}

/** Asks for permission (if needed) and registers the device. */
export async function enablePush(): Promise<'ok' | PushState> {
  const m = fb();
  if (!m || !platform()) return 'unsupported';

  const state = await pushState();
  if (state === 'unsupported') return 'unsupported';
  if (state === 'denied') return 'denied'; // the user has to switch it on in the phone's settings

  if (state === 'default') {
    try {
      const s = await m().requestPermission();
      const A = m.AuthorizationStatus;
      if (!(s === A.AUTHORIZED || s === A.PROVISIONAL)) return 'denied';
    } catch {
      return 'denied';
    }
  }
  const token = await syncPushToken();
  return token ? 'ok' : 'unsupported';
}

/** Call before signing out: stops notifications for this account on this phone. */
export async function disablePushForThisDevice() {
  const m = fb();
  if (!m) return;
  try {
    const token: string | null = lastToken ?? (await m().getToken());
    if (token) await dataClient.unregisterDevice(token);
    await m().deleteToken();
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
  const m = fb();
  if (!m || !platform()) return () => {};

  const unsubs: Array<() => void> = [];
  try {
    // app is open: the system shows nothing, so we show our own banner
    unsubs.push(
      m().onMessage(async (msg: any) => {
        onToast({
          title: msg?.notification?.title ?? '',
          body: msg?.notification?.body ?? '',
          url: msg?.data?.action_url || undefined,
        });
      })
    );
    // tapped while the app was in the background
    unsubs.push(m().onNotificationOpenedApp((msg: any) => onOpen(msg?.data?.action_url || undefined)));
    // tapped while the app was closed
    m()
      .getInitialNotification()
      .then((msg: any) => {
        if (msg) onOpen(msg?.data?.action_url || undefined);
      })
      .catch(() => {});
    // FCM rotates tokens now and then
    unsubs.push(m().onTokenRefresh(() => void syncPushToken()));
  } catch (e) {
    console.warn('[push] listeners failed', e);
  }
  return () => unsubs.forEach(u => { try { u(); } catch { /* ignore */ } });
}