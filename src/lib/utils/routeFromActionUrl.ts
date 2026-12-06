import type { NavigationContainerRef } from '@react-navigation/native';
import type { RootStackParamList } from '@/app/navigation/types';

/**
 * Navigate to the correct screen based on a backend action_url string.
 * Call this from NotificationsPage row tap and push notification tap handler.
 */
export function routeFromActionUrl(
  navigation: NavigationContainerRef<RootStackParamList>,
  actionUrl: string | undefined | null,
  role: 'parent' | 'teacher' | 'admin'
): void {
  if (!actionUrl) return;

  // Strip query string / hash for matching
  const path = actionUrl.split('?')[0].split('#')[0];

  if (role === 'parent') {
    switch (path) {
      case '/parent/book-class':
        navigation.navigate('ParentTabs', { screen: 'Book' } as any);
        return;
      case '/parent/bookings':
        navigation.navigate('ParentTabs', { screen: 'Bookings' } as any);
        return;
      case '/parent/messages':
        navigation.navigate('ParentTabs', { screen: 'Messages' } as any);
        return;
      case '/parent/payments':
        navigation.navigate('ParentTabs', {
          screen: 'ParentMore',
          params: { screen: 'Payments' },
        } as any);
        return;
      case '/parent/reports':
        navigation.navigate('ParentTabs', {
          screen: 'ParentMore',
          params: { screen: 'Reports' },
        } as any);
        return;
      case '/parent/orders':
        navigation.navigate('ParentTabs', {
          screen: 'ParentMore',
          params: { screen: 'MyOrders' },
        } as any);
        return;
    }
  }

  if (role === 'teacher') {
    switch (path) {
      case '/teacher/students':
        navigation.navigate('TeacherTabs', { screen: 'Students' } as any);
        return;
      case '/teacher/assessments':
        navigation.navigate('TeacherTabs', {
          screen: 'More',
          params: { screen: 'Assessments' },
        } as any);
        return;
      case '/teacher/messages':
        navigation.navigate('TeacherTabs', { screen: 'Messages' } as any);
        return;
    }
  }

  if (role === 'admin') {
    switch (path) {
      case '/admin/bookings':
        navigation.navigate('AdminTabs', { screen: 'AdminBookings' } as any);
        return;
      case '/admin/payments':
        navigation.navigate('AdminTabs', { screen: 'AdminPayments' } as any);
        return;
      case '/admin/messages':
        navigation.navigate('AdminTabs', { screen: 'AdminMessages' } as any);
        return;
      case '/admin/orders':
        navigation.navigate('AdminTabs', {
          screen: 'AdminMore',
          params: { screen: 'ShopOrders' },
        } as any);
        return;
      case '/admin/parents':
        navigation.navigate('AdminTabs', {
          screen: 'AdminMore',
          params: { screen: 'Parents' },
        } as any);
        return;
    }
  }
}
