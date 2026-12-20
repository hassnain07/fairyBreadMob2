import React, { useEffect, useState } from 'react';
import {
  View, Text, StyleSheet, ScrollView, TouchableOpacity,
  Modal, TextInput, Linking, ActivityIndicator,
} from 'react-native';
import { Bell, ExternalLink, FileText, LogOut, Shield, Trash2, UserX } from 'lucide-react-native';
import { colors, type, space, radius, shadow } from '@/theme';
import { useAuth } from '@/app/_providers';
import { dataClient } from '@/lib/data/client';
import { pushState } from '@/lib/push/push';
import { PRIVACY_URL, TERMS_URL, DELETE_ACCOUNT_URL } from '@/lib/legal';

export function AccountPage({ navigation }: { navigation?: any }) {
  const { user, signOut, enablePushIfNeeded } = useAuth();

  const [showDeleteModal, setShowDeleteModal] = useState(false);
  const [confirmText, setConfirmText]         = useState('');
  const [deleting, setDeleting]               = useState(false);
  const [deleteError, setDeleteError]         = useState<string | null>(null);

  // ── Push notification state ───────────────────────────────────────────────
  const [pushStatus, setPushStatus] = useState<'loading' | 'granted' | 'denied' | 'default'>('loading');

  useEffect(() => {
    let cancelled = false;
    pushState().then(s => {
      if (!cancelled) setPushStatus(s === 'unsupported' ? 'default' : s);
    });
    return () => { cancelled = true; };
  }, []);

  const handleEnablePush = async () => {
    await enablePushIfNeeded();
    const s = await pushState();
    setPushStatus(s === 'unsupported' ? 'default' : s);
  };

  const handleSignOut = async () => { await signOut(); };

  const openDeleteModal = () => {
    setConfirmText('');
    setDeleteError(null);
    setShowDeleteModal(true);
  };

  const handleDeleteAccount = async () => {
    if (confirmText !== 'DELETE') return;
    setDeleting(true);
    setDeleteError(null);
    try {
      await dataClient.deleteMyAccount();
      setShowDeleteModal(false);
      await signOut();
    } catch (e: any) {
      setDeleteError(e?.message ?? 'Account deletion failed. Please try again.');
    } finally {
      setDeleting(false);
    }
  };

  const pushLabel =
    pushStatus === 'loading'  ? 'Checking…' :
    pushStatus === 'granted'  ? 'On — notifications are enabled' :
    pushStatus === 'denied'   ? 'Blocked in system settings' :
                                'Off — tap to enable';

  return (
    <>
      <ScrollView style={styles.container} contentContainerStyle={styles.content}>
        {/* Profile Section */}
        <View style={styles.section}>
          <Text style={[type.h2, { color: colors.ink, marginBottom: space.lg }]}>Account</Text>

          <View style={[styles.card, shadow.card as object]}>
            <Text style={[type.caption, { color: colors.muted, textTransform: 'uppercase' }]}>Profile</Text>
            <Text style={[type.h3, { color: colors.ink, marginTop: space.sm }]}>{user?.fullName}</Text>
            <Text style={[type.small, { color: colors.muted, marginTop: space.xs }]}>{user?.email}</Text>
          </View>
        </View>

        {/* Notifications Section */}
        <View style={styles.section}>
          <Text style={styles.sectionLabel}>Notifications</Text>
          <View style={[styles.card, shadow.card as object]}>
            <View style={styles.legalRow}>
              <Bell size={16} color={colors.pink} />
              <Text style={[type.body, { color: colors.ink, flex: 1, marginLeft: space.sm }]}>
                {pushLabel}
              </Text>
              {pushStatus === 'default' && (
                <TouchableOpacity onPress={handleEnablePush} style={styles.actionBtn}>
                  <Text style={styles.actionBtnText}>Enable</Text>
                </TouchableOpacity>
              )}
              {pushStatus === 'denied' && (
                <TouchableOpacity onPress={() => Linking.openSettings()} style={styles.actionBtn}>
                  <Text style={styles.actionBtnText}>Settings</Text>
                </TouchableOpacity>
              )}
            </View>
            {pushStatus === 'denied' && (
              <Text style={styles.pushHint}>
                Notifications are blocked. Open Settings → Notifications to allow them.
              </Text>
            )}
          </View>
        </View>

        {/* Legal Section */}
        <View style={styles.section}>
          <Text style={styles.sectionLabel}>Legal</Text>
          <View style={[styles.card, shadow.card as object]}>
            <TouchableOpacity style={styles.legalRow} onPress={() => Linking.openURL(PRIVACY_URL)}>
              <Shield size={16} color={colors.teal} />
              <Text style={[type.body, { color: colors.ink, flex: 1, marginLeft: space.sm }]}>Privacy Policy</Text>
            </TouchableOpacity>
            <View style={styles.divider} />
            <TouchableOpacity style={styles.legalRow} onPress={() => Linking.openURL(TERMS_URL)}>
              <FileText size={16} color={colors.teal} />
              <Text style={[type.body, { color: colors.ink, flex: 1, marginLeft: space.sm }]}>Terms & Conditions</Text>
            </TouchableOpacity>
            <View style={styles.divider} />
            <TouchableOpacity style={styles.legalRow} onPress={() => Linking.openURL(DELETE_ACCOUNT_URL)}>
              <ExternalLink size={16} color={colors.teal} />
              <Text style={[type.body, { color: colors.ink, flex: 1, marginLeft: space.sm }]}>Delete account (web)</Text>
            </TouchableOpacity>
          </View>
        </View>

        {/* Blocked Users — only for parent and teacher; admin chats are not blockable */}
        {navigation && user?.role !== 'admin' && (
          <View style={styles.section}>
            <Text style={styles.sectionLabel}>Privacy</Text>
            <View style={[styles.card, shadow.card as object]}>
              <TouchableOpacity style={styles.legalRow} onPress={() => navigation.navigate('BlockedUsers')}>
                <UserX size={16} color={colors.muted} />
                <Text style={[type.body, { color: colors.ink, flex: 1, marginLeft: space.sm }]}>Blocked users</Text>
              </TouchableOpacity>
            </View>
          </View>
        )}

        {/* Sign Out */}
        <View style={styles.section}>
          <TouchableOpacity
            style={[styles.signOutButton, shadow.card as object]}
            onPress={handleSignOut}
          >
            <LogOut size={18} color={colors.ink} />
            <Text style={[type.button, { color: colors.ink, marginLeft: space.md }]}>Sign Out</Text>
          </TouchableOpacity>
        </View>

        {/* Delete Account */}
        <View style={styles.section}>
          <Text style={styles.sectionLabel}>Danger Zone</Text>
          <TouchableOpacity
            style={[styles.deleteButton, shadow.card as object]}
            onPress={openDeleteModal}
          >
            <Trash2 size={18} color={colors.error.fg} />
            <Text style={[type.button, { color: colors.error.fg, marginLeft: space.md }]}>Delete my account</Text>
          </TouchableOpacity>
        </View>

        <View style={{ height: space.xl }} />
      </ScrollView>

      {/* Delete Confirmation Modal */}
      <Modal
        visible={showDeleteModal}
        transparent
        animationType="fade"
        onRequestClose={() => setShowDeleteModal(false)}
      >
        <View style={styles.modalOverlay}>
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle}>Delete account?</Text>

            <Text style={styles.modalBody}>
              This will permanently delete your account, profile, children's data, bookings, assessments and messages.
            </Text>
            <Text style={[styles.modalBody, { marginTop: space.sm }]}>
              Payment records are retained for legal purposes but your personal details will be removed.
            </Text>
            <Text style={[styles.modalBody, { marginTop: space.sm, fontFamily: 'DMSans-SemiBold' }]}>
              This cannot be undone.
            </Text>

            <Text style={styles.modalPrompt}>Type DELETE to confirm:</Text>
            <TextInput
              style={styles.modalInput}
              value={confirmText}
              onChangeText={setConfirmText}
              autoCapitalize="characters"
              autoCorrect={false}
              placeholder="DELETE"
              placeholderTextColor={colors.mutedSoft}
            />

            {deleteError && (
              <View style={styles.errorBox}>
                <Text style={styles.errorText}>{deleteError}</Text>
              </View>
            )}

            <View style={styles.modalActions}>
              <TouchableOpacity
                style={styles.cancelBtn}
                onPress={() => setShowDeleteModal(false)}
                disabled={deleting}
              >
                <Text style={styles.cancelBtnText}>Cancel</Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={[styles.confirmDeleteBtn, confirmText !== 'DELETE' && styles.confirmDeleteBtnDisabled]}
                onPress={handleDeleteAccount}
                disabled={confirmText !== 'DELETE' || deleting}
              >
                {deleting
                  ? <ActivityIndicator size="small" color="#fff" />
                  : <Text style={styles.confirmDeleteBtnText}>Delete account</Text>
                }
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>
    </>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.paper },
  content: { paddingHorizontal: space.lg, paddingVertical: space.lg },
  section: { marginBottom: space.xl },
  sectionLabel: {
    fontFamily: 'DMSans-Bold', fontSize: 11, color: colors.mutedSoft,
    letterSpacing: 1.2, textTransform: 'uppercase',
    marginBottom: space.sm, paddingHorizontal: space.xs,
  },
  card: {
    backgroundColor: colors.card, borderRadius: radius.card,
    padding: space.lg, borderWidth: 1, borderColor: colors.line,
  },
  legalRow: { flexDirection: 'row', alignItems: 'center', paddingVertical: space.sm },
  divider: { height: 1, backgroundColor: colors.line, marginVertical: space.xs },
  actionBtn: {
    backgroundColor: colors.pinkSoft, borderRadius: radius.md,
    paddingHorizontal: space.md, paddingVertical: space.xs,
  },
  actionBtnText: { fontFamily: 'DMSans-SemiBold', fontSize: 12, color: colors.pink },
  pushHint: {
    fontFamily: 'DMSans-Regular', fontSize: 11, color: colors.muted,
    lineHeight: 16, marginTop: space.xs,
  },
  signOutButton: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center',
    backgroundColor: colors.card, borderRadius: radius.card,
    borderWidth: 2, borderColor: colors.line,
    paddingVertical: space.md, marginTop: space.lg,
  },
  deleteButton: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center',
    backgroundColor: colors.error.bg, borderRadius: radius.card,
    borderWidth: 1, borderColor: colors.error.border, paddingVertical: space.md,
  },
  modalOverlay: {
    flex: 1, backgroundColor: 'rgba(0,0,0,0.5)',
    justifyContent: 'center', alignItems: 'center', padding: space.lg,
  },
  modalCard: {
    backgroundColor: colors.card, borderRadius: radius.card,
    padding: space.xl, width: '100%', maxWidth: 420,
  },
  modalTitle: { fontFamily: 'DMSans-Bold', fontSize: 20, color: colors.ink, marginBottom: space.md },
  modalBody: { fontFamily: 'DMSans-Regular', fontSize: 14, color: colors.muted, lineHeight: 20 },
  modalPrompt: { fontFamily: 'DMSans-SemiBold', fontSize: 13, color: colors.ink, marginTop: space.lg, marginBottom: space.sm },
  modalInput: {
    borderWidth: 1, borderColor: colors.line, borderRadius: radius.md,
    paddingHorizontal: space.md, paddingVertical: space.sm,
    fontFamily: 'DMSans-Regular', fontSize: 15, color: colors.ink, backgroundColor: colors.paper,
  },
  errorBox: {
    backgroundColor: colors.error.bg, borderRadius: radius.md, padding: space.md,
    borderWidth: 1, borderColor: colors.error.border, marginTop: space.md,
  },
  errorText: { fontFamily: 'DMSans-Regular', fontSize: 13, color: colors.error.fg },
  modalActions: { flexDirection: 'row', gap: space.md, marginTop: space.xl },
  cancelBtn: {
    flex: 1, paddingVertical: space.md, borderRadius: radius.md,
    borderWidth: 1, borderColor: colors.line, alignItems: 'center',
  },
  cancelBtnText: { fontFamily: 'DMSans-SemiBold', fontSize: 15, color: colors.ink },
  confirmDeleteBtn: {
    flex: 1, paddingVertical: space.md, borderRadius: radius.md,
    backgroundColor: colors.error.fg, alignItems: 'center',
  },
  confirmDeleteBtnDisabled: { opacity: 0.4 },
  confirmDeleteBtnText: { fontFamily: 'DMSans-SemiBold', fontSize: 15, color: '#fff' },
});
