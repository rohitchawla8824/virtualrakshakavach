import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { app } from '../src/app.js';
import { createCsrfToken, signAccessToken } from '../src/modules/auth/auth.crypto.js';
import { STAFF_IDLE_MS } from '../src/modules/auth/auth.idle.js';
import {
  AuthSessionModel,
  CustomerModel,
  EmployeeModel,
  UserModel,
} from '../src/modules/identity/identity.model.js';

const userId = '665f00000000000000000001';
const sessionId = '665f00000000000000000002';
const replacementId = '665f00000000000000000003';
const refreshCookie = 'vrk_refresh=fixture-refresh-token';
const csrf = createCsrfToken(sessionId);
const start = new Date('2026-01-01T10:00:00Z');

function fixture(role: 'ADMIN' | 'EMPLOYEE' | 'CUSTOMER', lastUsedAt = start) {
  const session = {
    id: sessionId,
    _id: sessionId,
    userId,
    familyId: 'fixture-session-family',
    lastUsedAt,
    createdAt: start,
    expiresAt: new Date(start.getTime() + 3_600_000),
    familyExpiresAt: new Date(start.getTime() + 7_200_000),
  };
  const find = vi
    .spyOn(AuthSessionModel, 'findOne')
    .mockImplementation(
      () => Object.assign(Promise.resolve(session), { select: async () => session }) as never,
    );
  vi.spyOn(UserModel, 'findById').mockResolvedValue({
    id: userId,
    _id: userId,
    role,
    status: 'ACTIVE',
    mustChangePassword: false,
  } as never);
  if (role === 'EMPLOYEE') {
    const employee = { id: 'employee-profile', permissions: [], displayName: 'Sample Employee' };
    vi.spyOn(EmployeeModel, 'findOne').mockImplementation(
      () =>
        Object.assign(Promise.resolve(employee), {
          select: () => ({ lean: async () => employee }),
        }) as never,
    );
  }
  if (role === 'CUSTOMER') {
    const customer = { id: 'customer-profile', displayName: 'Sample Customer' };
    vi.spyOn(CustomerModel, 'findOne').mockImplementation(
      () =>
        Object.assign(Promise.resolve(customer), {
          select: () => ({ lean: async () => customer }),
        }) as never,
    );
  }
  return { session, find };
}

function setElapsed(ms: number) {
  vi.setSystemTime(new Date(start.getTime() + ms));
}

function post(path: string, cookie = refreshCookie) {
  return request(app)
    .post('/api/v1/auth/' + path)
    .set('Cookie', cookie)
    .set('x-csrf-token', csrf);
}

describe('staff idle session API', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    setElapsed(0);
  });
  afterEach(() => vi.useRealTimers());

  it.each(['ADMIN', 'EMPLOYEE'] as const)(
    'expires %s access and refresh tokens exactly at 600 seconds without activity',
    async (role) => {
      fixture(role);
      const access = 'vrk_access=' + (await signAccessToken(userId, sessionId));
      const getMe = () => request(app).get('/api/v1/auth/me').set('Cookie', access);

      setElapsed(STAFF_IDLE_MS - 1);
      expect((await getMe()).status).toBe(200);
      const status = await request(app).get('/api/v1/auth/csrf').set('Cookie', refreshCookie);
      expect(status.body.idle.remainingMs).toBe(1);
      expect(status.headers['cache-control']).toBe('no-store');

      setElapsed(STAFF_IDLE_MS);
      for (const response of [await getMe(), await post('refresh')]) {
        expect(response.status).toBe(401);
        expect(response.body.error.code).toBe('SESSION_IDLE_TIMEOUT');
      }

      const update = vi.spyOn(AuthSessionModel, 'findOneAndUpdate').mockResolvedValue(null);
      const activity = await post('activity').send({ ageMs: 0 });
      expect(activity.status).toBe(401);
      expect(activity.body.error.code).toBe('SESSION_IDLE_TIMEOUT');
      expect(update).toHaveBeenCalledWith(
        expect.objectContaining({
          revokedAt: null,
          $or: [
            { lastUsedAt: { $gt: start } },
            {
              lastUsedAt: null,
              createdAt: { $gt: start },
            },
          ],
        }),
        expect.anything(),
        expect.anything(),
      );

      const revoke = vi.spyOn(AuthSessionModel, 'updateMany').mockResolvedValue({} as never);
      const logout = await post('logout');
      expect(logout.status).toBe(204);
      expect(revoke).toHaveBeenCalledWith(
        { familyId: 'fixture-session-family', revokedAt: null },
        { $set: { revokedAt: new Date(start.getTime() + STAFF_IDLE_MS) } },
      );
      expect(logout.headers['set-cookie']).toEqual(
        expect.arrayContaining([
          expect.stringMatching(/^vrk_access=;/),
          expect.stringMatching(/^vrk_refresh=;/),
        ]),
      );
    },
  );

  it('requires CSRF and updates the deadline using the age of genuine activity', async () => {
    const { session } = fixture('ADMIN');
    const access = 'vrk_access=' + (await signAccessToken(userId, sessionId));
    const cookie = refreshCookie + '; ' + access;
    setElapsed(590_000);
    const recorded = new Date(start.getTime() + 588_000);
    const update = vi.spyOn(AuthSessionModel, 'findOneAndUpdate').mockImplementation(() => {
      session.lastUsedAt = recorded;
      return Promise.resolve(session) as never;
    });
    const denied = await request(app)
      .post('/api/v1/auth/activity')
      .set('Cookie', cookie)
      .send({ ageMs: 0 });
    expect(denied.status).toBe(403);
    expect(update).not.toHaveBeenCalled();

    const result = await post('activity', cookie).send({ ageMs: 2_000 });
    expect(result.status).toBe(200);
    expect(result.body.idle.remainingMs).toBe(598_000);
    expect(update).toHaveBeenCalledWith(
      expect.anything(),
      { $max: { lastUsedAt: recorded } },
      { returnDocument: 'after' },
    );
    setElapsed(STAFF_IDLE_MS + 1);
    expect((await request(app).get('/api/v1/auth/me').set('Cookie', access)).status).toBe(200);
  });

  it('preserves the last activity timestamp during refresh, including a concurrent update', async () => {
    const { session } = fixture('ADMIN');
    setElapsed(500_000);
    const create = vi
      .spyOn(AuthSessionModel, 'create')
      .mockResolvedValue({ id: replacementId } as never);
    const latest = new Date(start.getTime() + 490_000);
    vi.spyOn(AuthSessionModel, 'findOneAndUpdate').mockResolvedValue({
      ...session,
      lastUsedAt: latest,
    });
    const update = vi.spyOn(AuthSessionModel, 'updateOne').mockResolvedValue({} as never);
    expect((await post('refresh')).status).toBe(200);
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ lastUsedAt: start }));
    expect(update).toHaveBeenCalledWith(
      { _id: replacementId, revokedAt: null },
      { $max: { lastUsedAt: latest } },
    );
  });

  it('leaves an inactive customer session outside of the staff timeout', async () => {
    fixture('CUSTOMER');
    const access = 'vrk_access=' + (await signAccessToken(userId, sessionId));
    setElapsed(STAFF_IDLE_MS + 1);
    expect((await request(app).get('/api/v1/auth/me').set('Cookie', access)).status).toBe(200);
    const status = await request(app).get('/api/v1/auth/csrf').set('Cookie', refreshCookie);
    expect(status.status).toBe(200);
    expect(status.body.idle).toBeUndefined();
    const activity = await post('activity').send({ ageMs: 0 });
    expect(activity.status).toBe(403);
  });
});
