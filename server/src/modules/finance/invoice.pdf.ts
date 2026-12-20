import { invoicePaymentStatus } from './finance.calculations.js';

type InvoicePdfData = {
  documentTitle?: 'PAYMENT STATEMENT' | 'SUBSCRIPTION STATEMENT';
  businessHeader?: string;
  invoiceNumber: string;
  status: string;
  issuedAt: Date;
  dueAt: Date;
  subtotalPaise: number;
  discountPaise: number;
  taxablePaise?: number;
  taxPaise: number;
  totalPaise: number;
  taxLabel?: string | null;
  notes?: string | null;
  paymentTerms?: string | null;
  paymentInstructions?: string | null;
  paidPaise?: number;
  outstandingPaise?: number;
  paymentStatus?: string;
  settlement?: {
    receivedAt: Date;
    method: string;
    reference?: string | null;
    verifier: string;
    verifiedAt: Date;
  };
  customerSnapshot?: {
    gstin?: string | null;
    state?: string | null;
    stateCode?: string | null;
    customerNumber?: string | null;
    displayName?: string | null;
    shopName?: string | null;
    email?: string | null;
    phone?: string | null;
    address?: string | null;
  } | null;
  lines: Array<{
    nameSnapshot: string;
    descriptionSnapshot?: string | null;
    quantity: number;
    unitPricePaise: number;
    discountPaise?: number;
    taxLabel?: string | null;
    taxPaise?: number;
    lineTotalPaise: number;
  }>;
};

const escapePdf = (value: string) =>
  value.replace(/[^\x20-\x7e]/g, '?').replace(/([\\()])/g, '\\$1');
const money = (paise: number) => {
  const amount = BigInt(paise);
  return `INR ${new Intl.NumberFormat('en-IN').format(amount / 100n)}.${String(amount % 100n).padStart(2, '0')}`;
};
const date = (value: Date) =>
  new Intl.DateTimeFormat('en-IN', {
    dateStyle: 'medium',
    timeZone: 'Asia/Kolkata',
  }).format(value);
function wordsBelowThousand(value: number) {
  const ones = [
    'Zero',
    'One',
    'Two',
    'Three',
    'Four',
    'Five',
    'Six',
    'Seven',
    'Eight',
    'Nine',
    'Ten',
    'Eleven',
    'Twelve',
    'Thirteen',
    'Fourteen',
    'Fifteen',
    'Sixteen',
    'Seventeen',
    'Eighteen',
    'Nineteen',
  ];
  const tens = [
    '',
    '',
    'Twenty',
    'Thirty',
    'Forty',
    'Fifty',
    'Sixty',
    'Seventy',
    'Eighty',
    'Ninety',
  ];
  const words: string[] = [];
  let remainder = value;
  if (remainder >= 100) {
    words.push(`${ones[Math.floor(remainder / 100)]} Hundred`);
    remainder %= 100;
  }
  if (remainder >= 20) {
    words.push(tens[Math.floor(remainder / 10)]);
    remainder %= 10;
  }
  if (remainder > 0) words.push(ones[remainder]);
  return words.join(' ');
}
function amountInWords(paise: number) {
  const amount = BigInt(paise);
  let rupees = amount / 100n;
  const paisePart = Number(amount % 100n);
  const labels = ['', 'Thousand', 'Lakh', 'Crore', 'Arab', 'Kharab', 'Neel', 'Padma', 'Shankh'];
  const groups = [Number(rupees % 1_000n)];
  rupees /= 1_000n;
  while (rupees > 0n) {
    groups.push(Number(rupees % 100n));
    rupees /= 100n;
  }
  const rupeeWords = groups
    .map((group, index) => (group ? `${wordsBelowThousand(group)} ${labels[index]}`.trim() : ''))
    .filter(Boolean)
    .reverse()
    .join(' ');
  return `${rupeeWords || 'Zero'} Rupees${paisePart ? ` and ${wordsBelowThousand(paisePart)} Paise` : ''} Only`;
}
function wrap(value: string, width: number) {
  const words = value.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let line = '';
  for (const word of words) {
    if (line && `${line} ${word}`.length > width) {
      lines.push(line);
      line = word;
    } else {
      line = line ? `${line} ${word}` : word;
    }
  }
  if (line) lines.push(line);
  return lines.length ? lines : [''];
}
function jpegDimensions(image: Buffer) {
  for (let index = 2; index < image.length - 9;) {
    if (image[index] !== 0xff) {
      index++;
      continue;
    }
    const marker = image[index + 1];
    const length = image.readUInt16BE(index + 2);
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker))
      return { width: image.readUInt16BE(index + 7), height: image.readUInt16BE(index + 5) };
    if (length < 2) break;
    index += length + 2;
  }
  return { width: 1, height: 1 };
}

export function invoicePdf(
  invoice: InvoicePdfData,
  logo?: Buffer,
  onFooter?: (top: number) => void,
) {
  const image = logo?.length ? logo : undefined;
  const dimensions = image ? jpegDimensions(image) : undefined;
  const pageStreams: string[] = [];
  let commands: string[] = [];
  let pageNumber = 0;
  let y = 0;
  const text = (
    value: string,
    x: number,
    at: number,
    size = 8,
    bold = false,
    color = '0.12 0.12 0.14',
  ) => {
    commands.push(
      `BT /${bold ? 'F2' : 'F1'} ${size} Tf ${color} rg ${x} ${at} Td (${escapePdf(value)}) Tj ET`,
    );
  };
  const line = (x1: number, y1: number, x2: number, y2: number, color = '0.84 0.85 0.87') => {
    commands.push(`${color} RG 0.6 w ${x1} ${y1} m ${x2} ${y2} l S`);
  };
  const drawShield = (x: number, bottom: number, size: number) => {
    if (!dimensions) return;
    const scale = Math.min(size / dimensions.width, size / dimensions.height);
    const width = dimensions.width * scale;
    const height = dimensions.height * scale;
    commands.push(
      `q ${width} 0 0 ${height} ${x + (size - width) / 2} ${bottom + (size - height) / 2} cm /Logo Do Q`,
    );
  };
  const startPage = (first: boolean) => {
    if (commands.length) pageStreams.push(commands.join('\n'));
    commands = [];
    pageNumber++;
    commands.push(
      '0.07 0.07 0.08 rg 0 792 595 50 re f',
      '0.78 0.06 0.18 rg 0 786 595 3 re f',
    );
    drawShield(38, 798, 38);
    text('VIRTUAL RAKSHA KAVACH', image ? 86 : 38, 820, 13, true, '0.98 0.98 0.99');
    text(
      invoice.businessHeader ??
        'Registered business address and contact details are not configured',
      image ? 86 : 38,
      804,
      7,
      false,
      '0.85 0.85 0.87',
    );
    if (!first) text(`${invoice.invoiceNumber}  |  continued`, 390, 820, 9, true, '0.98 0.98 0.99');
    line(38, 774, 557, 774, '0.78 0.06 0.18');
    line(38, 38, 557, 38);
    text(`${invoice.invoiceNumber}  |  Page ${pageNumber}`, 38, 23, 7, false, '0.38 0.38 0.41');
    if (invoice.status === 'VOID') text('VOID', 478, 802, 20, true, '1 0.8 0.8');
    if (first) {
      text(invoice.documentTitle ?? 'INVOICE', 38, 744, 20, true, '0.78 0.06 0.18');
      text(`${invoice.documentTitle === 'SUBSCRIPTION STATEMENT' ? 'Statement' : 'Invoice'} date  ${date(invoice.issuedAt)}`, 38, 720, 9);
      text(
        `${invoice.businessHeader ? 'Next due date' : 'Due date'}  ${date(invoice.dueAt)}`,
        38,
        704,
        9,
      );
      if (invoice.status === 'DRAFT')
        text('DRAFT - NOT ISSUED', 38, 686, 9, true, '0.78 0.06 0.18');
      text('BILL TO', 330, 744, 8, true, '0.78 0.06 0.18');
      if (invoice.customerSnapshot?.customerNumber)
        text(`Customer ID: ${invoice.customerSnapshot.customerNumber}`, 330, 735, 8, true);
      text((invoice.customerSnapshot?.displayName ?? 'Customer').toUpperCase(), 330, 720, 10, true);
      let customerY = 705;
      for (const value of [
        invoice.customerSnapshot?.shopName ? `Shop: ${invoice.customerSnapshot.shopName}` : null,
        invoice.customerSnapshot?.address,
        invoice.customerSnapshot?.gstin && `GSTIN: ${invoice.customerSnapshot.gstin}`,
        [invoice.customerSnapshot?.state, invoice.customerSnapshot?.stateCode]
          .filter(Boolean)
          .join(' - '),
        invoice.customerSnapshot?.email,
        invoice.customerSnapshot?.phone,
      ].filter((item): item is string => Boolean(item))) {
        for (const wrapped of wrap(value, 38).slice(0, 3)) {
          text(wrapped, 330, customerY, 8);
          customerY -= 11;
        }
      }
      if (customerY === 705) {
        text('Address and contact not provided', 330, 705, 8);
        customerY -= 11;
      }
      y = Math.min(invoice.status === 'DRAFT' ? 642 : 662, customerY - 15);
    } else {
      y = 742;
    }
    tableHeader();
  };
  const tableHeader = () => {
    const top = y;
    commands.push(`0.78 0.06 0.18 rg 38 ${top - 22} 519 22 re f`);
    const headers: Array<[string, number]> = [
      ['Item', 44],
      ['Description', 128],
      ['Qty', 272],
      ['Unit Price', 304],
      ['Discount', 374],
      ['Tax', 438],
      ['Amount', 493],
    ];
    for (const [label, x] of headers) text(label, x, top - 15, 7, true, '1 1 1');
    y = top - 22;
  };
  startPage(true);

  const startContinuedPage = () => startPage(false);
  const columns = [38, 123, 267, 300, 370, 434, 489, 557];
  for (const item of invoice.lines) {
    const description = wrap(item.descriptionSnapshot ?? '', 22);
    const chunks: string[][] = [];
    for (let index = 0; index < description.length; index += 4)
      chunks.push(description.slice(index, index + 4));
    if (!chunks.length) chunks.push(['']);
    for (const [chunkIndex, chunk] of chunks.entries()) {
      const rowHeight = Math.max(28, 12 + chunk.length * 9);
      if (y - rowHeight < 72) startContinuedPage();
      const top = y;
      line(38, top, 557, top);
      if (chunkIndex === 0) {
        text(item.nameSnapshot.slice(0, 20), 43, top - 13, 7, true);
        text(String(item.quantity), 276, top - 13, 7);
        text(money(item.unitPricePaise), 304, top - 13, 6);
        text(money(item.discountPaise ?? 0), 374, top - 13, 6);
        text(money(item.taxPaise ?? 0), 438, top - 13, 6);
        text(money(item.lineTotalPaise), 489, top - 13, 6, true);
        if (item.taxLabel) text(item.taxLabel.slice(0, 18), 438, top - 22, 5);
      } else {
        text(`${item.nameSnapshot.slice(0, 16)} (continued)`, 43, top - 13, 6);
      }
      chunk.forEach((value, index) => text(value.slice(0, 36), 128, top - 13 - index * 9, 6));
      for (const x of columns) line(x, top, x, top - rowHeight);
      line(38, top - rowHeight, 557, top - rowHeight);
      y = top - rowHeight;
    }
  }

  const paid = invoice.paidPaise ?? 0;
  const due = invoice.outstandingPaise ?? Math.max(0, invoice.totalPaise - paid);
  const paymentStatus = invoice.paymentStatus ?? invoicePaymentStatus(paid, due);
  const summaryLines: Array<[string, string]> = [
    ['Subtotal', money(invoice.subtotalPaise)],
    ['Discount', `- ${money(invoice.discountPaise)}`],
    [
      'Taxable amount',
      money(invoice.taxablePaise ?? invoice.subtotalPaise - invoice.discountPaise),
    ],
    ...(invoice.taxPaise > 0
      ? [
          [
            invoice.taxLabel ? `Configured tax (${invoice.taxLabel})` : 'Configured tax',
            money(invoice.taxPaise),
          ] as [string, string],
        ]
      : []),
    ['Grand total', money(invoice.totalPaise)],
    ['Amount paid', money(paid)],
    ['Balance due', money(due)],
  ];
  const summaryHeight = 18 * summaryLines.length + 18;
  if (y - summaryHeight < 150) startContinuedPage();
  if (paymentStatus === 'PAID' && paid > 0 && due === 0 && invoice.settlement) {
    const settlement = invoice.settlement;
    commands.push(`0.10 0.42 0.28 RG 1.2 w 38 ${y - 35} 165 24 re S`);
    text('PAID IN FULL', 48, y - 28, 12, true, '0.10 0.42 0.28');
    const dateAndMethod = `Final payment: ${date(settlement.receivedAt)} | ${settlement.method.replaceAll('_', ' ')}`;
    const paymentLines = [
      dateAndMethod,
      ...(settlement.reference ? [`Reference / UTR: ${settlement.reference}`] : []),
      `Verified by: ${settlement.verifier}`,
      `Verification date: ${date(settlement.verifiedAt)}`,
    ].flatMap((value) => wrap(value.replace(/(\S{50})(?=\S)/g, '$1 '), 50));
    paymentLines.forEach((value, index) => text(value, 38, y - 48 - index * 9, 7));
  }
  let summaryY = y - 18;
  for (const [label, amount] of summaryLines) {
    const isTotal = label === 'Grand total' || label === 'Balance due';
    if (isTotal) line(365, summaryY + 8, 557, summaryY + 8, '0.78 0.06 0.18');
    text(label, 370, summaryY, isTotal ? 9 : 8, isTotal, isTotal ? '0.78 0.06 0.18' : undefined);
    text(amount, 480, summaryY, isTotal ? 9 : 8, isTotal, isTotal ? '0.78 0.06 0.18' : undefined);
    summaryY -= 18;
  }
  y = summaryY - 5;
  if (y - 28 < 72) startContinuedPage();
  text(`Amount in words: ${amountInWords(invoice.totalPaise)}`, 38, y, 8, true);
  y -= 18;
  text(`PAYMENT STATUS: ${paymentStatus.replaceAll('_', ' ')}`, 38, y, 9, true, '0.78 0.06 0.18');
  y -= 18;
  const details = [
    ['PAYMENT INSTRUCTIONS', invoice.paymentInstructions],
    ['PAYMENT TERMS', invoice.paymentTerms],
    ['NOTES', invoice.notes],
  ] as const;
  for (const [heading, value] of details) {
    if (!value) continue;
    const lines = wrap(value, 88);
    if (y < 92) startContinuedPage();
    text(heading, 38, y, 8, true, '0.78 0.06 0.18');
    y -= 13;
    for (const valueLine of lines) {
      if (y < 55) startContinuedPage();
      text(valueLine, 38, y, 8);
      y -= 10;
    }
    y -= 5;
  }
  if (y < 126) startContinuedPage();
  line(38, y - 19, 198, y - 19);
  text('Customer signature', 38, y - 33, 8, true);
  text('Authorized Signature', 430, y - 70, 8, true);
  onFooter?.(842 - y + 86);
  pageStreams.push(commands.join('\n'));

  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Kids [${pageStreams.map((_, index) => `${(image ? 6 : 5) + index * 2} 0 R`).join(' ')}] /Count ${pageStreams.length} >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>',
  ];
  let imageObjectId: number | undefined;
  if (image && dimensions) {
    imageObjectId = 5;
    objects.push(
      `<< /Type /XObject /Subtype /Image /Width ${dimensions.width} /Height ${dimensions.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${image.length} >>\nstream\n${image.toString('binary')}\nendstream`,
    );
  }
  const pageStart = image ? 6 : 5;
  pageStreams.forEach((stream, index) => {
    const pageId = pageStart + index * 2;
    const content = stream;
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R /F2 4 0 R >>${imageObjectId ? ` /XObject << /Logo ${imageObjectId} 0 R >>` : ''} >> /Contents ${pageId + 1} 0 R >>`,
      `<< /Length ${Buffer.byteLength(content, 'binary')} >>\nstream\n${content}\nendstream`,
    );
  });
  let pdf = '%PDF-1.4\n';
  const offsets = [0];
  for (let index = 0; index < objects.length; index++) {
    offsets.push(Buffer.byteLength(pdf, 'binary'));
    pdf += `${index + 1} 0 obj\n${objects[index]}\nendobj\n`;
  }
  const xref = Buffer.byteLength(pdf, 'binary');
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets.slice(1)) pdf += `${String(offset).padStart(10, '0')} 00000 n \n`;
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return Buffer.from(pdf, 'binary');
}
