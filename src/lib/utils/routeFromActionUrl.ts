/**
 * Navigate to the correct screen based on a backend action_url string.
 * `navigation` should be the result of `useNavigation()` — the tab navigator's
 * navigation object. RootNavigator renders tab navigators directly (no named
 * root stack), so we navigate to tab/stack screen names directly.
 */
export function routeFromActionUrl(
  navigation: any,
  actionUrl: string | undefined | null,
  role: 'parent' | 'teacher' | 'admin'
): void {
  if (!actionUrl) return;

  const path = actionUrl.split('?')[0].split('#')[0];

  if (role === 'parent') {
    switch (path) {
      case '/parent/book-class':
        navigation.navigate('Book');
        return;
      case '/parent/bookings':
        navigation.navigate('Bookings');
        return;
      case '/parent/messages':
        navigation.navigate('Messages');
        return;
      case '/parent/payments':
        navigation.navigate('ParentMore', { screen: 'Payments' });
        return;
      case '/parent/reports':
        navigation.navigate('ParentMore', { screen: 'Reports' });
        return;
      case '/parent/orders':
        navigation.navigate('ParentMore', { screen: 'MyOrders' });
        return;
    }
  }

  if (role === 'teacher') {
    switch (path) {
      case '/teacher/students':
        navigation.navigate('Students');
        return;
      case '/teacher/assessments':
        navigation.navigate('More', { screen: 'Assessments' });
        return;
      case '/teacher/messages':
        navigation.navigate('Messages');
        return;
    }
  }

  if (role === 'admin') {
    switch (path) {
      case '/admin/bookings':
        navigation.navigate('AdminBookings');
        return;
      case '/admin/payments':
        navigation.navigate('AdminPayments');
        return;
      case '/admin/messages':
        navigation.navigate('AdminMessages');
        return;
      case '/admin/orders':
        navigation.navigate('AdminMore', { screen: 'ShopOrders' });
        return;
      case '/admin/parents':
        navigation.navigate('AdminMore', { screen: 'Parents' });
        return;
      case '/admin/content-reports':
        navigation.navigate('AdminMore', { screen: 'ContentReports' });
        return;
    }
  }
}
