import type { ExpoConfig } from 'expo/config';

const config: ExpoConfig = {
  name: 'Fairybread & Fractions',
  slug: 'fairybread',
  owner: 'hassnainhafeezz',
  version: '1.0.0',
  scheme: 'fairybread',
  orientation: 'portrait',
  userInterfaceStyle: 'light',
  icon: './src/assets/brand/icon-1024.png',
  updates: {
    enabled: false,
  },
  ios: {
    bundleIdentifier: 'au.fairybread.app',
    supportsTablet: true,
    googleServicesFile: './GoogleService-Info.plist',
    infoPlist: {
      UIBackgroundModes: ['remote-notification'],
      NSCameraUsageDescription: 'To take a photo of your payment proof or product.',
      NSPhotoLibraryUsageDescription: 'To attach proof of payment or product photos.',
    },
  },
  android: {
    package: 'au.fairybread.app',
    googleServicesFile: './google-services.json',
    softwareKeyboardLayoutMode: 'resize',
    permissions: ['INTERNET', 'ACCESS_NETWORK_STATE', 'CAMERA', 'POST_NOTIFICATIONS'],
    adaptiveIcon: {
      foregroundImage: './src/assets/brand/adaptive-foreground.png',
      backgroundColor: '#FFFDF9',
    },
    allowBackup: false,
  },
  web: {
    bundler: 'metro',
    output: 'single',
    favicon: './assets/favicon.png',
    name: 'Fairybread & Fractions',
    shortName: 'Fairybread',
    description: 'Where every student finds their magic.',
    themeColor: '#F472B6',
    backgroundColor: '#FFFDF9',
  },
  plugins: [
    'expo-secure-store',
    ['expo-splash-screen', {
      image:           './src/assets/brand/splash-logo.png',
      backgroundColor: '#FFFDF9',
      imageWidth:      220,
      resizeMode:      'contain',
    }],
    ['expo-image-picker', { photosPermission: 'To attach proof of payment or product photos.', cameraPermission: 'To take a photo of your payment proof or product.' }],
    // Phase A: no expo-font plugin (it doesn't apply in Expo Go)
    '@react-native-firebase/app',
    "@react-native-firebase/messaging",
    ['expo-build-properties', { ios: { useFrameworks: 'static' } }],
  ],
  extra: {
    eas: {
        projectId: "f37008f1-540c-48e6-989e-c6ab68c9a43e",
      },
  },
};

export default config;