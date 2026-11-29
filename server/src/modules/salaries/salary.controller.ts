import type { RequestHandler } from 'express';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { AuthError } from '../auth/auth.errors.js';
import { textPdf } from '../finance/finance.pdf.js';
import {
  confirmSalaryPayment,
  getAdminEmployeeSalary,
  getMySalary,
  getSalaryOverview,
  getSalaryReceipt,
  listSalaryPayments,
  prepareSalaryPayment,
  saveAdminBankDetails,
  addOwnBankDetails,
  addOwnEmployeeUpiId,
  saveAdminEmployeeUpiId,
  setEmployeeMonthlySalary,
} from './salary.service.js';

function auth(req: Parameters<RequestHandler>[0]) {
  if (!req.auth) throw new AuthError(401, 'UNAUTHENTICATED', 'Please sign in to continue.');
  return req.auth;
}
export const salaryOverviewController: RequestHandler = async (req, res) =>
  res.json(
    await getSalaryOverview(typeof req.query.month === 'string' ? req.query.month : undefined),
  );
export const salaryPaymentsController: RequestHandler = async (req, res) =>
  res.json({ items: await listSalaryPayments(req.query as never) });
export const adminEmployeeSalaryController: RequestHandler = async (req, res) =>
  res.json(await getAdminEmployeeSalary(String(req.params.employeeId)));
export const setEmployeeSalaryController: RequestHandler = async (req, res) =>
  res.json({
    salary: await setEmployeeMonthlySalary(
      String(req.params.employeeId),
      req.body.monthlySalaryPaise,
      auth(req).userId,
    ),
  });
export const adminBankDetailsController: RequestHandler = async (req, res) =>
  res.json({
    bankDetails: await saveAdminBankDetails(
      String(req.params.employeeId),
      req.body,
      auth(req).userId,
    ),
  });
export const adminEmployeeUpiIdController: RequestHandler = async (req, res) =>
  res.json({
    upiDetails: await saveAdminEmployeeUpiId(
      String(req.params.employeeId),
      req.body.upiId,
      auth(req).userId,
    ),
  });
export const prepareSalaryController: RequestHandler = async (req, res) =>
  res.status(201).json({
    payment: await prepareSalaryPayment(
      String(req.params.employeeId),
      req.body.month,
      req.body.amountPaise,
      auth(req).userId,
    ),
  });
export const confirmSalaryController: RequestHandler = async (req, res) =>
  res.json({
    payment: await confirmSalaryPayment(String(req.params.salaryId), req.body, auth(req).userId),
  });
export const mySalaryController: RequestHandler = async (req, res) =>
  res.json(await getMySalary(auth(req)));
export const ownBankDetailsController: RequestHandler = async (req, res) =>
  res.status(201).json({ bankDetails: await addOwnBankDetails(auth(req), req.body) });
export const ownEmployeeUpiIdController: RequestHandler = async (req, res) =>
  res.status(201).json({ upiDetails: await addOwnEmployeeUpiId(auth(req), req.body.upiId) });
export const salaryReceiptController: RequestHandler = async (req, res) => {
  const payment = await getSalaryReceipt(
    String(req.params.salaryId),
    auth(req),
    typeof req.query.entryId === 'string' ? req.query.entryId : undefined,
  );
  let logo: Buffer | undefined;
  try {
    logo = await readFile(resolve(process.cwd(), 'client', 'public', 'virtuallogo.jpeg'));
  } catch {
    /* logo is optional */
  }
  const lines = [
    payment.isSettlementStatement
      ? 'EMPLOYEE SALARY SETTLEMENT STATEMENT'
      : 'EMPLOYEE SALARY RECEIPT',
    '',
    `Receipt number: ${payment.receiptNumber}`,
    `Employee: ${payment.employeeName}`,
    `Salary month: ${payment.month}`,
    `${payment.isSettlementStatement ? 'Salary settled by prior advance: INR' : 'Amount paid: INR'} ${(payment.receiptAmountPaise / 100).toFixed(2)}`,
    `Payment date: ${payment.paymentDate ? new Intl.DateTimeFormat('en-IN', { dateStyle: 'long', timeZone: 'Asia/Kolkata' }).format(payment.paymentDate) : payment.isSettlementStatement ? 'Adjusted from an earlier recorded advance' : 'Not recorded'}`,
    `Payment method: ${payment.isSettlementStatement ? 'Advance adjustment' : (payment.paymentMethod?.replaceAll('_', ' ') ?? 'Not recorded')}`,
    `UPI ID: ${payment.upiId ?? 'Not applicable'}`,
    `UTR number: ${payment.utrNumber ?? 'Not recorded'}`,
    '',
    payment.paymentType === 'ADVANCE'
      ? 'Advance payment confirmed by an authorized administrator after transfer. It is carried forward for salary adjustment.'
      : payment.isSettlementStatement
        ? 'This statement records salary settled by an advance previously paid and audited.'
        : 'Salary payment confirmed by an authorized administrator after transfer.',
    'This receipt is for employee salary records and is not a customer tax invoice.',
  ];
  res
    .type('application/pdf')
    .setHeader('Cache-Control', 'no-store')
    .setHeader('Content-Disposition', `attachment; filename="${payment.receiptNumber}.pdf"`)
    .send(textPdf(lines, logo));
};
