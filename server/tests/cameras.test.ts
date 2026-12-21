import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import mongoose, { Types } from 'mongoose';
import { MongoMemoryReplSet } from 'mongodb-memory-server-core';
import { app } from '../src/app.js';
import { createCsrfToken, signAccessToken } from '../src/modules/auth/auth.crypto.js';
import { Camera, CameraAudit, ensureCameraIndexes } from '../src/modules/cameras/camera.model.js';
import { cameraGrants } from '../src/modules/cameras/camera.service.js';
import {
  AuthSessionModel,
  CustomerModel,
  EmployeeModel,
  UserModel,
} from '../src/modules/identity/identity.model.js';
import { SubscriptionModel } from '../src/modules/subscriptions/subscription.model.js';
import { InvoiceModel, PaymentModel } from '../src/modules/finance/finance.model.js';

const base = '/api/v1/cameras';
it('requires authentication for camera inventory and mutations', async () => {
  await request(app).get(base).expect(401);
  await request(app).post(base).send({ name: 'Camera' }).expect(401);
});

describe.runIf(process.env.VRK_INTEGRATION === '1')(
  'camera workflows with a MongoDB replica set',
  () => {
    let database: MongoMemoryReplSet;
    let admin: Record<string, string>, employee: Record<string, string>;
    let customerA: Record<string, string>, customerB: Record<string, string>;
    const a = new Types.ObjectId(),
      b = new Types.ObjectId(),
      staffId = new Types.ObjectId();
    const values = {
      assetTag: 'Test Device 1',
      name: 'Entrance',
      brand: 'ThinkWill',
      modelNumber: 'Test model',
      kind: 'Outdoor',
      connection: 'Wi-Fi',
      location: 'Door',
      customerId: String(a),
      employeeId: String(staffId),
      customerLive: true,
      employeeLive: true,
      enabled: true,
      notes: 'Private notes',
    };
    const data = (url = '') => request(app).get(base + url);
    const post = (url = '') => request(app).post(base + url);
    const patch = (url = '') => request(app).patch(base + url);

    async function account(role: 'ADMIN' | 'EMPLOYEE' | 'CUSTOMER') {
      const user = await UserModel.create({
        email: String(new Types.ObjectId()) + '@example.test',
        passwordHash: 'fixture-not-a-credential',
        role,
        status: 'ACTIVE',
        mustChangePassword: false,
      });
      const expiresAt = new Date(Date.now() + 600000);
      const session = await AuthSessionModel.create({
        userId: user._id,
        familyId: String(new Types.ObjectId()),
        refreshTokenHash: String(new Types.ObjectId()),
        expiresAt,
        familyExpiresAt: expiresAt,
        lastUsedAt: new Date(),
      });
      return {
        user,
        headers: {
          Cookie: 'vrk_access=' + (await signAccessToken(user.id, session.id)),
          'x-csrf-token': createCsrfToken(session.id),
        },
      };
    }
    beforeAll(async () => {
      database = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
      await mongoose.connect(database.getUri(), { autoIndex: false });
      await ensureCameraIndexes();
      const [owner, staff, first, second] = await Promise.all([
        account('ADMIN'),
        account('EMPLOYEE'),
        account('CUSTOMER'),
        account('CUSTOMER'),
      ]);
      admin = owner.headers;
      employee = staff.headers;
      customerA = first.headers;
      customerB = second.headers;
      await CustomerModel.create([
        { _id: a, userId: first.user._id, displayName: 'Shop A', customerNumber: 'VRK-000001' },
        { _id: b, userId: second.user._id, displayName: 'Shop B', customerNumber: 'VRK-000002' },
      ]);
      await EmployeeModel.create({
        _id: staffId,
        userId: staff.user._id,
        displayName: 'Test Employee',
        permissions: Object.values(cameraGrants),
      });
      await SubscriptionModel.create({
        customerId: a,
        cameraCount: 1,
        startsAt: new Date(Date.now() - 60000),
        endsAt: new Date(Date.now() + 86400000),
        status: 'ACTIVE',
      });
    }, 120000);
    afterAll(async () => {
      await mongoose.disconnect();
      await database?.stop();
    });

    it('persists cameras, ownership, permissions, tickets and audit events without changing billing', async () => {
      const first = await post().set(admin).send(values).expect(201);
      const second = await post()
        .set(admin)
        .send({ ...values, assetTag: 'Device 2', customerId: String(b), employeeId: null })
        .expect(201);
      const cameraId = first.body.id as string;
      const cameraPath = '/' + cameraId;
      expect(first.body).toMatchObject({
        number: 'VRK-CAM-000001',
        health: 'UNKNOWN',
        configurationStatus: 'NOT_CONFIGURED',
      });
      expect(second.body.number).toBe('VRK-CAM-000002');
      await post()
        .set(admin)
        .send({ ...values, assetTag: 'test device 1' })
        .expect(409);
      await post()
        .set(admin)
        .send({ ...values, assetTag: 'Device 3', health: 'ONLINE' })
        .expect(400);
      await post().set(employee).send(values).expect(403);
      await data('/settings').set(customerA).expect(200, { launched: false, providerReady: false });
      await data('/capacity/' + a)
        .set(admin)
        .expect(200)
        .expect((res) =>
          expect(res.body).toMatchObject({ subscribed: 1, registered: 1, remaining: 0, excess: 0 }),
        );
      expect(
        (await data('?status=ASSIGNED').set(customerA).expect(200)).body.items.map(
          (item: { id: string }) => item.id,
        ),
      ).toEqual([cameraId]);
      await data(cameraPath).set(customerB).expect(404);
      await data('/' + second.body.id)
        .set(employee)
        .expect(404);
      await data(cameraPath)
        .set(customerA)
        .expect(200)
        .expect((res) => {
          expect(res.body).not.toHaveProperty('notes');
          expect(res.body).not.toHaveProperty('employeeId');
          expect(res.body).not.toHaveProperty('method');
          expect(res.body).not.toHaveProperty('assetTag');
        });
      await patch(cameraPath)
        .set(admin)
        .send({ name: 'Front door' })
        .expect(200)
        .expect((res) => {
          expect(res.body).toMatchObject({
            name: 'Front door',
            customerLive: true,
            employeeLive: true,
            notes: 'Private notes',
          });
        });
      await post(cameraPath + '/stream-session')
        .set(customerA)
        .expect(409);
      await patch(cameraPath + '/configuration')
        .set(admin)
        .send({ method: 'RTSP', disabled: true })
        .expect(200);
      await post(cameraPath + '/stream-session')
        .set(customerA)
        .expect(403);
      await patch(cameraPath + '/configuration')
        .set(admin)
        .send({ method: 'RTSP', disabled: false })
        .expect(200);
      await patch(cameraPath).set(admin).send({ enabled: false }).expect(200);
      await post(cameraPath + '/stream-session')
        .set(customerA)
        .expect(403);
      const ticket = await post(cameraPath + '/issues')
        .set(customerA)
        .field('category', 'Video Not Loading')
        .field('description', 'No playback')
        .attach('attachment', Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), {
          filename: 'report.png',
          contentType: 'image/png',
        })
        .expect(201);
      await post(cameraPath + '/incidents')
        .set(employee)
        .send({
          category: 'Camera Tampering',
          description: 'Case opened',
          occurredAt: new Date().toISOString(),
          priority: 'HIGH',
        })
        .expect(201);
      await data('/incidents').set(customerA).expect(403);
      await data('/issues/' + ticket.body.id + '/attachment')
        .set(customerB)
        .expect(404);
      await data('/issues/' + ticket.body.id + '/attachment')
        .set(customerA)
        .expect(200);
      await patch('/issues/' + ticket.body.id)
        .set(admin)
        .send({ status: 'RESOLVED', internalNotes: 'Private investigation' })
        .expect(204);
      await post(cameraPath + '/notify-customer')
        .set(admin)
        .send({ issueId: ticket.body.id, message: 'Inspection scheduled.' })
        .expect(204);
      const issues = await data('/issues').set(customerA).expect(200);
      expect(issues.body.items[0]).toMatchObject({
        status: 'RESOLVED',
        resolution: 'Inspection scheduled.',
      });
      expect(issues.body.items[0]).not.toHaveProperty('internalNotes');
      expect(issues.body.items[0]).not.toHaveProperty('attachment');
      await post(cameraPath + '/assignment')
        .set(admin)
        .send({ customerId: String(b), employeeId: null })
        .expect(409);
      await post(cameraPath + '/assignment')
        .set(admin)
        .send({ customerId: String(b), employeeId: null, confirmed: true })
        .expect(200);
      await data(cameraPath).set(customerA).expect(404);
      await data(cameraPath).set(employee).expect(404);
      await data(cameraPath)
        .set(customerB)
        .expect(200)
        .expect((res) => expect(res.body.liveAccess).toBe(false));
      await CustomerModel.findByIdAndUpdate(b, { status: 'INACTIVE', archivedAt: new Date() });
      await data(cameraPath).set(customerB).expect(401);
      await request(app)
        .delete(base + cameraPath)
        .set(admin)
        .expect(204);
      await data(cameraPath).set(admin).expect(404);
      expect(await CameraAudit.countDocuments({ cameraId, event: 'ASSIGNMENT_CHANGED' })).toBe(1);
      expect(
        await CameraAudit.countDocuments({ cameraId, event: 'VIEW_REQUEST', access: 'DENIED' }),
      ).toBe(3);
      expect(await Camera.countDocuments({ removedAt: null })).toBe(1);
      await data('/history?format=csv')
        .set(admin)
        .expect(200)
        .expect('Content-Type', /text\/csv/);
      await data('?format=xlsx').set(admin).expect(200);
      await data('/issues?format=pdf').set(admin).expect(200).expect('Content-Type', /pdf/);
      expect(await InvoiceModel.countDocuments({})).toBe(0);
      expect(await PaymentModel.countDocuments({})).toBe(0);
      expect((await SubscriptionModel.findOne({ customerId: a }))?.cameraCount).toBe(1);
    }, 30000);
  },
);
