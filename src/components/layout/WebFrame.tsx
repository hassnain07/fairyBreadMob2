import React from 'react';
import { Platform, StyleSheet, useWindowDimensions, View } from 'react-native';
import { colors } from '@/theme';

/** Max content width on web and on native windows >= 600 dp (tablets). */
export const WEB_MAX_WIDTH = 780;
const TABLET_BREAKPOINT   = 600;

/**
 * On web: centres the app in a phone-sized column when the window is wider
 * than WEB_MAX_WIDTH.
 * On native Android/iOS tablets (window width >= 600 dp): caps content at
 * WEB_MAX_WIDTH and centres it so the layout doesn't stretch across the screen.
 * On phones (< 600 dp): plain full-size pass-through.
 */
export function WebFrame({ children }: { children: React.ReactNode }) {
  const { width } = useWindowDimensions();

  if (Platform.OS === 'web') {
    return (
      <View style={styles.outer}>
        <View style={styles.inner}>{children}</View>
      </View>
    );
  }

  // Native tablet: constrain width
  if (width >= TABLET_BREAKPOINT) {
    return (
      <View style={styles.nativeOuter}>
        <View style={[styles.nativeInner, { maxWidth: WEB_MAX_WIDTH }]}>
          {children}
        </View>
      </View>
    );
  }

  // Phone: pass-through
  return <>{children}</>;
}

const styles = StyleSheet.create({
  // Web
  outer: {
    flex: 1,
    alignItems: 'center',
    backgroundColor: '#F1EBE4',
  },
  inner: {
    flex: 1,
    width: '100%',
    maxWidth: WEB_MAX_WIDTH,
    backgroundColor: colors.paper,
    overflow: 'hidden',
    // @ts-ignore web-only
    boxShadow: '0 0 40px rgba(0,0,0,0.08)',
  },
  // Native tablet
  nativeOuter: {
    flex: 1,
    alignItems: 'center',
    backgroundColor: colors.paper,
  },
  nativeInner: {
    flex: 1,
    width: '100%',
    alignSelf: 'center',
  },
});
