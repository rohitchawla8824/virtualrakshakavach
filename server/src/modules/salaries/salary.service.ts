import { createCipheriv, createDecipheriv, randomBytes, hkdfSync } from 'node:crypto';
import mongoose, { Types } from 'mongoose';
import { env } from '../../config/env.js';
import { AuthError } from '../auth/auth.errors.js';
import type { AuthContext } from '../auth/auth.types.js';
import { EmployeeModel } from '../identity/identity.model.js';
import { AuditLogModel } from '../operations/operations.model.js';
import { enqueueNotification } from '../operations/notification.service.js';
import {
  EmployeeBankDetailsModel,
  EmployeeCompensationModel,
  EmployeeUpiDetailsModel,
  SalaryPaymentModel,
} from './salary.model.js';
import { currentSalaryMonth } from './salary.schemas.js';

function requireEmployee(auth: AuthContext) {
  if (auth.role !== 'EMPLOYEE' || !auth.employeeId)
    throw new AuthError(403, 'FORBIDDEN', 'Employee access is required.');
  return auth.employeeId;
}
function bankKey() {
  const secret = env.BANK_DETAILS_ENCRYPTION_KEY ?? env.JWT_ACCESS_SECRET;
  if (!secret)
    throw new AuthError(
      503,
      'BANK_STORAGE_UNAVAILABLE',
      'Bank details storage is unavailable. Configure the server encryption secret.',
    );
  return Buffer.from(
    hkdfSync(
      'sha256',
      Buffer.from(secret),
      Buffer.from('virtual-raksha-kavach'),
      Buffer.from('employee-bank-details-v1'),
      32,
    ),
  );
}
function encryptAccount(accountNumber: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', bankKey(), iv);
  const ciphertext = Buffer.concat([cipher.update(accountNumber, 'utf8'), cipher.final()]);
  return {
    accountNumberCiphertext: ciphertext.toString('base64'),
    accountNumberIv: iv.toString('base64'),
    accountNumberTag: cipher.getAuthTag().toString('base64'),
    accountLast4: accountNumber.slice(-4),
  };
}
function decryptAccount(record: {
  accountNumberCiphertext: string;
  accountNumberIv: string;
  accountNumberTag: string;
}) {
  const decipher = createDecipheriv(
    'aes-256-gcm',
    bankKey(),
    Buffer.from(record.accountNumberIv, 'base64'),
  );
  decipher.setAuthTag(Buffer.from(record.accountNumberTag, 'base64'));
  return Buffer.concat([
    decipher.update(Buffer.from(record.accountNumberCiphertext, 'base64')),
    decipher.final(),
  ]).toString('utf8');
}
type BankDetailsRecord = {
  accountHolderName: string;
  bankName: string;
  accountLast4: string;
  ifscCode: string;
  branchName?: string | null;
  updatedAt?: Date;
  accountNumberCiphertext?: string;
  accountNumberIv?: string;
  accountNumberTag?: string;
};
type EmployeeUpiDetailsRecord = { upiId: string; updatedAt?: Date };
type SalaryPaymentRecord = {
  _id: Types.ObjectId;
  employeeId: Types.ObjectId;
  employeeNameSnapshot: string;
  month: string;
  amountPaise: number;
  paidAmountPaise?: number;
  paymentEntries?: Array<{
    _id: Types.ObjectId;
    amountPaise: number;
    paymentDate: Date;
    paymentMethod: 'BANK_TRANSFER' | 'UPI' | 'CASH';
    upiId?: string | null;
    utrNumber?: string | null;
    receiptNumber: string;
    paidBy: Types.ObjectId;
    createdAt: Date;
  }>;
  status: 'PENDING' | 'PAID';
  paymentMethod?: 'BANK_TRANSFER' | 'UPI' | 'CASH' | null;
  upiId?: string | null;
  utrNumber?: string | null;
  paymentDate?: Date | null;
  receiptNumber: string;
  createdAt: Date;
};
function publicBank(bank: BankDetailsRecord | null | undefined, reveal: boolean) {
  if (!bank) return null;
  return {
    accountHolderName: bank.accountHolderName,
    bankName: bank.bankName,
    accountNumberMasked: `•••• •••• ${bank.accountLast4}`,
    ...(reveal && bank.accountNumberCiphertext && bank.accountNumberIv && bank.accountNumberTag
      ? {
          accountNumber: decryptAccount({
            accountNumberCiphertext: bank.accountNumberCiphertext,
            accountNumberIv: bank.accountNumberIv,
            accountNumberTag: bank.accountNumberTag,
          }),
        }
      : {}),
    ifscCode: bank.ifscCode,
    branchName: bank.branchName ?? '',
    updatedAt: bank.updatedAt,
  };
}
function publicUpi(details: EmployeeUpiDetailsRecord | null | undefined) {
  return details ? { upiId: details.upiId, updatedAt: details.updatedAt } : null;
}
async function audit(
  actorUserId: string,
  action: string,
  entityType: string,
  entityId: Types.ObjectId,
  metadata: unknown,
  session?: mongoose.ClientSession,
) {
  await AuditLogModel.create([{ actorUserId, action, entityType, entityId, metadata }], {
    session,
  });
}
async function transaction<T>(work: (session: mongoose.ClientSession) => Promise<T>): Promise<T> {
  const session = await mongoose.startSession();
  try {
    let result!: T;
    await session.withTransaction(async () => {
      result = await work(session);
    });
    return result;
  } finally {
    await session.endSession();
  }
}
function toPublicPayment(row: SalaryPaymentRecord, receiptEntryId?: string) {
  const paidAmountPaise =
    row.paidAmountPaise ??
    (row.status === 'PAID' && !row.paymentEntries?.length ? row.amountPaise : 0);
  const remainingPaise = Math.max(0, row.amountPaise - paidAmountPaise);
  const receiptEntry = receiptEntryId
    ? row.paymentEntries?.find((entry) => entry._id.toString() === receiptEntryId)
    : row.paymentEntries?.at(-1);
  return {
    id: row._id.toString(),
    employeeId: row.employeeId.toString(),
    employeeName: row.employeeNameSnapshot,
    month: row.month,
    amountPaise: row.amountPaise,
    receiptAmountPaise: receiptEntry?.amountPaise ?? row.amountPaise,
    amountDuePaise: row.amountPaise,
    paidAmountPaise,
    remainingPaise,
    status: row.status,
    paymentMethod: receiptEntry?.paymentMethod ?? row.paymentMethod,
    upiId: receiptEntry?.upiId ?? row.upiId,
    utrNumber: receiptEntry?.utrNumber ?? row.utrNumber,
    paymentDate: receiptEntry?.paymentDate ?? row.paymentDate,
    receiptNumber: receiptEntry?.receiptNumber ?? row.receiptNumber,
    paymentEntries:
      row.paymentEntries?.map((entry) => ({
        id: entry._id.toString(),
        amountPaise: entry.amountPaise,
        paymentDate: entry.paymentDate,
        paymentMethod: entry.paymentMethod,
        upiId: entry.upiId,
        utrNumber: entry.utrNumber,
        receiptNumber: entry.receiptNumber,
        createdAt: entry.createdAt,
      })) ?? [],
    createdAt: row.createdAt,
  };
}

export function assertSalaryInstallmentAmount(amountPaise: number, remainingPaise: number) {
  if (!Number.isSafeInteger(amountPaise) || amountPaise <= 0)
    throw new AuthError(400, 'INVALID_SALARY_AMOUNT', 'Enter a valid positive payment amount.');
  if (amountPaise > remainingPaise)
    throw new AuthError(
      400,
      'SALARY_AMOUNT_EXCEEDS_REMAINING',
      `Payment amount exceeds the remaining salary balance of ₹${(remainingPaise / 100).toFixed(2)}.`,
    );
}

export function assertSalaryUpiRecipient(
  paymentMethod: string,
  suppliedUpiId?: string,
  savedUpiId?: string,
) {
  if (paymentMethod !== 'UPI') return;
  if (!savedUpiId || suppliedUpiId?.trim().toLowerCase() !== savedUpiId)
    throw new AuthError(
      400,
      'EMPLOYEE_UPI_ID_REQUIRED',
      'Save and use the employee’s verified UPI ID before recording a UPI salary payment.',
    );
}

export async function setEmployeeMonthlySalary(
  employeeId: string,
  monthlySalaryPaise: number,
  actorUserId: string,
) {
  const employee = await EmployeeModel.findById(employeeId).select('displayName');
  if (!employee) throw new AuthError(404, 'EMPLOYEE_NOT_FOUND', 'Employee was not found.');
  return transaction(async (session) => {
    const previous = await EmployeeCompensationModel.findOne({ employeeId })
      .session(session)
      .lean();
    const doc = await EmployeeCompensationModel.findOneAndUpdate(
      { employeeId },
      { $set: { monthlySalaryPaise } },
      { upsert: true, new: true, runValidators: true, session },
    );
    await audit(
      actorUserId,
      'EMPLOYEE_MONTHLY_SALARY_SET',
      'EmployeeCompensation',
      doc._id,
      { employeeId, from: previous?.monthlySalaryPaise ?? null, to: monthlySalaryPaise },
      session,
    );
    return {
      employeeId,
      employeeName: employee.displayName,
      monthlySalaryPaise: doc.monthlySalaryPaise,
    };
  });
}

export async function saveAdminBankDetails(
  employeeId: string,
  input: {
    accountHolderName: string;
    bankName: string;
    accountNumber: string;
    ifscCode: string;
    branchName?: string;
  },
  actorUserId: string,
) {
  if (!(await EmployeeModel.exists({ _id: employeeId })))
    throw new AuthError(404, 'EMPLOYEE_NOT_FOUND', 'Employee was not found.');
  return transaction(async (session) => {
    const previous = await EmployeeBankDetailsModel.findOne({ employeeId })
      .select('accountLast4 bankName ifscCode')
      .session(session)
      .lean();
    const enc = encryptAccount(input.accountNumber);
    const doc = await EmployeeBankDetailsModel.findOneAndUpdate(
      { employeeId },
      {
        $set: {
          ...enc,
          accountHolderName: input.accountHolderName,
          bankName: input.bankName,
          ifscCode: input.ifscCode.toUpperCase(),
          branchName: input.branchName,
        },
      },
      { upsert: true, new: true, runValidators: true, session },
    );
    await audit(
      actorUserId,
      'EMPLOYEE_BANK_DETAILS_ADMIN_UPDATED',
      'EmployeeBankDetails',
      doc._id,
      {
        employeeId,
        previousLast4: previous?.accountLast4 ?? null,
        accountLast4: enc.accountLast4,
        bankName: input.bankName,
      },
      session,
    );
    return publicBank({ ...doc.toObject(), ...enc }, true);
  });
}

export async function addOwnBankDetails(
  auth: AuthContext,
  input: {
    accountHolderName: string;
    bankName: string;
    accountNumber: string;
    ifscCode: string;
    branchName?: string;
  },
) {
  const employeeId = requireEmployee(auth);
  const enc = encryptAccount(input.accountNumber);
  try {
    return await transaction(async (session) => {
      const [doc] = await EmployeeBankDetailsModel.create(
        [
          {
            employeeId,
            ...enc,
            accountHolderName: input.accountHolderName,
            bankName: input.bankName,
            ifscCode: input.ifscCode.toUpperCase(),
            branchName: input.branchName,
          },
        ],
        { session },
      );
      await audit(
        auth.userId,
        'EMPLOYEE_BANK_DETAILS_ADDED',
        'EmployeeBankDetails',
        doc._id,
        { accountLast4: enc.accountLast4, bankName: input.bankName },
        session,
      );
      return publicBank(doc.toObject(), false);
    });
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 11000)
      throw new AuthError(
        409,
        'BANK_DETAILS_ALREADY_SET',
        'Bank details are already saved. Ask an admin to update them.',
      );
    throw error;
  }
}

export async function saveAdminEmployeeUpiId(
  employeeId: string,
  upiId: string,
  actorUserId: string,
) {
  if (!(await EmployeeModel.exists({ _id: employeeId })))
    throw new AuthError(404, 'EMPLOYEE_NOT_FOUND', 'Employee was not found.');
  return transaction(async (session) => {
    const previous = await EmployeeUpiDetailsModel.findOne({ employeeId }).session(session).lean();
    const doc = await EmployeeUpiDetailsModel.findOneAndUpdate(
      { employeeId },
      { $set: { upiId: upiId.trim().toLowerCase() } },
      { upsert: true, new: true, runValidators: true, session },
    );
    await audit(
      actorUserId,
      previous ? 'EMPLOYEE_UPI_ID_ADMIN_UPDATED' : 'EMPLOYEE_UPI_ID_ADMIN_ADDED',
      'EmployeeUpiDetails',
      doc._id,
      { employeeId, configured: true },
      session,
    );
    return publicUpi(doc.toObject());
  });
}

export async function addOwnEmployeeUpiId(auth: AuthContext, upiId: string) {
  const employeeId = requireEmployee(auth);
  try {
    return await transaction(async (session) => {
      const [doc] = await EmployeeUpiDetailsModel.create(
        [{ employeeId, upiId: upiId.trim().toLowerCase() }],
        { session },
      );
      await audit(
        auth.userId,
        'EMPLOYEE_UPI_ID_ADDED',
        'EmployeeUpiDetails',
        doc._id,
        { configured: true },
        session,
      );
      return publicUpi(doc.toObject());
    });
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 11000)
      throw new AuthError(
        409,
        'EMPLOYEE_UPI_ID_ALREADY_SET',
        'Your UPI ID is already saved. Ask Admin if it needs changing.',
      );
    throw error;
  }
}

export async function getAdminEmployeeSalary(employeeId: string) {
  const employee = await EmployeeModel.findById(employeeId)
    .select('displayName phone status userId')
    .lean();
  if (!employee) throw new AuthError(404, 'EMPLOYEE_NOT_FOUND', 'Employee was not found.');
  const [comp, bank, payments] = await Promise.all([
    EmployeeCompensationModel.findOne({ employeeId }).lean(),
    EmployeeBankDetailsModel.findOne({ employeeId })
      .select('+accountNumberCiphertext +accountNumberIv +accountNumberTag')
      .lean(),
    SalaryPaymentModel.find({ employeeId }).sort({ month: -1 }).limit(36).lean(),
  ]);
  const upiDetails = await EmployeeUpiDetailsModel.findOne({ employeeId }).lean();
  return {
    employee: {
      id: employee._id.toString(),
      displayName: employee.displayName,
      phone: employee.phone,
      status: employee.status,
    },
    monthlySalaryPaise: comp?.monthlySalaryPaise ?? null,
    bankDetails: publicBank(bank, true),
    upiDetails: publicUpi(upiDetails),
    payments: payments.map((payment) => toPublicPayment(payment)),
  };
}

export async function getMySalary(auth: AuthContext) {
  const employeeId = requireEmployee(auth);
  const employee = await EmployeeModel.findOne({
    _id: employeeId,
    userId: auth.userId,
    status: 'ACTIVE',
  })
    .select('displayName')
    .lean();
  if (!employee) throw new AuthError(404, 'EMPLOYEE_NOT_FOUND', 'Employee profile was not found.');
  const [comp, bank, payments, upiDetails] = await Promise.all([
    EmployeeCompensationModel.findOne({ employeeId }).lean(),
    EmployeeBankDetailsModel.findOne({ employeeId })
      .select('accountLast4 accountHolderName bankName ifscCode branchName updatedAt')
      .lean(),
    SalaryPaymentModel.find({ employeeId }).sort({ month: -1 }).limit(36).lean(),
    EmployeeUpiDetailsModel.findOne({ employeeId }).lean(),
  ]);
  return {
    employeeName: employee.displayName,
    monthlySalaryPaise: comp?.monthlySalaryPaise ?? null,
    bankDetails: publicBank(bank, false),
    upiDetails: publicUpi(upiDetails),
    payments: payments.map((payment) => toPublicPayment(payment)),
  };
}

export async function getSalaryOverview(month = currentSalaryMonth()) {
  const employees = await EmployeeModel.find({ status: 'ACTIVE' })
    .select('displayName status')
    .sort({ displayName: 1 })
    .lean();
  const ids = employees.map((employee) => employee._id);
  const [compensations, recorded] = await Promise.all([
    EmployeeCompensationModel.find({ employeeId: { $in: ids } }).lean(),
    SalaryPaymentModel.find({ employeeId: { $in: ids }, month }).lean(),
  ]);
  const compById = new Map(
    compensations.map((row) => [row.employeeId.toString(), row.monthlySalaryPaise]),
  );
  const payById = new Map(recorded.map((row) => [row.employeeId.toString(), row]));
  const items = employees
    .filter((e) => compById.has(e._id.toString()))
    .map((e) => {
      const id = e._id.toString();
      const salary = compById.get(id)!;
      const payment = payById.get(id);
      const amountDuePaise = payment?.amountPaise ?? salary;
      const paidAmountPaise = payment
        ? (payment.paidAmountPaise ?? (payment.status === 'PAID' ? payment.amountPaise : 0))
        : 0;
      const remainingPaise = Math.max(0, amountDuePaise - paidAmountPaise);
      return {
        employeeId: id,
        employeeName: e.displayName,
        monthlySalaryPaise: salary,
        month,
        amountPaise: remainingPaise,
        amountDuePaise,
        paidAmountPaise,
        status: remainingPaise === 0 ? 'PAID' : paidAmountPaise > 0 ? 'PARTIALLY_PAID' : 'PENDING',
        salaryPaymentId: payment?._id.toString() ?? null,
        receiptNumber: payment?.receiptNumber ?? null,
      };
    });
  return {
    month,
    summary: {
      totalMonthlySalaryPaise: items.reduce((sum, x) => sum + x.monthlySalaryPaise, 0),
      totalPaidPaise: items.reduce((sum, x) => sum + x.paidAmountPaise, 0),
      totalPendingPaise: items.reduce((sum, x) => sum + x.amountPaise, 0),
      employeeCount: items.length,
    },
    items,
  };
}

export async function prepareSalaryPayment(
  employeeId: string,
  month: string,
  amountPaise: number | undefined,
  actorUserId: string,
) {
  const employee = await EmployeeModel.findById(employeeId).select('displayName status');
  if (!employee) throw new AuthError(404, 'EMPLOYEE_NOT_FOUND', 'Employee was not found.');
  if (employee.status !== 'ACTIVE')
    throw new AuthError(
      409,
      'EMPLOYEE_INACTIVE',
      'Salary cannot be prepared for an inactive employee.',
    );
  const compensation = await EmployeeCompensationModel.findOne({ employeeId }).lean();
  if (!compensation)
    throw new AuthError(409, 'SALARY_NOT_CONFIGURED', 'Set the employee monthly salary first.');
  try {
    return await transaction(async (session) => {
      const [payment] = await SalaryPaymentModel.create(
        [
          {
            employeeId,
            employeeNameSnapshot: employee.displayName,
            month,
            amountPaise: amountPaise ?? compensation.monthlySalaryPaise,
            status: 'PENDING',
            receiptNumber: `SAL-${month.replace('-', '')}-${randomBytes(5).toString('hex').toUpperCase()}`,
            preparedBy: actorUserId,
          },
        ],
        { session },
      );
      await audit(
        actorUserId,
        'SALARY_PAYMENT_PREPARED',
        'SalaryPayment',
        payment._id,
        { employeeId, month, amountPaise: payment.amountPaise },
        session,
      );
      return toPublicPayment(payment.toObject());
    });
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 11000)
      throw new AuthError(
        409,
        'SALARY_MONTH_EXISTS',
        'A salary record already exists for this employee and month.',
      );
    throw error;
  }
}

export async function confirmSalaryPayment(
  salaryId: string,
  input: {
    amountPaise: number;
    paymentDate: string;
    paymentMethod: 'BANK_TRANSFER' | 'UPI' | 'CASH';
    upiId?: string;
    utrNumber?: string;
  },
  actorUserId: string,
) {
  const date = new Date(`${input.paymentDate}T12:00:00+05:30`);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== input.paymentDate)
    throw new AuthError(400, 'INVALID_PAYMENT_DATE', 'Enter a valid payment date.');
  const normalizedUtr = input.utrNumber?.trim().toUpperCase();
  const normalizedUpi = input.upiId?.trim().toLowerCase();
  try {
    return await transaction(async (session) => {
      const payment = await SalaryPaymentModel.findById(salaryId).session(session);
      if (!payment || payment.status !== 'PENDING')
        throw new AuthError(
          409,
          'SALARY_NOT_PENDING',
          'Salary is not pending or has already been fully paid.',
        );
      if (input.paymentMethod === 'UPI') {
        const payout = await EmployeeUpiDetailsModel.findOne({ employeeId: payment.employeeId })
          .session(session)
          .lean();
        assertSalaryUpiRecipient(input.paymentMethod, normalizedUpi, payout?.upiId);
      }
      const recordedPaid =
        payment.paidAmountPaise ??
        (payment.paymentEntries?.length
          ? payment.paymentEntries.reduce((sum, entry) => sum + entry.amountPaise, 0)
          : 0);
      const remainingPaise = Math.max(0, payment.amountPaise - recordedPaid);
      assertSalaryInstallmentAmount(input.amountPaise, remainingPaise);

      const entryReceipt = `SAL-${payment.month.replace('-', '')}-${randomBytes(5).toString('hex').toUpperCase()}`;
      payment.paymentEntries.push({
        amountPaise: input.amountPaise,
        paymentDate: date,
        paymentMethod: input.paymentMethod,
        ...(normalizedUpi ? { upiId: normalizedUpi } : {}),
        ...(normalizedUtr ? { utrNumber: normalizedUtr } : {}),
        receiptNumber: entryReceipt,
        paidBy: new Types.ObjectId(actorUserId),
      });
      payment.paidAmountPaise = recordedPaid + input.amountPaise;
      payment.status = payment.paidAmountPaise >= payment.amountPaise ? 'PAID' : 'PENDING';
      payment.paymentDate = date;
      payment.paymentMethod = input.paymentMethod;
      payment.upiId = normalizedUpi;
      payment.utrNumber = normalizedUtr;
      payment.paidBy = new Types.ObjectId(actorUserId);
      await payment.save({ session });

      const remainingAfterPayment = Math.max(0, payment.amountPaise - payment.paidAmountPaise);
      await audit(
        actorUserId,
        'SALARY_PAYMENT_CONFIRMED',
        'SalaryPayment',
        payment._id,
        {
          employeeId: payment.employeeId.toString(),
          month: payment.month,
          amountPaise: input.amountPaise,
          paidAmountPaise: payment.paidAmountPaise,
          remainingPaise: remainingAfterPayment,
          paymentMethod: input.paymentMethod,
          receiptNumber: entryReceipt,
        },
        session,
      );
      const employee = await EmployeeModel.findById(payment.employeeId)
        .select('userId')
        .session(session)
        .lean();
      if (employee?.userId)
        await enqueueNotification({
          userId: employee.userId,
          type: 'SALARY_PAYMENT_RECEIVED',
          message: remainingAfterPayment
            ? `A partial salary payment of ₹${(input.amountPaise / 100).toFixed(2)} for ${payment.month} was recorded. ₹${(remainingAfterPayment / 100).toFixed(2)} remains. Receipt ${entryReceipt} is available in Salary.`
            : `Your salary for ${payment.month} has been paid in full. Receipt ${entryReceipt} is available in Salary.`,
          entityType: 'SalaryPayment',
          entityId: payment._id,
          deduplicationKey: `salary-paid:${payment._id}:${entryReceipt}`,
          session,
        });
      return toPublicPayment(payment.toObject());
    });
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 11000)
      throw new AuthError(
        409,
        'SALARY_REFERENCE_EXISTS',
        'That UTR or receipt reference has already been recorded.',
      );
    throw error;
  }
}

export async function listSalaryPayments(filters: {
  month?: string;
  employeeId?: string;
  status?: 'PENDING' | 'PAID';
}) {
  const query: Record<string, unknown> = {};
  if (filters.month) query.month = filters.month;
  if (filters.employeeId) query.employeeId = filters.employeeId;
  if (filters.status) query.status = filters.status;
  const rows = await SalaryPaymentModel.find(query)
    .sort({ month: -1, createdAt: -1 })
    .limit(500)
    .lean();
  return rows.map((payment) => toPublicPayment(payment));
}

export async function getSalaryReceipt(salaryId: string, auth: AuthContext, entryId?: string) {
  const row = await SalaryPaymentModel.findById(salaryId).lean();
  if (!row || (row.status !== 'PAID' && !row.paymentEntries?.length))
    throw new AuthError(404, 'SALARY_RECEIPT_NOT_FOUND', 'Paid salary receipt was not found.');
  if (
    auth.role !== 'ADMIN' &&
    (auth.role !== 'EMPLOYEE' || auth.employeeId !== row.employeeId.toString())
  )
    throw new AuthError(404, 'SALARY_RECEIPT_NOT_FOUND', 'Paid salary receipt was not found.');
  if (entryId && !row.paymentEntries?.some((entry) => entry._id.toString() === entryId))
    throw new AuthError(404, 'SALARY_RECEIPT_NOT_FOUND', 'Paid salary receipt was not found.');
  return toPublicPayment(row, entryId);
}
