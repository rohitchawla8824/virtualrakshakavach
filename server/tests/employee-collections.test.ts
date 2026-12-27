import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import { MongoMemoryReplSet } from 'mongodb-memory-server-core';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { app } from '../src/app.js';
import { signAccessToken } from '../src/modules/auth/auth.crypto.js';
import {
  AuthSessionModel,
  CustomerModel,
  EmployeeModel,
  UserModel,
} from '../src/modules/identity/identity.model.js';
import { PaymentModel } from '../src/modules/finance/finance.model.js';
import { listCollectionOverview } from '../src/modules/finance/finance.service.js';

describe.runIf(process.env.VRK_INTEGRATION === '1')('employee collection overview', () => {
  const path = '/api/v1/payments/collection-overview';
  let mongo: MongoMemoryReplSet;
  beforeAll(async () => {
    mongo = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
    await mongoose.connect(mongo.getUri(), { autoIndex: false });
  }, 120_000);
  afterAll(async () => {
    await mongoose.disconnect();
    await mongo?.stop();
  });

  async function employee(permissions: string[]) {
    const user = await UserModel.create({
      email: randomUUID() + '@example.test',
      passwordHash: 'fixture-only',
      role: 'EMPLOYEE',
      status: 'ACTIVE',
      mustChangePassword: false,
    });
    const profile = await EmployeeModel.create({
      userId: user._id,
      displayName: 'Fixture employee',
      permissions,
    });
    const session = await AuthSessionModel.create({
      userId: user._id,
      familyId: randomUUID(),
      refreshTokenHash: randomUUID(),
      expiresAt: new Date(Date.now() + 600_000),
      familyExpiresAt: new Date(Date.now() + 600_000),
      lastUsedAt: new Date(),
    });
    return {
      profile,
      user,
      session,
      access: 'vrk_access=' + (await signAccessToken(user.id, session.id)),
    };
  }

  it('totals assigned successful payments across pages and applies IST date ranges', async () => {
    const staff = await employee(['finance:read']);
    const assigned = await CustomerModel.create({
      displayName: 'Assigned fixture',
      customerNumber: 'VRK-900124',
      assignedEmployeeIds: [staff.profile._id],
    });
    const unrelated = await CustomerModel.create({ displayName: 'Unassigned fixture' });
    const makePayment = (
      amountPaise: number,
      receivedAt?: string,
      method = 'CASH',
      status = 'SUCCEEDED',
      customerId = assigned._id,
    ) => ({
      customerId,
      amountPaise,
      method,
      status,
      idempotencyKey: randomUUID(),
      ...(receivedAt ? { receivedAt: new Date(receivedAt) } : {}),
      createdAt: new Date('2026-12-27T18:31:00Z'),
    });
    await PaymentModel.insertMany([
      makePayment(30_000, '2026-11-30T18:29:59Z'),
      makePayment(60_000, '2026-11-30T18:30:00Z'),
      makePayment(90_000, '2026-12-27T18:29:59Z'),
      makePayment(12_500),
      makePayment(3_000, '2026-12-27T18:30:00Z', 'UPI'),
      makePayment(400_000, '2026-12-27T18:30:00Z', 'RAZORPAY_SANDBOX'),
      makePayment(400_000, '2026-12-27T18:30:00Z', 'UPI', 'FAILED'),
      makePayment(400_000, '2026-12-27T18:30:00Z', 'UPI', 'REVERSED'),
      makePayment(400_000, '2026-12-27T18:30:00Z', 'UPI', 'PENDING'),
      makePayment(400_000, '2026-12-27T18:30:00Z', 'UPI', 'SUCCEEDED', unrelated._id),
    ]);
    const auth = {
      userId: staff.user.id,
      employeeId: staff.profile.id,
      sessionId: staff.session.id,
      role: 'EMPLOYEE',
      permissions: ['finance:read'],
    } as const;
    const now = new Date('2026-12-28T06:00:00Z');
    const today = await listCollectionOverview(
      { ...auth, permissions: [...auth.permissions] },
      { period: 'today', page: 1, limit: 1 },
      now,
    );
    expect(today.totals).toMatchObject({
      all: { count: 5, amountPaise: '195500' },
      month: { count: 4, amountPaise: '165500' },
      today: { count: 2, amountPaise: '15500' },
    });
    expect(today.pagination).toEqual({ page: 1, count: 2, pages: 2 });
    expect(today.items[0]).toMatchObject({ amountPaise: 12_500, customerName: 'ASSIGNED FIXTURE' });

    const result = await request(app)
      .get(path)
      .query({ period: 'custom', from: '2026-12-27', to: '2026-12-27' })
      .set('Cookie', staff.access)
      .expect(200);
    expect(result.body.totals.custom).toEqual({ count: 1, amountPaise: '90000' });
    expect(result.body.items).toMatchObject([
      { amountPaise: 90_000, customerNumber: 'VRK-900124' },
    ]);
    expect(result.body.items[0]).not.toHaveProperty('receiptBalanceSnapshots');

    await request(app)
      .get(path)
      .query({ period: 'custom', from: '2026-12-28', to: '2026-12-27' })
      .set('Cookie', staff.access)
      .expect(400);
  });

  it('requires authentication and finance read permission', async () => {
    const staff = await employee(['customers:read', 'payments:record']);
    await request(app).get(path).expect(401);
    await request(app).get(path).set('Cookie', staff.access).expect(403);
  });
});
