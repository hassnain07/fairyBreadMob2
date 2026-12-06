import React, { useEffect, useState } from 'react';
import { View, Text, StyleSheet, ScrollView, TextInput, Switch, RefreshControl, TouchableOpacity } from 'react-native';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import * as DocumentPicker from 'expo-document-picker';
import { colors, type, space, radius, shadow } from '@/theme';
import { Button } from '@/components/ui/Button';
import { dataClient } from '@/lib/data/client';

const NOTIFICATION_CATEGORIES = [
  { key: 'new_bookings', label: 'New bookings' },
  { key: 'cancellations', label: 'Cancellations' },
  { key: 'payments', label: 'Payment activity' },
  { key: 'reports', label: 'Weekly report summary' },
  { key: 'reminders', label: 'Session reminders' },
  { key: 'orders', label: 'Shop orders' },
] as const;

const DOCUMENTS = [
  { key: 'terms', label: 'Terms & Conditions', hint: 'Shown during enrolment.' },
  { key: 'privacy', label: 'Privacy Policy', hint: 'Accessible from enrolment form.' },
  { key: 'mini_trampoline', label: 'Mini Trampoline Consent Form', hint: 'Shown during enrolment.' },
] as const;

type DocKey = typeof DOCUMENTS[number]['key'];

function DocumentRow({ docKey, label, hint }: { docKey: DocKey; label: string; hint: string }) {
  const qc = useQueryClient();
  const [uploading, setUploading] = useState(false);

  async function handleUpload() {
    const result = await DocumentPicker.getDocumentAsync({
      type: 'application/pdf',
      copyToCacheDirectory: true,
    });

    if (!result.canceled && result.assets[0]) {
      const file = result.assets[0];
      if (file.size && file.size > 10 * 1024 * 1024) {
        alert('File must be under 10 MB.');
        return;
      }

      setUploading(true);
      try {
        await dataClient.uploadDocument(docKey, {
          uri: file.uri,
          name: file.name,
          type: file.mimeType || 'application/pdf',
          size: file.size,
        });
        qc.invalidateQueries({ queryKey: ['settings', 'documents'] });
      } catch (err) {
        alert('Upload failed. Please try again.');
      } finally {
        setUploading(false);
      }
    }
  }

  return (
    <View style={[styles.documentRow, shadow.card as object]}>
      <View style={{ flex: 1 }}>
        <Text style={[type.h3, { color: colors.ink, marginBottom: space.xs }]}>{label}</Text>
        <Text style={[type.small, { color: colors.muted }]}>{hint}</Text>
      </View>
      <Button
        label={uploading ? 'Uploading...' : 'Upload PDF'}
        variant="soft"
        onPress={handleUpload}
      />
    </View>
  );
}

function NotificationToggle({ category }: { category: (typeof NOTIFICATION_CATEGORIES)[number] }) {
  const [enabled, setEnabled] = useState(true);

  return (
    <View style={styles.notifItem}>
      <Text style={[type.body, { color: colors.ink }]}>{category.label}</Text>
      <Switch value={enabled} onValueChange={setEnabled} />
    </View>
  );
}

export function AdminSettingsPage() {
  const qc = useQueryClient();
  const [refreshing, setRefreshing] = React.useState(false);

  // null = not yet populated from server; prevents overwriting user edits
  const [bizForm, setBizForm] = useState<Record<string, string> | null>(null);

  const { data: settings = {}, isLoading, refetch } = useQuery({
    queryKey: ['settings'],
    queryFn: () => dataClient.getSettings(),
    staleTime: 60_000,
  });

  // Populate form once settings load (only on first load, not on refetch while editing)
  useEffect(() => {
    if (!settings || bizForm !== null) return;
    const business   = (settings as any)?.business   ?? {};
    const publicInfo = (settings as any)?.public_info ?? {};
    setBizForm({
      business_name:    business.name            ?? '',
      contact_name:     business.contact_name    ?? '',
      contact_email:    publicInfo.contact_email ?? '',
      phone:            publicInfo.phone          ?? '',
      bank_name:        publicInfo.bank?.name         ?? '',
      bank_bsb:         publicInfo.bank?.bsb          ?? '',
      bank_account:     publicInfo.bank?.account_number ?? '',
      bank_account_name:publicInfo.bank?.account_name  ?? '',
    });
  }, [settings]);

  const businessMutation = useMutation({
    mutationFn: async (f: Record<string, string>) => {
      // Update 'business' key — spread existing so we don't wipe unrelated fields
      await dataClient.updateSetting('business', {
        ...(settings as any)?.business,
        name:         f.business_name,
        contact_name: f.contact_name,
      });
      // Update 'public_info' key
      await dataClient.updateSetting('public_info', {
        ...(settings as any)?.public_info,
        contact_email: f.contact_email,
        phone:         f.phone,
        bank: {
          name:           f.bank_name,
          bsb:            f.bank_bsb,
          account_number: f.bank_account,
          account_name:   f.bank_account_name,
        },
      });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['settings'] });
      alert('Settings saved!');
    },
    onError: (e: any) => {
      alert(e?.message ?? 'Failed to save settings. Please try again.');
    },
  });

  const form = bizForm ?? {};

  const handleRefresh = async () => {
    setRefreshing(true);
    setBizForm(null); // allow refetch to repopulate
    await refetch();
    setRefreshing(false);
  };

  const setF = (k: string) => (v: string) => setBizForm(f => ({ ...(f ?? {}), [k]: v }));

  return (
    <ScrollView
      style={styles.container}
      contentContainerStyle={styles.contentPadding}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={handleRefresh} />}
    >
      {/* Business Information */}
      <View style={styles.section}>
        <Text style={[type.h2, { color: colors.ink, marginBottom: space.lg }]}>Business Information</Text>

        <View style={{ gap: space.md }}>
          <View>
            <Text style={[type.caption, { color: colors.mutedSoft, marginBottom: space.xs, textTransform: 'uppercase' }]}>
              Business name
            </Text>
            <TextInput
              style={styles.input}
              value={form.business_name ?? ''}
              onChangeText={setF('business_name')}
              placeholderTextColor={colors.muted}
            />
          </View>

          <View>
            <Text style={[type.caption, { color: colors.mutedSoft, marginBottom: space.xs, textTransform: 'uppercase' }]}>
              Contact name
            </Text>
            <TextInput
              style={styles.input}
              value={form.contact_name ?? ''}
              onChangeText={setF('contact_name')}
              placeholderTextColor={colors.muted}
            />
          </View>

          <View>
            <Text style={[type.caption, { color: colors.mutedSoft, marginBottom: space.xs, textTransform: 'uppercase' }]}>
              Contact email
            </Text>
            <TextInput
              style={styles.input}
              value={form.contact_email ?? ''}
              onChangeText={setF('contact_email')}
              keyboardType="email-address"
              placeholderTextColor={colors.muted}
            />
          </View>

          <View>
            <Text style={[type.caption, { color: colors.mutedSoft, marginBottom: space.xs, textTransform: 'uppercase' }]}>
              Phone
            </Text>
            <TextInput
              style={styles.input}
              value={form.phone ?? ''}
              onChangeText={setF('phone')}
              keyboardType="phone-pad"
              placeholderTextColor={colors.muted}
            />
          </View>

          <Button
            label={businessMutation.isPending ? 'Saving...' : 'Save business info'}
            variant="primary"
            onPress={() => businessMutation.mutate(form)}
          />
        </View>
      </View>

      {/* Bank Details */}
      <View style={styles.section}>
        <Text style={[type.h2, { color: colors.ink, marginBottom: space.lg }]}>Bank Details</Text>

        <View style={{ gap: space.md }}>
          <View>
            <Text style={[type.caption, { color: colors.mutedSoft, marginBottom: space.xs, textTransform: 'uppercase' }]}>
              Bank name
            </Text>
            <TextInput
              style={styles.input}
              value={form.bank_name ?? ''}
              onChangeText={setF('bank_name')}
              placeholderTextColor={colors.muted}
            />
          </View>

          <View>
            <Text style={[type.caption, { color: colors.mutedSoft, marginBottom: space.xs, textTransform: 'uppercase' }]}>
              BSB
            </Text>
            <TextInput
              style={styles.input}
              value={form.bank_bsb ?? ''}
              onChangeText={setF('bank_bsb')}
              placeholderTextColor={colors.muted}
            />
          </View>

          <View>
            <Text style={[type.caption, { color: colors.mutedSoft, marginBottom: space.xs, textTransform: 'uppercase' }]}>
              Account number
            </Text>
            <TextInput
              style={styles.input}
              value={form.bank_account ?? ''}
              onChangeText={setF('bank_account')}
              placeholderTextColor={colors.muted}
            />
          </View>

          <View>
            <Text style={[type.caption, { color: colors.mutedSoft, marginBottom: space.xs, textTransform: 'uppercase' }]}>
              Account name
            </Text>
            <TextInput
              style={styles.input}
              value={form.bank_account_name ?? ''}
              onChangeText={setF('bank_account_name')}
              placeholderTextColor={colors.muted}
            />
          </View>

          <Button
            label={businessMutation.isPending ? 'Saving...' : 'Save bank details'}
            variant="primary"
            onPress={() => businessMutation.mutate(form)}
          />
        </View>
      </View>

      {/* Documents */}
      <View style={styles.section}>
        <Text style={[type.h2, { color: colors.ink, marginBottom: space.lg }]}>Documents</Text>

        <View style={{ gap: space.md }}>
          {DOCUMENTS.map(doc => (
            <DocumentRow key={doc.key} docKey={doc.key} label={doc.label} hint={doc.hint} />
          ))}
        </View>
      </View>

      {/* Notifications */}
      <View style={styles.section}>
        <Text style={[type.h2, { color: colors.ink, marginBottom: space.lg }]}>Notifications</Text>
        <Text style={[type.small, { color: colors.muted, marginBottom: space.lg }]}>
          Choose which events trigger email notifications.
        </Text>

        <View style={{ gap: space.md }}>
          {NOTIFICATION_CATEGORIES.map(cat => (
            <NotificationToggle key={cat.key} category={cat} />
          ))}
        </View>
      </View>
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
  notifItem: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: space.md,
    borderBottomWidth: 1,
    borderBottomColor: colors.line,
  },
});
