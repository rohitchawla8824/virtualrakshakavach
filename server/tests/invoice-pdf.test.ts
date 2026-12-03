import { expect, it } from 'vitest';
import { invoicePdf } from '../src/modules/finance/invoice.pdf.js';

it('keeps a long payment terms section and both signatures in the PDF', () => {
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
  }).toString('latin1');
  expect(pdf).toMatch(/\/Count [2-9]/);
  expect(pdf).toContain('Term 200');
  expect(pdf).toContain('Customer signature');
  expect(pdf).toContain('Authorized signature');
});
