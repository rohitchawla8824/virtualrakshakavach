import { allocationBreakdown } from '../src/modules/finance/finance.calculations.js';
import express from 'express';
import { describe, it, expect, afterAll, beforeAll } from 'vitest';
import request from 'supertest';
import mongoose, { Types } from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server-core';
import { bounds, insights } from '../src/modules/reports/insights.js';
const api = express();
api.use((req, _res, next) => {
  req.auth = {
    userId: 'test',
    role: (req.get('role') as 'ADMIN') ?? 'ADMIN',
    sessionId: 'test',
    permissions: [],
  };
  next();
}, insights);
api.use(((e: Error & { statusCode?: number; status?: number }, _r, res, _next) => {
  void _next;
  res.status(e.statusCode ?? e.status ?? 500).send(e.message);
}) as express.ErrorRequestHandler);
const dates = { from: '2026-04-01', to: '2026-04-30' };
it('compares complete IST days across month boundaries', () => {
  const b = bounds(dates, new Date('2026-04-05T18:30:00Z'));
  expect(b.start.toISOString()).toBe('2026-03-31T18:30:00.000Z');
  expect(b.week).toEqual(b.today);
  expect(+b.end - +b.start).toBe(+b.start - +b.previous);
});
it.each(['CUSTOMER', 'EMPLOYEE'])('denies %s all insight routes', async (role) => {
  for (const path of ['summary', 'search', 'records'])
    await request(api)
      .get('/' + path)
      .set('role', role)
      .expect(403);
});
describe.runIf(process.env.VRK_INTEGRATION === '1')('isolated reporting', () => {
  let mongo: MongoMemoryServer;
  beforeAll(async () => {
    mongo = await MongoMemoryServer.create();
    await mongoose.connect(mongo.getUri(), { autoIndex: false });
    const id = () => new Types.ObjectId(),
      customerId = id(),
      invoiceId = id(),
      subscriptionId = id(),
      paymentId = id(),
      date = new Date('2026-04-02');
    const insert = (name: string, rows: object[]) =>
      mongoose.connection.collection(name).insertMany(rows);
    await insert('customers', [
      { _id: customerId, displayName: 'Example', status: 'ACTIVE', createdAt: date },
      { status: 'INACTIVE' },
      { status: 'INACTIVE', archivedAt: date },
    ]);
    await insert('subscriptions', [
      {
        _id: subscriptionId,
        customerId,
        startsAt: date,
        endsAt: new Date(Date.now() + 86400000),
        cameraCount: 2,
        status: 'ACTIVE',
        durationMonths: 1,
      },
    ]);
    const invoice = {
      customerId,
      subscriptionId,
      issuedAt: date,
      dueAt: date,
      totalPaise: 700000,
      taxPaise: 0,
      lines: [
        { lineTotalPaise: 300000 },
        { lineTotalPaise: 400000, chargeType: 'INSTALLATION_CHARGE' },
      ],
    };
    await insert('invoices', [
      { ...invoice, _id: invoiceId, status: 'PARTIALLY_PAID' },
      { ...invoice, status: 'VOID' },
      { ...invoice, status: 'DRAFT' },
    ]);
    await insert('payments', [
      { _id: paymentId, customerId, status: 'SUCCEEDED', receivedAt: date, amountPaise: 320000 },
      { customerId, status: 'FAILED', receivedAt: date, amountPaise: 200000 },
    ]);
    await insert('paymentallocations', [
      { invoiceId, paymentId, amountPaise: 320000, createdAt: date },
    ]);
    await insert('paymentsubmissions', [
      { customerId, createdAt: date, status: 'PENDING_VERIFICATION', amountPaise: 20000 },
      { customerId, verifiedAt: date, status: 'REJECTED', amountPaise: 10000 },
    ]);
    await insert('refunds', [
      { paymentId, invoiceId, status: 'PROCESSED', updatedAt: date, amountPaise: 5000 },
    ]);
  }, 90000);
  afterAll(async () => {
    await mongoose.disconnect();
    await mongo?.stop();
  });
  it('reconciles dashboard with allocations, current accounts and invoice lines', async () => {
    const { body } = await request(api).get('/summary').query(dates).expect(200);
    expect(body.customers).toMatchObject({ total: 2, active: 1, inactive: 1 });
    expect(body.subscriptions).toMatchObject({ active: 1, cameras: 2 });
    expect(body.current).toMatchObject({
      billedPaise: 700000,
      invoiceCount: 1,
      collectedPaise: 320000,
      netPaise: 315000,
      rejectedPaise: 10000,
      pendingPaise: 20000,
    });
    expect(body.breakdown).toMatchObject({ subscriptionPaise: 300000, installationPaise: 20000 });
    expect(body.open).toMatchObject({ outstandingPaise: 385000, pendingMonths: 1 });
  });
  it('follows gross installation line order when part of a taxed invoice is settled', async () => {
    const db = mongoose.connection,
      invoiceId = new Types.ObjectId(),
      paymentId = new Types.ObjectId(),
      customerId = new Types.ObjectId();
    const date = new Date('2026-07-01T12:00:00Z');
    await db.collection('invoices').insertOne({
      _id: invoiceId,
      customerId,
      issuedAt: date,
      dueAt: date,
      status: 'PARTIALLY_PAID',
      totalPaise: 218,
      taxPaise: 18,
      lines: [
        { chargeType: 'INSTALLATION_CHARGE', lineTotalPaise: 118, taxPaise: 18 },
        { lineTotalPaise: 100 },
      ],
    });
    await db.collection('payments').insertOne({
      _id: paymentId,
      customerId,
      receivedAt: date,
      status: 'SUCCEEDED',
      amountPaise: 59,
    });
    await db
      .collection('paymentallocations')
      .insertOne({ invoiceId, paymentId, amountPaise: 59, createdAt: date });
    const period = { from: '2026-07-01', to: '2026-07-01' };
    const bills = await request(api)
      .get('/records')
      .query({ ...period, source: 'billing' })
      .expect(200);
    expect(bills.body.summary).toMatchObject({
      installationDuePaise: 59,
      outstandingPaise: 159,
      taxablePaise: 200,
    });
    const paid = await request(api)
      .get('/records')
      .query({ ...period, source: 'payments' })
      .expect(200);
    expect(paid.body.summary).toMatchObject({
      installationPaise: 50,
      taxPaise: 9,
      amountPaise: 59,
    });
  });
  it('serves source records, search and exports', async () => {
    for (const source of [
      'activity',
      'payments',
      'customers',
      'subscriptions',
      'rejected',
      'pending',
      'billing',
      'refunds',
      'outstanding',
      'salaries',
    ])
      await request(api)
        .get('/records')
        .query({ ...dates, source })
        .expect(200);
    for (const [source, filter] of [
      ['payments', 'method'],
      ['payments', 'net'],
      ['subscriptions', 'waiting'],
      ['activity', 'additions'],
      ['customers', 'inactive'],
      ['billing', 'void'],
    ]) {
      const { body } = await request(api)
        .get('/records')
        .query({ ...dates, source, filter })
        .expect(200);
      if (filter === 'net') expect(body.summary.amountPaise).toEqual(315000);
    }
    const billing = await request(api)
      .get('/records')
      .query({ ...dates, source: 'billing' })
      .expect(200);
    expect(billing.body.summary).toMatchObject({
      billedPaise: 700000,
      installationDuePaise: 385000,
      approvedPaise: 320000,
      outstandingPaise: 385000,
    });
    const csv = await request(api)
      .get('/records')
      .query({ ...dates, format: 'csv' })
      .expect(200);
    expect(csv.text).toContain('7000.00');
    expect(csv.text).toContain('3850.00');
    for (const format of ['xlsx', 'pdf'])
      await request(api)
        .get('/records')
        .query({ ...dates, format })
        .expect(200);
    expect((await request(api).get('/search?q=exam')).body.customers).toHaveLength(1);
  });
});

it('stores cumulative allocation slices without counting tax twice', () => {
  const invoice = {
    subscriptionId: 'sub',
    lines: [
      { lineTotalPaise: 300000 },
      { lineTotalPaise: 400000, chargeType: 'INSTALLATION_CHARGE' },
    ],
  };
  expect(allocationBreakdown(invoice, 0, 300000)).toEqual({
    sub: 300000,
    install: 0,
    tax: 0,
    other: 0,
  });
  expect(allocationBreakdown(invoice, 300000, 400000)).toEqual({
    sub: 0,
    install: 400000,
    tax: 0,
    other: 0,
  });
  const taxed = { subscriptionId: 's', lines: [{ lineTotalPaise: 118, taxPaise: 18 }] };
  const a = allocationBreakdown(taxed, 0, 61),
    b = allocationBreakdown(taxed, 61, 57);
  expect(a.tax + b.tax).toBe(18);
  expect(a.sub + b.sub).toBe(100);
});
