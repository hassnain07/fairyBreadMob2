import React, { useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  TextInput,
  Switch,
  RefreshControl,
  TouchableOpacity,
  ActivityIndicator,
  Linking,
} from 'react-native';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import * as DocumentPicker from 'expo-document-picker';
import { CheckCircle, ExternalLink, FileText } from 'lucide-react-native';
import { format } from 'date-fns';
import { colors, type, space, radius, shadow } from '@/theme';
import { Button } from '@/components/ui/Button';
import { TimeField, to12h } from '@/components/ui/TimePicker';
import { dataClient } from '@/lib/data/client';

type Settings = Record<string, any>;

// ─── helpers ──────────────────────────────────────────────────────────────────

/** Always write on top of the LATEST server value, so saving one section can never wipe another. */
async function freshSettings(): Promise<Settings> {
  return (await dataClient.getSettings()) as Settings;
}

type SaveState = { kind: 'idle' } | { kind: 'saved' } | { kind: 'error'; msg: string };

/** Runs a save, shows "Saved ✓" / the error inline, and refreshes the cached settings. */
function useSaver(save: () => Promise<void>) {
  const qc = useQueryClient();
  const [saving, setSaving] = useState(false);
  const [state, setState] = useState<SaveState>({ kind: 'idle' });

  async function run() {
    setSaving(true);
    setState({ kind: 'idle' });
    try {
      await save();
      await qc.invalidateQueries({ queryKey: ['settings'] });
      setState({ kind: 'saved' });
      setTimeout(() => setState(s => (s.kind === 'saved' ? { kind: 'idle' } : s)), 3500);
    } catch (e: any) {
      setState({ kind: 'error', msg: e?.message ?? 'Could not save. Please try again.' });
    } finally {
      setSaving(false);
    }
  }
  return { saving, state, run };
}

function SaveBar({ label, saver }: { label: string; saver: ReturnType<typeof useSaver> }) {
  return (
    <View style={{ gap: space.sm }}>
      <Button
        label={saver.saving ? 'Saving…' : label}
        variant="primary"
        loading={saver.saving}
        disabled={saver.saving}
        onPress={saver.run}
      />
      {saver.state.kind === 'saved' && (
        <View style={xs.statusRow}>
          <CheckCircle size={15} color={colors.status.success.fg} />
          <Text style={[type.small, { color: colors.status.success.fg, fontWeight: '600' }]}>Saved</Text>
        </View>
      )}
      {saver.state.kind === 'error' && (
        <View style={xs.errorBox}>
          <Text style={[type.small, { color: colors.error.fg }]}>{saver.state.msg}</Text>
        </View>
      )}
    </View>
  );
}

function LabeledInput({
  label,
  value,
  onChangeText,
  keyboardType,
  placeholder,
}: {
  label: string;
  value: string;
  onChangeText: (v: string) => void;
  keyboardType?: 'default' | 'email-address' | 'phone-pad' | 'numeric' | 'decimal-pad';
  placeholder?: string;
}) {
  return (
    <View>
      <Text style={[type.caption, { color: colors.mutedSoft, marginBottom: space.xs, textTransform: 'uppercase' }]}>
        {label}
      </Text>
      <TextInput
        style={styles.input}
        value={value}
        onChangeText={onChangeText}
        keyboardType={keyboardType}
        placeholder={placeholder}
        placeholderTextColor={colors.muted}
        autoCapitalize={keyboardType === 'email-address' ? 'none' : 'sentences'}
      />
    </View>
  );
}

// ─── Business information ─────────────────────────────────────────────────────

function BusinessCard({ settings }: { settings: Settings }) {
  const b = settings.business ?? {};
  const p = settings.public_info ?? {};
  const [f, setF] = useState({
    name: b.name ?? '',
    contact_name: b.contact_name ?? '',
    contact_email: p.contact_email ?? '',
    phone: p.phone ?? '',
  });
  const set = (k: keyof typeof f) => (v: string) => setF(s => ({ ...s, [k]: v }));

  const saver = useSaver(async () => {
    if (!f.name.trim()) throw new Error('Business name is required.');
    const cur = await freshSettings();
    await dataClient.updateSetting('business', {
      ...(cur.business ?? {}),
      name: f.name.trim(),
      contact_name: f.contact_name.trim(),
    });
    await dataClient.updateSetting('public_info', {
      ...(cur.public_info ?? {}),          // keeps the bank details untouched
      contact_email: f.contact_email.trim(),
      phone: f.phone.trim(),
    });
  });

  return (
    <View style={styles.section}>
      <Text style={[type.h2, { color: colors.ink, marginBottom: space.lg }]}>Business Information</Text>
      <View style={{ gap: space.md }}>
        <LabeledInput label="Business name" value={f.name} onChangeText={set('name')} />
        <LabeledInput label="Contact name" value={f.contact_name} onChangeText={set('contact_name')} />
        <LabeledInput label="Contact email" value={f.contact_email} onChangeText={set('contact_email')} keyboardType="email-address" />
        <LabeledInput label="Phone" value={f.phone} onChangeText={set('phone')} keyboardType="phone-pad" />
        <SaveBar label="Save business info" saver={saver} />
      </View>
    </View>
  );
}

// ─── Bank details ─────────────────────────────────────────────────────────────

function BankCard({ settings }: { settings: Settings }) {
  const bank = settings.public_info?.bank ?? {};
  const [f, setF] = useState({
    name: bank.name ?? '',
    bsb: bank.bsb ?? '',
    account_number: bank.account_number ?? '',
    account_name: bank.account_name ?? '',
  });
  const set = (k: keyof typeof f) => (v: string) => setF(s => ({ ...s, [k]: v }));

  const saver = useSaver(async () => {
    const cur = await freshSettings();
    await dataClient.updateSetting('public_info', {
      ...(cur.public_info ?? {}),          // keeps email / phone untouched
      bank: {
        ...(cur.public_info?.bank ?? {}),
        name: f.name.trim(),
        bsb: f.bsb.trim(),
        account_number: f.account_number.trim(),
        account_name: f.account_name.trim(),
      },
    });
  });

  return (
    <View style={styles.section}>
      <Text style={[type.h2, { color: colors.ink, marginBottom: space.lg }]}>Bank Details</Text>
      <View style={{ gap: space.md }}>
        <LabeledInput label="Bank name" value={f.name} onChangeText={set('name')} />
        <LabeledInput label="BSB" value={f.bsb} onChangeText={set('bsb')} keyboardType="numeric" />
        <LabeledInput label="Account number" value={f.account_number} onChangeText={set('account_number')} keyboardType="numeric" />
        <LabeledInput label="Account name" value={f.account_name} onChangeText={set('account_name')} />
        <SaveBar label="Save bank details" saver={saver} />
      </View>
    </View>
  );
}

// ─── Pricing ──────────────────────────────────────────────────────────────────

const dollars = (c: unknown) => (typeof c === 'number' ? (c / 100).toFixed(2) : '');
function parseCents(v: string, field: string): number {
  const n = parseFloat(v.replace(',', '.'));
  if (!isFinite(n) || n < 0) throw new Error(`${field}: enter an amount like 50.00`);
  return Math.round(n * 100);
}

function PricingCard({ settings }: { settings: Settings }) {
  const pr = settings.pricing ?? {};
  const [f, setF] = useState({
    term: dollars(pr.term_base_cents),
    registration: dollars(pr.registration_fee_cents),
    perClass: dollars(pr.individual_class_cents),
    assessment: dollars(pr.assessment_cents),
    gst: typeof pr.gst_rate === 'number' ? String(Math.round(pr.gst_rate * 10000) / 100) : '',
  });
  const [everyTerm, setEveryTerm] = useState<boolean>(pr.registration_fee_every_term ?? true);
  const set = (k: keyof typeof f) => (v: string) => setF(s => ({ ...s, [k]: v }));

  const saver = useSaver(async () => {
    const gst = parseFloat(f.gst.replace(',', '.'));
    if (!isFinite(gst) || gst < 0 || gst > 100) throw new Error('GST: enter a percentage between 0 and 100.');
    const cur = await freshSettings();
    await dataClient.updateSetting('pricing', {
      ...(cur.pricing ?? {}),
      term_base_cents: parseCents(f.term, 'Term price'),
      registration_fee_cents: parseCents(f.registration, 'Registration fee'),
      individual_class_cents: parseCents(f.perClass, 'Single class price'),
      assessment_cents: parseCents(f.assessment, 'Assessment price'),
      gst_rate: gst / 100,
      registration_fee_every_term: everyTerm,
    });
  });

  return (
    <View style={styles.section}>
      <Text style={[type.h2, { color: colors.ink, marginBottom: space.xs }]}>Pricing</Text>
      <Text style={[type.small, { color: colors.muted, marginBottom: space.lg }]}>
        Prices before GST, in dollars. These are the amounts parents are charged.
      </Text>
      <View style={{ gap: space.md }}>
        <LabeledInput label="10-week term" value={f.term} onChangeText={set('term')} keyboardType="decimal-pad" />
        <LabeledInput label="Registration fee" value={f.registration} onChangeText={set('registration')} keyboardType="decimal-pad" />
        <View style={xs.switchRow}>
          <Text style={[type.body, { color: colors.ink, flex: 1 }]}>Charge registration fee every term</Text>
          <Switch value={everyTerm} onValueChange={setEveryTerm} />
        </View>
        <Text style={[type.caption, { color: colors.muted, marginTop: -space.sm }]}>
          Off = only on a family's first term.
        </Text>
        <LabeledInput label="Single class" value={f.perClass} onChangeText={set('perClass')} keyboardType="decimal-pad" />
        <LabeledInput label="Initial assessment" value={f.assessment} onChangeText={set('assessment')} keyboardType="decimal-pad" />
        <LabeledInput label="GST (%)" value={f.gst} onChangeText={set('gst')} keyboardType="decimal-pad" />
        <SaveBar label="Save pricing" saver={saver} />
      </View>
    </View>
  );
}

// ─── Assessment booking window ────────────────────────────────────────────────

const WEEKDAYS = [
  { n: 1, l: 'Mon' }, { n: 2, l: 'Tue' }, { n: 3, l: 'Wed' }, { n: 4, l: 'Thu' },
  { n: 5, l: 'Fri' }, { n: 6, l: 'Sat' }, { n: 7, l: 'Sun' },
];

function AssessmentCard({ settings }: { settings: Settings }) {
  const a = settings.assessment_booking ?? {};
  const legacy: string[] = Array.isArray(a.slots) ? [...a.slots].sort() : [];
  const [earliest, setEarliest] = useState<string>(a.earliest_time ?? legacy[0] ?? '15:30');
  const [latest, setLatest] = useState<string>(a.latest_time ?? legacy[legacy.length - 1] ?? '17:00');
  const [days, setDays] = useState<number[]>(Array.isArray(a.weekdays) ? a.weekdays : [1, 2, 3, 4, 5]);
  const [lead, setLead] = useState<string>(String(a.lead_days ?? 2));
  const [horizon, setHorizon] = useState<string>(String(a.horizon_days ?? 42));

  const toggleDay = (n: number) => setDays(d => (d.includes(n) ? d.filter(x => x !== n) : [...d, n].sort()));

  const saver = useSaver(async () => {
    if (days.length === 0) throw new Error('Choose at least one day.');
    if (earliest >= latest) throw new Error('The latest time must be after the earliest time.');
    const leadN = parseInt(lead, 10);
    const horizonN = parseInt(horizon, 10);
    if (!isFinite(leadN) || leadN < 0) throw new Error('Notice (days) must be 0 or more.');
    if (!isFinite(horizonN) || horizonN < leadN) throw new Error('"How far ahead" must be at least the notice days.');
    const cur = await freshSettings();
    await dataClient.updateSetting('assessment_booking', {
      ...(cur.assessment_booking ?? {}),
      earliest_time: earliest,
      latest_time: latest,
      weekdays: days,
      lead_days: leadN,
      horizon_days: horizonN,
    });
  });

  return (
    <View style={styles.section}>
      <Text style={[type.h2, { color: colors.ink, marginBottom: space.xs }]}>Assessment Booking</Text>
      <Text style={[type.small, { color: colors.muted, marginBottom: space.lg }]}>
        Parents can book an initial assessment on these days, at any time between {to12h(earliest)} and {to12h(latest)}.
      </Text>
      <View style={{ gap: space.md }}>
        <View>
          <Text style={[type.caption, { color: colors.mutedSoft, marginBottom: space.xs, textTransform: 'uppercase' }]}>
            Available days
          </Text>
          <View style={xs.chipRow}>
            {WEEKDAYS.map(d => {
              const on = days.includes(d.n);
              return (
                <TouchableOpacity
                  key={d.n}
                  style={[xs.chip, on && xs.chipOn]}
                  onPress={() => toggleDay(d.n)}
                  activeOpacity={0.8}
                >
                  <Text style={[xs.chipText, on && xs.chipTextOn]}>{d.l}</Text>
                </TouchableOpacity>
              );
            })}
          </View>
        </View>

        <View style={{ flexDirection: 'row', gap: space.md }}>
          <View style={{ flex: 1 }}>
            <TimeField label="Earliest time" value={earliest} onChange={setEarliest} minuteInterval={5} />
          </View>
          <View style={{ flex: 1 }}>
            <TimeField label="Latest time" value={latest} onChange={setLatest} minuteInterval={5} />
          </View>
        </View>

        <View style={{ flexDirection: 'row', gap: space.md }}>
          <View style={{ flex: 1 }}>
            <LabeledInput label="Notice (days)" value={lead} onChangeText={setLead} keyboardType="numeric" />
          </View>
          <View style={{ flex: 1 }}>
            <LabeledInput label="Book up to (days ahead)" value={horizon} onChangeText={setHorizon} keyboardType="numeric" />
          </View>
        </View>

        <SaveBar label="Save assessment settings" saver={saver} />
      </View>
    </View>
  );
}

// ─── Documents ────────────────────────────────────────────────────────────────

const DOCUMENTS = [
  { key: 'terms', label: 'Terms & Conditions', hint: 'Shown during enrolment.' },
  { key: 'privacy', label: 'Privacy Policy', hint: 'Accessible from enrolment form.' },
  { key: 'mini_trampoline', label: 'Mini Trampoline Consent Form', hint: 'Shown during enrolment.' },
] as const;

type DocInfo = { key: string; version: number; filename: string | null; updated_at: string; url: string };

function DocumentRow({
  docKey,
  label,
  hint,
  info,
}: {
  docKey: string;
  label: string;
  hint: string;
  info?: DocInfo;
}) {
  const qc = useQueryClient();
  const [uploading, setUploading] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; msg: string } | null>(null);

  async function handleUpload() {
    setResult(null);
    const picked = await DocumentPicker.getDocumentAsync({ type: 'application/pdf', copyToCacheDirectory: true });
    if (picked.canceled || !picked.assets?.[0]) return;
    const file = picked.assets[0];

    if (file.size && file.size > 10 * 1024 * 1024) {
      setResult({ ok: false, msg: 'That file is larger than 10 MB. Please choose a smaller PDF.' });
      return;
    }

    setUploading(true);
    try {
      await dataClient.uploadDocument(docKey, { uri: file.uri, name: file.name, type: 'application/pdf', size: file.size });
      await qc.invalidateQueries({ queryKey: ['settings', 'documents'] });
      await qc.invalidateQueries({ queryKey: ['documents'] });
      setResult({ ok: true, msg: `Uploaded “${file.name}”. Parents now see this version.` });
    } catch (e: any) {
      setResult({ ok: false, msg: e?.message ?? 'Upload failed. Please try again.' });
    } finally {
      setUploading(false);
    }
  }

  return (
    <View style={[styles.documentRow, shadow.card as object, uploading && { opacity: 0.85 }]}>
      <View style={{ flex: 1 }}>
        <Text style={[type.h3, { color: colors.ink, marginBottom: 2 }]}>{label}</Text>
        <Text style={[type.small, { color: colors.muted }]}>{hint}</Text>

        {/* status */}
        <View style={{ marginTop: space.sm }}>
          {uploading ? (
            <View style={xs.statusRow}>
              <ActivityIndicator size="small" color={colors.pink} />
              <Text style={[type.small, { color: colors.pink, fontWeight: '600' }]}>Uploading… please wait</Text>
            </View>
          ) : info ? (
            <View style={{ gap: 2 }}>
              <View style={xs.statusRow}>
                <CheckCircle size={14} color={colors.status.success.fg} />
                <Text style={[type.small, { color: colors.status.success.fg, fontWeight: '600' }]}>
                  Uploaded · version {info.version}
                </Text>
              </View>
              <View style={xs.statusRow}>
                <FileText size={13} color={colors.muted} />
                <Text style={[type.caption, { color: colors.muted, flex: 1 }]} numberOfLines={1}>
                  {info.filename ?? 'document.pdf'} · {format(new Date(info.updated_at), 'd MMM yyyy, h:mm a')}
                </Text>
              </View>
            </View>
          ) : (
            <Text style={[type.small, { color: colors.orange, fontWeight: '600' }]}>Not uploaded yet</Text>
          )}

          {result && (
            <Text style={[type.small, { marginTop: space.xs, color: result.ok ? colors.status.success.fg : colors.error.fg }]}>
              {result.msg}
            </Text>
          )}
        </View>
      </View>

      <View style={{ gap: space.sm }}>
        <Button
          label={uploading ? 'Uploading…' : info ? 'Replace PDF' : 'Upload PDF'}
          variant="soft"
          loading={uploading}
          disabled={uploading}
          onPress={handleUpload}
        />
        {info && !uploading && (
          <TouchableOpacity style={xs.viewLink} onPress={() => Linking.openURL(info.url)} activeOpacity={0.7}>
            <ExternalLink size={13} color={colors.teal} />
            <Text style={[type.small, { color: colors.teal, fontWeight: '600' }]}>View</Text>
          </TouchableOpacity>
        )}
      </View>
    </View>
  );
}

// ─── Screen ───────────────────────────────────────────────────────────────────

export function AdminSettingsPage() {
  const [refreshing, setRefreshing] = useState(false);
  // bumping this remounts the forms so they pick up fresh server values after a pull-to-refresh
  const [formVersion, setFormVersion] = useState(0);

  const {
    data: settings,
    isLoading,
    isError,
    error,
    refetch,
  } = useQuery({
    queryKey: ['settings'],
    queryFn: () => dataClient.getSettings(),
    staleTime: 0,
  });

  const { data: docInfo = {}, refetch: refetchDocs } = useQuery({
    queryKey: ['settings', 'documents'],
    queryFn: () => dataClient.getDocumentInfo(),
    staleTime: 0,
  });

  const handleRefresh = async () => {
    setRefreshing(true);
    try {
      await Promise.all([refetch(), refetchDocs()]);
      setFormVersion(v => v + 1);
    } finally {
      setRefreshing(false);
    }
  };

  return (
    <ScrollView
      style={styles.container}
      contentContainerStyle={styles.contentPadding}
      keyboardShouldPersistTaps="handled"
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={handleRefresh} />}
    >
      {isLoading || !settings ? (
        isError ? (
          <View style={xs.errorBox}>
            <Text style={[type.small, { color: colors.error.fg }]}>
              {(error as any)?.message ?? 'Could not load settings.'} Pull down to try again.
            </Text>
          </View>
        ) : (
          <View style={{ paddingVertical: space.xl, alignItems: 'center' }}>
            <ActivityIndicator color={colors.pink} />
          </View>
        )
      ) : (
        // Forms are only created AFTER the settings have loaded, so they always start with the real values.
        <React.Fragment key={formVersion}>
          <BusinessCard settings={settings as Settings} />
          <BankCard settings={settings as Settings} />
          <PricingCard settings={settings as Settings} />
          <AssessmentCard settings={settings as Settings} />

          <View style={styles.section}>
            <Text style={[type.h2, { color: colors.ink, marginBottom: space.lg }]}>Documents</Text>
            <View style={{ gap: space.md }}>
              {DOCUMENTS.map(doc => (
                <DocumentRow
                  key={doc.key}
                  docKey={doc.key}
                  label={doc.label}
                  hint={doc.hint}
                  info={(docInfo as Record<string, DocInfo>)[doc.key]}
                />
              ))}
            </View>
          </View>
        </React.Fragment>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: colors.paper,
  },
  contentPadding: {
    paddingHorizontal: space.lg,
    paddingVertical: space.lg,
  },
  section: {
    marginBottom: space.xl,
  },
  input: {
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: radius.md,
    paddingHorizontal: space.md,
    paddingVertical: space.md,
    fontSize: 15,
    color: colors.ink,
  },
  documentRow: {
    backgroundColor: colors.card,
    borderRadius: radius.card,
    padding: space.lg,
    borderWidth: 1,
    borderColor: colors.line,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: space.md,
  },
});

const xs = StyleSheet.create({
  statusRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  errorBox: {
    padding: space.md,
    borderRadius: radius.md,
    backgroundColor: colors.error.bg,
  },
  switchRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: space.md },
  chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  chip: {
    paddingHorizontal: 14,
    paddingVertical: 9,
    borderRadius: 20,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.card,
  },
  chipOn: { backgroundColor: colors.pink, borderColor: colors.pink },
  chipText: { fontSize: 14, color: colors.ink, fontWeight: '600' },
  chipTextOn: { color: '#fff' },
  viewLink: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 4, paddingVertical: 4 },
});