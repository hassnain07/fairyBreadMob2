import React from 'react';
import { View, Text, TouchableOpacity, StyleSheet } from 'react-native';
import { Bell } from 'lucide-react-native';
import { colors, space, radius, shadow, type } from '@/theme';

interface Props {
  onEnable: () => void;
  onDismiss: () => void;
  denied?: boolean;
}

export function PushPromptCard({ onEnable, onDismiss, denied }: Props) {
  return (
    <View style={[styles.card, shadow.card as object]}>
      <View style={styles.iconWrap}>
        <Bell size={22} color={colors.pink} />
      </View>
      <View style={styles.text}>
        <Text style={styles.title}>Stay in the loop</Text>
        <Text style={styles.body}>
          Get reminders for classes, payments and messages.
        </Text>
        {denied && (
          <Text style={styles.deniedHint}>
            Notifications are blocked. Open Settings to allow them.
          </Text>
        )}
      </View>
      <View style={styles.actions}>
        {!denied && (
          <TouchableOpacity style={styles.enableBtn} onPress={onEnable}>
            <Text style={styles.enableBtnText}>Enable</Text>
          </TouchableOpacity>
        )}
        <TouchableOpacity style={styles.dismissBtn} onPress={onDismiss}>
          <Text style={styles.dismissBtnText}>{denied ? 'Dismiss' : 'Not now'}</Text>
        </TouchableOpacity>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: colors.card,
    borderRadius: radius.card,
    borderWidth: 1,
    borderColor: colors.line,
    padding: space.lg,
    marginHorizontal: space.lg,
    marginBottom: space.lg,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    flexWrap: 'wrap',
  },
  iconWrap: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: colors.pinkSoft,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  text: { flex: 1, minWidth: 120 },
  title: {
    fontFamily: 'DMSans-SemiBold',
    fontSize: 14,
    color: colors.ink,
    marginBottom: 2,
  },
  body: {
    fontFamily: 'DMSans-Regular',
    fontSize: 12,
    color: colors.muted,
    lineHeight: 17,
  },
  actions: {
    flexDirection: 'row',
    gap: space.sm,
    alignSelf: 'flex-end',
  },
  enableBtn: {
    backgroundColor: colors.pink,
    borderRadius: radius.md,
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
  },
  enableBtnText: {
    fontFamily: 'DMSans-SemiBold',
    fontSize: 13,
    color: '#fff',
  },
  dismissBtn: {
    borderRadius: radius.md,
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
  },
  dismissBtnText: {
    fontFamily: 'DMSans-Regular',
    fontSize: 13,
    color: colors.muted,
  },
  deniedHint: {
    fontFamily: 'DMSans-Regular',
    fontSize: 11,
    color: colors.muted,
    lineHeight: 15,
    marginTop: 4,
  },
});
