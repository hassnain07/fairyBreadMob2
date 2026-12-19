import React, { useEffect, useState } from 'react';
import { Platform, Pressable, StyleSheet, Text } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { NavigationContainer, createNavigationContainerRef } from '@react-navigation/native';
import { useFonts } from 'expo-font';
import * as ExpoSplashScreen from 'expo-splash-screen';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider, useSafeAreaInsets } from 'react-native-safe-area-context';
import { BottomSheetModalProvider } from '@gorhom/bottom-sheet';
import { QueryClientProvider } from '@tanstack/react-query';
import { colors } from '@/theme';
import { hydrateUiStorage } from '@/lib/ui-storage';
import { AuthProvider, queryClient, useAuth } from '@/app/_providers';
import { startPushListeners, type PushToast } from '@/lib/push/push';
import { routeFromActionUrl } from '@/lib/utils/routeFromActionUrl';
import { RootNavigator } from '@/app/navigation/RootNavigator';
import { linking } from '@/app/navigation/linking';
import { SplashScreen } from '@/components/layout/SplashScreen';
import { WebFrame } from '@/components/layout/WebFrame';

// Keep the native splash screen up until we manually hide it (native only)
if (Platform.OS !== 'web') {
  ExpoSplashScreen.preventAutoHideAsync();
}

// Lets push-notification taps navigate from outside a screen
const navigationRef = createNavigationContainerRef<any>();

/** Foreground banner + tap routing for push notifications. Renders nothing when there is no banner. */
function PushBridge() {
  const { user } = useAuth();
  const insets = useSafeAreaInsets();
  const [toast, setToast] = useState<PushToast | null>(null);
  const role = user?.role ?? null;

  function open(url?: string) {
    if (!url || !role) return;
    let tries = 0;
    const go = () => {
      if (navigationRef.isReady()) routeFromActionUrl(navigationRef, url, role);
      else if (tries++ < 20) setTimeout(go, 250);   // cold start: wait for the navigator
    };
    go();
  }

  useEffect(() => {
    if (!user?.id) return;
    return startPushListeners(
      n => {
        setToast(n);
        setTimeout(() => setToast(t => (t === n ? null : t)), 5000);
        for (const k of ['notifications', 'bookings', 'payments', 'terms', 'gating', 'conversations']) {
          queryClient.invalidateQueries({ queryKey: [k] });
        }
      },
      open
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id, role]);

  if (!toast) return null;
  return (
    <Pressable
      style={[pushStyles.toast, { top: insets.top + 8 }]}
      onPress={() => { open(toast.url); setToast(null); }}
    >
      <Text style={pushStyles.title} numberOfLines={1}>{toast.title}</Text>
      <Text style={pushStyles.body} numberOfLines={2}>{toast.body}</Text>
    </Pressable>
  );
}

const pushStyles = StyleSheet.create({
  toast: {
    position: 'absolute',
    left: 12,
    right: 12,
    padding: 14,
    borderRadius: 14,
    backgroundColor: '#2B2B2B',
    elevation: 8,
    shadowColor: '#000',
    shadowOpacity: 0.25,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 4 },
  },
  title: { color: '#fff', fontWeight: '700', fontSize: 14 },
  body:  { color: '#ddd', fontSize: 13, marginTop: 2 },
});

function RootContent() {
  const [fontsLoaded, fontError] = useFonts({
    'DMSans-Regular':   require('@/assets/fonts/DMSans-Regular.ttf'),
    'DMSans-Medium':    require('@/assets/fonts/DMSans-Medium.ttf'),
    'DMSans-SemiBold':  require('@/assets/fonts/DMSans-SemiBold.ttf'),
    'DMSans-Bold':      require('@/assets/fonts/DMSans-Bold.ttf'),
    'Fraunces-Medium':  require('@/assets/fonts/Fraunces_72pt-Regular.ttf'),
    'Fraunces-SemiBold':require('@/assets/fonts/Fraunces_72pt-SemiBold.ttf'),
  });

  const [storageReady,  setStorageReady]  = useState(false);
  const [splashVisible, setSplashVisible] = useState(true);
  const [splashMounted, setSplashMounted] = useState(true);

  // Hydrate storage
  useEffect(() => {
    hydrateUiStorage()
      .catch(() => {})
      .finally(() => setStorageReady(true));
  }, []);

  const appReady = (fontsLoaded || !!fontError) && storageReady;

  // Hide native splash + trigger our in-app splash fade-out once ready
  useEffect(() => {
    if (appReady) {
      if (Platform.OS !== 'web') ExpoSplashScreen.hideAsync();
      const t = setTimeout(() => setSplashVisible(false), 200);
      return () => clearTimeout(t);
    }
  }, [appReady]);

  return (
    <>
      <StatusBar style="dark" />

      {/* App content — rendered underneath the splash */}
      {appReady && (
        <NavigationContainer
          ref={navigationRef}
          linking={linking}
        >
          <RootNavigator />
        </NavigationContainer>
      )}

      <PushBridge />

      {/* In-app splash — sits on top, fades out once appReady */}
      {splashMounted && (
        <SplashScreen
          visible={splashVisible}
          onHidden={() => setSplashMounted(false)}
        />
      )}
    </>
  );
}

export default function App() {
  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <WebFrame>
      <SafeAreaProvider>
        <BottomSheetModalProvider>
          <QueryClientProvider client={queryClient}>
            <AuthProvider>
              <RootContent />
            </AuthProvider>
          </QueryClientProvider>
        </BottomSheetModalProvider>
      </SafeAreaProvider>
      </WebFrame>
    </GestureHandlerRootView>
  );
}