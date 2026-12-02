export function notificationTabs(role: 'ADMIN' | 'EMPLOYEE' | 'CUSTOMER') {
  if (role === 'ADMIN') return ['inbox', 'sent', 'all'];
  if (role === 'EMPLOYEE') return ['inbox', 'sent'];
  return ['inbox'];
}
