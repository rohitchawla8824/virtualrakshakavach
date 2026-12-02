import { expect, it } from 'vitest';
import { notificationTabs } from './notification-controls';
it('shows only role-appropriate notification views', () => {
  expect(notificationTabs('ADMIN')).toEqual(['inbox', 'sent', 'all']);
  expect(notificationTabs('EMPLOYEE')).toEqual(['inbox', 'sent']);
  expect(notificationTabs('CUSTOMER')).toEqual(['inbox']);
});
