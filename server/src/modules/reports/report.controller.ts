import type { RequestHandler } from 'express';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { renderReportPdf } from './report.pdf.js';
import { getReport, type ReportId } from './report.service.js';

const reportTitles: Record<ReportId, string> = {
  collections: 'Collections report',
  outstanding: 'Outstanding balances report',
  'overdue-invoices': 'Overdue invoices report',
  'product-sales': 'Product sales report',
  subscriptions: 'Subscriptions report',
  'employee-performance': 'Employee collections report',
  refunds: 'Refunds report',
  'notification-delivery': 'Notification delivery report',
  referrals: 'Customer referral report',
};

function csvValue(value: unknown) {
  const text =
    value === null || value === undefined
      ? ''
      : typeof value === 'object'
        ? JSON.stringify(value)
        : String(value);
  const safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
  return `"${safe.replaceAll('"', '""')}"`;
}

function readableValue(key: string, value: unknown) {
  if (value === undefined || value === null || value === '') return '—';
  if (key.toLowerCase().endsWith('paise') || key === 'amountPaise' || key === 'totalPaise') {
    try {
      const amount = BigInt(String(value));
      const sign = amount < 0n ? '-' : '';
      const absolute = amount < 0n ? -amount : amount;
      return `INR ${sign}${new Intl.NumberFormat('en-IN').format(absolute / 100n)}.${String(absolute % 100n).padStart(2, '0')}`;
    } catch {
      return String(value);
    }
  }
  if (value instanceof Date)
    return new Intl.DateTimeFormat('en-IN', {
      dateStyle: 'medium',
      timeZone: 'Asia/Kolkata',
    }).format(value);
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>;
    return String(record.displayName ?? record.name ?? record.invoiceNumber ?? '—');
  }
  return String(value);
}

async function reportLogo() {
  try {
    return await readFile(resolve(process.cwd(), 'client', 'public', 'virtuallogo.jpeg'));
  } catch {
    return undefined;
  }
}

export const reportController: RequestHandler = async (request, response) => {
  const reportId = request.params.reportId as ReportId;
  const format = request.query.format;
  const data = await getReport(
    reportId,
    {
      ...request.query,
      ...(format === 'csv' ? { page: 1, limit: 10_000 } : {}),
      ...(format === 'pdf' ? { page: 1, limit: 500 } : {}),
    } as never,
    request.auth!,
  );
  if (format === 'csv') {
    const body = data as { items?: unknown[]; summary?: unknown };
    const rows = body.items?.length ? body.items : body.summary ? [body.summary] : [];
    const columns = [...new Set(rows.flatMap((row) => Object.keys(row as object)))];
    const csv = [
      columns.map(csvValue).join(','),
      ...rows.map((row) =>
        columns.map((column) => csvValue((row as Record<string, unknown>)[column])).join(','),
      ),
    ].join('\r\n');
    response
      .status(200)
      .setHeader('Content-Type', 'text/csv; charset=utf-8')
      .setHeader(
        'Content-Disposition',
        `attachment; filename="vrk-${reportId}-${new Date().toISOString().slice(0, 10)}.csv"`,
      )
      .send(`\uFEFF${csv}`);
    return;
  }
  if (format === 'pdf') {
    const body = data as {
      items?: Array<Record<string, unknown>>;
      summary?: Record<string, unknown> | Array<Record<string, unknown>>;
      pagination?: { total?: number };
    };
    const from = String(request.query.from ?? '');
    const to = String(request.query.to ?? '');
    const items = body.items ?? [];
    const total = body.pagination?.total ?? items.length;
    const generated = new Intl.DateTimeFormat('en-IN', {
      dateStyle: 'medium',
      timeZone: 'Asia/Kolkata',
    }).format(new Date());
    const pdf = await renderReportPdf({
      title: reportTitles[reportId],
      period:
        from && to
          ? `Reporting period: ${from} to ${to}`
          : from
            ? `From ${from}`
            : to
              ? `Through ${to}`
              : 'Default reporting period',
      generated,
      total,
      items,
      summary: body.summary,
      logo: await reportLogo(),
      formatValue: readableValue,
    });
    response
      .status(200)
      .type('application/pdf')
      .setHeader(
        'Content-Disposition',
        `attachment; filename="vrk-${reportId}-${new Date().toISOString().slice(0, 10)}.pdf"`,
      )
      .send(pdf);
    return;
  }
  response.json(data);
};
