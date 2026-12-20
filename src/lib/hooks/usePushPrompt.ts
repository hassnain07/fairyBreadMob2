import { useCallback, useEffect, useState } from 'react';
import * as SecureStore from 'expo-secure-store';
import { pushState } from '@/lib/push/push';
import { useAuth } from '@/app/_providers';

const PROMPT_KEY = (userId: string) => `push_prompt_shown_${userId}`;
const PROMPT_COOLDOWN_MS = 30 * 24 * 60 * 60 * 1000; // 30 days

export type PushPromptState = 'idle' | 'show' | 'granted' | 'denied';

/**
 * Returns whether to show the in-app push pre-prompt.
 * - 'show'    → render the pre-prompt card
 * - 'granted' → already enabled, no prompt needed
 * - 'denied'  → user declined at OS level
 * - 'idle'    → still loading or unsupported
 */
export function usePushPrompt() {
  const { user, enablePushIfNeeded } = useAuth();
  const [state, setState] = useState<PushPromptState>('idle');

  useEffect(() => {
    if (!user?.id) return;
    let cancelled = false;

    (async () => {
      const ps = await pushState();
      if (cancelled) return;

      if (ps === 'granted') { setState('granted'); return; }
      if (ps === 'denied')  { setState('denied');  return; }
      if (ps !== 'default') { setState('idle');    return; }

      // Check if we already showed the prompt recently
      try {
        const raw = await SecureStore.getItemAsync(PROMPT_KEY(user.id));
        if (raw) {
          const shownAt = parseInt(raw, 10);
          if (Date.now() - shownAt < PROMPT_COOLDOWN_MS) {
            setState('idle');
            return;
          }
        }
      } catch { /* SecureStore unavailable in Expo Go */ }

      if (!cancelled) setState('show');
    })();

    return () => { cancelled = true; };
  }, [user?.id]);

  const onEnable = useCallback(async () => {
    setState('idle');
    await enablePushIfNeeded();
    const ps = await pushState();
    // 'denied' means the OS dialog was dismissed without granting — keep showing
    // the card in 'denied' state so the caller can show a settings hint.
    setState(ps === 'granted' ? 'granted' : ps === 'denied' ? 'denied' : 'idle');
  }, [enablePushIfNeeded]);

  const onDismiss = useCallback(async () => {
    setState('idle');
    if (user?.id) {
      try {
        await SecureStore.setItemAsync(PROMPT_KEY(user.id), String(Date.now()));
      } catch { /* ignore */ }
    }
  }, [user?.id]);

  return { state, onEnable, onDismiss };
}
