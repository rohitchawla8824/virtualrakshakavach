import { describe, expect, it, vi } from 'vitest';
import request from 'supertest';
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
} from '../src/modules/salaries/salary.service.js';
import { EmployeeModel } from '../src/modules/identity/identity.model.js';
import { SalaryPaymentModel } from '../src/modules/salaries/salary.model.js';
import type { AuthContext } from '../src/modules/auth/auth.types.js';

describe('salary validation and access boundaries', () => {
  it('accepts only positive safe integer paise for monthly salary', () => {
    expect(setSalaryBody.safeParse({ monthlySalaryPaise: 1_500_000 }).success).toBe(true);
    expect(setSalaryBody.safeParse({ monthlySalaryPaise: 10.5 }).success).toBe(false);
    expect(setSalaryBody.safeParse({ monthlySalaryPaise: -1 }).success).toBe(false);
  });

  it('requires a valid month and blocks invalid payment amounts', () => {
    expect(prepareSalaryBody.safeParse({ month: '2026-11' }).success).toBe(true);
    expect(prepareSalaryBody.safeParse({ month: '2026-13' }).success).toBe(false);
    expect(prepareSalaryBody.safeParse({ month: '2026-11', amountPaise: 1500.5 }).success).toBe(
      false,
    );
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
