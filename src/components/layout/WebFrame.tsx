import React from 'react';
import { Platform, StyleSheet, View } from 'react-native';
import { colors } from '@/theme';

/** Max width of the app on web. Phones (and narrower windows) are unaffected. */
export const WEB_MAX_WIDTH = 780;

/**
 * On web, centres the app in a phone-sized column when the window is wider than
 * WEB_MAX_WIDTH. On native, or on a narrow browser window, it is a plain full-size pass-through.
 */
export function WebFrame({ children }: { children: React.ReactNode }) {
  if (Platform.OS !== 'web') return <>{children}</>;
  return (
    <View style={styles.outer}>
      <View style={styles.inner}>{children}</View>
    </View>
  );
}

const styles = StyleSheet.create({
  outer: {
    flex: 1,
    alignItems: 'center',
    backgroundColor: '#F1EBE4',   // backdrop shown either side of the app on desktop
  },
  inner: {
    flex: 1,
    width: '100%',
    maxWidth: WEB_MAX_WIDTH,
    backgroundColor: colors.paper,
    overflow: 'hidden',
    // @ts-ignore web-only: soft edge so the column reads as a panel on desktop
    boxShadow: '0 0 40px rgba(0,0,0,0.08)',
  },
});