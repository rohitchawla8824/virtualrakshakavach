import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import { MongoMemoryReplSet } from 'mongodb-memory-server-core';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { app } from '../src/app.js';
import {
  createCsrfToken,
  hashOpaqueToken,
  signAccessToken,
} from '../src/modules/auth/auth.crypto.js';
import type { UserRole } from '../src/modules/auth/auth.types.js';
import {
  AuthSessionModel,
  CustomerModel,
  EmployeeModel,
  UserModel,
} from '../src/modules/identity/identity.model.js';

const auth = '/api/v1/auth';
const cookieHeader = (cookies: string[]) =>
  cookies.map((cookie) => cookie.split(';')[0]).join('; ');

describe.runIf(process.env.VRK_INTEGRATION === '1')('immediate session logout', () => {
  let mongo: MongoMemoryReplSet;
  beforeAll(async () => {
    mongo = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
    await mongoose.connect(mongo.getUri(), { autoIndex: false });
  }, 120_000);
  afterAll(async () => {
    await mongoose.disconnect();
    await mongo?.stop();
  });

  async function account(role: UserRole) {
    const user = await UserModel.create({
      email: randomUUID() + '@example.test',
      passwordHash: 'test-only',
      role,
      status: 'ACTIVE',
      mustChangePassword: false,
    });
    if (role === 'EMPLOYEE')
      await EmployeeModel.create({
        userId: user._id,
        displayName: 'Fixture Employee',
        permissions: ['dashboard:read'],
      });
    if (role === 'CUSTOMER')
      await CustomerModel.create({ userId: user._id, displayName: 'Fixture Customer' });
    async function login() {
      const refresh = randomUUID();
      const session = await AuthSessionModel.create({
        userId: user._id,
        familyId: randomUUID(),
        refreshTokenHash: hashOpaqueToken(refresh),
        lastUsedAt: new Date(),
        expiresAt: new Date(Date.now() + 600_000),
        familyExpiresAt: new Date(Date.now() + 1_200_000),
      });
      const access = 'vrk_access=' + (await signAccessToken(user.id, session.id));
      return {
        access,
        cookies: access + '; vrk_refresh=' + refresh,
        sessionKey: session.familyId,
        csrf: createCsrfToken(session.id),
      };
    }
    return { login };
  }

  it.each(['ADMIN', 'EMPLOYEE', 'CUSTOMER'] as const)(
    'clears %s cookies, rejects copies of both tokens and preserves an independent login',
    async (role) => {
      const user = await account(role);
      const current = await user.login();
      const independent = await user.login();
      const me = (cookies: string) =>
        request(app)
          .get(auth + '/me')
          .set('Cookie', cookies);
      await me(current.cookies)
        .expect(200)
        .expect('Cache-Control', 'no-store')
        .expect((res) => {
          expect(res.body.user.sessionKey).toBe(current.sessionKey);
        });
      const logout = () =>
        request(app)
          .post(auth + '/logout')
          .set('Cookie', current.cookies)
          .set('x-csrf-token', current.csrf)
          .send({ sessionKey: current.sessionKey });
      const result = await logout().expect(204).expect('Clear-Site-Data', '"cache"');
      expect(result.headers['set-cookie']).toEqual(
        expect.arrayContaining([
          expect.stringMatching(/^vrk_access=;/),
          expect.stringMatching(/^vrk_refresh=;/),
        ]),
      );
      await me(current.access).expect(401);
      await request(app)
        .post(auth + '/refresh')
        .set('Cookie', current.cookies)
        .set('x-csrf-token', current.csrf)
        .expect(401);
      await logout().expect(204);
      await me(independent.cookies).expect(200);

      const stale = await request(app)
        .post(auth + '/logout')
        .set('Cookie', independent.cookies)
        .set('x-csrf-token', current.csrf)
        .send({ sessionKey: current.sessionKey })
        .expect(204);
      expect(stale.headers['set-cookie']).toBeUndefined();
      await me(independent.cookies).expect(200);
    },
  );

  it('revokes the same login family after refresh rotation', async () => {
    const current = await (await account('CUSTOMER')).login();
    const rotated = await request(app)
      .post(auth + '/refresh')
      .set('Cookie', current.cookies)
      .set('x-csrf-token', current.csrf)
      .expect(200);
    expect(rotated.body.user.sessionKey).toBe(current.sessionKey);
    const rotatedCookies = cookieHeader(rotated.headers['set-cookie'] as unknown as string[]);
    await request(app)
      .get(auth + '/me')
      .set('Cookie', rotatedCookies)
      .expect(200);
    await request(app)
      .post(auth + '/logout')
      .set('Cookie', current.cookies)
      .set('x-csrf-token', current.csrf)
      .send({ sessionKey: current.sessionKey })
      .expect(204);
    await request(app)
      .get(auth + '/me')
      .set('Cookie', rotatedCookies)
      .expect(401);
  });

  it('revokes a valid access-only session and clears unrecognized stale cookies', async () => {
    const current = await (await account('CUSTOMER')).login();
    await request(app)
      .post(auth + '/logout')
      .set('Cookie', current.access)
      .set('x-csrf-token', current.csrf)
      .expect(204);
    await request(app)
      .get(auth + '/me')
      .set('Cookie', current.access)
      .expect(401);
    const stale = await request(app)
      .post(auth + '/logout')
      .set('Cookie', 'vrk_access=invalid; vrk_refresh=expired')
      .expect(204);
    expect(stale.headers['set-cookie']).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^vrk_access=;/),
        expect.stringMatching(/^vrk_refresh=;/),
      ]),
    );
  });
});
