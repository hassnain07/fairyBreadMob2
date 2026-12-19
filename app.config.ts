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
      // No NSCameraUsageDescription — app uses photo library only, not camera
      NSPhotoLibraryUsageDescription: 'To attach proof of payment or product photos.',
    },
  },
  android: {
    package: 'au.fairybread.app',
    googleServicesFile: './google-services.json',
    softwareKeyboardLayoutMode: 'resize',
    // CAMERA removed: app uses launchImageLibraryAsync only, not the camera
    permissions: ['INTERNET', 'ACCESS_NETWORK_STATE', 'POST_NOTIFICATIONS'],
    blockedPermissions: [
      'android.permission.CAMERA',
      'android.permission.RECORD_AUDIO',
      'android.permission.READ_EXTERNAL_STORAGE',
      'android.permission.WRITE_EXTERNAL_STORAGE',
      'android.permission.READ_MEDIA_IMAGES',
      'android.permission.READ_MEDIA_VIDEO',
      'com.google.android.gms.permission.AD_ID',
    ],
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
    ['expo-image-picker', {
      photosPermission: 'To attach proof of payment or product photos.',
      cameraPermission: false,
      microphonePermission: false,
    }],
    '@react-native-firebase/app',
    '@react-native-firebase/messaging',
    ['expo-build-properties', {
      android: { compileSdkVersion: 36, targetSdkVersion: 36, minSdkVersion: 24 },
      ios: { useFrameworks: 'static' },
    }],
  ],
  extra: {
    eas: {
        projectId: "f37008f1-540c-48e6-989e-c6ab68c9a43e",
      },
  },
};

export default config;