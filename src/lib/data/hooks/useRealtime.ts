import { useEffect, useRef } from 'react';
import { AppState, type AppStateStatus } from 'react-native';
import { useQueryClient } from '@tanstack/react-query';
import { supabase } from '../../supabase';
import { qk } from '../queryKeys';
import { useAuth } from '@/app/_providers';

export function useRealtime() {
  const qc = useQueryClient();
  const { user } = useAuth();
  const channelsRef = useRef<any[]>([]);
  const appStateRef = useRef<AppStateStatus>('active');

  useEffect(() => {
    if (!user?.id) return;

    // ── Notifications channel ────────────────────────────
    // Only notifications is in the realtime publication; invalidate by prefix
    // so family-scoped keys (bookings, payments, terms, gating) all clear.
    const notificationsChannel = supabase
      .channel(`notifications:${user.id}`)
      .on(
        'postgres_changes',
        {
          event: 'INSERT',
          schema: 'public',
          table: 'notifications',
          filter: `recipient_id=eq.${user.id}`,
        },
        (payload) => {
          qc.invalidateQueries({ queryKey: ['notifications'] });
          qc.invalidateQueries({ queryKey: ['bookings'] });
          qc.invalidateQueries({ queryKey: ['payments'] });
          qc.invalidateQueries({ queryKey: ['terms'] });
          qc.invalidateQueries({ queryKey: ['gating'] });
          qc.invalidateQueries({ queryKey: ['sessions'] });
          qc.invalidateQueries({ queryKey: ['conversations'] });
          qc.invalidateQueries({ queryKey: ['reports'] });
          qc.invalidateQueries({ queryKey: ['assessments'] });
          qc.invalidateQueries({ queryKey: ['shopOrders'] });
        }
      )
      .subscribe();

    channelsRef.current.push(notificationsChannel);

    // ── Messages channel ─────────────────────────────────
    const messagesChannel = supabase
      .channel('messages:all')
      .on(
        'postgres_changes',
        {
          event: 'INSERT',
          schema: 'public',
          table: 'messages',
        },
        (payload) => {
          const msg = payload.new as any;
          qc.invalidateQueries({ queryKey: ['conversations'] });
          if (msg?.conversation_id) {
            qc.invalidateQueries({ queryKey: qk.messages(msg.conversation_id) });
          }
        }
      )
      .subscribe();

    channelsRef.current.push(messagesChannel);

    // ── App state: pause/resume ───────────────────────────
    const subscription = AppState.addEventListener('change', (state) => {
      appStateRef.current = state;

      if (state === 'active') {
        channelsRef.current.forEach((ch) => ch.subscribe());
        qc.invalidateQueries({ queryKey: ['bookings'] });
        qc.invalidateQueries({ queryKey: ['payments'] });
        qc.invalidateQueries({ queryKey: ['conversations'] });
      } else if (state === 'background') {
        channelsRef.current.forEach((ch) => ch.unsubscribe());
      }
    });

    return () => {
      subscription.remove();
      channelsRef.current.forEach((ch) => supabase.removeChannel(ch));
      channelsRef.current = [];
    };
  }, [user?.id, qc]);
}
