import type { RequestHandler } from 'express';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { AuthError } from '../auth/auth.errors.js';
import {
  createInvoice,
  createPaymentSubmission,
  createRefund,
  decidePaymentSubmission,
  decideRefund,
  getPaymentSubmissionProof,
  getInvoice,
  getBillingOverview,
  getInvoiceSettlement,
  getSubscriptionStatement,
  getPayment,
  getPaymentReceipt,
  issueInvoice,
  ledger,
  listInvoices,
  listPayments,
  listCollectionOverview,
  listPaymentSubmissions,
  listRefunds,
  listTaxConfigurations,
  recordPayment,
  reissueSubscriptionInvoice,
  setTaxConfiguration,
  voidInvoice,
} from './finance.service.js';
import { paymentReceiptPdf } from './finance.pdf.js';
import { invoicePdf } from './invoice.pdf.js';
import { customerInvoiceTerms, invoiceBusiness } from './customer-invoice-terms.js';
import { finishCustomerInvoice } from './customer-invoice-footer.js';
function auth(req: Parameters<RequestHandler>[0]) {
  if (!req.auth) throw new AuthError(401, 'UNAUTHENTICATED', 'Please sign in to continue.');
  return req.auth;
}
function json(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(json);
  if (!value || typeof value !== 'object' || value instanceof Date) return value;
  if (
    'toHexString' in value &&
    typeof (value as { toHexString?: unknown }).toHexString === 'function'
  )
    return (value as { toHexString: () => string }).toHexString();
  const out =
    typeof (value as { toObject?: unknown }).toObject === 'function'
      ? (value as { toObject: () => Record<string, unknown> }).toObject()
      : { ...(value as Record<string, unknown>) };
  if (out._id) {
    out.id = String(out._id);
    delete out._id;
  }
  delete out.__v;
  for (const [key, item] of Object.entries(out)) out[key] = json(item);
  return out;
}
async function pdfLogo() {
  try {
    return await readFile(resolve(process.cwd(), 'client', 'public', 'virtuallogo.jpeg'));
  } catch {
    return undefined;
  }
}
export const listInvoicesController: RequestHandler = async (req, res) =>
  res.json(json(await listInvoices(auth(req), req.query as never)));
export const billingOverviewController: RequestHandler = async (req, res) =>
  res.json(await getBillingOverview(auth(req)));
export const createInvoiceController: RequestHandler = async (req, res) =>
  res.status(201).json({ invoice: json(await createInvoice(req.body, auth(req))) });
export const getInvoiceController: RequestHandler = async (req, res) =>
  res.json({ invoice: json(await getInvoice(String(req.params.invoiceId), auth(req))) });
export const getSubscriptionStatementController: RequestHandler = async (req, res) =>
  res.json({ invoice: json(await getSubscriptionStatement(String(req.params.invoiceId), auth(req))) });
export const subscriptionStatementPdfController: RequestHandler = async (req, res) => {
  const statement = await getSubscriptionStatement(String(req.params.invoiceId), auth(req));
  const business = statement.invoiceBusiness ?? invoiceBusiness;
  const pdf = invoicePdf({
    ...statement,
    documentTitle: 'SUBSCRIPTION STATEMENT',
    businessHeader: `GSTIN ${business.gstin}`,
    notes: `${statement.pendingPeriods} pending subscription periods. Balance summary of the listed source records.`,
  }, await pdfLogo());
  res.type('application/pdf')
    .set('Cache-Control', 'private, no-store')
    .set('Content-Disposition', `attachment; filename="${statement.invoiceNumber}.pdf"`)
    .send(pdf);
};
export const issueInvoiceController: RequestHandler = async (req, res) =>
  res.json({ invoice: json(await issueInvoice(String(req.params.invoiceId), auth(req))) });
export const voidInvoiceController: RequestHandler = async (req, res) =>
  res.json({
    invoice: json(
      await voidInvoice(String(req.params.invoiceId), String(req.body.reason), auth(req)),
    ),
  });
export const reissueSubscriptionInvoiceController: RequestHandler = async (req, res) =>
  res.json({ invoice: json(await reissueSubscriptionInvoice(String(req.params.invoiceId), auth(req))) });
export const invoicePdfController: RequestHandler = async (req, res) => {
  const actor = auth(req);
  const i = await getInvoice(String(req.params.invoiceId), actor);
  if (i.status === 'DRAFT' || (actor.role === 'CUSTOMER' && (i.documentKind === 'BALANCE' || !i.paidPaise)))
    throw new AuthError(
      404,
      'INVOICE_NOT_ISSUED',
      'No issued PDF is available for this record.',
    );
  const business = i.invoiceBusiness ?? invoiceBusiness;
  const [settlement, logo] = await Promise.all([getInvoiceSettlement(i), pdfLogo()]);
  const hasSandboxPayment = i.paymentHistory.some(
    ({ paymentId }) => paymentId?.method === 'RAZORPAY_SANDBOX' && paymentId.status === 'SUCCEEDED',
  );
  let footerTop = 0;
  const pdf = invoicePdf(
    {
      ...i,
      ...(i.documentKind === 'BALANCE' ? { documentTitle: 'PAYMENT STATEMENT' } : {}),
      businessHeader: `GSTIN ${business.gstin}  |  Contact ${business.contact}  |  Helpline ${business.helpline}`,
      ...(hasSandboxPayment && i.paymentStatus === 'PAID'
        ? { paymentStatus: 'SANDBOX PAYMENT RECORDED' }
        : {}),
      ...(settlement ? { settlement } : {}),
    },
    logo,
    (top) => { footerTop = top; },
  );
  res
    .type('application/pdf')
    .set('Cache-Control', 'private, no-store')
    .set('Content-Disposition', `${req.query.inline === '1' ? 'inline' : 'attachment'}; filename="${i.invoiceNumber}.pdf"`)
    .send(await finishCustomerInvoice(pdf, footerTop, i.invoiceTerms ?? customerInvoiceTerms, i.invoiceNumber, business, i.status === 'VOID'));
};
export const listPaymentsController: RequestHandler = async (req, res) =>
  res.json(json(await listPayments(auth(req), req.query as never)));
export const listCollectionOverviewController: RequestHandler = async (req, res) =>
  res.json(json(await listCollectionOverview(auth(req), req.query as never)));
export const createPaymentSubmissionController: RequestHandler = async (req, res) =>
  res.status(201).json({
    submission: json(await createPaymentSubmission(req.body, req.file?.buffer, auth(req))),
  });
export const listPaymentSubmissionsController: RequestHandler = async (req, res) =>
  res.json(
    json(
      await listPaymentSubmissions(
        auth(req),
        req.query.status as 'PENDING_VERIFICATION' | 'APPROVED' | 'REJECTED' | undefined,
      ),
    ),
  );
export const decidePaymentSubmissionController: RequestHandler = async (req, res) =>
  res.json(
    json(await decidePaymentSubmission(String(req.params.submissionId), req.body, auth(req))),
  );
export const paymentSubmissionProofController: RequestHandler = async (req, res) => {
  const proof = await getPaymentSubmissionProof(String(req.params.submissionId), auth(req));
  res
    .type(proof.contentType)
    .setHeader('Content-Disposition', `inline; filename="payment-proof-${req.params.submissionId}"`)
    .setHeader('Cache-Control', 'private, no-store')
    .setHeader('X-Content-Type-Options', 'nosniff')
    .send(proof.data);
};
export const getPaymentController: RequestHandler = async (req, res) => {
  const payment = await getPayment(String(req.params.paymentId), auth(req));
  const allocations = await (
    await import('./finance.model.js')
  ).PaymentAllocationModel.find({ paymentId: payment._id })
    .populate('invoiceId', 'invoiceNumber')
    .lean();
  res.json(json({ payment, allocations }));
};
export const recordPaymentController: RequestHandler = async (req, res) =>
  res.status(201).json({ payment: json(await recordPayment(req.body, auth(req))) });
export const receiptPdfController: RequestHandler = async (req, res) => {
  const receipt = await getPaymentReceipt(String(req.params.paymentId), auth(req));
  res
    .type('application/pdf')
    .setHeader('Content-Disposition', `inline; filename="${receipt.receiptNumber}.pdf"`)
    .setHeader('Cache-Control', 'private, no-store')
    .setHeader('X-Content-Type-Options', 'nosniff')
    .send(paymentReceiptPdf(receipt, await pdfLogo()));
};
export const customerLedgerController: RequestHandler = async (req, res) =>
  res.json(json(await ledger(auth(req), String(req.params.customerId))));
export const createRefundController: RequestHandler = async (req, res) =>
  res.status(201).json({ refund: json(await createRefund(req.body, auth(req))) });
export const listRefundsController: RequestHandler = async (req, res) =>
  res.json(json({ items: await listRefunds(auth(req)) }));
export const decideRefundController: RequestHandler = async (req, res) =>
  res.json({
    refund: json(await decideRefund(String(req.params.refundId), req.body.approve, auth(req))),
  });
export const taxConfigurationController: RequestHandler = async (req, res) =>
  res.status(201).json({ taxConfiguration: json(await setTaxConfiguration(req.body, auth(req))) });
export const listTaxConfigurationsController: RequestHandler = async (req, res) =>
  res.json(json({ items: await listTaxConfigurations(auth(req)) }));
