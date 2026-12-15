import { Platform } from 'react-native';
import * as Haptics from 'expo-haptics';

export type HapticType = 'light' | 'medium' | 'heavy' | 'success' | 'warning' | 'error' | 'selection';

const noop = () => {};

export function triggerHaptic(type: HapticType): void {
  if (Platform.OS === 'web') return;
  let p: Promise<void>;
  switch (type) {
    case 'light':     p = Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);   break;
    case 'medium':    p = Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);  break;
    case 'heavy':     p = Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy);   break;
    case 'success':   p = Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success); break;
    case 'warning':   p = Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning); break;
    case 'error':     p = Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);   break;
    case 'selection': p = Haptics.selectionAsync(); break;
    default:          return;
  }
  p.catch(noop);
}
