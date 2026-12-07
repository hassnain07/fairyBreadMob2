import React from 'react';
import { View, Text, StyleSheet, ScrollView, TouchableOpacity } from 'react-native';
import { LogOut } from 'lucide-react-native';
import { colors, type, space, radius, shadow } from '@/theme';
import { useAuth } from '@/app/_providers';

export function AccountPage() {
  const { user, signOut } = useAuth();

  const handleSignOut = async () => {
    await signOut();
  };

  return (
    <ScrollView style={styles.container} contentContainerStyle={styles.content}>
      {/* Profile Section */}
      <View style={styles.section}>
        <Text style={[type.h2, { color: colors.ink, marginBottom: space.lg }]}>
          Account
        </Text>

        <View style={[styles.card, shadow.card as object]}>
          <Text style={[type.caption, { color: colors.muted, textTransform: 'uppercase' }]}>
            Profile
          </Text>
          <Text style={[type.h3, { color: colors.ink, marginTop: space.sm }]}>
            {user?.fullName}
          </Text>
          <Text style={[type.small, { color: colors.muted, marginTop: space.xs }]}>
            {user?.email}
          </Text>
        </View>
      </View>

      {/* Sign Out */}
      <View style={styles.section}>
        <TouchableOpacity
          style={[styles.signOutButton, shadow.card as object]}
          onPress={handleSignOut}
        >
          <LogOut size={18} color={colors.ink} />
          <Text style={[type.button, { color: colors.ink, marginLeft: space.md }]}>
            Sign Out
          </Text>
        </TouchableOpacity>
      </View>

      <View style={{ height: space.xl }} />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: colors.paper,
  },
  content: {
    paddingHorizontal: space.lg,
    paddingVertical: space.lg,
  },
  section: {
    marginBottom: space.xl,
  },
  card: {
    backgroundColor: colors.card,
    borderRadius: radius.card,
    padding: space.lg,
    borderWidth: 1,
    borderColor: colors.line,
  },
  signOutButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.card,
    borderRadius: radius.card,
    borderWidth: 2,
    borderColor: colors.line,
    paddingVertical: space.md,
    marginTop: space.lg,
  },
});
