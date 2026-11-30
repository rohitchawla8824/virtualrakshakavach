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
import { currentSalaryMonth, salaryBusinessDate, setSalaryBody } from './salary.schemas.js';
import type { z } from 'zod';

function requireAdmin(auth: AuthContext) {
  if (auth.role !== 'ADMIN') throw new AuthError(403, 'FORBIDDEN', 'Admin access is required.');
  return auth.userId;
}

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
  salaryEffectiveDate?: string | null;
  amountPaise: number;
  paidAmountPaise?: number;
  advanceAppliedPaise?: number;
  advanceCreditPaise?: number;
  paymentEntries?: Array<{
    _id: Types.ObjectId;
    amountPaise: number;
    paymentType?: 'SALARY' | 'ADVANCE';
    salaryAppliedPaise?: number;
    advanceCreditPaise?: number;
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
    salaryEffectiveDate: row.salaryEffectiveDate ?? null,
    settlementDueDate: nextSalarySettlementDate(row.month),
    paymentType: receiptEntry?.paymentType ?? 'SALARY',
    amountPaise: row.amountPaise,
    advanceAppliedPaise: row.advanceAppliedPaise ?? 0,
    advanceCreditPaise: row.advanceCreditPaise ?? 0,
    receiptAmountPaise: receiptEntry?.amountPaise ?? row.amountPaise,
    isSettlementStatement:
      !receiptEntryId &&
      !receiptEntry &&
      (row.advanceAppliedPaise ?? 0) > 0 &&
      !row.paymentEntries?.length,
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
        paymentType: entry.paymentType ?? 'SALARY',
        salaryAppliedPaise: entry.salaryAppliedPaise ?? entry.amountPaise,
        advanceCreditPaise: entry.advanceCreditPaise ?? 0,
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

function nextSalarySettlementDate(month: string) {
  const [year, monthNumber] = month.split('-').map(Number);
  const next = new Date(Date.UTC(year, monthNumber, 1));
  return `${next.getUTCFullYear()}-${String(next.getUTCMonth() + 1).padStart(2, '0')}-01`;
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

type SalaryRate = { monthlySalaryPaise: number; effectiveDate: string };
type SalaryChange = SalaryRate & {
  previousSalaryPaise?: number | null;
  changedAt: Date;
  changedBy: Types.ObjectId;
  reason?: string | null;
};
type Compensation = {
  monthlySalaryPaise: number;
  createdAt?: Date;
  updatedAt?: Date;
  legacySalary?: { monthlySalaryPaise?: number | null; effectiveDate?: string | null } | null;
  salaryChanges?: SalaryChange[];
};

function legacySalary(comp: Compensation | null): SalaryRate | undefined {
  if (comp?.legacySalary?.effectiveDate && typeof comp.legacySalary.monthlySalaryPaise === 'number')
    return {
      effectiveDate: comp.legacySalary.effectiveDate,
      monthlySalaryPaise: comp.legacySalary.monthlySalaryPaise,
    };
  if (!comp || comp.salaryChanges?.length) return;
  const lastSetAt = comp.updatedAt ?? comp.createdAt;
  if (lastSetAt)
    return {
      monthlySalaryPaise: comp.monthlySalaryPaise,
      effectiveDate: salaryBusinessDate(lastSetAt),
    };
}

function salaryRateOn(comp: Compensation | null, date: string, excluded?: SalaryRate) {
  const baseline = legacySalary(comp);
  let rate = baseline && baseline.effectiveDate <= date ? baseline : undefined;
  for (const change of comp?.salaryChanges ?? []) {
    if (
      change !== excluded &&
      change.effectiveDate <= date &&
      (!rate || change.effectiveDate >= rate.effectiveDate)
    )
      rate = change;
  }
  return rate;
}

export function salaryForMonth(comp: Compensation | null, month: string) {
  return salaryRateOn(comp, `${month}-31`);
}

function publicCompensation(comp: Compensation | null) {
  const current = salaryRateOn(comp, salaryBusinessDate());
  const prior =
    current && 'previousSalaryPaise' in current
      ? salaryRateOn(comp, current.effectiveDate, current)
      : undefined;
  return {
    monthlySalaryPaise: current?.monthlySalaryPaise ?? null,
    effectiveDate: current?.effectiveDate ?? null,
    previousSalaryPaise: prior?.monthlySalaryPaise ?? null,
    salaryChanges: (comp?.salaryChanges ?? [])
      .slice()
      .reverse()
      .map((change) => ({
        ...change,
        previousSalaryPaise: change.previousSalaryPaise ?? null,
        changedBy: change.changedBy.toString(),
      })),
  };
}

export async function setEmployeeMonthlySalary(
  employeeId: string,
  input: z.infer<typeof setSalaryBody>,
  auth: AuthContext,
) {
  const actorUserId = requireAdmin(auth);
  const employee = await EmployeeModel.findById(employeeId).select('displayName');
  if (!employee) throw new AuthError(404, 'EMPLOYEE_NOT_FOUND', 'Employee was not found.');
  return transaction(async (session) => {
    const previous = await EmployeeCompensationModel.findOne({ employeeId })
      .session(session)
      .lean();
    const priorRate = salaryRateOn(previous, input.effectiveDate);
    const baseline = legacySalary(previous);
    const change = {
      ...input,
      previousSalaryPaise: priorRate?.monthlySalaryPaise ?? null,
      changedAt: new Date(),
      changedBy: new Types.ObjectId(actorUserId),
    };
    const doc = await EmployeeCompensationModel.findOneAndUpdate(
      { employeeId },
      {
        $set: {
          monthlySalaryPaise: input.monthlySalaryPaise,
          ...(baseline ? { legacySalary: baseline } : {}),
        },
        $push: { salaryChanges: change },
      },
      { upsert: true, new: true, runValidators: true, session },
    );
    await audit(
      actorUserId,
      'EMPLOYEE_MONTHLY_SALARY_SET',
      'EmployeeCompensation',
      doc._id,
      { employeeId, ...change },
      session,
    );
    return {
      employeeId,
      employeeName: employee.displayName,
      ...publicCompensation(doc.toObject()),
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

export async function getAdminEmployeeSalary(employeeId: string, month = currentSalaryMonth()) {
  const employee = await EmployeeModel.findById(employeeId)
    .select('displayName phone status userId')
    .lean();
  if (!employee) throw new AuthError(404, 'EMPLOYEE_NOT_FOUND', 'Employee was not found.');
  const [comp, bank, payments] = await Promise.all([
    EmployeeCompensationModel.findOne({ employeeId }).lean(),
    EmployeeBankDetailsModel.findOne({ employeeId })
      .select('+accountNumberCiphertext +accountNumberIv +accountNumberTag')
      .lean(),
    SalaryPaymentModel.find({ employeeId }).sort({ month: -1 }).lean(),
  ]);
  const upiDetails = await EmployeeUpiDetailsModel.findOne({ employeeId }).lean();
  return {
    employee: {
      id: employee._id.toString(),
      displayName: employee.displayName,
      phone: employee.phone,
      status: employee.status,
    },
    ...publicCompensation(comp),
    applicableSalaryPaise:
      payments.find((payment) => payment.month === month)?.amountPaise ??
      salaryForMonth(comp, month)?.monthlySalaryPaise ??
      null,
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
    SalaryPaymentModel.find({ employeeId }).sort({ month: -1 }).lean(),
    EmployeeUpiDetailsModel.findOne({ employeeId }).lean(),
  ]);
  const month = currentSalaryMonth();
  const history = payments.map((payment) => toPublicPayment(payment));
  const recorded = history.find((payment) => payment.month === month);
  const prior = history.find((payment) => payment.month < month);
  const applicableAmount = salaryForMonth(comp, month)?.monthlySalaryPaise;
  const currentMonth = recorded
    ? {
        month,
        amountPaise: recorded.amountPaise,
        remainingPaise: recorded.remainingPaise,
        status: recorded.status,
      }
    : applicableAmount === undefined
      ? null
      : {
          month,
          amountPaise: applicableAmount,
          remainingPaise: Math.max(0, applicableAmount - (prior?.advanceCreditPaise ?? 0)),
          status: 'UNPREPARED' as const,
        };
  return {
    employeeName: employee.displayName,
    ...publicCompensation(comp),
    currentMonth,
    pendingSalaryPaise:
      history.reduce((sum, payment) => sum + payment.remainingPaise, 0) +
      (recorded ? 0 : (currentMonth?.remainingPaise ?? 0)),
    bankDetails: publicBank(bank, false),
    upiDetails: publicUpi(upiDetails),
    payments: history,
  };
}

export async function getSalaryOverview(month = currentSalaryMonth()) {
  const employees = await EmployeeModel.find({ status: 'ACTIVE' })
    .select('displayName status')
    .sort({ displayName: 1 })
    .lean();
  const ids = employees.map((employee) => employee._id);
  const [compensations, recorded, prior] = await Promise.all([
    EmployeeCompensationModel.find({ employeeId: { $in: ids } }).lean(),
    SalaryPaymentModel.find({ employeeId: { $in: ids }, month }).lean(),
    SalaryPaymentModel.find({ employeeId: { $in: ids }, month: { $lt: month } })
      .sort({ month: -1 })
      .lean(),
  ]);
  const compById = new Map(
    compensations.map((row) => [row.employeeId.toString(), salaryForMonth(row, month)]),
  );
  const payById = new Map(recorded.map((row) => [row.employeeId.toString(), row]));
  const priorCreditById = new Map<string, number>();
  for (const row of prior) {
    const id = row.employeeId.toString();
    if (!priorCreditById.has(id)) priorCreditById.set(id, row.advanceCreditPaise ?? 0);
  }
  const items = employees
    .filter((e) => compById.get(e._id.toString()) || payById.has(e._id.toString()))
    .map((e) => {
      const id = e._id.toString();
      const payment = payById.get(id);
      const salary = (payment?.amountPaise ?? compById.get(id)?.monthlySalaryPaise)!;
      const carryCredit = payment ? 0 : (priorCreditById.get(id) ?? 0);
      const amountDuePaise = payment?.amountPaise ?? salary;
      const paidAmountPaise = payment
        ? toPublicPayment(payment).paidAmountPaise
        : Math.min(carryCredit, amountDuePaise);
      const remainingPaise = Math.max(0, amountDuePaise - paidAmountPaise);
      return {
        employeeId: id,
        employeeName: e.displayName,
        monthlySalaryPaise: salary,
        month,
        settlementDueDate: nextSalarySettlementDate(month),
        amountPaise: remainingPaise,
        amountDuePaise,
        paidAmountPaise,
        advanceAppliedPaise: payment?.advanceAppliedPaise ?? Math.min(carryCredit, amountDuePaise),
        advanceCreditPaise:
          payment?.advanceCreditPaise ?? Math.max(0, carryCredit - amountDuePaise),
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

export async function prepareSalaryPayment(employeeId: string, month: string, auth: AuthContext) {
  const actorUserId = requireAdmin(auth);
  const employee = await EmployeeModel.findById(employeeId).select('displayName status');
  if (!employee) throw new AuthError(404, 'EMPLOYEE_NOT_FOUND', 'Employee was not found.');
  if (employee.status !== 'ACTIVE')
    throw new AuthError(
      409,
      'EMPLOYEE_INACTIVE',
      'Salary cannot be prepared for an inactive employee.',
    );
  try {
    return await transaction(async (session) => {
      const compensation = await lockEmployeeSalaryCycle(employeeId, session);
      const rate = salaryForMonth(compensation, month);
      if (!rate)
        throw new AuthError(
          409,
          'SALARY_NOT_CONFIGURED',
          'Set an effective salary for this month first.',
        );
      const laterCycle = await SalaryPaymentModel.findOne({ employeeId, month: { $gt: month } })
        .session(session)
        .lean();
      if (laterCycle)
        throw new AuthError(
          409,
          'SALARY_CYCLE_OUT_OF_ORDER',
          'Prepare salary cycles in month order so advance adjustments remain accurate.',
        );
      const previous = await SalaryPaymentModel.findOne({ employeeId, month: { $lt: month } })
        .sort({ month: -1 })
        .session(session)
        .lean();
      const carriedAdvancePaise = previous?.advanceCreditPaise ?? 0;
      const monthlyAmountPaise = rate.monthlySalaryPaise;
      const advanceAppliedPaise = Math.min(carriedAdvancePaise, monthlyAmountPaise);
      const remainingAdvancePaise = carriedAdvancePaise - advanceAppliedPaise;
      const [payment] = await SalaryPaymentModel.create(
        [
          {
            employeeId,
            employeeNameSnapshot: employee.displayName,
            month,
            amountPaise: monthlyAmountPaise,
            salaryEffectiveDate: rate.effectiveDate,
            paidAmountPaise: advanceAppliedPaise,
            advanceAppliedPaise,
            advanceCreditPaise: remainingAdvancePaise,
            status: advanceAppliedPaise >= monthlyAmountPaise ? 'PAID' : 'PENDING',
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
        {
          employeeId,
          month,
          amountPaise: payment.amountPaise,
          salaryEffectiveDate: rate.effectiveDate,
          settlementDueDate: nextSalarySettlementDate(month),
          advanceAppliedPaise,
          remainingAdvancePaise,
        },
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

function lockEmployeeSalaryCycle(
  employeeId: string | Types.ObjectId,
  session: mongoose.ClientSession,
) {
  // Serialize preparation, confirmation and compensation changes for each employee.
  return EmployeeCompensationModel.findOneAndUpdate(
    { employeeId },
    { $inc: { paymentRevision: 1 } },
    { session, new: true, timestamps: false },
  ).lean();
}

export async function confirmSalaryPayment(
  salaryId: string,
  input: {
    amountPaise: number;
    paymentType?: 'SALARY' | 'ADVANCE';
    paymentDate: string;
    paymentMethod: 'BANK_TRANSFER' | 'UPI' | 'CASH';
    upiId?: string;
    utrNumber: string;
  },
  auth: AuthContext,
) {
  const actorUserId = requireAdmin(auth);
  const date = new Date(`${input.paymentDate}T12:00:00+05:30`);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== input.paymentDate)
    throw new AuthError(400, 'INVALID_PAYMENT_DATE', 'Enter a valid payment date.');
  const normalizedUtr = input.utrNumber?.trim().toUpperCase();
  if (!normalizedUtr || !/^[A-Z0-9-]{6,80}$/.test(normalizedUtr))
    throw new AuthError(400, 'INVALID_SALARY_REFERENCE', 'Enter a valid UTR or payment reference.');
  const normalizedUpi = input.upiId?.trim().toLowerCase();
  const paymentType = input.paymentType ?? 'SALARY';
  try {
    return await transaction(async (session) => {
      const payment = await SalaryPaymentModel.findById(salaryId).session(session);
      if (!payment || payment.status !== 'PENDING')
        throw new AuthError(
          409,
          'SALARY_NOT_PENDING',
          'Salary is not pending or has already been fully paid.',
        );
      await lockEmployeeSalaryCycle(payment.employeeId, session);
      if (
        await SalaryPaymentModel.exists({
          $or: [{ utrNumber: normalizedUtr }, { 'paymentEntries.utrNumber': normalizedUtr }],
        }).session(session)
      )
        throw new AuthError(
          409,
          'SALARY_REFERENCE_EXISTS',
          'That UTR or payment reference has already been recorded.',
        );
      if (paymentType === 'ADVANCE') {
        const laterCycle = await SalaryPaymentModel.findOne({
          employeeId: payment.employeeId,
          month: { $gt: payment.month },
        })
          .session(session)
          .lean();
        if (laterCycle)
          throw new AuthError(
            409,
            'SALARY_CYCLE_ALREADY_SETTLED',
            'An advance cannot be added to a closed month after the next salary cycle is prepared.',
          );
      }
      if (input.paymentMethod === 'UPI') {
        const payout = await EmployeeUpiDetailsModel.findOne({ employeeId: payment.employeeId })
          .session(session)
          .lean();
        assertSalaryUpiRecipient(input.paymentMethod, normalizedUpi, payout?.upiId);
      }
      const recordedPaid =
        payment.paidAmountPaise ??
        (payment.paymentEntries?.length
          ? payment.paymentEntries.reduce(
              (sum, entry) => sum + (entry.salaryAppliedPaise ?? entry.amountPaise),
              0,
            )
          : 0);
      const remainingPaise = Math.max(0, payment.amountPaise - recordedPaid);
      if (paymentType === 'SALARY')
        assertSalaryInstallmentAmount(input.amountPaise, remainingPaise);
      else if (!Number.isSafeInteger(input.amountPaise) || input.amountPaise <= 0)
        throw new AuthError(400, 'INVALID_SALARY_AMOUNT', 'Enter a valid positive advance amount.');
      const salaryAppliedPaise = paymentType === 'SALARY' ? input.amountPaise : 0;
      const advanceCreditPaise = paymentType === 'ADVANCE' ? input.amountPaise : 0;

      const entryReceipt = `SAL-${payment.month.replace('-', '')}-${randomBytes(5).toString('hex').toUpperCase()}`;
      payment.paymentEntries.push({
        amountPaise: input.amountPaise,
        paymentType,
        salaryAppliedPaise,
        advanceCreditPaise,
        paymentDate: date,
        paymentMethod: input.paymentMethod,
        ...(normalizedUpi ? { upiId: normalizedUpi } : {}),
        ...(normalizedUtr ? { utrNumber: normalizedUtr } : {}),
        receiptNumber: entryReceipt,
        paidBy: new Types.ObjectId(actorUserId),
      });
      payment.paidAmountPaise = recordedPaid + salaryAppliedPaise;
      payment.advanceCreditPaise = (payment.advanceCreditPaise ?? 0) + advanceCreditPaise;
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
          settlementDueDate: nextSalarySettlementDate(payment.month),
          paymentType,
          salaryAppliedPaise,
          advanceCreditPaise,
          totalAdvanceCreditPaise: payment.advanceCreditPaise,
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
          message:
            paymentType === 'ADVANCE'
              ? `An advance of ₹${(input.amountPaise / 100).toFixed(2)} was recorded for ${payment.month}. It will be adjusted against the next salary settlement. Receipt ${entryReceipt} is available in Salary.`
              : remainingAfterPayment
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
