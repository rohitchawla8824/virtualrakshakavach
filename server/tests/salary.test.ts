import { describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import mongoose, { Types } from 'mongoose';
import { app } from '../src/app.js';
import {
  bankDetailsBody,
  confirmSalaryBody,
  employeeUpiIdBody,
  prepareSalaryBody,
  setSalaryBody,
} from '../src/modules/salaries/salary.schemas.js';
import {
  assertSalaryInstallmentAmount,
  assertSalaryUpiRecipient,
  getMySalary,
  getSalaryReceipt,
  setEmployeeMonthlySalary,
  prepareSalaryPayment,
  confirmSalaryPayment,
  salaryForMonth,
} from '../src/modules/salaries/salary.service.js';
import {
  AuthSessionModel,
  EmployeeModel,
  UserModel,
} from '../src/modules/identity/identity.model.js';
import { signAccessToken } from '../src/modules/auth/auth.crypto.js';
import { ACCESS_COOKIE } from '../src/modules/auth/auth.cookies.js';
import {
  EmployeeCompensationModel,
  SalaryPaymentModel,
} from '../src/modules/salaries/salary.model.js';
import { AuditLogModel } from '../src/modules/operations/operations.model.js';
import type { AuthContext } from '../src/modules/auth/auth.types.js';

const employeeId = '665f00000000000000000002';
const admin: AuthContext = {
  userId: '665f00000000000000000001',
  sessionId: 'session',
  role: 'ADMIN',
  permissions: [],
};
const employee: AuthContext = { ...admin, role: 'EMPLOYEE', employeeId };
const change = { monthlySalaryPaise: 1_500_000, effectiveDate: '2026-11-15' };
const confirmation = {
  amountPaise: 100_000,
  paymentDate: '2026-11-29',
  paymentMethod: 'BANK_TRANSFER' as const,
  utrNumber: 'UTR12345678',
};

function mockSalaryTransaction() {
  vi.spyOn(mongoose, 'startSession').mockResolvedValue({
    withTransaction: async (work: () => Promise<void>) => work(),
    endSession: async () => {},
  } as never);
}

describe('salary validation and access boundaries', () => {
  it('accepts only positive safe integer paise for monthly salary', () => {
    expect(setSalaryBody.safeParse(change).success).toBe(true);
    expect(setSalaryBody.safeParse({ ...change, monthlySalaryPaise: 10.5 }).success).toBe(false);
    expect(setSalaryBody.safeParse({ ...change, monthlySalaryPaise: -1 }).success).toBe(false);
    expect(setSalaryBody.safeParse({ ...change, effectiveDate: '2026-02-29' }).success).toBe(false);
    expect(setSalaryBody.safeParse({ ...change, effectiveDate: undefined }).success).toBe(false);
  });

  it('requires a valid month and blocks a manual snapshot amount', () => {
    expect(prepareSalaryBody.safeParse({ month: '2026-11' }).success).toBe(true);
    expect(prepareSalaryBody.safeParse({ month: '2026-13' }).success).toBe(false);
    expect(prepareSalaryBody.safeParse({ month: '2026-11', amountPaise: 1500 }).success).toBe(
      false,
    );
  });

  it('selects the full rate effective at month end and keeps it fixed until the next change', () => {
    const recorded = { changedAt: new Date(), changedBy: new Types.ObjectId(admin.userId) };
    const comp = {
      monthlySalaryPaise: 900_000,
      createdAt: new Date('2026-09-01'),
      updatedAt: new Date('2026-10-01'),
      salaryChanges: [],
    };
    expect(salaryForMonth(comp, '2026-10')?.monthlySalaryPaise).toBe(900_000);
    const timeline = {
      ...comp,
      legacySalary: { monthlySalaryPaise: 900_000, effectiveDate: '2026-10-01' },
      salaryChanges: [
        { ...change, ...recorded, previousSalaryPaise: 900_000 },
        {
          ...recorded,
          monthlySalaryPaise: 800_000,
          previousSalaryPaise: 1_500_000,
          effectiveDate: '2027-02-01',
        },
        { ...change, ...recorded, monthlySalaryPaise: 1_600_000, previousSalaryPaise: 1_500_000 },
      ],
    };
    expect(salaryForMonth(timeline, '2026-09')).toBeUndefined();
    expect(salaryForMonth(timeline, '2026-10')?.monthlySalaryPaise).toBe(900_000);
    expect(salaryForMonth(timeline, '2026-11')?.monthlySalaryPaise).toBe(1_600_000);
    expect(salaryForMonth(timeline, '2027-01')?.monthlySalaryPaise).toBe(1_600_000);
    expect(salaryForMonth(timeline, '2027-02')?.monthlySalaryPaise).toBe(800_000);
  });

  it('appends a dated change with the previous rate and actor without updating payment rows', async () => {
    mockSalaryTransaction();
    const comp = {
      _id: new Types.ObjectId(),
      monthlySalaryPaise: 900_000,
      updatedAt: new Date('2026-10-01'),
    };
    vi.spyOn(EmployeeModel, 'findById').mockReturnValue({
      select: async () => ({ displayName: 'Test employee' }),
    } as never);
    vi.spyOn(EmployeeCompensationModel, 'findOne').mockReturnValue({
      session: () => ({ lean: async () => comp }),
    } as never);
    const update = vi.spyOn(EmployeeCompensationModel, 'findOneAndUpdate').mockResolvedValue({
      _id: comp._id,
      toObject: () => comp,
    } as never);
    vi.spyOn(AuditLogModel, 'create').mockResolvedValue([] as never);
    const updatePayments = vi.spyOn(SalaryPaymentModel, 'updateMany');
    await setEmployeeMonthlySalary(employeeId, { ...change, reason: 'Annual review' }, admin);
    expect(update).toHaveBeenCalledWith(
      { employeeId },
      {
        $set: {
          monthlySalaryPaise: change.monthlySalaryPaise,
          legacySalary: { monthlySalaryPaise: 900_000, effectiveDate: '2026-10-01' },
        },
        $push: {
          salaryChanges: {
            ...change,
            reason: 'Annual review',
            previousSalaryPaise: 900_000,
            changedAt: expect.any(Date),
            changedBy: new Types.ObjectId(admin.userId),
          },
        },
      },
      expect.objectContaining({ session: expect.any(Object) }),
    );
    expect(updatePayments).not.toHaveBeenCalled();
  });

  it('rejects employee salary and payment writes at the service boundary', async () => {
    const forbidden = { statusCode: 403, code: 'FORBIDDEN' };
    await expect(setEmployeeMonthlySalary(employeeId, change, employee)).rejects.toMatchObject(
      forbidden,
    );
    await expect(prepareSalaryPayment(employeeId, '2026-11', employee)).rejects.toMatchObject(
      forbidden,
    );
    await expect(confirmSalaryPayment(employeeId, confirmation, employee)).rejects.toMatchObject(
      forbidden,
    );
  });

  it('blocks an authenticated employee from admin reads and salary writes over HTTP', async () => {
    vi.spyOn(AuthSessionModel, 'findOne').mockResolvedValue({
      id: employee.sessionId,
      lastUsedAt: new Date(),
    });
    vi.spyOn(UserModel, 'findById').mockResolvedValue({
      id: employee.userId,
      _id: employee.userId,
      role: employee.role,
      status: 'ACTIVE',
    });
    vi.spyOn(EmployeeModel, 'findOne').mockResolvedValue({ id: employeeId, permissions: [] });
    const cookie = `${ACCESS_COOKIE}=${await signAccessToken(employee.userId, employee.sessionId)}`;
    const api = request(app);
    const base = `/api/v1/salary/employees/${employeeId}`;
    expect((await api.get(base).set('Cookie', cookie)).status).toBe(403);
    expect(
      (await api.put(`${base}/monthly-salary`).set('Cookie', cookie).send(change)).status,
    ).toBe(403);
    expect(
      (await api.post(`${base}/payments`).set('Cookie', cookie).send({ month: '2026-11' })).status,
    ).toBe(403);
    expect(
      (
        await api
          .patch(`/api/v1/salary/payments/${employeeId}/confirm`)
          .set('Cookie', cookie)
          .send(confirmation)
      ).status,
    ).toBe(403);
  });

  it('snapshots the selected month rate and carries forward the prior advance', async () => {
    mockSalaryTransaction();
    vi.spyOn(EmployeeModel, 'findById').mockReturnValue({
      select: async () => ({ displayName: 'Test employee', status: 'ACTIVE' }),
    } as never);
    const scheduled = { ...change, monthlySalaryPaise: 2_000_000, effectiveDate: '2026-12-01' };
    vi.spyOn(EmployeeCompensationModel, 'findOneAndUpdate').mockReturnValue({
      lean: async () => ({
        monthlySalaryPaise: scheduled.monthlySalaryPaise,
        salaryChanges: [change, scheduled],
      }),
    } as never);
    vi.spyOn(SalaryPaymentModel, 'findOne')
      .mockReturnValueOnce({ session: () => ({ lean: async () => null }) } as never)
      .mockReturnValueOnce({
        sort: () => ({ session: () => ({ lean: async () => ({ advanceCreditPaise: 100_000 }) }) }),
      } as never);
    const saved = {
      _id: new Types.ObjectId(),
      employeeId: new Types.ObjectId(employeeId),
      month: '2026-11',
      amountPaise: 1_500_000,
      salaryEffectiveDate: '2026-11-15',
      paidAmountPaise: 100_000,
      advanceAppliedPaise: 100_000,
      status: 'PENDING',
    };
    const create = vi
      .spyOn(SalaryPaymentModel, 'create')
      .mockResolvedValue([{ ...saved, toObject: () => saved }] as never);
    vi.spyOn(AuditLogModel, 'create').mockResolvedValue([] as never);
    await expect(prepareSalaryPayment(employeeId, '2026-11', admin)).resolves.toMatchObject({
      amountPaise: 1_500_000,
      remainingPaise: 1_400_000,
      salaryEffectiveDate: '2026-11-15',
    });
    expect(create).toHaveBeenCalledWith(
      [
        expect.objectContaining({
          amountPaise: 1_500_000,
          salaryEffectiveDate: '2026-11-15',
          advanceAppliedPaise: 100_000,
        }),
      ],
      expect.objectContaining({ session: expect.any(Object) }),
    );
  });

  it('rejects both payment and advance entries on a paid month', async () => {
    mockSalaryTransaction();
    vi.spyOn(SalaryPaymentModel, 'findById').mockReturnValue({
      session: async () => ({ status: 'PAID' }),
    } as never);
    for (const paymentType of ['SALARY', 'ADVANCE'] as const) {
      await expect(
        confirmSalaryPayment(employeeId, { ...confirmation, paymentType }, admin),
      ).rejects.toMatchObject({ code: 'SALARY_NOT_PENDING' });
    }
  });

  it('accepts partial salary instalments up to the outstanding balance only', () => {
    expect(() => assertSalaryInstallmentAmount(100_000, 1_500_000)).not.toThrow();
    expect(() => assertSalaryInstallmentAmount(1_500_001, 1_500_000)).toThrowError(
      expect.objectContaining({ code: 'SALARY_AMOUNT_EXCEEDS_REMAINING' }),
    );
    expect(() => assertSalaryInstallmentAmount(100.5, 1_500_000)).toThrowError(
      expect.objectContaining({ code: 'INVALID_SALARY_AMOUNT' }),
    );
  });

  it('requires matching bank accounts and a UTR before confirmation', () => {
    const base = {
      accountHolderName: 'Test Employee',
      bankName: 'Example Bank',
      accountNumber: '123456789012',
      confirmAccountNumber: '123456789012',
      ifscCode: 'ABCD0123456',
    };
    expect(bankDetailsBody.safeParse(base).success).toBe(true);
    expect(
      bankDetailsBody.safeParse({ ...base, confirmAccountNumber: '123456789013' }).success,
    ).toBe(false);
    expect(
      confirmSalaryBody.safeParse({
        amountPaise: 100_000,
        paymentDate: '2026-11-29',
        paymentMethod: 'BANK_TRANSFER',
        utrNumber: 'UTR12345678',
      }).success,
    ).toBe(true);
    expect(
      confirmSalaryBody.safeParse({
        amountPaise: 100_000,
        paymentDate: '2026-11-29',
        paymentMethod: 'BANK_TRANSFER',
        utrNumber: 'abc',
      }).success,
    ).toBe(false);
    expect(
      confirmSalaryBody.safeParse({
        amountPaise: 100_000,
        paymentDate: '2026-11-29',
        paymentMethod: 'UPI',
        upiId: 'employee@oksbi',
        utrNumber: 'UPI12345678',
      }).success,
    ).toBe(true);
    expect(
      confirmSalaryBody.safeParse({
        amountPaise: 100_000,
        paymentDate: '2026-11-29',
        paymentMethod: 'UPI',
        utrNumber: 'UPI12345678',
      }).success,
    ).toBe(false);
    expect(
      confirmSalaryBody.safeParse({
        amountPaise: 100_000,
        paymentDate: '2026-11-29',
        paymentMethod: 'CASH',
      }).success,
    ).toBe(false);
    expect(
      confirmSalaryBody.safeParse({
        ...confirmation,
        paymentMethod: 'CASH',
        utrNumber: 'CASH12345678',
      }).success,
    ).toBe(true);
    expect(
      confirmSalaryBody.safeParse({
        amountPaise: 100_000.5,
        paymentDate: '2026-11-29',
        paymentMethod: 'CASH',
      }).success,
    ).toBe(false);
  });

  it('validates employee UPI IDs and requires Admin UPI payments to use the saved recipient', () => {
    expect(employeeUpiIdBody.safeParse({ upiId: 'payroll.person@oksbi' }).success).toBe(true);
    expect(employeeUpiIdBody.safeParse({ upiId: 'not a UPI ID' }).success).toBe(false);
    expect(() =>
      assertSalaryUpiRecipient('UPI', 'payroll.person@oksbi', 'payroll.person@oksbi'),
    ).not.toThrow();
    expect(() =>
      assertSalaryUpiRecipient('UPI', 'wrong@oksbi', 'payroll.person@oksbi'),
    ).toThrowError(expect.objectContaining({ code: 'EMPLOYEE_UPI_ID_REQUIRED' }));
    expect(() => assertSalaryUpiRecipient('UPI', 'payroll.person@oksbi')).toThrowError(
      expect.objectContaining({ code: 'EMPLOYEE_UPI_ID_REQUIRED' }),
    );
    expect(() => assertSalaryUpiRecipient('CASH')).not.toThrow();
  });

  it('requires an authenticated session for employee salary endpoints', async () => {
    const salary = await request(app).get('/api/v1/salary/me');
    const bank = await request(app).post('/api/v1/salary/me/bank-details').send({});
    const upi = await request(app).post('/api/v1/salary/me/upi-id').send({ upiId: 'person@oksbi' });
    expect(salary.status).toBe(401);
    expect(bank.status).toBe(401);
    expect(upi.status).toBe(401);
  });

  it('rejects customer access to employee salary before reading employee data', async () => {
    const find = vi.spyOn(EmployeeModel, 'findOne');
    await expect(
      getMySalary({
        userId: '665f00000000000000000001',
        sessionId: 's',
        role: 'CUSTOMER',
        customerId: '665f00000000000000000003',
        permissions: [],
      }),
    ).rejects.toMatchObject({ statusCode: 403, code: 'FORBIDDEN' });
    expect(find).not.toHaveBeenCalled();
    find.mockRestore();
  });

  it('does not allow an employee to download another employee receipt', async () => {
    const row = {
      _id: '665f00000000000000000009',
      employeeId: '665f00000000000000000008',
      month: '2026-11',
      amountPaise: 2_000_000,
      status: 'PAID',
      receiptNumber: 'SAL-202611-TEST',
      employeeNameSnapshot: 'Other Employee',
    };
    const find = vi
      .spyOn(SalaryPaymentModel, 'findById')
      .mockReturnValue({ lean: () => Promise.resolve(row) } as never);
    const caller: AuthContext = {
      userId: '665f00000000000000000001',
      employeeId: '665f00000000000000000002',
      sessionId: 's',
      role: 'EMPLOYEE',
      permissions: [],
    };
    await expect(getSalaryReceipt('665f00000000000000000009', caller)).rejects.toMatchObject({
      statusCode: 404,
      code: 'SALARY_RECEIPT_NOT_FOUND',
    });
    find.mockRestore();
  });
});
