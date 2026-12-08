import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { AppState, type AppStateStatus } from 'react-native';
import { QueryClient, useQueryClient } from '@tanstack/react-query';
import { dataClient } from '@/lib/data/client';
import { qk } from '@/lib/data/queryKeys';
import { disablePushForThisDevice, enablePush, pushState, syncPushToken } from '@/lib/push/push';
import type { AuthUser } from '@/types/auth';

export interface AuthCtx {
  user: AuthUser | null;
  loading: boolean;
  role: 'parent' | 'teacher' | 'admin' | null;
  familyId: string | null;
  teacherId: string | null;
  inAuthFlow: boolean;
  setInAuthFlow: (value: boolean) => void;
  signIn: (email: string, password: string) => Promise<AuthUser>;
  signOut: () => Promise<void>;
  refresh: () => Promise<void>;
}

const AuthContext = createContext<AuthCtx | undefined>(undefined);

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}

export function createQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: { staleTime: 30_000, retry: 1, gcTime: 10 * 60_000 },
      mutations: { retry: 0 },
    },
  });
}

export const queryClient = createQueryClient();

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [loading, setLoading] = useState(true);
  const [inAuthFlow, setInAuthFlow] = useState(false);
  const qc = useQueryClient();
  const appStateRef = useRef<AppStateStatus>('active');

  // ────────────────────────────────────────────────────────────────
  // App lifecycle listener (refetch on foreground)
  // ────────────────────────────────────────────────────────────────
  useEffect(() => {
    if (!user?.id) return;

    try {
      const subscription = AppState.addEventListener('change', (state) => {
        appStateRef.current = state;
        
        // Refetch critical data when app comes to foreground
        if (state === 'active') {
          // broad prefixes: these keys are scoped by family id, not by the profile id
          for (const k of ['bookings', 'payments', 'terms', 'gating', 'sessions', 'conversations', 'notifications']) {
            qc.invalidateQueries({ queryKey: [k] });
          }
        }
      });

      return () => {
        subscription.remove();
      };
    } catch (e) {
      console.warn('AppState listener setup error:', e);
    }
  }, [user?.id, qc]);

  // ────────────────────────────────────────────────────────────────
  // Push notifications: ask once after login, then keep this phone's token registered
  // ────────────────────────────────────────────────────────────────
  useEffect(() => {
    if (!user?.id) return;
    let cancelled = false;
    (async () => {
      try {
        console.log('[push] effect, user =', user?.id);
        const state = await pushState();
        console.log('[push] state =', state);
        if (cancelled || state === 'unsupported') return;
        if (state === 'default') await enablePush();   // shows the system permission prompt
        else await syncPushToken();                    // already allowed (or denied -> does nothing)
      } catch (e) {
        console.warn('[push] setup failed', e);
      }
    })();
    return () => { cancelled = true; };
  }, [user?.id]);

  const refresh = useCallback(async () => {
    try {
      const u = await dataClient.getMyContext();
      setUser(u);
    } catch (e) {
      console.warn('Failed to refresh user context:', e);
      setUser(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
    const off = dataClient.onAuthChange((event) => {
      if (event === 'SIGNED_OUT') {
        setUser(null);
        setInAuthFlow(false);
        queryClient.clear();
        return;
      }
      // Keep callback sync; defer async work
      setTimeout(() => {
        void refresh();
      }, 0);
    });
    return off;
  }, [refresh]);

  const value = useMemo<AuthCtx>(
    () => ({
      user,
      loading,
      role: user?.role ?? null,
      familyId: user?.familyId ?? null,
      teacherId: user?.teacherId ?? null,
      inAuthFlow,
      setInAuthFlow,
      signIn: async (email, password) => {
        const u = await dataClient.signIn(email, password);
        setUser(u);
        return u;
      },
      signOut: async () => {
        setInAuthFlow(false);
        await disablePushForThisDevice();      // stop notifications for this account on this phone
        await dataClient.signOut();
        setUser(null);
        queryClient.clear();
      },
      refresh,
    }),
    [user, loading, inAuthFlow, refresh]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}