function escapePdf(text: string) {
  return text.replace(/[^\x20-\x7e]/g, '?').replace(/([\\()])/g, '\\$1');
}

function jpegDimensions(image: Buffer) {
  for (let index = 2; index < image.length - 9; ) {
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
