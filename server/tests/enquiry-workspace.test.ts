import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import { MongoMemoryReplSet } from 'mongodb-memory-server-core';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { env } from '../src/config/env.js';
import * as mailer from '../src/modules/auth/auth.mailer.js';
import { NotificationModel } from '../src/modules/operations/operations.model.js';
import { runNotificationDeliveryJob } from '../src/modules/operations/notification.service.js';
import { app } from '../src/app.js';
import { createCsrfToken, signAccessToken } from '../src/modules/auth/auth.crypto.js';
import { backfillEnquiryDefaults, Enquiry } from '../src/modules/enquiries/enquiry.service.js';
import { EnquiryNotice } from '../src/modules/enquiries/enquiry.notifications.js';
import {
  AuthSessionModel,
  CustomerModel,
  EmployeeModel,
  UserModel,
} from '../src/modules/identity/identity.model.js';
import { InvoiceModel, PaymentModel } from '../src/modules/finance/finance.model.js';

const base = '/api/v1/enquiries';
const payload = {
  fullName: 'Synthetic Customer',
  mobileNumber: '+91 90000-00000',
  propertyType: 'Shop',
  location: 'Test locality',
  serviceInterest: 'Monitoring',
  consent: true,
};

async function account(role: 'ADMIN' | 'EMPLOYEE' | 'CUSTOMER') {
  const user = await UserModel.create({
    role,
    status: 'ACTIVE',
    email: `${randomUUID()}@example.test`,
    passwordHash: 'fixture-only',
    mustChangePassword: false,
  });
  const expiresAt = new Date(Date.now() + 600_000);
  const session = await AuthSessionModel.create({
    userId: user._id,
    expiresAt,
    familyExpiresAt: expiresAt,
    familyId: randomUUID(),
    refreshTokenHash: randomUUID(),
    lastUsedAt: new Date(),
  });
  return {
    user,
    headers: {
      Cookie: `vrk_access=${await signAccessToken(user.id, session.id)}`,
      'x-csrf-token': createCsrfToken(session.id),
    },
  };
}

describe.runIf(process.env.VRK_INTEGRATION === '1')(
  'enquiry CRM on an isolated MongoDB replica set',
  () => {
    let database: MongoMemoryReplSet;
    beforeAll(async () => {
      database = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
      await mongoose.connect(database.getUri());
      await Enquiry.init();
      await EnquiryNotice.init();
    }, 90_000);
    afterAll(async () => {
      await mongoose.disconnect();
      await database?.stop();
    });

    it('backfills legacy enquiries on startup without rewriting them on restart', async () => {
      const id = randomUUID();
      const createdAt = new Date('2025-01-10T12:00:00Z');
      await Enquiry.collection.insertOne({
        ...payload, _id: id, enquiryId: 'VRK-ENQ-2025-900001', createdAt, updatedAt: createdAt,
      });
      try {
        expect((await backfillEnquiryDefaults()).modifiedCount).toBe(1);
        expect(await Enquiry.findById(id).lean()).toMatchObject({
          status: 'New',
          priority: 'Normal',
          consentTimestamp: createdAt,
          updatedAt: createdAt,
          activityHistory: [{ action: 'Received', next: 'New', performedAt: createdAt }],
        });
        expect((await backfillEnquiryDefaults()).modifiedCount).toBe(0);
      } finally {
        await Enquiry.deleteOne({ _id: id });
      }
    });

    it('stores once, persists notices, scopes access and honours permission changes on existing sessions', async () => {
      const admin = await account('ADMIN');
      const first = await account('EMPLOYEE');
      const second = await account('EMPLOYEE');
      const customer = await account('CUSTOMER');
      await CustomerModel.create({
        userId: customer.user._id,
        customerNumber: 'VRK-000001',
        displayName: 'Test customer',
      });
      const firstProfile = await EmployeeModel.create({
        userId: first.user._id,
        displayName: 'First test employee',
      });
      const secondProfile = await EmployeeModel.create({
        userId: second.user._id,
        displayName: 'Second test employee',
        permissions: ['enquiries:view'],
      });
      const key = randomUUID();
      const create = () =>
        request(app).post('/api/enquiries').set('Idempotency-Key', key).send(payload).expect(201);
      const created = await create();
      const id = created.body.enquiryId as string;
      expect(id).toMatch(/^VRK-ENQ-\d{4}-000001$/);
      expect((await create()).body.enquiryId).toBe(id);
      expect(await Enquiry.countDocuments()).toBe(1);
      expect(await Enquiry.findOne({ enquiryId: id })).toMatchObject({
        mobileNumber: '+919000000000',
        consent: true,
        status: 'New',
        priority: 'Normal',
      });
      expect(
        (await request(app).get(`${base}/notifications`).set(admin.headers).expect(200)).body
          .unread,
      ).toBe(1);
      await request(app).get(base).set(first.headers).expect(403);
      await request(app).get(base).set(customer.headers).expect(403);
      await request(app).get('/api/enquiries').expect(404);
      const grant = (employee: string, permissions: string[]) =>
        request(app)
          .patch(`/api/v1/employees/${employee}`)
          .set(admin.headers)
          .send({ permissions })
          .expect(200);
      await request(app)
        .patch(`/api/v1/employees/${firstProfile.id}`)
        .set(first.headers)
        .send({ permissions: ['enquiries:view'] })
        .expect(403);
      await grant(firstProfile.id, ['enquiries:view', 'enquiries:follow-ups', 'enquiries:notes']);
      expect((await request(app).get(base).set(first.headers).expect(200)).body.total).toBe(0);
      const action = (headers: Record<string, string>, body: object) =>
        request(app).patch(`${base}/${id}`).set(headers).send(body);
      await action(admin.headers, { action: 'assign', employee: firstProfile.id }).expect(200);
      await request(app).get(`${base}/${id}`).set(first.headers).expect(200);
      await request(app).get(`${base}/${id}`).set(second.headers).expect(404);
      await action(first.headers, { action: 'assign', employee: secondProfile.id }).expect(403);
      await action(first.headers, { action: 'status', value: 'Contacted' }).expect(403);
      await action(first.headers, { action: 'note', text: 'Synthetic internal note' }).expect(200);
      const followUp = new Date(Date.now() - 1000).toISOString();
      for (let index = 0; index < 2; index++) {
        await action(first.headers, { action: 'follow-up', date: followUp }).expect(200);
      }
      expect(await EnquiryNotice.countDocuments({ kind: 'Follow-up due' })).toBe(1);
      const feed = await request(app).get(`${base}/notifications`).set(first.headers).expect(200);
      expect(feed.body.items.map((notice: { kind: string }) => notice.kind)).toContain(
        'Follow-up due',
      );
      await request(app).post(`${base}/${id}/read`).set(first.headers).expect(204);
      expect(
        (await request(app).get(`${base}/notifications`).set(first.headers).expect(200)).body
          .unread,
      ).toBe(0);
      await grant(secondProfile.id, ['enquiries:view', 'enquiries:view-all']);
      await request(app).get(`${base}/${id}`).set(second.headers).expect(200);
      await request(app).get(`${base}/export`).set(second.headers).expect(403);
      await action(admin.headers, { action: 'assign', employee: secondProfile.id }).expect(200);
      await request(app).get(`${base}/${id}`).set(first.headers).expect(404);
      expect(
        (await request(app).get(`${base}/notifications`).set(first.headers).expect(200)).body.items,
      ).toEqual([]);
      await grant(secondProfile.id, []);
      await request(app).get(`${base}/${id}`).set(second.headers).expect(403);
      await request(app).get(`${base}/notifications`).set(second.headers).expect(403);
      expect(
        (await request(app).get(`${base}/stats`).set(admin.headers).expect(200)).body.total,
      ).toBe(1);
      await request(app)
        .get(`${base}/export`)
        .set(admin.headers)
        .expect(200)
        .expect('Content-Type', /csv/);
      await action(admin.headers, { action: 'archive' }).expect(200);
      expect(
        (await request(app).get(`${base}?view=archived`).set(admin.headers).expect(200)).body.total,
      ).toBe(1);
    });

    it('converts through normal customer creation, rejects a duplicate and records no payments', async () => {
      const admin = await account('ADMIN');
      const {
        body: { enquiryId },
      } = await request(app)
        .post('/api/enquiries')
        .send({ ...payload, mobileNumber: '9111111111' })
        .expect(201);
      const input = {
        displayName: 'Synthetic Conversion',
        phone: '+919111111111',
        cameraCount: 1,
        subscriptionStartsAt: new Date(Date.now() + 86_400_000).toISOString(),
        customPlan: {
          name: 'Isolated enquiry plan',
          durationMonths: 1,
          pricePerCameraPaise: 300000,
        },
      };
      const convert = () =>
        request(app).post(`${base}/${enquiryId}/convert`).set(admin.headers).send(input);
      const first = await convert().expect(201);
      expect((await convert().expect(201)).body).toEqual(first.body);
      const linked = await Enquiry.findOne({ enquiryId }).lean();
      expect(linked).toMatchObject({
        convertedCustomerId: first.body.customerId,
        status: 'Converted to Customer',
      });
      const saved = await CustomerModel.findOne({ customerNumber: first.body.customerId }).lean();
      expect(saved?.displayName).toBe('SYNTHETIC CONVERSION');
      expect(await PaymentModel.countDocuments({ customerId: saved?._id })).toBe(0);
      expect(await InvoiceModel.countDocuments({ customerId: saved?._id, status: 'PAID' })).toBe(0);
      const duplicate = await request(app)
        .post('/api/enquiries')
        .send({ ...payload, mobileNumber: '9111111111' })
        .expect(201);
      await request(app)
        .post(`${base}/${duplicate.body.enquiryId}/convert`)
        .set(admin.headers)
        .send(input)
        .expect(409);
    });

    it('retries company email independently after an enquiry is committed', async () => {
      const previous = env.ADMIN_NOTIFICATION_EMAIL;
      env.ADMIN_NOTIFICATION_EMAIL = 'isolated@example.test';
      const send = vi.spyOn(mailer, 'sendOperationalNotification')
        .mockRejectedValueOnce(new Error('SMTP_TEST_FAILURE')).mockResolvedValue(undefined);
      try {
        const { body: { enquiryId } } = await request(app).post('/api/enquiries').send(payload).expect(201);
        const filter = { deduplicationKey: `enquiry-email:${enquiryId}` };
        expect(await NotificationModel.findOne(filter).lean()).toMatchObject({ status: 'QUEUED' });
        await runNotificationDeliveryJob();
        expect(await NotificationModel.findOne(filter).lean()).toMatchObject({ status: 'QUEUED', attemptCount: 1 });
        expect(await Enquiry.countDocuments({ enquiryId })).toBe(1);
        await runNotificationDeliveryJob(new Date(Date.now() + 5 * 60_000));
        expect(await NotificationModel.findOne(filter).lean()).toMatchObject({ status: 'SENT', attemptCount: 2 });
        expect(send).toHaveBeenCalledWith('isolated@example.test', expect.stringContaining(enquiryId), expect.stringContaining(`/admin/enquiries/${enquiryId}`), true);
      } finally {
        env.ADMIN_NOTIFICATION_EMAIL = previous;
        send.mockRestore();
      }
    });

    it('stops the authenticated change stream after access is revoked', async () => {
      const admin = await account('ADMIN');
      const employee = await account('EMPLOYEE');
      const profile = await EmployeeModel.create({ userId: employee.user._id, displayName: 'Stream fixture', permissions: ['enquiries:view'] });
      const listener = app.listen(0, '127.0.0.1');
      const controller = new AbortController();
      try {
        if (!listener.listening) await new Promise<void>((resolve) => listener.once('listening', resolve));
        const address = listener.address();
        if (!address || typeof address === 'string') throw new Error('Local test address not available');
        const stream = await fetch(`http://127.0.0.1:${address.port}${base}/events`, {
          headers: employee.headers, signal: controller.signal,
        });
        expect(stream.status).toBe(200);
        const reader = stream.body!.getReader();
        const decoder = new TextDecoder();
        async function readEvent(name: string) {
          let result = '';
          while (!result.includes(name)) {
            const part = await reader.read();
            if (part.done) break;
            result += decoder.decode(part.value, { stream: true });
          }
          return result;
        }
        const opening = await readEvent('enquiries-changed');
        expect(opening).toContain('data: {}');
        expect(opening).not.toContain('VRK-ENQ-');
        await request(app).patch(`/api/v1/employees/${profile.id}`).set(admin.headers).send({ permissions: [] }).expect(200);
        expect(await readEvent('enquiries-disconnected')).toContain('enquiries-disconnected');
      } finally {
        controller.abort();
        listener.closeAllConnections();
        listener.close();
      }
    }, 12000);
  },
);
