import React, { useState } from 'react';
import {
  FlatList,
  Modal,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Check, Flag, X } from 'lucide-react-native';
import { colors, space, radius, shadow } from '@/theme';
import { Skeleton } from '@/components/ui/Skeleton';
import { Button } from '@/components/ui/Button';
import { supabase } from '@/lib/supabase';

// ── Types ─────────────────────────────────────────────────────────────────────

interface ContentReport {
  id: string;
  reporter_id: string;
  reported_user_id: string | null;
  message_id: string | null;
  conversation_id: string | null;
  reason: string;
  note: string | null;
  status: 'open' | 'reviewed' | 'actioned';
  created_at: string;
  message_body: string | null;
  reporter_name: string | null;
  reported_name: string | null;
  conversation_kind: string | null;
}

const STATUS_STYLE: Record<string, { bg: string; fg: string }> = {
  open:      { bg: colors.status.pending.bg, fg: colors.status.pending.fg },
  reviewed:  { bg: colors.tealSoft,          fg: colors.teal               },
  actioned:  { bg: colors.status.success.bg, fg: colors.status.success.fg  },
};

// ── Helpers ───────────────────────────────────────────────────────────────────

async function fetchReports(): Promise<ContentReport[]> {
  const { data, error } = await supabase
    .from('content_reports')
    .select('*')
    .order('created_at', { ascending: false });
  if (error) throw error;
  return (data ?? []) as ContentReport[];
}

async function updateReportStatus(id: string, status: ContentReport['status']): Promise<void> {
  const { error } = await supabase
    .from('content_reports')
    .update({ status })
    .eq('id', id);
  if (error) throw error;
}

// ── Report row ────────────────────────────────────────────────────────────────

function ReportRow({ report, onPress }: { report: ContentReport; onPress: () => void }) {
  const ss = STATUS_STYLE[report.status] ?? STATUS_STYLE.open;
  const reporter = report.reporter_name ?? 'Unknown';
  const reported = report.reported_name ?? 'Unknown';
  return (
    <TouchableOpacity style={[styles.row, shadow.card]} onPress={onPress} activeOpacity={0.7}>
      <View style={styles.rowIcon}>
        <Flag size={16} color={colors.pink} />
      </View>
      <View style={styles.rowBody}>
        <Text style={styles.rowReason}>{report.reason}</Text>
        <Text style={styles.rowMeta} numberOfLines={1}>
          {reporter} → {reported}
          {report.conversation_kind ? `  ·  ${report.conversation_kind}` : ''}
        </Text>
        {report.message_body ? (
          <Text style={styles.rowPreview} numberOfLines={1}>"{report.message_body}"</Text>
        ) : null}
      </View>
      <View style={[styles.badge, { backgroundColor: ss.bg }]}>
        <Text style={[styles.badgeText, { color: ss.fg }]}>{report.status}</Text>
      </View>
    </TouchableOpacity>
  );
}

// ── Detail sheet ──────────────────────────────────────────────────────────────

function DetailSheet({ report, onClose }: { report: ContentReport; onClose: () => void }) {
  const qc = useQueryClient();
  const ss = STATUS_STYLE[report.status] ?? STATUS_STYLE.open;

  const { mutate: setStatus, isPending } = useMutation({
    mutationFn: (s: ContentReport['status']) => updateReportStatus(report.id, s),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['content_reports'] });
      onClose();
    },
  });

  const rows = [
    { label: 'Reporter',          value: report.reporter_name ?? report.reporter_id.slice(0, 8) + '…' },
    { label: 'Reported user',     value: report.reported_name ?? (report.reported_user_id ? report.reported_user_id.slice(0, 8) + '…' : '—') },
    { label: 'Conversation type', value: report.conversation_kind ?? '—' },
    { label: 'Reason',            value: report.reason },
    { label: 'Note',              value: report.note ?? '—' },
    { label: 'Submitted',         value: new Date(report.created_at).toLocaleString('en-AU') },
  ];

  return (
    <Pressable style={styles.backdrop} onPress={onClose}>
      <Pressable style={styles.sheet} onPress={e => e.stopPropagation()}>
        <View style={styles.sheetHandle} />
        <View style={styles.sheetHeader}>
          <Flag size={18} color={colors.pink} />
          <Text style={styles.sheetTitle}>Report details</Text>
          <TouchableOpacity onPress={onClose} hitSlop={12} style={{ marginLeft: 'auto' }}>
            <X size={18} color={colors.muted} />
          </TouchableOpacity>
        </View>

        <ScrollView showsVerticalScrollIndicator={false}>
          {report.message_body ? (
            <View style={styles.messageBox}>
              <Text style={styles.messageBoxLabel}>Reported message</Text>
              <Text style={styles.messageBoxText}>"{report.message_body}"</Text>
            </View>
          ) : null}
          <View style={styles.detailTable}>
            {rows.map((r, i) => (
              <View key={i} style={[styles.detailRow, i < rows.length - 1 && styles.detailRowBorder]}>
                <Text style={styles.detailLabel}>{r.label}</Text>
                <Text style={styles.detailValue}>{r.value}</Text>
              </View>
            ))}
            <View style={styles.detailRow}>
              <Text style={styles.detailLabel}>Status</Text>
              <View style={[styles.badge, { backgroundColor: ss.bg }]}>
                <Text style={[styles.badgeText, { color: ss.fg }]}>{report.status}</Text>
              </View>
            </View>
          </View>

          {report.status !== 'actioned' && (
            <View style={styles.actions}>
              {report.status === 'open' && (
                <Button
                  label={isPending ? 'Saving…' : 'Mark reviewed'}
                  variant="soft"
                  loading={isPending}
                  onPress={() => setStatus('reviewed')}
                  style={{ flex: 1 }}
                />
              )}
              <Button
                label={isPending ? 'Saving…' : 'Mark actioned'}
                variant="primary"
                icon={Check}
                loading={isPending}
                onPress={() => setStatus('actioned')}
                style={{ flex: 1 }}
              />
            </View>
          )}

          <View style={{ height: space.xl }} />
        </ScrollView>
      </Pressable>
    </Pressable>
  );
}

// ── Main screen ───────────────────────────────────────────────────────────────

export function AdminContentReportsPage() {
  const qc = useQueryClient();
  const [selected, setSelected] = useState<ContentReport | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const { data: reports = [], isLoading } = useQuery({
    queryKey: ['content_reports'],
    queryFn:  fetchReports,
    staleTime: 30_000,
  });

  const open     = reports.filter(r => r.status === 'open').length;
  const reviewed = reports.filter(r => r.status === 'reviewed').length;

  const handleRefresh = async () => {
    setRefreshing(true);
    await qc.invalidateQueries({ queryKey: ['content_reports'] });
    setRefreshing(false);
  };

  return (
    <View style={styles.root}>
      {/* Summary */}
      <View style={styles.summaryRow}>
        <View style={[styles.summaryCard, { backgroundColor: colors.status.pending.bg }]}>
          <Text style={[styles.summaryNum, { color: colors.status.pending.fg }]}>{open}</Text>
          <Text style={[styles.summaryLabel, { color: colors.status.pending.fg }]}>Open</Text>
        </View>
        <View style={[styles.summaryCard, { backgroundColor: colors.tealSoft }]}>
          <Text style={[styles.summaryNum, { color: colors.teal }]}>{reviewed}</Text>
          <Text style={[styles.summaryLabel, { color: colors.teal }]}>Reviewed</Text>
        </View>
        <View style={[styles.summaryCard, { backgroundColor: colors.status.success.bg }]}>
          <Text style={[styles.summaryNum, { color: colors.status.success.fg }]}>{reports.length - open - reviewed}</Text>
          <Text style={[styles.summaryLabel, { color: colors.status.success.fg }]}>Actioned</Text>
        </View>
      </View>

      {isLoading ? (
        <View style={styles.listContent}>
          {[1, 2, 3].map(i => <Skeleton key={i} height={68} borderRadius={radius.card} />)}
        </View>
      ) : (
        <FlatList
          data={reports}
          keyExtractor={r => r.id}
          renderItem={({ item }) => <ReportRow report={item} onPress={() => setSelected(item)} />}
          contentContainerStyle={styles.listContent}
          ItemSeparatorComponent={() => <View style={{ height: space.md }} />}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={handleRefresh} tintColor={colors.pink} />}
          ListEmptyComponent={
            <View style={styles.emptyWrap}>
              <Text style={styles.emptyText}>No reports yet.</Text>
            </View>
          }
          showsVerticalScrollIndicator={false}
        />
      )}

      <Modal visible={!!selected} transparent animationType="slide" onRequestClose={() => setSelected(null)}>
        {selected && <DetailSheet report={selected} onClose={() => setSelected(null)} />}
      </Modal>
    </View>
  );
}

// ── Styles ────────────────────────────────────────────────────────────────────

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.paper },

  summaryRow: { flexDirection: 'row', gap: space.sm, padding: space.lg },
  summaryCard: { flex: 1, borderRadius: radius.card, padding: space.md, alignItems: 'center' },
  summaryNum: { fontFamily: 'DMSans-Bold', fontSize: 22, lineHeight: 26 },
  summaryLabel: { fontFamily: 'DMSans-Regular', fontSize: 10, letterSpacing: 0.3, marginTop: 2 },

  listContent: { paddingHorizontal: space.lg, paddingBottom: space.huge, gap: space.md },
  emptyWrap: { alignItems: 'center', paddingVertical: space.xxl },
  emptyText: { fontFamily: 'DMSans-Regular', fontSize: 13, color: colors.muted },

  row: {
    flexDirection: 'row', alignItems: 'center', gap: space.md,
    backgroundColor: colors.card, borderRadius: radius.card,
    padding: space.md, borderWidth: 1, borderColor: colors.line,
  },
  rowIcon: {
    width: 36, height: 36, borderRadius: 18,
    backgroundColor: colors.pinkSoft, alignItems: 'center', justifyContent: 'center',
  },
  rowBody: { flex: 1 },
  rowReason: { fontFamily: 'DMSans-Bold', fontSize: 14, color: colors.ink },
  rowMeta: { fontFamily: 'DMSans-Regular', fontSize: 11, color: colors.muted, marginTop: 2 },
  rowPreview: { fontFamily: 'DMSans-Regular', fontSize: 11, color: colors.muted, marginTop: 2, fontStyle: 'italic' },
  badge: { borderRadius: radius.pill, paddingHorizontal: 8, paddingVertical: 3 },
  badgeText: { fontFamily: 'DMSans-Bold', fontSize: 9 },

  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.45)', justifyContent: 'flex-end' },
  sheet: {
    backgroundColor: colors.paper, borderTopLeftRadius: 24, borderTopRightRadius: 24,
    paddingHorizontal: space.lg, paddingTop: space.sm, maxHeight: '85%',
  },
  sheetHandle: { width: 36, height: 4, borderRadius: 2, backgroundColor: colors.line, alignSelf: 'center', marginBottom: space.lg },
  sheetHeader: { flexDirection: 'row', alignItems: 'center', gap: space.sm, marginBottom: space.lg },
  sheetTitle: { fontFamily: 'DMSans-SemiBold', fontSize: 18, color: colors.ink },

  detailTable: { backgroundColor: colors.surface, borderRadius: radius.md, padding: space.md, marginBottom: space.lg },
  detailRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingVertical: space.sm },
  detailRowBorder: { borderBottomWidth: 1, borderBottomColor: colors.line },
  detailLabel: { fontFamily: 'DMSans-Regular', fontSize: 13, color: colors.muted },
  detailValue: { fontFamily: 'DMSans-SemiBold', fontSize: 13, color: colors.ink, textAlign: 'right', flex: 1, marginLeft: space.md },

  messageBox: {
    backgroundColor: colors.pinkSoft, borderRadius: radius.md, padding: space.md,
    borderWidth: 1, borderColor: colors.avatar.pink.bg, marginBottom: space.lg,
  },
  messageBoxLabel: { fontFamily: 'DMSans-Bold', fontSize: 11, color: colors.pink, marginBottom: space.xs, textTransform: 'uppercase', letterSpacing: 0.5 },
  messageBoxText: { fontFamily: 'DMSans-Regular', fontSize: 14, color: colors.ink, lineHeight: 20, fontStyle: 'italic' },

  actions: { flexDirection: 'row', gap: space.md },
});
