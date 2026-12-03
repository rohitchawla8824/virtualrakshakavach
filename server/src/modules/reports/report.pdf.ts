import PDFDocument from 'pdfkit';

type ReportRow = Record<string, unknown>;

type ReportPdfOptions = {
  title: string;
  period: string;
  generated: string;
  total: number;
  summary?: ReportRow | ReportRow[];
  items: ReportRow[];
  logo?: Buffer;
  formatValue: (key: string, value: unknown) => string;
};

const ink = '#202127';
const muted = '#5D626E';
const red = '#BC1235';
const margin = 36;
const hiddenColumns = new Set(['_id', 'id', 'deduplicationKey', 'message']);

function label(key: string) {
  const text = key
    .replace(/Paise$/, '')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replaceAll('_', ' ');
  return text.charAt(0).toUpperCase() + text.slice(1).replace(/\bId\b/g, 'ID');
}

export async function renderReportPdf(options: ReportPdfOptions) {
  const pdf = new PDFDocument({ size: 'A4', layout: 'landscape', margin: 0, bufferPages: true });
  const chunks: Buffer[] = [];
  const output = new Promise<Buffer>((resolve, reject) => {
    pdf.on('data', (chunk: Buffer) => chunks.push(chunk));
    pdf.on('error', reject);
    pdf.on('end', () => resolve(Buffer.concat(chunks)));
  });
  const width = pdf.page.width - 2 * margin;
  const bottom = pdf.page.height - 43;
  let y = 0;

  function header() {
    pdf.rect(0, 0, pdf.page.width, 75).fill('#17181C');
    pdf.rect(0, 75, pdf.page.width, 3).fill(red);
    if (options.logo) pdf.image(options.logo, margin, 18, { fit: [38, 38] });
    const left = margin + (options.logo ? 52 : 0);
    pdf
      .fillColor('#FFFFFF')
      .font('Helvetica-Bold')
      .fontSize(9)
      .text('VIRTUAL RAKSHA KAVACH', left, 19, { lineBreak: false });
    pdf.fontSize(23).text(options.title, left, 35, { lineBreak: false });
    pdf
      .fillColor(muted)
      .font('Helvetica')
      .fontSize(9)
      .text(options.period, margin, 95, { width: width * 0.68 });
    pdf.text('Generated ' + options.generated, margin, 95, { width, align: 'right' });
    y = 125;
  }

  function section(title: string) {
    pdf.fillColor(red).font('Helvetica-Bold').fontSize(12).text(title, margin, y);
    y += 22;
  }

  function table(title: string, rows: ReportRow[]) {
    const keys = [...new Set(rows.flatMap((row) => Object.keys(row)))].filter(
      (key) => !hiddenColumns.has(key),
    );
    const weights = keys.map((key) => (/name|customer|product|description/i.test(key) ? 1.45 : 1));
    const weight = weights.reduce((sum, value) => sum + value, 0);
    const widths = weights.map((value) => (width * value) / weight);

    function cells(values: string[], height: number, heading: boolean, striped = false) {
      pdf
        .rect(margin, y, width, height)
        .fill(heading ? '#262932' : striped ? '#F2F4F7' : '#FFFFFF');
      pdf.font(heading ? 'Helvetica-Bold' : 'Helvetica').fontSize(heading ? 8.5 : 9);
      pdf.fillColor(heading ? '#FFFFFF' : ink);
      let x = margin;
      values.forEach((value, index) => {
        pdf.text(value, x + 7, y + 7, {
          width: widths[index] - 14,
          height: height - 12,
          ellipsis: true,
          align: keys[index].endsWith('Paise') ? 'right' : 'left',
        });
        x += widths[index];
      });
      y += height;
    }

    if (y + 78 > bottom) {
      pdf.addPage();
      header();
    }
    section(title);
    if (!rows.length || !keys.length) {
      pdf
        .fillColor(muted)
        .font('Helvetica')
        .fontSize(10)
        .text('No records for the selected period.', margin, y);
      y += 28;
      return;
    }
    pdf.font('Helvetica-Bold').fontSize(8.5);
    const headings = keys.map(label);
    const headingHeight =
      14 +
      Math.max(
        ...headings.map((value, index) => pdf.heightOfString(value, { width: widths[index] - 14 })),
      );
    cells(headings, headingHeight, true);
    rows.forEach((row, index) => {
      const values = keys.map((key) => options.formatValue(key, row[key]));
      pdf.font('Helvetica').fontSize(9);
      const height = Math.min(
        125,
        Math.max(
          26,
          14 +
            Math.max(
              ...values.map((value, column) =>
                pdf.heightOfString(value, { width: widths[column] - 14 }),
              ),
            ),
        ),
      );
      if (y + height > bottom) {
        pdf.addPage();
        header();
        section(title + ' (continued)');
        cells(headings, headingHeight, true);
      }
      cells(values, height, false, index % 2 === 1);
    });
    y += 22;
  }

  header();
  if (Array.isArray(options.summary) && options.summary.length) {
    table('Summary', options.summary);
  } else if (options.summary && !Array.isArray(options.summary)) {
    const metrics = Object.entries(options.summary);
    section('Summary');
    const cardWidth = (width - 36) / 4;
    for (let index = 0; index < metrics.length; index += 4) {
      if (y + 70 > bottom) {
        pdf.addPage();
        header();
        section('Summary (continued)');
      }
      metrics.slice(index, index + 4).forEach(([key, value], col) => {
        const x = margin + col * (cardWidth + 12);
        pdf.roundedRect(x, y, cardWidth, 55, 5).fill('#F2F4F7');
        pdf
          .fillColor(muted)
          .font('Helvetica-Bold')
          .fontSize(9)
          .text(label(key), x + 10, y + 9, { width: cardWidth - 20 });
        pdf
          .fillColor(ink)
          .fontSize(13)
          .text(options.formatValue(key, value), x + 10, y + 29, {
            width: cardWidth - 20,
            height: 19,
            ellipsis: true,
          });
      });
      y += 68;
    }
    y += 8;
  }
  const tally = options.items.length + ' of ' + options.total + ' records';
  table('Report details  |  ' + tally, options.items);

  const range = pdf.bufferedPageRange();
  for (let index = 0; index < range.count; index++) {
    pdf.switchToPage(range.start + index);
    const foot = pdf.page.height - 28;
    pdf
      .moveTo(margin, foot - 8)
      .lineTo(margin + width, foot - 8)
      .stroke('#D7D9DF');
    pdf
      .fillColor(muted)
      .font('Helvetica')
      .fontSize(8)
      .text('VIRTUAL RAKSHA KAVACH  /  ADMIN REPORTS', margin, foot, { lineBreak: false });
    pdf.text('Page ' + (index + 1) + ' of ' + range.count, margin, foot, { width, align: 'right' });
  }
  pdf.end();
  return output;
}
