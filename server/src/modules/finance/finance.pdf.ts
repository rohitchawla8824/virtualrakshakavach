function escapePdf(text: string) {
  return text.replace(/[^\x20-\x7e]/g, '?').replace(/([\\()])/g, '\\$1');
}

function jpegDimensions(image: Buffer) {
  for (let index = 2; index < image.length - 9;) {
    if (image[index] !== 0xff) {
      index++;
      continue;
    }
    const marker = image[index + 1];
    const length = image.readUInt16BE(index + 2);
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      return { width: image.readUInt16BE(index + 7), height: image.readUInt16BE(index + 5) };
    }
    if (length < 2) break;
    index += length + 2;
  }
  return { width: 1, height: 1 };
}

export function textPdf(lines: string[], logo?: Buffer) {
  const wrapped = lines.flatMap((line) => {
    if (!line) return [''];
    const chunks: string[] = [];
    let remaining = line;
    while (remaining.length > 92) {
      let splitAt = remaining.lastIndexOf(' ', 92);
      if (splitAt < 30) splitAt = 92;
      chunks.push(remaining.slice(0, splitAt));
      remaining = remaining.slice(splitAt).trimStart();
    }
    chunks.push(remaining);
    return chunks;
  });
  const pages = Array.from({ length: Math.max(1, Math.ceil(wrapped.length / 45)) }, (_, index) =>
    wrapped.slice(index * 45, (index + 1) * 45),
  );
  const image = logo?.length ? logo : undefined;
  const dimensions = image ? jpegDimensions(image) : undefined;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Kids [${pages.map((_, index) => `${(image ? 6 : 5) + index * 2} 0 R`).join(' ')}] /Count ${pages.length} >>`,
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
  for (let index = 0; index < pages.length; index++) {
    const pageId = pageStart + index * 2;
    const streamId = pageId + 1;
    const header = [
      'q 595 0 0 66 0 776 cm',
      '0.07 0.07 0.08 rg 0 0 1 1 re f',
      'Q',
      '1 0.06 0.18 rg 0 772 595 4 re f',
      ...(imageObjectId
        ? ['q 48 0 0 48 38 790 cm /Logo Do Q']
        : ['0.78 0.06 0.18 rg 40 790 42 42 re f']),
      'BT /F2 15 Tf 0.98 0.98 0.99 rg 96 814 Td (VIRTUAL RAKSHA KAVACH) Tj ET',
      'BT /F1 8 Tf 0.35 0.35 0.38 rg 96 800 Td (Business management, reimagined) Tj ET',
      '0.82 0.82 0.84 RG 38 760 m 557 760 l S',
      'BT /F1 8 Tf 0.38 0.38 0.41 rg 38 744 Td (Address: Business address to be configured) Tj ET',
      'BT /F1 8 Tf 0.38 0.38 0.41 rg 38 731 Td (GSTIN: Not provided     Phone: Not provided     Email: Not provided) Tj ET',
      '0.82 0.82 0.84 RG 38 718 m 557 718 l S',
    ];
    let y = 696;
    const body: string[] = [];
    for (const [lineIndex, line] of pages[index].entries()) {
      if (!line) {
        y -= 7;
        continue;
      }
      if (lineIndex === 0 && index === 0) {
        body.push(`BT /F2 16 Tf 0.78 0.06 0.18 rg 38 ${y} Td (${escapePdf(line)}) Tj ET`);
        y -= 24;
      } else if (/^(BILL TO|ITEMS|PAYMENT DETAILS|Allocations:)$/.test(line)) {
        body.push(`BT /F2 9 Tf 0.78 0.06 0.18 rg 38 ${y} Td (${escapePdf(line)}) Tj ET`);
        y -= 16;
      } else if (/^-{8,}$/.test(line)) {
        body.push(`0.82 0.82 0.84 RG 38 ${y + 5} m 557 ${y + 5} l S`);
        y -= 8;
      } else {
        body.push(`BT /F1 10 Tf 0.12 0.12 0.14 rg 38 ${y} Td (${escapePdf(line)}) Tj ET`);
        y -= 14;
      }
    }
    body.push(
      '0.82 0.82 0.84 RG 38 38 m 557 38 l S',
      `BT /F1 8 Tf 0.38 0.38 0.41 rg 38 24 Td (Virtual Raksha Kavach  |  Page ${index + 1} of ${pages.length}) Tj ET`,
    );
    const content = [...header, ...body].join('\n');
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R /F2 4 0 R >>${imageObjectId ? ` /XObject << /Logo ${imageObjectId} 0 R >>` : ''} >> /Contents ${streamId} 0 R >>`,
      `<< /Length ${Buffer.byteLength(content, 'binary')} >>\nstream\n${content}\nendstream`,
    );
  }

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

type PaymentReceiptPdfData = {
  receiptNumber: string;
  subscriptionStatementNumber?: string;
  customer: {
    customerNumber?: string;
    displayName: string;
    shopName?: string;
    address?: string;
  };
  payment: {
    amountPaise: number;
    method: string;
    reference?: string;
    receivedAt: Date;
    status: string;
    verificationStatus: string;
    verifiedAt?: Date;
    verifiedByName: string;
    verifiedByRole: string;
  };
  allocations: Array<{
    invoiceNumber?: string;
    amountPaise: number;
    previousOutstandingPaise?: number;
    remainingOutstandingPaise?: number;
  }>;
};

const receiptMoney = (paise: number) => {
  const amount = BigInt(paise);
  return `INR ${new Intl.NumberFormat('en-IN').format(amount / 100n)}.${String(amount % 100n).padStart(2, '0')}`;
};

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

function receiptAmountInWords(paise: number) {
  const amount = BigInt(paise);
  let rupees = amount / 100n;
  const paisePart = Number(amount % 100n);
  const labels = ['', 'Thousand', 'Lakh', 'Crore', 'Arab', 'Kharab', 'Neel', 'Padma', 'Shankh'];
  const groups: number[] = [];
  groups.push(Number(rupees % 1_000n));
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
  const words = `${rupeeWords || 'Zero'} Rupees`;
  return `${words}${paisePart ? ` and ${wordsBelowThousand(paisePart)} Paise` : ''} Only`;
}

function wrapReceiptText(value: string, width: number) {
  const lines: string[] = [];
  let line = '';
  for (const word of value.split(/\s+/).filter(Boolean)) {
    if (word.length > width) {
      if (line) {
        lines.push(line);
        line = '';
      }
      for (let index = 0; index < word.length; index += width)
        lines.push(word.slice(index, index + width));
    } else if (line && `${line} ${word}`.length > width) {
      lines.push(line);
      line = word;
    } else {
      line = line ? `${line} ${word}` : word;
    }
  }
  if (line) lines.push(line);
  return lines.length ? lines : [''];
}

export function paymentReceiptPdf(receipt: PaymentReceiptPdfData, logo?: Buffer) {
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
  const rightText = (value: string, right: number, at: number, size = 8, bold = false) => {
    text(value, right - value.length * size * 0.52, at, size, bold);
  };
  const line = (x1: number, y1: number, x2: number, y2: number, color = '0.84 0.85 0.87') => {
    commands.push(`${color} RG 0.6 w ${x1} ${y1} m ${x2} ${y2} l S`);
  };
  const finishPage = () => {
    if (!commands.length) return;
    line(38, 38, 557, 38);
    text(
      `Virtual Raksha Kavach | ${receipt.receiptNumber} | Page ${pageNumber}`,
      38,
      23,
      7,
      false,
      '0.38 0.38 0.41',
    );
    pageStreams.push(commands.join('\n'));
    commands = [];
  };
  const startPage = (continued = false) => {
    finishPage();
    pageNumber++;
    commands = [
      '0.07 0.07 0.08 rg 0 778 595 64 re f',
      '0.78 0.06 0.18 rg 0 774 595 4 re f',
      ...(image && dimensions
        ? (() => {
            const scale = Math.min(42 / dimensions.width, 42 / dimensions.height);
            const width = dimensions.width * scale;
            const height = dimensions.height * scale;
            return [
              `q ${width} 0 0 ${height} ${38 + (42 - width) / 2} ${789 + (42 - height) / 2} cm /Logo Do Q`,
            ];
          })()
        : []),
    ];
    text('VIRTUAL RAKSHA KAVACH', image ? 92 : 38, 815, 13, true, '0.98 0.98 0.99');
    text(
      'Registered business and contact details are not configured',
      image ? 92 : 38,
      799,
      7,
      false,
      '0.85 0.85 0.87',
    );
    if (continued) text(`${receipt.receiptNumber} | continued`, 390, 784, 7, false, '0.9 0.9 0.92');
    y = 752;
  };
  const ensureSpace = (height: number) => {
    if (y - height < 78) startPage(true);
  };
  const amountWords = receiptAmountInWords(receipt.payment.amountPaise);
  const customerLines = [
    `Name: ${receipt.customer.displayName.toUpperCase()}`,
    `Customer ID: ${receipt.customer.customerNumber ?? 'Not available'}`,
    ...(receipt.customer.shopName ? [`Shop: ${receipt.customer.shopName}`] : []),
    ...(receipt.customer.address
      ? wrapReceiptText(`Address: ${receipt.customer.address}`, 50)
      : ['Address: Not provided']),
  ].flatMap((value) => wrapReceiptText(value, 50));
  const paymentLines = [
    `Received: ${new Intl.DateTimeFormat('en-IN', {
      dateStyle: 'medium',
      timeStyle: 'short',
      timeZone: 'Asia/Kolkata',
    }).format(receipt.payment.receivedAt)}`,
    `Method: ${receipt.payment.method.replaceAll('_', ' ')}`,
    `Reference: ${receipt.payment.reference ?? 'Not provided'}`,
    `Verification: ${receipt.payment.verificationStatus}`,
    `Verified by: ${receipt.payment.verifiedByName} (${receipt.payment.verifiedByRole})`,
    ...(receipt.payment.verifiedAt
      ? [
          `Verified at: ${new Intl.DateTimeFormat('en-IN', {
            dateStyle: 'medium',
            timeStyle: 'short',
            timeZone: 'Asia/Kolkata',
          }).format(receipt.payment.verifiedAt)}`,
        ]
      : []),
  ].flatMap((value) => wrapReceiptText(value, 43));

  startPage();
  text('PAYMENT RECEIPT', 38, y, 20, true, '0.78 0.06 0.18');
  rightText(`Receipt no: ${receipt.receiptNumber}`, 557, y + 1, 8, true);
  y -= 18;
  text('Payment receipt - not a tax invoice', 38, y, 8, false, '0.38 0.38 0.41');
  if (receipt.subscriptionStatementNumber) {
    y -= 13;
    text(`Subscription statement: ${receipt.subscriptionStatementNumber}`, 38, y, 8);
  }
  y -= 20;

  const cardTop = y;
  const cardHeight = Math.max(customerLines.length, paymentLines.length) * 13 + 36;
  commands.push(
    `0.97 0.97 0.98 rg 38 ${cardTop - cardHeight} 252 ${cardHeight} re f`,
    `0.84 0.85 0.87 RG 0.6 w 38 ${cardTop - cardHeight} 252 ${cardHeight} re S`,
    `0.97 0.97 0.98 rg 305 ${cardTop - cardHeight} 252 ${cardHeight} re f`,
    `0.84 0.85 0.87 RG 0.6 w 305 ${cardTop - cardHeight} 252 ${cardHeight} re S`,
  );
  text('CUSTOMER DETAILS', 48, cardTop - 16, 8, true, '0.78 0.06 0.18');
  text('PAYMENT DETAILS', 315, cardTop - 16, 8, true, '0.78 0.06 0.18');
  customerLines.forEach((value, index) => text(value, 48, cardTop - 33 - index * 13, 7));
  paymentLines.forEach((value, index) => text(value, 315, cardTop - 33 - index * 13, 7));
  y = cardTop - cardHeight - 22;

  const allocationHeader = () => {
    text('INVOICE ALLOCATION', 38, y, 8, true, '0.78 0.06 0.18');
    y -= 14;
    commands.push(`0.07 0.07 0.08 rg 38 ${y - 20} 519 20 re f`);
    text('Invoice', 44, y - 13, 7, true, '1 1 1');
    text('Allocated', 163, y - 13, 7, true, '1 1 1');
    text('Previous due', 266, y - 13, 7, true, '1 1 1');
    text('Remaining due', 418, y - 13, 7, true, '1 1 1');
    y -= 20;
  };
  allocationHeader();
  if (!receipt.allocations.length) {
    ensureSpace(28);
    text('No invoice allocation - amount retained as customer advance.', 44, y - 14, 8);
    y -= 28;
  } else {
    for (const allocation of receipt.allocations) {
      if (y - 28 < 78) {
        startPage(true);
        allocationHeader();
      }
      const top = y;
      line(38, top, 557, top);
      text((allocation.invoiceNumber ?? 'Invoice').slice(0, 30), 44, top - 17, 7, true);
      rightText(receiptMoney(allocation.amountPaise), 247, top - 17, 6, true);
      rightText(
        allocation.previousOutstandingPaise === undefined
          ? 'Not captured'
          : receiptMoney(allocation.previousOutstandingPaise),
        390,
        top - 17,
        6,
      );
      rightText(
        allocation.remainingOutstandingPaise === undefined
          ? 'Not captured'
          : receiptMoney(allocation.remainingOutstandingPaise),
        552,
        top - 17,
        6,
      );
      line(38, top - 28, 557, top - 28);
      y = top - 28;
    }
  }

  ensureSpace(88);
  y -= 12;
  line(315, y, 557, y, '0.78 0.06 0.18');
  text('AMOUNT RECEIVED', 322, y - 17, 9, true, '0.78 0.06 0.18');
  rightText(receiptMoney(receipt.payment.amountPaise), 550, y - 17, 9, true);
  y -= 35;
  text('AMOUNT IN WORDS', 38, y, 7, true, '0.38 0.38 0.41');
  const amountWordLines = wrapReceiptText(amountWords, 95);
  amountWordLines.forEach((value, index) => text(value, 38, y - 13 - index * 10, 8, true));
  y -= 18 + amountWordLines.length * 10;
  ensureSpace(55);
  line(390, y - 8, 550, y - 8);
  text('Authorized verification', 396, y - 22, 8, true);
  text(receipt.payment.verifiedByName, 396, y - 35, 7);
  text(receipt.payment.verifiedByRole, 396, y - 47, 7);
  finishPage();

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
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R /F2 4 0 R >>${imageObjectId ? ` /XObject << /Logo ${imageObjectId} 0 R >>` : ''} >> /Contents ${pageId + 1} 0 R >>`,
      `<< /Length ${Buffer.byteLength(stream, 'binary')} >>\nstream\n${stream}\nendstream`,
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
