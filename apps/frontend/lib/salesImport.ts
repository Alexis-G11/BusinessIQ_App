/**
 * Sales upload engine: read a POS / till sales export (CSV, Excel or pasted
 * rows), match its columns, and send it to the API in batches that never split
 * a receipt. The API records each receipt once: uploading the same report again
 * adds nothing.
 */
import Papa from 'papaparse';
import { backendSalesImportApi, type SalesImportResult, type SalesImportRowPayload } from '@/lib/backend';
import { parseText, readExcel, type ImportSource } from '@/lib/productImport';

import {
  SALES_FIELDS,
  detectSalesColumns,
  guessDateOrder,
  isRefundLine,
  missingSalesFields,
  summarizeSales,
  type SalesField,
  type SalesMapping,
} from '@/lib/salesColumns';

export { SALES_FIELDS, detectSalesColumns, guessDateOrder, isRefundLine, missingSalesFields, summarizeSales };
export type { SalesField, SalesMapping };

export interface SalesPreview {
  headers: string[];
  rows: string[][];
  allRows: string[][];      // every data row, for the sales / refunds count
  headerRow: number;        // 1-based row of column names
  mapping: SalesMapping;
  dateOrder: 'dmy' | 'mdy';
}

function findHeader(all: string[][]): number {
  for (let i = 0; i < Math.min(all.length, 15); i++) {
    if (Object.keys(detectSalesColumns(all[i].map((c) => String(c ?? '')))).length >= 3) return i;
  }
  return -1;
}

async function readAll(source: ImportSource, previewOnly: boolean): Promise<string[][]> {
  if (source.kind === 'paste') return parseText(source.text);
  if (source.kind === 'xlsx') return readExcel(source.data);
  return new Promise<string[][]>((resolve, reject) => {
    Papa.parse<string[]>(source.file as never, {
      preview: previewOnly ? 40 : 0,
      skipEmptyLines: 'greedy',
      complete: (r) => resolve(r.data),
      error: (e: Error) => reject(e),
    });
  });
}

export async function previewSales(source: ImportSource): Promise<SalesPreview> {
  const all = await readAll(source, false);
  const index = findHeader(all);
  if (index < 0) {
    throw new Error('We couldn’t find the column names. The file needs a row naming its columns, such as Date, Receipt, Product, Qty, Price.');
  }
  const headers = all[index].map((c) => String(c ?? ''));
  const rows = all.slice(index + 1, index + 9);
  const mapping = detectSalesColumns(headers);
  const dateSamples = mapping.date === undefined ? [] : all.slice(index + 1, index + 40).map((r) => String(r[mapping.date as number] ?? ''));
  return { headers, rows, allRows: all.slice(index + 1), headerRow: index + 1, mapping, dateOrder: guessDateOrder(dateSamples) };
}

export interface SalesProgress {
  linesSent: number;
  receiptsCreated: number;
  receiptsAlreadyImported: number;
  revenueCents: number;
  refundsCreated: number;
  refundedCents: number;
  errors: { row_number: number; message: string }[];
  errorCount: number;
  warnings: { row_number: number; message: string }[];
  done: boolean;
}

async function sendWithRetry(fn: () => Promise<SalesImportResult>, attempts = 4): Promise<SalesImportResult> {
  let lastError: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      return await fn();
    } catch (e) {
      lastError = e;
      const status = (e as { status?: number }).status ?? 0;
      if (![0, 409, 429, 500, 502, 503, 504].includes(status)) throw e;
      await new Promise((r) => setTimeout(r, 800 * 2 ** i));
    }
  }
  throw lastError;
}

/**
 * Upload every line. Batches close only between receipts, so a receipt's lines
 * always travel together. A retry after a dropped connection is safe: receipts
 * already recorded are reported as "already imported".
 */
export async function runSalesImport(opts: {
  organizationId: string;
  source: ImportSource;
  mapping: SalesMapping;
  headerRow: number;
  dateOrder: 'dmy' | 'mdy';
  defaultPaymentMethod: string;
  defaultCurrency?: string | null;
  onProgress: (p: SalesProgress) => void;
}): Promise<SalesProgress> {
  const progress: SalesProgress = {
    linesSent: 0, receiptsCreated: 0, receiptsAlreadyImported: 0, revenueCents: 0, refundsCreated: 0, refundedCents: 0, errors: [], errorCount: 0, warnings: [], done: false,
  };
  const all = await readAll(opts.source, false);
  const cell = (row: string[], f: SalesField) => {
    const i = opts.mapping[f];
    if (i === undefined) return undefined;
    const v = row[i];
    const t = v === undefined || v === null ? '' : String(v).trim();
    return t === '' ? undefined : t;
  };

  const SOFT = 1500;
  const HARD = 2000;
  let pending: SalesImportRowPayload[] = [];
  let lastReceipt: string | undefined;
  const flush = async () => {
    if (!pending.length) return;
    const rows = pending;
    pending = [];
    const res = await sendWithRetry(() => backendSalesImportApi.importBatch(opts.organizationId, rows, opts.dateOrder, opts.defaultPaymentMethod, opts.defaultCurrency ?? null));
    progress.linesSent += rows.length;
    progress.receiptsCreated += res.receipts_created;
    progress.receiptsAlreadyImported += res.receipts_already_imported;
    progress.revenueCents += res.revenue_cents;
    progress.refundsCreated += res.refunds_created ?? 0;
    progress.refundedCents += res.refunded_cents ?? 0;
    progress.errorCount += res.errors.length;
    if (progress.errors.length < 2000) progress.errors.push(...res.errors.slice(0, 2000 - progress.errors.length));
    if (progress.warnings.length < 2000) progress.warnings.push(...res.warnings.slice(0, 2000 - progress.warnings.length));
    opts.onProgress({ ...progress });
  };

  for (let i = opts.headerRow; i < all.length; i++) {
    const row = all[i];
    const payload: SalesImportRowPayload = { row_number: i + 1 };
    let any = false;
    for (const { key } of SALES_FIELDS) {
      const v = cell(row, key);
      if (v !== undefined) {
        (payload as unknown as Record<string, string>)[key] = v;
        if (key !== 'date' && key !== 'receipt') any = true;
      }
    }
    if (!any) continue; // blank line or a heading
    const name = (payload.product ?? '').toLowerCase();
    if (/^(sub[ -]?)?total|^grand total|^totals?$/.test(name)) continue;
    const receipt = payload.receipt;
    if ((pending.length >= SOFT && receipt !== lastReceipt) || pending.length >= HARD) await flush();
    pending.push(payload);
    lastReceipt = receipt;
  }
  await flush();
  progress.done = true;
  opts.onProgress({ ...progress });
  return progress;
}

export const SALES_TEMPLATE_CSV = [
  'Date,Receipt,Barcode,Product,Qty,Unit price,Discount,Payment method',
  '28/11/2026,R-1001,2100000000012,Greenfield Tomatoes 1kg,2,3600,0,MoMo',
  '28/11/2026,R-1001,,Golden Rice 5kg,1,12600,600,MoMo',
  '28/11/2026,R-1002,2100000000029,Greenfield Tomatoes Organic 1kg,1,5800,0,Cash',
  '28/11/2026,R-1003,2100000000012,Greenfield Tomatoes 1kg,-1,3600,0,MoMo',
].join('\n');
