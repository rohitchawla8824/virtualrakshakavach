import { z } from 'zod';

export const employeeIdParams = z
  .object({ employeeId: z.string().regex(/^[a-f\d]{24}$/i) })
  .strict();
export const salaryIdParams = z.object({ salaryId: z.string().regex(/^[a-f\d]{24}$/i) }).strict();
export const salaryReceiptQuery = z
  .object({
    entryId: z
      .string()
      .regex(/^[a-f\d]{24}$/i)
      .optional(),
  })
  .strict();
export const monthQuery = z
  .object({
    month: z
      .string()
      .regex(/^\d{4}-(0[1-9]|1[0-2])$/)
      .optional(),
  })
  .strict();
export const setSalaryBody = z
  .object({
    monthlySalaryPaise: z.number().int().safe().positive().max(100_000_000_000),
    effectiveDate: z.iso.date(),
    reason: z.string().trim().max(300).optional(),
  })
  .strict();
export const prepareSalaryBody = z
  .object({
    month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
  })
  .strict();
export const confirmSalaryBody = z
  .object({
    amountPaise: z.number().int().safe().positive().max(100_000_000_000),
    paymentType: z.enum(['SALARY', 'ADVANCE']).default('SALARY'),
    paymentDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    paymentMethod: z.enum(['BANK_TRANSFER', 'UPI', 'CASH']),
    upiId: z.string().trim().max(120).optional(),
    utrNumber: z
      .string()
      .trim()
      .min(6)
      .max(80)
      .regex(/^[A-Za-z0-9-]+$/),
  })
  .strict()
  .superRefine((value, context) => {
    if (
      value.paymentMethod === 'UPI' &&
      (!value.upiId || !/^[\w.-]{2,}@[A-Za-z][A-Za-z0-9.-]{1,}$/.test(value.upiId))
    )
      context.addIssue({ code: 'custom', path: ['upiId'], message: 'Enter a valid UPI ID.' });
  });
export const bankDetailsBody = z
  .object({
    accountHolderName: z.string().trim().min(2).max(160),
    bankName: z.string().trim().min(2).max(120),
    accountNumber: z
      .string()
      .trim()
      .regex(/^\d{8,20}$/),
    confirmAccountNumber: z
      .string()
      .trim()
      .regex(/^\d{8,20}$/),
    ifscCode: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-Z]{4}0[A-Z0-9]{6}$/),
    branchName: z.string().trim().max(120).optional(),
  })
  .strict()
  .refine((value) => value.accountNumber === value.confirmAccountNumber, {
    path: ['confirmAccountNumber'],
    message: 'Account numbers do not match.',
  });
export const employeeUpiIdBody = z
  .object({
    upiId: z
      .string()
      .trim()
      .toLowerCase()
      .max(120)
      .regex(/^[\w.-]{2,}@[a-z][a-z0-9.-]{1,}$/),
  })
  .strict();
export const salaryListQuery = z
  .object({
    month: z
      .string()
      .regex(/^\d{4}-(0[1-9]|1[0-2])$/)
      .optional(),
    employeeId: z
      .string()
      .regex(/^[a-f\d]{24}$/i)
      .optional(),
    status: z.enum(['PENDING', 'PAID']).optional(),
  })
  .strict();

export function currentSalaryMonth(now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
  }).format(now);
}

export function salaryBusinessDate(now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}
