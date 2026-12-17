import mongoose, { Types } from 'mongoose';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { app } from '../src/app.js';
import {
  InvoiceModel,
  PaymentAllocationModel,
  PaymentModel,
  PaymentSubmissionModel,
  RefundModel,
  SubscriptionStatementModel,
} from '../src/modules/finance/finance.model.js';
import {
  createPaymentSubmission,
  decidePaymentSubmission,
  getInvoice,
  getPaymentSubmissionProof,
  listPaymentSubmissions,
} from '../src/modules/finance/finance.service.js';
import {
  paymentSubmissionDecisionSchema,
  paymentSubmissionSchema,
} from '../src/modules/finance/finance.schemas.js';
import { CustomerModel, UserModel } from '../src/modules/identity/identity.model.js';
import { AuditLogModel } from '../src/modules/operations/operations.model.js';
import type { AuthContext } from '../src/modules/auth/auth.types.js';

const customerId = '665f00000000000000000031';
const invoiceId = '665f00000000000000000032';
const submissionId = '665f00000000000000000033';
const admin: AuthContext = {
  userId: '665f00000000000000000034',
  sessionId: 'upi-admin-test',
  role: 'ADMIN',
  permissions: [],
};
const customer: AuthContext = {
  userId: '665f00000000000000000030',
  customerId,
  sessionId: 'upi-customer-test',
  role: 'CUSTOMER',
  permissions: [],
};
const employeeWithoutVerification: AuthContext = {
  userId: '665f00000000000000000035',
  employeeId: '665f00000000000000000036',
  sessionId: 'upi-employee-test',
  role: 'EMPLOYEE',
  permissions: ['payments:record'],
};
const assignedEmployeeWithVerification: AuthContext = {
  ...employeeWithoutVerification,
  permissions: ['payments:verify'],
};

function sessionQuery<T>(value: T) {
  return { session: vi.fn().mockResolvedValue(value) };
}
function aggregateQuery(value: unknown[]) {
  return { session: vi.fn().mockResolvedValue(value) };
}
function leanQuery<T>(value: T) {
  const query = {
    select: vi.fn(),
    sort: vi.fn(),
    session: vi.fn(),
    lean: vi.fn().mockResolvedValue(value),
  };
  query.select.mockReturnValue(query);
  query.sort.mockReturnValue(query);
  query.session.mockReturnValue(query);
  return query;
}
function listQuery<T>(value: T) {
  const query = {
    select: vi.fn(),
    populate: vi.fn(),
    sort: vi.fn(),
    limit: vi.fn(),
    lean: vi.fn().mockResolvedValue(value),
  };
  query.select.mockReturnValue(query);
  query.populate.mockReturnValue(query);
  query.sort.mockReturnValue(query);
  query.limit.mockReturnValue(query);
  return query;
}
function startTransaction() {
  const session = {
    withTransaction: vi.fn(async (callback: () => Promise<unknown>) => callback()),
    endSession: vi.fn().mockResolvedValue(undefined),
  };
  vi.spyOn(mongoose, 'startSession').mockResolvedValue(session as never);
  return session;
}
function stubSubmissionPrerequisites(existingReference = false) {
  vi.spyOn(InvoiceModel, 'findOne').mockReturnValue(
    sessionQuery({
      _id: new Types.ObjectId(invoiceId),
      invoiceNumber: 'VRK-202612-000001',
      totalPaise: 10_000,
    }) as never,
  );
  vi.spyOn(PaymentAllocationModel, 'aggregate').mockReturnValue(aggregateQuery([]) as never);
  vi.spyOn(RefundModel, 'aggregate').mockReturnValue(aggregateQuery([]) as never);
  vi.spyOn(PaymentSubmissionModel, 'exists').mockImplementation(
    () => sessionQuery(existingReference ? { _id: submissionId } : null) as never,
  );
  vi.spyOn(PaymentModel, 'exists').mockImplementation(() => sessionQuery(null) as never);
  vi.spyOn(UserModel, 'find').mockReturnValue(leanQuery([]) as never);
  vi.spyOn(AuditLogModel, 'create').mockResolvedValue([] as never);
}

afterEach(() => vi.restoreAllMocks());

describe('UPI payment submissions', () => {
  it('builds the customer UPI link from the current invoice balance with encoded parameters', async () => {
    const invoiceObjectId = new Types.ObjectId(invoiceId);
    const invoice = {
      _id: invoiceObjectId,
      customerId: new Types.ObjectId(customerId),
      invoiceNumber: 'VRK 2026/01',
      customerSnapshot: { customerNumber: 'VRK-000031', displayName: 'TEST CUSTOMER' },
      status: 'PARTIALLY_PAID',
      totalPaise: 150_000,
      subtotalPaise: 150_000,
      discountPaise: 0,
      taxPaise: 0,
      issuedAt: new Date('2026-11-01T00:00:00.000Z'),
      dueAt: new Date('2026-11-30T00:00:00.000Z'),
      lines: [],
    };
    vi.spyOn(InvoiceModel, 'findById').mockReturnValue({
      lean: vi.fn().mockResolvedValue(invoice),
    } as never);
    vi.spyOn(CustomerModel, 'findOne').mockReturnValue(
      leanQuery({ _id: new Types.ObjectId(customerId) }) as never,
    );
    vi.spyOn(PaymentAllocationModel, 'aggregate').mockReturnValue(
      aggregateQuery([{ _id: invoiceObjectId, paise: 25_000 }]) as never,
    );
    vi.spyOn(RefundModel, 'aggregate').mockReturnValue(aggregateQuery([]) as never);
    vi.spyOn(PaymentSubmissionModel, 'exists').mockResolvedValue(null);
    const history = {
      populate: vi.fn(),
      sort: vi.fn(),
      lean: vi.fn().mockResolvedValue([]),
    };
    history.populate.mockReturnValue(history);
    history.sort.mockReturnValue(history);
    vi.spyOn(PaymentAllocationModel, 'find').mockReturnValue(history as never);

    const result = await getInvoice(invoiceId, customer);

    expect(result.paidPaise).toBe(25_000);
    expect(result.outstandingPaise).toBe(125_000);
    expect(result.upiPaymentLink).toBe(
      'upi://pay?pa=virtualrakshakavach%40aubank&pn=VIRTUAL%20RAKSHA%20KAVACH&am=1250.00&cu=INR&tn=VRK%202026%2F01',
    );
  });

  it('validates multipart paise values and requires staff-confirmed amounts for approval', () => {
    const submission = {
      invoiceId,
      amountPaise: '12550',
      transactionReference: 'UTR-ABC-123',
      receivedAt: new Date().toISOString(),
    };
    expect(paymentSubmissionSchema.safeParse(submission).success).toBe(true);
    expect(paymentSubmissionSchema.safeParse({ ...submission, amountPaise: '12.5' }).success).toBe(
      false,
    );
    expect(
      paymentSubmissionDecisionSchema.safeParse({
        approve: true,
        note: 'Verified in bank',
      }).success,
    ).toBe(false);
    expect(
      paymentSubmissionDecisionSchema.safeParse({
        approve: true,
        verifiedAmountPaise: 12_550,
        note: 'Verified in bank',
      }).success,
    ).toBe(true);
  });

  it('uses unique transaction-reference and payment-submission indexes', () => {
    const submissionReferenceIndex = PaymentSubmissionModel.schema
      .indexes()
      .find(([fields]) => 'referenceKey' in fields);
    const paymentReferenceIndex = PaymentModel.schema
      .indexes()
      .find(([fields]) => 'referenceKey' in fields);
    const paymentSubmissionIndex = PaymentModel.schema
      .indexes()
      .find(([fields]) => 'submissionId' in fields);
    expect(submissionReferenceIndex?.[1].unique).toBe(true);
    expect(paymentReferenceIndex?.[1].unique).toBe(true);
    expect(paymentSubmissionIndex?.[1].unique).toBe(true);
  });

  it('stores customer claims as pending without creating a ledger payment', async () => {
    const session = startTransaction();
    stubSubmissionPrerequisites();
    const proof = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const created = {
      _id: new Types.ObjectId(submissionId),
      toObject: () => ({
        _id: new Types.ObjectId(submissionId),
        status: 'PENDING_VERIFICATION',
        proofData: proof,
      }),
    };
    const createSubmission = vi
      .spyOn(PaymentSubmissionModel, 'create')
      .mockResolvedValue([created] as never);
    const createPayment = vi.spyOn(PaymentModel, 'create');
    const createAllocation = vi.spyOn(PaymentAllocationModel, 'create');

    const result = await createPaymentSubmission(
      {
        invoiceId,
        amountPaise: 4_000,
        transactionReference: 'utr-abcd-1234',
        receivedAt: new Date().toISOString(),
      },
      proof,
      customer,
    );

    expect(createSubmission).toHaveBeenCalledWith(
      [
        expect.objectContaining({
          customerId,
          invoiceId: new Types.ObjectId(invoiceId),
          amountPaise: 4_000,
          referenceKey: 'UTR-ABCD-1234',
          proofContentType: 'image/png',
          status: 'PENDING_VERIFICATION',
        }),
      ],
      { session },
    );
    expect(result).not.toHaveProperty('proofData');
    expect(createPayment).not.toHaveBeenCalled();
    expect(createAllocation).not.toHaveBeenCalled();
  });

  it('rejects duplicate transaction references before creating another submission', async () => {
    startTransaction();
    stubSubmissionPrerequisites(true);
    const createSubmission = vi.spyOn(PaymentSubmissionModel, 'create');

    await expect(
      createPaymentSubmission(
        {
          invoiceId,
          amountPaise: 1_000,
          transactionReference: 'UTR-ABC-1234',
          receivedAt: new Date().toISOString(),
        },
        undefined,
        customer,
      ),
    ).rejects.toMatchObject({ statusCode: 409, code: 'DUPLICATE_TRANSACTION_REFERENCE' });
    expect(createSubmission).not.toHaveBeenCalled();
  });

  it('requires explicit verification permission and disallows customer decisions', async () => {
    await expect(listPaymentSubmissions(employeeWithoutVerification)).rejects.toMatchObject({
      statusCode: 403,
      code: 'FORBIDDEN',
    });
    await expect(
      decidePaymentSubmission(
        submissionId,
        { approve: true, verifiedAmountPaise: 1_000, note: 'Verified' },
        customer,
      ),
    ).rejects.toMatchObject({ statusCode: 403, code: 'FORBIDDEN' });
  });

  it('scopes customer submission history and omits internal verification notes', async () => {
    const query = listQuery([]);
    const find = vi.spyOn(PaymentSubmissionModel, 'find').mockReturnValue(query as never);

    await listPaymentSubmissions(customer);

    expect(find).toHaveBeenCalledWith({ customerId });
    expect(query.select).toHaveBeenCalledWith('-proofData -verificationNote');
    expect(query.limit).toHaveBeenCalledWith(100);
  });

  it('limits employee review to assigned customers', async () => {
    startTransaction();
    const pending = {
      _id: new Types.ObjectId(submissionId),
      customerId: new Types.ObjectId(customerId),
    };
    vi.spyOn(PaymentSubmissionModel, 'findOne').mockReturnValue(sessionQuery(pending) as never);
    vi.spyOn(CustomerModel, 'exists').mockReturnValue(sessionQuery(null) as never);
    const update = vi.spyOn(PaymentSubmissionModel, 'findOneAndUpdate');

    await expect(
      decidePaymentSubmission(
        submissionId,
        { approve: false, note: 'Cannot verify this record' },
        assignedEmployeeWithVerification,
      ),
    ).rejects.toMatchObject({ statusCode: 404 });
    expect(update).not.toHaveBeenCalled();
  });

  it('blocks approval when the stored UTR is malformed', async () => {
    startTransaction();
    vi.spyOn(PaymentSubmissionModel, 'findOne').mockReturnValue(
      sessionQuery({
        _id: new Types.ObjectId(submissionId),
        customerId: new Types.ObjectId(customerId),
        invoiceId: new Types.ObjectId(invoiceId),
        amountPaise: 1_000,
        transactionReference: 'bad ref!',
      }) as never,
    );
    const findInvoice = vi.spyOn(InvoiceModel, 'findOne');
    const createPayment = vi.spyOn(PaymentModel, 'create');

    await expect(
      decidePaymentSubmission(
        submissionId,
        { approve: true, verifiedAmountPaise: 1_000, note: 'Verified at bank' },
        admin,
      ),
    ).rejects.toMatchObject({ statusCode: 409, code: 'INVALID_PAYMENT_REFERENCE' });
    expect(findInvoice).not.toHaveBeenCalled();
    expect(createPayment).not.toHaveBeenCalled();
  });

  it('rejects a verified amount greater than the submitted amount', async () => {
    startTransaction();
    vi.spyOn(PaymentSubmissionModel, 'findOne').mockReturnValue(
      sessionQuery({
        _id: new Types.ObjectId(submissionId),
        customerId: new Types.ObjectId(customerId),
        invoiceId: new Types.ObjectId(invoiceId),
        amountPaise: 1_000,
        transactionReference: 'UTR-VALID-01',
      }) as never,
    );
    const findInvoice = vi.spyOn(InvoiceModel, 'findOne');
    const createPayment = vi.spyOn(PaymentModel, 'create');

    await expect(
      decidePaymentSubmission(
        submissionId,
        { approve: true, verifiedAmountPaise: 1_001, note: 'Verified at bank' },
        admin,
      ),
    ).rejects.toMatchObject({ statusCode: 409, code: 'VERIFIED_AMOUNT_EXCEEDS_SUBMITTED' });
    expect(findInvoice).not.toHaveBeenCalled();
    expect(createPayment).not.toHaveBeenCalled();
  });

  it('prevents duplicate decisions before creating any second ledger payment', async () => {
    startTransaction();
    vi.spyOn(PaymentSubmissionModel, 'findOne').mockReturnValue(sessionQuery(null) as never);
    const createPayment = vi.spyOn(PaymentModel, 'create');
    const createAllocation = vi.spyOn(PaymentAllocationModel, 'create');

    await expect(
      decidePaymentSubmission(
        submissionId,
        { approve: true, verifiedAmountPaise: 1_000, note: 'Verified at bank' },
        admin,
      ),
    ).rejects.toMatchObject({ statusCode: 409, code: 'PAYMENT_SUBMISSION_ALREADY_REVIEWED' });
    expect(createPayment).not.toHaveBeenCalled();
    expect(createAllocation).not.toHaveBeenCalled();
  });

  it('does not expose another customer’s proof by changing the submission ID', async () => {
    const find = vi.spyOn(PaymentSubmissionModel, 'findById').mockReturnValue({
      select: vi.fn().mockReturnThis(),
      lean: vi.fn().mockResolvedValue({
        customerId: new Types.ObjectId('665f00000000000000000038'),
        proofData: Buffer.from([0xff, 0xd8, 0xff]),
        proofContentType: 'image/jpeg',
      }),
    } as never);

    await expect(getPaymentSubmissionProof(submissionId, customer)).rejects.toMatchObject({
      statusCode: 404,
    });
    expect(find).toHaveBeenCalledWith(submissionId);
  });

  it('requires authentication for submission and review endpoints', async () => {
    const [list, submit, decide, proof] = await Promise.all([
      request(app).get('/api/v1/payments/submissions'),
      request(app).post('/api/v1/payments/submissions'),
      request(app).patch(`/api/v1/payments/submissions/${submissionId}/decision`),
      request(app).get(`/api/v1/payments/submissions/${submissionId}/proof`),
    ]);
    expect([list.status, submit.status, decide.status, proof.status]).toEqual([401, 401, 401, 401]);
  });

  it('rejects a payment without a valid image signature before creating a submission', async () => {
    const createSubmission = vi.spyOn(PaymentSubmissionModel, 'create');

    await expect(
      createPaymentSubmission(
        {
          invoiceId,
          amountPaise: 1_000,
          transactionReference: 'UTR-IMAGE-01',
          receivedAt: new Date().toISOString(),
        },
        Buffer.from('not an image'),
        customer,
      ),
    ).rejects.toMatchObject({ statusCode: 400, code: 'INVALID_PAYMENT_PROOF' });
    expect(createSubmission).not.toHaveBeenCalled();
  });

  it('rejects a submission when the claimed amount exceeds the live balance', async () => {
    startTransaction();
    stubSubmissionPrerequisites();
    const createSubmission = vi.spyOn(PaymentSubmissionModel, 'create');

    await expect(
      createPaymentSubmission(
        {
          invoiceId,
          amountPaise: 10_001,
          transactionReference: 'UTR-OVER-BALANCE',
          receivedAt: new Date().toISOString(),
        },
        undefined,
        customer,
      ),
    ).rejects.toMatchObject({ statusCode: 409, code: 'PAYMENT_EXCEEDS_BALANCE' });
    expect(createSubmission).not.toHaveBeenCalled();
  });

  it('records a rejection without creating a ledger payment', async () => {
    startTransaction();
    const pending = {
      _id: new Types.ObjectId(submissionId),
      customerId: new Types.ObjectId(customerId),
      invoiceId: new Types.ObjectId(invoiceId),
    };
    vi.spyOn(PaymentSubmissionModel, 'findOne').mockReturnValue(sessionQuery(pending) as never);
    const rejectedSubmission = {
      ...pending,
      status: 'REJECTED',
      toObject: () => ({ ...pending, status: 'REJECTED' }),
    };
    const update = vi
      .spyOn(PaymentSubmissionModel, 'findOneAndUpdate')
      .mockResolvedValue(rejectedSubmission as never);
    vi.spyOn(CustomerModel, 'findById').mockReturnValue(leanQuery({}) as never);
    vi.spyOn(AuditLogModel, 'create').mockResolvedValue([] as never);
    const createPayment = vi.spyOn(PaymentModel, 'create');
    const createAllocation = vi.spyOn(PaymentAllocationModel, 'create');

    await decidePaymentSubmission(
      submissionId,
      { approve: false, note: 'Reference could not be verified' },
      admin,
    );

    expect(update).toHaveBeenCalledWith(
      { _id: pending._id, status: 'PENDING_VERIFICATION' },
      expect.objectContaining({ $set: expect.objectContaining({ status: 'REJECTED' }) }),
      expect.objectContaining({ session: expect.any(Object) }),
    );
    expect(createPayment).not.toHaveBeenCalled();
    expect(createAllocation).not.toHaveBeenCalled();
  });

  it.each([
    { amount: 500000, expected: [300000, 200000] },
    { amount: 900000, expected: [300000, 300000, 300000] },
  ])('submits and approves a consolidated balance for $amount paise using FIFO', async ({ amount, expected }) => {
    const session = startTransaction();
    const owner = new Types.ObjectId(customerId);
    const statementId = new Types.ObjectId();
    const sources = Array.from({ length: 3 }, (_, i) => ({
      _id: new Types.ObjectId(), customerId: owner, invoiceNumber: `DUE-TEST-${i}`, totalPaise: 300000,
      status: 'ISSUED', dueAt: new Date(2027, i, 1), serviceStartsAt: new Date(2027, i, 1),
      save: vi.fn().mockResolvedValue(undefined),
    }));
    const statement = { _id: statementId, customerId: owner, invoiceIds: sources.map((invoice) => invoice._id),
      issuedAt: new Date(), createdAt: new Date() };
    const loadStatement = vi.spyOn(SubscriptionStatementModel, 'findOne').mockImplementation((filter) =>
      leanQuery(filter && '$or' in filter ? null : statement) as never);
    vi.spyOn(InvoiceModel, 'find').mockReturnValue(leanQuery([...sources].reverse()) as never);
    vi.spyOn(InvoiceModel, 'findById').mockImplementation((id) =>
      sessionQuery(sources.find((invoice) => invoice._id.equals(id as Types.ObjectId))) as never);
    let allocationRows: Array<{ _id: Types.ObjectId; paise: number }> = [];
    vi.spyOn(PaymentAllocationModel, 'aggregate').mockImplementation(() => aggregateQuery(allocationRows) as never);
    vi.spyOn(RefundModel, 'aggregate').mockReturnValue(aggregateQuery([]) as never);
    vi.spyOn(PaymentSubmissionModel, 'exists').mockReturnValue(sessionQuery(null) as never);
    vi.spyOn(PaymentModel, 'exists').mockReturnValue(sessionQuery(null) as never);
    vi.spyOn(UserModel, 'find').mockReturnValue(leanQuery([]) as never);
    vi.spyOn(CustomerModel, 'findById').mockReturnValue(leanQuery({}) as never);
    vi.spyOn(AuditLogModel, 'create').mockResolvedValue([] as never);
    const pending = {
      _id: new Types.ObjectId(submissionId), customerId: owner, invoiceId: sources[0]._id,
      subscriptionStatementId: statementId, amountPaise: amount, transactionReference: 'UTR-STATEMENT',
      referenceKey: 'UTR-STATEMENT', receivedAt: new Date(), status: 'PENDING_VERIFICATION',
    };
    const submitted = vi.spyOn(PaymentSubmissionModel, 'create')
      .mockResolvedValue([{ ...pending, toObject: () => ({ ...pending }) }] as never);
    const payment = vi.spyOn(PaymentModel, 'create').mockResolvedValue([{ _id: new Types.ObjectId() }] as never);
    const allocate = vi.spyOn(PaymentAllocationModel, 'create').mockImplementation((entries) => {
      allocationRows = (entries as unknown as { invoiceId: Types.ObjectId; amountPaise: number }[])
        .map((entry) => ({ _id: entry.invoiceId, paise: entry.amountPaise }));
      return Promise.resolve([]) as never;
    });
    const submission = await createPaymentSubmission({
      invoiceId: `sub-${statementId}`, amountPaise: amount,
      transactionReference: pending.transactionReference, receivedAt: pending.receivedAt.toISOString(),
    }, undefined, customer);
    expect(submission.status).toBe('PENDING_VERIFICATION');
    expect(submitted).toHaveBeenCalledWith([expect.objectContaining({ subscriptionStatementId: statementId })], { session });
    expect(loadStatement).toHaveBeenCalledWith({ _id: String(statementId), customerId });
    expect(payment).not.toHaveBeenCalled();
    expect(allocate).not.toHaveBeenCalled();

    vi.spyOn(PaymentSubmissionModel, 'findOne').mockReturnValueOnce(sessionQuery(pending) as never)
      .mockReturnValueOnce(sessionQuery(null) as never);
    vi.spyOn(PaymentSubmissionModel, 'findOneAndUpdate').mockResolvedValue({
      ...pending, status: 'APPROVED', save: vi.fn().mockResolvedValue(undefined), toObject: () => ({ ...pending }),
    } as never);
    await decidePaymentSubmission(submissionId, { approve: true, verifiedAmountPaise: amount, note: 'Bank verified' }, admin);
    expect(allocationRows).toEqual(expected.map((paise, index) => ({ _id: sources[index]._id, paise })));
    expect(payment).toHaveBeenCalledWith([expect.objectContaining({
      subscriptionStatementId: statementId,
      receiptBalanceSnapshots: expected.map((paise, index) => expect.objectContaining({
        invoiceId: sources[index]._id, remainingOutstandingPaise: 300000 - paise,
      })),
    })], { session });
    expect(sources.map((invoice) => invoice.totalPaise)).toEqual([300000, 300000, 300000]);
    await expect(decidePaymentSubmission(submissionId, { approve: true, verifiedAmountPaise: amount, note: 'Retry' }, admin))
      .rejects.toMatchObject({ code: 'PAYMENT_SUBMISSION_ALREADY_REVIEWED' });
    expect(payment).toHaveBeenCalledTimes(1);
  });

  it('blocks a new submission from a superseded statement without creating a payment', async () => {
    startTransaction();
    const statement = { _id: new Types.ObjectId(), customerId: new Types.ObjectId(customerId),
      invoiceIds: [new Types.ObjectId(invoiceId)], issuedAt: new Date(), createdAt: new Date() };
    vi.spyOn(SubscriptionStatementModel, 'findOne').mockReturnValueOnce(leanQuery(statement) as never)
      .mockReturnValueOnce(leanQuery({ _id: new Types.ObjectId() }) as never);
    const submit = vi.spyOn(PaymentSubmissionModel, 'create');
    await expect(createPaymentSubmission({
      invoiceId: `sub-${statement._id}`, amountPaise: 10000, transactionReference: 'UTR-OLD-STMT',
      receivedAt: new Date().toISOString(),
    }, undefined, customer)).rejects.toMatchObject({ code: 'STATEMENT_SUPERSEDED' });
    expect(submit).not.toHaveBeenCalled();
  });

  it.each([
    { auth: admin, verifiedAmountPaise: 4_000, expectedStatus: 'PARTIALLY_PAID' },
    { auth: admin, verifiedAmountPaise: 10_000, expectedStatus: 'PAID' },
    {
      auth: assignedEmployeeWithVerification,
      verifiedAmountPaise: 4_000,
      expectedStatus: 'PARTIALLY_PAID',
    },
    {
      auth: assignedEmployeeWithVerification,
      verifiedAmountPaise: 10_000,
      expectedStatus: 'PAID',
    },
  ])(
    'allocates only the staff-verified amount ($verifiedAmountPaise paise) for $auth.role',
    async ({ auth, verifiedAmountPaise, expectedStatus }) => {
      const session = startTransaction();
      const customerObjectId = new Types.ObjectId(customerId);
      const invoiceObjectId = new Types.ObjectId(invoiceId);
      const pending = {
        _id: new Types.ObjectId(submissionId),
        customerId: customerObjectId,
        invoiceId: invoiceObjectId,
        amountPaise: 10_000,
        transactionReference: 'UTR-VERIFIED-01',
        referenceKey: 'UTR-VERIFIED-01',
        receivedAt: new Date(),
      };
      vi.spyOn(PaymentSubmissionModel, 'findOne').mockReturnValue(sessionQuery(pending) as never);
      const decidedSubmission = {
        ...pending,
        status: 'APPROVED',
        save: vi.fn().mockResolvedValue(undefined),
        toObject: () => ({ ...pending, status: 'APPROVED' }),
      };
      vi.spyOn(PaymentSubmissionModel, 'findOneAndUpdate').mockResolvedValue(
        decidedSubmission as never,
      );
      vi.spyOn(InvoiceModel, 'findOne').mockReturnValue(
        sessionQuery({
          _id: invoiceObjectId,
          customerId: customerObjectId,
          totalPaise: 10_000,
        }) as never,
      );
      const recalculatedInvoice = {
        _id: invoiceObjectId,
        customerId: customerObjectId,
        totalPaise: 10_000,
        dueAt: new Date(Date.now() + 24 * 60 * 60_000),
        status: 'ISSUED',
        save: vi.fn().mockResolvedValue(undefined),
      };
      vi.spyOn(InvoiceModel, 'findById').mockReturnValue(
        sessionQuery(recalculatedInvoice) as never,
      );
      let allocationRead = 0;
      vi.spyOn(PaymentAllocationModel, 'aggregate').mockImplementation(
        () =>
          aggregateQuery(
            allocationRead++ === 0 ? [] : [{ _id: invoiceObjectId, paise: verifiedAmountPaise }],
          ) as never,
      );
      vi.spyOn(RefundModel, 'aggregate').mockReturnValue(aggregateQuery([]) as never);
      vi.spyOn(CustomerModel, 'findById').mockReturnValue(leanQuery({}) as never);
      if (auth.role === 'EMPLOYEE')
        vi.spyOn(CustomerModel, 'exists').mockReturnValue(
          sessionQuery({ _id: customerObjectId }) as never,
        );
      const createAudit = vi.spyOn(AuditLogModel, 'create').mockResolvedValue([] as never);
      const payment = { _id: new Types.ObjectId('665f00000000000000000037') };
      const createPayment = vi.spyOn(PaymentModel, 'create').mockResolvedValue([payment] as never);
      const createAllocation = vi
        .spyOn(PaymentAllocationModel, 'create')
        .mockResolvedValue([] as never);

      await decidePaymentSubmission(
        submissionId,
        { approve: true, verifiedAmountPaise, note: 'Confirmed in bank statement' },
        auth,
      );

      expect(createPayment).toHaveBeenCalledWith(
        [
          expect.objectContaining({
            amountPaise: verifiedAmountPaise,
            method: 'UPI',
            status: 'SUCCEEDED',
            submissionId: pending._id,
          }),
        ],
        { session },
      );
      expect(createAllocation).toHaveBeenCalledWith(
        [
          expect.objectContaining({
            invoiceId: invoiceObjectId,
            amountPaise: verifiedAmountPaise,
          }),
        ],
        { session },
      );
      expect(createAudit).toHaveBeenCalledWith(
        expect.arrayContaining([
          expect.objectContaining({
            action: 'UPI_PAYMENT_APPROVED',
            metadata: expect.objectContaining({
              verifiedAmountPaise,
              transactionReference: 'UTR-VERIFIED-01',
            }),
          }),
        ]),
        { session, ordered: true },
      );
      expect(recalculatedInvoice.status).toBe(expectedStatus);
    },
  );
});
