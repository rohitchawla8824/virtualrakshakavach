import PDFKit from 'pdfkit';
import { PDFDocument } from 'pdf-lib';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';

const require = createRequire(import.meta.url);
const hindiFont =
  require.resolve('@fontsource/noto-sans-devanagari/files/noto-sans-devanagari-devanagari-400-normal.woff');

// The original invoice supplies its last-page cursor in top-down A4 points.
export async function finishCustomerInvoice(
  base: Buffer,
  top: number,
  terms: string[],
  invoiceNumber: string,
  business?: {
    bank?: string | null;
    branch?: string | null;
    account?: string | null;
    ifsc?: string | null;
  } | null,
  isVoid = false,
) {
  const output = await PDFDocument.load(base);
  const sealPage = output.getPages().at(-1)!;
  const seal = await output.embedPng(
    await readFile(resolve('client/public/images/vrk-authorized-seal.png')),
  );
  const sealSize = seal.scaleToFit(106, 68);
  sealPage.drawImage(seal, {
    ...sealSize,
    x: 470 - sealSize.width / 2,
    y: sealPage.getHeight() - top + 23,
  });
  if (!terms.length) return Buffer.from(await output.save());

  const overlay = new PDFKit({ size: [595, 842], margin: 0, autoFirstPage: false });
  const chunks: Buffer[] = [];
  const bytes = new Promise<Buffer>((resolveBytes, reject) => {
    overlay.on('data', (chunk) => chunks.push(chunk));
    overlay.on('end', () => resolveBytes(Buffer.concat(chunks)));
    overlay.on('error', reject);
  });
  const useLastPage = top <= 714;
  let y = top;
  let additionalPages = 0;
  function startPage() {
    overlay.addPage();
    additionalPages++;
    overlay.rect(0, 0, 595, 50).fill('#121215');
    overlay
      .fillColor('white')
      .font('Helvetica-Bold')
      .fontSize(13)
      .text('VIRTUAL RAKSHA KAVACH', 38, 18);
    overlay.fontSize(8).text(invoiceNumber, 365, 21);
    if (isVoid) overlay.fillColor('#fca5a5').fontSize(13).text('VOID', 510, 18);
    overlay.rect(0, 53, 595, 3).fill('#c7102e');
    overlay
      .fillColor('#61636a')
      .font('Helvetica')
      .fontSize(7)
      .text(invoiceNumber + '  |  Page ' + (output.getPageCount() + additionalPages), 38, 812);
    y = 72;
  }
  if (useLastPage) overlay.addPage();
  else startPage();
  overlay.fillColor('#c7102e').font('Helvetica-Bold').fontSize(9).text('BANK DETAILS', 38, y);
  overlay
    .fillColor('#202024')
    .font('Helvetica')
    .fontSize(9)
    .text([business?.bank, business?.branch].filter(Boolean).join('  |  '), 38, y + 17)
    .text(
      [
        business?.account && 'Account No. ' + business.account,
        business?.ifsc && 'IFSC ' + business.ifsc,
      ]
        .filter(Boolean)
        .join('  |  '),
      38,
      y + 32,
    );
  if (isVoid) {
    overlay.fillColor('#b91c1c').font('Helvetica-Bold').fontSize(11).text('DO NOT PAY', 476, y + 18);
  } else {
    overlay.image(resolve('client/public/images/virtual-raksha-kavach-upi-qr.png'), 476, y, { fit: [78, 78] });
  }
  y += 80;
  if (y > 744) startPage();
  overlay.font(hindiFont).fontSize(11).fillColor('#c7102e').text('नियम एवं शर्तें', 38, y);
  y = overlay.y + 3;
  for (const term of terms) {
    let x = 38;
    overlay.fontSize(8);
    for (const word of term.split(/\s+/u)) {
      const runs = word.match(/(?:[\x21-\x7e]+)|(?:[^\x21-\x7e]+)/gu) ?? [];
      const font = (run: string) => (/^[\x21-\x7e]+$/.test(run) ? 'Helvetica' : hindiFont);
      const width = runs.reduce((sum, run) => sum + overlay.font(font(run)).widthOfString(run), 0);
      if (x + width > 557) {
        x = 38;
        y += 11.5;
      }
      if (y > 780) {
        startPage();
        overlay.fontSize(8);
      }
      for (const run of runs) {
        overlay.fillColor('#202024').font(font(run)).text(run, x, y, { lineBreak: false });
        x += overlay.widthOfString(run);
      }
      x += 2;
    }
    y += 14;
  }
  overlay.end();
  const layers = await output.embedPdf(
    await bytes,
    Array.from({ length: additionalPages + Number(useLastPage) }, (_, i) => i),
  );
  layers.forEach((layer, index) => {
    const page =
      index === 0 && useLastPage ? output.getPages().at(-1)! : output.addPage([595, 842]);
    page.drawPage(layer);
  });
  if (output.getPageCount() === 1) return Buffer.from(await output.save());

  // Unusually long item lists still print on a single physical A4 sheet.
  const sheet = await PDFDocument.create();
  const page = sheet.addPage([595, 842]);
  const pages = await sheet.embedPages(output.getPages());
  const columns = Math.ceil(Math.sqrt(pages.length));
  const rows = Math.ceil(pages.length / columns);
  const scale = Math.min(1 / columns, 1 / rows);
  pages.forEach((part, index) => {
    page.drawPage(part, {
      x: (index % columns) * 595 / columns,
      y: 842 - (Math.floor(index / columns) + 1) * 842 / rows,
      xScale: scale, yScale: scale,
    });
  });
  return Buffer.from(await sheet.save());
}
