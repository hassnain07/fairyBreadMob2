import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  FlatList,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Flag, Send, X } from 'lucide-react-native';
import { colors, type, space, radius, shadow } from '@/theme';
import { useAuth } from '@/app/_providers';
import { Skeleton } from '@/components/ui/Skeleton';
import { ChatBubble, DayDivider, dayKey } from '@/components/domain/ChatBubble';
import { useSendMessage } from '../hooks';
import { dataClient } from '@/lib/data/client';
import { inboxTime } from '@/lib/utils/chatTime';
import type { ChatMessage } from '@/types/message';
import type { ParentMessagesStackProps } from '@/app/navigation/types';

// ── Helpers ───────────────────────────────────────────────────────────────────

function initials(name: string): string {
  return name.split(' ').map(w => w[0]).join('').slice(0, 2).toUpperCase();
}

// ── Report sheet ──────────────────────────────────────────────────────────────

const REPORT_REASONS = [
  'Harassment or bullying',
  'Inappropriate content',
  'Spam',
  'Other',
];

function ReportSheet({
  message,
  onClose,
}: {
  message: ChatMessage;
  onClose: () => void;
}) {
  const [reason, setReason]   = useState('');
  const [note, setNote]       = useState('');
  const [loading, setLoading] = useState(false);
  const [done, setDone]       = useState(false);

  const submit = async () => {
    if (!reason) return;
    if (message.id.startsWith('tmp-')) return; // optimistic message not yet saved
    setLoading(true);
    try {
      await dataClient.reportContent({
        messageId: message.id,
        reason,
        note: note.trim() || undefined,
      });
      setDone(true);
    } catch {
      Alert.alert('Error', 'Could not submit report. Please try again.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <Pressable style={sty.backdrop} onPress={onClose}>
      <Pressable style={sty.sheet} onPress={e => e.stopPropagation()}>
        <View style={sty.sheetHandle} />
        <View style={sty.sheetHeader}>
          <Flag size={18} color={colors.pink} />
          <Text style={sty.sheetTitle}>Report message</Text>
          <TouchableOpacity onPress={onClose} hitSlop={12} style={{ marginLeft: 'auto' }}>
            <X size={18} color={colors.muted} />
          </TouchableOpacity>
        </View>

        {done ? (
          <View style={{ padding: space.lg, alignItems: 'center', gap: space.md }}>
            <Text style={sty.doneText}>Thank you — your report has been submitted.</Text>
            <TouchableOpacity style={sty.closeBtn} onPress={onClose}>
              <Text style={sty.closeBtnText}>Close</Text>
            </TouchableOpacity>
          </View>
        ) : (
          <>
            <Text style={sty.sheetDesc}>Select a reason:</Text>
            {REPORT_REASONS.map(r => (
              <TouchableOpacity
                key={r}
                style={[sty.reasonRow, reason === r && sty.reasonRowActive]}
                onPress={() => setReason(r)}
                activeOpacity={0.7}
              >
                <Text style={[sty.reasonText, reason === r && sty.reasonTextActive]}>{r}</Text>
              </TouchableOpacity>
            ))}
            <TextInput
              style={sty.noteInput}
              placeholder="Additional details (optional)"
              placeholderTextColor={colors.muted}
              value={note}
              onChangeText={setNote}
              multiline
              numberOfLines={3}
              textAlignVertical="top"
            />
            <View style={sty.sheetFooter}>
              <TouchableOpacity style={sty.cancelBtn} onPress={onClose}>
                <Text style={sty.cancelBtnText}>Cancel</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[sty.submitBtn, (!reason || loading) && sty.submitBtnDisabled]}
                onPress={submit}
                disabled={!reason || loading}
              >
                {loading
                  ? <ActivityIndicator size="small" color="#fff" />
                  : <Text style={sty.submitBtnText}>Submit report</Text>
                }
              </TouchableOpacity>
            </View>
          </>
        )}
        <View style={{ height: space.xl }} />
      </Pressable>
    </Pressable>
  );
}

// ── Main screen ───────────────────────────────────────────────────────────────

export function ChatDetailPage({ route, navigation }: ParentMessagesStackProps<'ChatDetail'>) {
  const { conversationId, otherPartyName, kind } = route.params;
  const { user } = useAuth();
  const insets = useSafeAreaInsets();
  const qc = useQueryClient();

  const [messages, setMessages]     = useState<ChatMessage[]>([]);
  const [draft, setDraft]           = useState('');
  const [loading, setLoading]       = useState(true);
  const [sendError, setSendError]   = useState<string | null>(null);
  const [reportMsg, setReportMsg]   = useState<ChatMessage | null>(null);
  // false = not blocked, true = I blocked them, 'by_them' = they blocked me
  const [blockState, setBlockState] = useState<false | true | 'by_them'>(false);

  const flatListRef  = useRef<FlatList>(null);
  const sendMutation = useSendMessage();

  // ── Check if I have blocked the other party on load (parent_teacher only) ──
  useEffect(() => {
    if (kind !== 'parent_teacher') return;
    dataClient.getBlockedUsers().then(list => {
      // We can only see our own blocks from this RPC.
      // 'by_them' is detected reactively when send_message returns 'blocked'.
      // We don't know the other party's profile_id here, so we just initialise
      // to false; the send error path will flip to 'by_them' if needed.
      setBlockState(false);
    }).catch(() => {});
  }, [kind, conversationId]);

  // ── Load + subscribe ────────────────────────────────────────────────────────
  useEffect(() => {
    let mounted = true;

    const load = async () => {
      setLoading(true);
      try {
        const msgs = await dataClient.getMessages(conversationId);
        if (!mounted) return;
        setMessages(
          (msgs ?? []).slice().sort(
            (a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime()
          )
        );
        await dataClient.markConversationRead(conversationId);
      } finally {
        if (mounted) setLoading(false);
      }
    };

    void load();

    const sub = dataClient.onMessagesChange?.(conversationId, (msg) => {
      setMessages(prev => {
        if (prev.some(m => m.id === msg.id)) return prev;
        return [...prev, msg].sort(
          (a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime()
        );
      });
    });

    return () => {
      mounted = false;
      sub?.unsubscribe?.();
    };
  }, [conversationId]);

  // ── Scroll to bottom on new message ────────────────────────────────────────
  const scrollToEnd = useCallback((animated = true) => {
    if (messages.length > 0) {
      flatListRef.current?.scrollToEnd({ animated });
    }
  }, [messages.length]);

  // ── Send ────────────────────────────────────────────────────────────────────
  const handleSend = useCallback(async () => {
    const body = draft.trim();
    if (!body) return;

    setDraft('');
    setSendError(null);

    const optimistic: ChatMessage = {
      id:              `tmp-${Date.now()}`,
      conversation_id: conversationId,
      sender_role:     user?.role as ChatMessage['sender_role'],
      sender_name:     user?.fullName ?? user?.firstName ?? '',
      body,
      created_at:      new Date().toISOString(),
    };
    setMessages(prev => [...prev, optimistic]);

    try {
      await sendMutation.mutateAsync({ conversationId, body });
      const updated = await dataClient.getMessages(conversationId);
      setMessages(
        (updated ?? []).slice().sort(
          (a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime()
        )
      );
    } catch (e: any) {
      setMessages(prev => prev.filter(m => m.id !== optimistic.id));
      setDraft(body);
      // 'blocked' error means the other party blocked us (or we blocked them
      // and the server caught it). Disable the composer instead of showing a
      // retryable error banner.
      if (e?.code === 'blocked' || e?.message === 'blocked') {
        setBlockState('by_them');
      } else {
        setSendError(e?.message ?? 'Failed to send. Tap to retry.');
      }
    }
  }, [draft, conversationId, user, sendMutation]);

  // ── Long-press: report / block ──────────────────────────────────────────────
  const handleLongPress = useCallback((item: ChatMessage) => {
    const isOwn = item.sender_role === user?.role;
    if (isOwn || !item.sender_id) return;
    if (item.id.startsWith('tmp-')) return; // optimistic — not yet persisted

    const options: any[] = [
      {
        text: 'Report message',
        onPress: () => setReportMsg(item),
      },
    ];

    // Block is only enforced server-side for parent_teacher conversations
    if (kind === 'parent_teacher') {
      options.push({
        text: 'Block this person',
        style: 'destructive',
        onPress: () => {
          Alert.alert(
            'Block this person?',
            'They will no longer be able to message you.',
            [
              { text: 'Cancel', style: 'cancel' },
              {
                text: 'Block',
                style: 'destructive',
                onPress: async () => {
                  try {
                    await dataClient.blockUser(item.sender_id!);
                    setBlockState(true);
                    qc.invalidateQueries({ queryKey: ['blocked_users'] });
                  } catch (e: any) {
                    Alert.alert('Error', e?.message ?? 'Could not block user.');
                  }
                },
              },
            ]
          );
        },
      });
    }

    options.push({ text: 'Cancel', style: 'cancel' });
    Alert.alert('Message options', undefined, options);
  }, [user?.role, kind, qc]);

  // ── Render list item ────────────────────────────────────────────────────────
  const renderItem = useCallback(({ item, index }: { item: ChatMessage; index: number }) => {
    const isOwn = item.sender_role === user?.role;
    const showDivider =
      index === 0 ||
      dayKey(item.created_at) !== dayKey(messages[index - 1].created_at);

    return (
      <TouchableOpacity
        activeOpacity={0.85}
        onLongPress={() => handleLongPress(item)}
        delayLongPress={400}
      >
        {showDivider && <DayDivider iso={item.created_at} />}
        <ChatBubble
          message={item}
          isOwn={isOwn}
          showSenderName={!isOwn}
        />
      </TouchableOpacity>
    );
  }, [messages, user?.role, handleLongPress]);

  const isBlocked = blockState !== false;
  const canSend = draft.trim().length > 0 && !sendMutation.isPending && !isBlocked;

  const blockedBannerText =
    blockState === true
      ? 'You blocked this person. Unblock from Account → Blocked users to message them.'
      : blockState === 'by_them'
      ? 'You can no longer message this person.'
      : null;

  return (
    <KeyboardAvoidingView
      style={styles.root}
      behavior="padding"
      keyboardVerticalOffset={insets.top + 60}
    >
      {/* ── Navigation header ───────────────────────────────── */}
      <View style={[styles.header, { paddingTop: insets.top + space.sm }]}>
        <TouchableOpacity
          onPress={() => navigation.goBack()}
          style={styles.backBtn}
          hitSlop={12}
        >
          <ArrowLeft size={22} color={colors.ink} />
        </TouchableOpacity>

        <View style={styles.headerCenter}>
          <View style={styles.headerAvatar}>
            <Text style={styles.headerAvatarText}>{initials(otherPartyName)}</Text>
          </View>
          <View>
            <Text style={[type.h3, { color: colors.ink }]} numberOfLines={1}>
              {otherPartyName}
            </Text>
            <Text style={[type.caption, { color: colors.muted }]}>
              Typically replies within a day
            </Text>
          </View>
        </View>

        <View style={{ width: 40 }} />
      </View>

      {/* ── Messages ────────────────────────────────────────── */}
      {loading ? (
        <View style={styles.loadingWrap}>
          <Skeleton height={52} borderRadius={radius.card} style={{ marginBottom: space.md }} />
          <Skeleton height={52} borderRadius={radius.card} width="60%" style={{ marginBottom: space.md, alignSelf: 'flex-end' }} />
          <Skeleton height={52} borderRadius={radius.card} style={{ marginBottom: space.md }} />
        </View>
      ) : messages.length === 0 ? (
        <View style={styles.emptyWrap}>
          <Text style={[type.small, { color: colors.muted, textAlign: 'center' }]}>
            No messages yet. Say hello! 👋
          </Text>
        </View>
      ) : (
        <FlatList
          ref={flatListRef}
          data={messages}
          keyExtractor={m => m.id}
          renderItem={renderItem}
          style={styles.flex}
          contentContainerStyle={styles.listContent}
          onContentSizeChange={() => scrollToEnd(false)}
          onLayout={() => scrollToEnd(false)}
          keyboardDismissMode="interactive"
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
          maintainVisibleContentPosition={{ minIndexForVisible: 0, autoscrollToTopThreshold: 10 }}
        />
      )}

      {/* ── Block banner ─────────────────────────────────── */}
      {blockedBannerText && (
        <View style={styles.blockedBanner}>
          <Text style={[type.small, { color: colors.muted, textAlign: 'center' }]}>
            {blockedBannerText}
          </Text>
        </View>
      )}

      {/* ── Send error ───────────────────────────────────── */}
      {sendError && (
        <View style={styles.errorBanner}>
          <Text style={[type.small, { color: colors.error.fg, flex: 1 }]}>{sendError}</Text>
        </View>
      )}

      {/* ── Input bar ────────────────────────────────────── */}
      <View style={[styles.inputBar, { paddingBottom: Math.max(insets.bottom, space.md) }]}>
        <TextInput
          style={[styles.input, isBlocked && styles.inputDisabled]}
          placeholder={isBlocked ? 'Messaging unavailable' : 'Write a message…'}
          placeholderTextColor={colors.muted}
          value={draft}
          onChangeText={t => { setDraft(t); setSendError(null); }}
          onSubmitEditing={handleSend}
          multiline
          maxLength={1000}
          returnKeyType="send"
          blurOnSubmit={false}
          editable={!isBlocked}
        />
        <TouchableOpacity
          style={[styles.sendBtn, canSend && styles.sendBtnActive]}
          onPress={handleSend}
          disabled={!canSend}
          activeOpacity={0.75}
        >
          {sendMutation.isPending ? (
            <ActivityIndicator size="small" color={canSend ? '#fff' : colors.muted} />
          ) : (
            <Send size={18} color={canSend ? '#fff' : colors.muted} />
          )}
        </TouchableOpacity>
      </View>

      {/* ── Report sheet ─────────────────────────────────── */}
      <Modal
        visible={!!reportMsg}
        transparent
        animationType="slide"
        onRequestClose={() => setReportMsg(null)}
      >
        {reportMsg && (
          <ReportSheet message={reportMsg} onClose={() => setReportMsg(null)} />
        )}
      </Modal>
    </KeyboardAvoidingView>
  );
}

// ── Styles ────────────────────────────────────────────────────────────────────

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.paper },
  flex: { flex: 1 },

  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: space.md,
    paddingBottom: space.md,
    backgroundColor: colors.card,
    borderBottomWidth: 1,
    borderBottomColor: colors.line,
    ...Platform.select({
      ios:     { shadowColor: '#000', shadowOpacity: 0.04, shadowRadius: 4, shadowOffset: { width: 0, height: 2 } },
      android: { elevation: 1 },
    }),
  },
  backBtn: { width: 40, height: 40, alignItems: 'center', justifyContent: 'center' },
  headerCenter: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: space.sm },
  headerAvatar: {
    width: 38, height: 38, borderRadius: 19,
    backgroundColor: colors.pinkSoft, alignItems: 'center', justifyContent: 'center',
  },
  headerAvatarText: { fontSize: 13, fontWeight: '700', color: colors.pink, letterSpacing: 0.5 },

  listContent: { paddingTop: space.lg, paddingBottom: space.md },
  loadingWrap: { flex: 1, paddingHorizontal: space.lg, paddingTop: space.xl },
  emptyWrap: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: space.xl },

  blockedBanner: {
    marginHorizontal: space.lg, marginBottom: space.sm,
    backgroundColor: colors.surface, borderRadius: radius.md,
    padding: space.md, borderWidth: 1, borderColor: colors.line,
  },

  errorBanner: {
    marginHorizontal: space.lg, marginBottom: space.sm,
    backgroundColor: colors.error.bg, borderRadius: radius.md,
    padding: space.md, borderWidth: 1, borderColor: colors.error.border,
  },

  inputBar: {
    flexDirection: 'row', alignItems: 'flex-end',
    paddingHorizontal: space.md, paddingTop: space.sm, gap: space.sm,
    backgroundColor: colors.card, borderTopWidth: 1, borderTopColor: colors.line,
  },
  input: {
    flex: 1, minHeight: 44, maxHeight: 120,
    backgroundColor: colors.surface, borderRadius: radius.card,
    paddingHorizontal: space.md,
    paddingVertical: Platform.OS === 'ios' ? 11 : space.sm,
    fontSize: 15, color: colors.ink, borderWidth: 1, borderColor: colors.line, lineHeight: 20,
  },
  inputDisabled: { opacity: 0.5 },
  sendBtn: {
    width: 44, height: 44, borderRadius: 22,
    backgroundColor: colors.surface, alignItems: 'center', justifyContent: 'center',
    borderWidth: 1, borderColor: colors.line,
  },
  sendBtnActive: {
    backgroundColor: colors.pink, borderColor: colors.pink,
    ...Platform.select({
      ios:     { shadowColor: colors.pink, shadowOpacity: 0.35, shadowRadius: 8, shadowOffset: { width: 0, height: 3 } },
      android: { elevation: 3 },
    }),
  },
});

const sty = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.45)', justifyContent: 'flex-end' },
  sheet: {
    backgroundColor: colors.paper, borderTopLeftRadius: 24, borderTopRightRadius: 24,
    paddingHorizontal: space.lg, paddingTop: space.sm, maxHeight: '85%',
  },
  sheetHandle: { width: 36, height: 4, borderRadius: 2, backgroundColor: colors.line, alignSelf: 'center', marginBottom: space.lg },
  sheetHeader: { flexDirection: 'row', alignItems: 'center', gap: space.sm, marginBottom: space.md },
  sheetTitle: { fontFamily: 'DMSans-SemiBold', fontSize: 18, color: colors.ink },
  sheetDesc: { fontFamily: 'DMSans-Regular', fontSize: 13, color: colors.muted, marginBottom: space.sm },
  reasonRow: {
    paddingVertical: space.md, paddingHorizontal: space.md,
    borderRadius: radius.md, borderWidth: 1, borderColor: colors.line,
    marginBottom: space.sm, backgroundColor: colors.surface,
  },
  reasonRowActive: { borderColor: colors.pink, backgroundColor: colors.pinkSoft },
  reasonText: { fontFamily: 'DMSans-Regular', fontSize: 14, color: colors.ink },
  reasonTextActive: { fontFamily: 'DMSans-SemiBold', color: colors.pink },
  noteInput: {
    backgroundColor: colors.surface, borderRadius: radius.md, padding: space.md,
    minHeight: 72, borderWidth: 1, borderColor: colors.line,
    fontSize: 14, color: colors.ink, lineHeight: 20, marginTop: space.sm,
  },
  sheetFooter: { flexDirection: 'row', gap: space.md, marginTop: space.lg },
  cancelBtn: {
    flex: 1, paddingVertical: space.md, borderRadius: radius.md,
    borderWidth: 1, borderColor: colors.line, alignItems: 'center',
  },
  cancelBtnText: { fontFamily: 'DMSans-SemiBold', fontSize: 14, color: colors.ink },
  submitBtn: {
    flex: 2, paddingVertical: space.md, borderRadius: radius.md,
    backgroundColor: colors.pink, alignItems: 'center',
  },
  submitBtnDisabled: { opacity: 0.4 },
  submitBtnText: { fontFamily: 'DMSans-SemiBold', fontSize: 14, color: '#fff' },
  doneText: { fontFamily: 'DMSans-Regular', fontSize: 14, color: colors.ink, textAlign: 'center', lineHeight: 20 },
  closeBtn: {
    paddingVertical: space.md, paddingHorizontal: space.xl,
    borderRadius: radius.md, backgroundColor: colors.pinkSoft,
  },
  closeBtnText: { fontFamily: 'DMSans-SemiBold', fontSize: 14, color: colors.pink },
});
