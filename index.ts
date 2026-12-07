import 'react-native-gesture-handler';      // first
import 'react-native-get-random-values';    // before uuid / supabase
import 'react-native-url-polyfill/auto';    // before supabase
import { registerRootComponent } from 'expo';

import App from './App';

// Push: FCM needs a background handler registered at startup. Wrapped so builds without Firebase still start.
try {
  const messaging = require('@react-native-firebase/messaging').default;
  messaging().setBackgroundMessageHandler(async () => {});
} catch {
  /* Firebase not in this build */
}

registerRootComponent(App);