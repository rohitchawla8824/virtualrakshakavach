import type { Response } from 'express';
import PDFDocument from 'pdfkit';
import ExcelJS from 'exceljs';
export async function exportRows(
  res: Response,
  format: 'csv' | 'xlsx' | 'pdf',
  source: string,
  from: string,
  to: string,
  rows: Record<string, unknown>[],
) {
  const keys = [...new Set(rows.flatMap((row) => Object.keys(row)))].filter((k) => k !== '_id');
  const header = keys.map((k) =>
    k
      .replace('Paise', 'INR')
      .replace(/([a-z])([A-Z])/g, '$1 $2')
      .toUpperCase(),
  );
  const lines = rows.map((row) =>
    keys.map((k) => {
      const v = row[k];
      if (v == null) return '';
      if (v instanceof Date) return v.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' });
      if (k.endsWith('Paise')) return (Number(v) / 100).toFixed(2);
      return Array.isArray(v) ? JSON.stringify(v) : String(v);
    }),
  );
  res.attachment('VRK-' + source + '-' + from + '-' + to + '.' + format);
  if (format === 'csv') {
    const quote = (v: string) =>
      '"' + (/^[=+@\s-]/.test(v) ? "'" : '') + v.replaceAll('"', '""') + '"';
    res
      .type('text/csv')
      .send('\ufeff' + [header, ...lines].map((line) => line.map(quote).join(',')).join('\r\n'));
    return;
  }
  if (format === 'xlsx') {
    const book = new ExcelJS.Workbook(),
      sheet = book.addWorksheet(source, { views: [{ state: 'frozen', ySplit: 1 }] });
    sheet.addRow(header).font = { bold: true, color: { argb: 'FFB91C1C' } };
    sheet.addRows(
      lines.map((line) => line.map((v, i) => (keys[i].endsWith('Paise') && v ? Number(v) : v))),
    );
    sheet.columns.forEach((c) => {
      c.width = 26;
    });
    await book.xlsx.write(res);
    res.end();
    return;
  }
  const pdf = new PDFDocument({ size: 'A4', margin: 38 });
  pdf.pipe(res);
  const title = () => {
    pdf
      .fillColor('#B91C1C')
      .font('Helvetica-Bold')
      .fontSize(15)
      .text('VIRTUAL RAKSHA KAVACH   /   ' + source.toUpperCase())
      .fontSize(10)
      .fillColor('#262626')
      .text(from + '  -  ' + to + '   |   IST     /     ' + rows.length + ' records')
      .moveDown();
  };
  title();
  lines.forEach((line, i) => {
    if (pdf.y > 580) {
      pdf.addPage();
      title();
    }
    pdf
      .fillColor('#991B1B')
      .fontSize(11)
      .text('Record ' + (i + 1))
      .fillColor('#171717')
      .fontSize(9);
    line.forEach((v, j) => {
      if (v) pdf.text(header[j] + '    ' + v, { width: 510, lineGap: 2 });
    });
    pdf.moveDown();
  });
  pdf.end();
}
