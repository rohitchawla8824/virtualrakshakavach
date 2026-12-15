import { expect, it } from 'vitest';
import { readFile } from 'node:fs/promises';
import { PDFDict, PDFDocument, PDFName } from 'pdf-lib';
import { customerInvoiceTerms, invoiceBusiness } from '../src/modules/finance/customer-invoice-terms.js';
import { finishCustomerInvoice } from '../src/modules/finance/customer-invoice-footer.js';
import { invoicePaymentStatus } from '../src/modules/finance/finance.calculations.js';
import { invoicePdf } from '../src/modules/finance/invoice.pdf.js';

it.each([
  [0, 500_000, false, 'UNPAID'],
  [0, 0, false, 'UNPAID'],
  [200_000, 300_000, false, 'PARTIALLY PAID'],
  [200_000, 300_000, true, 'PAYMENT VERIFICATION PENDING'],
  [500_000, 0, false, 'PAID'],
] as const)('renders ledger payment state for %i paid and %i due', async (paid, due, pending, expected) => {
  const issuedAt = new Date('2026-12-01T00:00:00Z');
  let footerTop = 0;
  const pdf = invoicePdf(
    {
      documentTitle: 'PAYMENT STATEMENT',
      businessHeader: `GSTIN ${invoiceBusiness.gstin}`,
      invoiceNumber: 'VRK-SYNTHETIC',
      status: 'ISSUED',
      issuedAt,
      dueAt: issuedAt,
      subtotalPaise: paid + due,
      discountPaise: 0,
      taxPaise: 0,
      totalPaise: paid + due,
      paidPaise: paid,
      outstandingPaise: due,
      paymentStatus: invoicePaymentStatus(paid, due, pending),
      settlement: {
        receivedAt: issuedAt,
        method: 'UPI',
        verifier: 'Admin',
        verifiedAt: issuedAt,
        reference: 'SYNTHETIC-UTR',
      },
      customerSnapshot: { gstin: 'CUSTOMER-GSTIN-EXAMPLE', displayName: 'Synthetic customer' },
      lines: [{ nameSnapshot: 'Subscription', quantity: 1, unitPricePaise: paid + due, lineTotalPaise: paid + due }],
    },
    await readFile('client/public/virtuallogo.jpeg'),
    (top) => { footerTop = top; },
  );
  const content = pdf.toString('latin1');
  expect(content).toContain('(GSTIN 08HZXPS3852M1Z1)');
  expect(content).toContain('(GSTIN: CUSTOMER-GSTIN-EXAMPLE)');
  expect(content).toContain(`(PAYMENT STATUS: ${expected})`);
  expect(content).not.toMatch(/GST is not configured|GST applicability and invoice compliance|COMPANY SEAL/);
  expect(content).toContain('(Customer signature)');
  expect(content).toContain('(Authorized Signature)');
  expect(content.match(/\/Logo Do Q/g)).toHaveLength(1);
  expect(content.includes('(PAID IN FULL)')).toBe(expected === 'PAID');
  expect(content.includes('SYNTHETIC-UTR')).toBe(expected === 'PAID');
  if (expected === 'PAID') {
    expect(content).toContain('(Verified by: Admin)');
    const branded = await finishCustomerInvoice(pdf, footerTop, customerInvoiceTerms, 'VRK-SYNTHETIC', invoiceBusiness);
    const document = await PDFDocument.load(branded);
    expect(document.getPageCount()).toBe(1);
    expect(document.getPage(0).getSize()).toEqual({ width: 595, height: 842 });
    const images = document.getPage(0).node.Resources()?.lookup(PDFName.of('XObject'), PDFDict);
    expect(images?.keys().some((name) => name.decodeText().startsWith('Image-'))).toBe(true);
  }
});

it('keeps long payment terms and both signature labels on a customer invoice', async () => {
  const issuedAt = new Date('2026-12-01T00:00:00Z');
  const terms = Array.from({ length: 200 }, (_, i) =>
    `Term ${i + 1} applies to the subscription and is included in the issued invoice.`,
  ).join(' ');
  const pdf = invoicePdf({
    invoiceNumber: 'VRK-TEST',
    status: 'PAID',
    issuedAt,
    dueAt: issuedAt,
    subtotalPaise: 500000,
    discountPaise: 0,
    taxPaise: 0,
    totalPaise: 500000,
    lines: [{ nameSnapshot: 'Subscription', quantity: 1, unitPricePaise: 500000, lineTotalPaise: 500000 }],
    paymentTerms: terms,
  }, await readFile('client/public/virtuallogo.jpeg')).toString('latin1');
  expect(pdf).toMatch(/\/Count [2-9]/);
  expect(pdf).toContain('Term 200');
  expect(pdf).toContain('Customer signature');
  expect(pdf).toContain('(Authorized Signature)');
  expect(pdf).not.toMatch(/GST applicability and invoice compliance|GST is not configured|COMPANY SEAL/);
});
