import { describe, it, expect } from 'vitest';
import { authorizeSend, historyScope } from '../src/modules/operations/notification-management.js';
import type { AuthContext } from '../src/modules/auth/auth.types.js';
const auth = (role: AuthContext['role'], permissions: string[] = []): AuthContext => ({
  role,
  permissions,
  userId: role,
  sessionId: 'test',
  employeeId: 'test-employee',
});
describe('notification authorization', () => {
  it.each([
    ['ADMIN', 'CUSTOMER'],
    ['ADMIN', 'EMPLOYEE'],
    ['EMPLOYEE', 'CUSTOMER'],
  ] as const)('%s can send to %s', (sender, receiver) =>
    expect(() => authorizeSend(auth(sender), receiver)).not.toThrow(),
  );
  it.each([
    ['EMPLOYEE', 'ADMIN'],
    ['EMPLOYEE', 'EMPLOYEE'],
    ['CUSTOMER', 'CUSTOMER'],
    ['CUSTOMER', 'ADMIN'],
    ['CUSTOMER', 'EMPLOYEE'],
  ] as const)('%s cannot send to %s', (sender, receiver) =>
    expect(() => authorizeSend(auth(sender), receiver)).toThrow(),
  );
  it('requires permission for employee bulk sends and blocks employee broadcasts', () => {
    expect(() => authorizeSend(auth('EMPLOYEE'), 'CUSTOMER', false, 2)).toThrow();
    expect(() =>
      authorizeSend(auth('EMPLOYEE', ['notifications:bulk']), 'CUSTOMER', false, 2),
    ).not.toThrow();
    expect(() =>
      authorizeSend(auth('EMPLOYEE', ['notifications:bulk']), 'CUSTOMER', true),
    ).toThrow();
  });
  it('scopes recipient inboxes and employee sent history to the session', () => {
    expect(historyScope(auth('CUSTOMER'), 'inbox')).toMatchObject({ userId: 'CUSTOMER' });
    expect(historyScope(auth('EMPLOYEE'), 'inbox')).toMatchObject({ userId: 'EMPLOYEE' });
    expect(historyScope(auth('EMPLOYEE'), 'sent')).toEqual({ senderId: 'EMPLOYEE' });
    expect(() => historyScope(auth('EMPLOYEE'), 'all')).toThrow();
    expect(() => historyScope(auth('CUSTOMER'), 'sent')).toThrow();
    expect(historyScope(auth('ADMIN'), 'all')).toEqual({});
  });
});
