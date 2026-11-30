/**
 * Product import engine: read CSV / Excel / pasted spreadsheet text, match
 * columns automatically, then stream rows to the API in batches.
 *
 * Files are never loaded into one giant request. CSV is parsed in 1 MB chunks
 * and paused while each batch uploads, so memory stays flat even for files with
 * millions of rows. All values are sent as text; the API does the strict
 * validation and reports problems per row.
 */
import Papa from 'papaparse';
import { backendProductApi, createIdempotencyKey, type ImportBatchResult, type ImportRowPayload } from '@/lib/backend';

export type ImportField =
  | 'name' | 'sku' | 'barcode' | 'selling_price' | 'cost_price' | 'opening_stock'
  | 'reorder_level' | 'unit' | 'category' | 'description' | 'active';

export const IMPORT_FIELDS: { key: ImportField; label: string; required?: boolean; help: string }[] = [
  { key: 'name', label: 'Product name', required: true, help: 'What you call the product' },
  { key: 'selling_price', label: 'Selling price', required: true, help: 'Price customers pay' },
  { key: 'cost_price', label: 'Cost price', help: 'What you pay your supplier' },
  { key: 'opening_stock', label: 'Stock on hand', help: 'Units you have now (new products only)' },
  { key: 'barcode', label: 'Barcode', help: 'EAN/UPC printed on the pack' },
  { key: 'sku', label: 'SKU / item code', help: 'Your own product code' },
  { key: 'reorder_level', label: 'Reorder level', help: 'Warn me when stock falls to this' },
  { key: 'unit', label: 'Unit', help: 'piece, kg, litre, box…' },
  { key: 'category', label: 'Category', help: 'Created automatically if new' },
  { key: 'description', label: 'Description', help: '' },
  { key: 'active', label: 'Active', help: 'yes / no' },
];

const SYNONYMS: Record<ImportField, string[]> = {
  name: ['name', 'product', 'product name', 'item', 'item name', 'title', 'description name', 'izina'],
  sku: ['sku', 'code', 'item code', 'product code', 'ref', 'reference', 'article', 'part number'],
  barcode: ['barcode', 'bar code', 'ean', 'ean13', 'upc', 'gtin', 'scan code'],
  selling_price: ['selling price', 'price', 'sale price', 'retail price', 'unit price', 'sell price', 'sp', 'igiciro'],
  cost_price: ['cost price', 'cost', 'buying price', 'purchase price', 'unit cost', 'cp', 'buy price'],
  opening_stock: ['stock', 'opening stock', 'quantity', 'qty', 'in stock', 'on hand', 'stock on hand', 'stock quantity', 'units'],
  reorder_level: ['reorder level', 'reorder', 'min stock', 'minimum stock', 'reorder point', 'alert level', 'min qty'],
  unit: ['unit', 'uom', 'unit of measure', 'measure'],
  category: ['category', 'group', 'department', 'type', 'family'],
  description: ['description', 'details', 'notes', 'note'],
  active: ['active', 'status', 'enabled', 'is active'],
};

export type ColumnMapping = Partial<Record<ImportField, number>>;

const norm = (s: string) => s.toLowerCase().replace(/[_\-./()#*]+/g, ' ').replace(/\s+/g, ' ').trim();

/** Best guess of which column holds which field (exact synonyms first, then partial). */
export function detectColumns(headers: string[]): ColumnMapping {
  const mapping: ColumnMapping = {};
  const used = new Set<number>();
  const normalized = headers.map((h) => norm(String(h ?? '')));
  for (const pass of ['exact', 'partial'] as const) {
    for (const field of Object.keys(SYNONYMS) as ImportField[]) {
      if (mapping[field] !== undefined) continue;
      const idx = normalized.findIndex((h, i) => !used.has(i) && SYNONYMS[field].some((syn) =>
        pass === 'exact' ? h === syn : h.length > 1 && (h.includes(syn) && syn.length > 3),
      ));
      if (idx >= 0) {
        mapping[field] = idx;
        used.add(idx);
      }
    }
  }
  return mapping;
}

export function looksLikeHeader(row: string[]): boolean {
  const mapping = detectColumns(row);
  return mapping.name !== undefined || mapping.selling_price !== undefined;
}

export function rowToPayload(row: string[], mapping: ColumnMapping, rowNumber: number): ImportRowPayload | null {
  const cell = (f: ImportField) => {
    const idx = mapping[f];
    if (idx === undefined) return null;
    const value = row[idx];
    if (value === undefined || value === null) return null;
    const text = String(value).trim();
    return text === '' ? null : text;
  };
  const payload: ImportRowPayload = { row_number: rowNumber };
  let any = false;
  for (const { key } of IMPORT_FIELDS) {
    const value = cell(key);
    if (value !== null) {
      (payload as unknown as Record<string, unknown>)[key] = value;
      any = true;
    }
  }
  if (!any) return null;
  // Summary lines at the bottom of a sheet ("Total", "Grand total") are not products.
  const name = (payload.name ?? '').toString().trim().toLowerCase().replace(/[:.]+$/, '');
  if (/^(sub[ -]?)?total$|^grand total$|^totals?$|^igiteranyo$/.test(name)) return null;
  return payload;
}

export interface PreviewData {
  headers: string[];
  rows: string[][];
  hasHeader: boolean;
  /** Spreadsheet row holding the column names (1-based), 0 when there is none. Title rows above it are skipped. */
  headerRow: number;
  mapping: ColumnMapping;
  kind: 'csv' | 'xlsx' | 'paste';
}

export type ImportSource =
  | { kind: 'csv'; file: Blob | string; name: string; size: number }
  | { kind: 'xlsx'; data: Blob | ArrayBuffer; name: string; size: number }
  | { kind: 'paste'; text: string };

/** Excel numbers come back as text so long barcodes keep every digit. */
export async function readExcel(data: Blob | ArrayBuffer): Promise<string[][]> {
  const { readSheet } = await import('read-excel-file/universal');
  const rows = await readSheet(data, 1, { parseNumber: (s: string) => s });
  return rows.map((r) => r.map((c) => (c === null || c === undefined ? '' : c instanceof Date ? c.toISOString().slice(0, 10) : String(c))));
}

export function parseText(text: string): string[][] {
  const result = Papa.parse<string[]>(text.trim(), { skipEmptyLines: 'greedy', delimiter: '' });
  return result.data;
}

function findHeaderRow(all: string[][]): number {
  // Many sheets start with a title ("Stock list – January") or blank lines.
  // Use the first of the top 15 rows that names at least two known columns.
  for (let i = 0; i < Math.min(all.length, 15); i++) {
    const found = Object.keys(detectColumns(all[i].map((c) => String(c ?? '')))).length;
    if (found >= 2 && looksLikeHeader(all[i])) return i;
  }
  return looksLikeHeader(all[0] ?? []) ? 0 : -1;
}

function toPreview(all: string[][], kind: PreviewData['kind']): PreviewData {
  const headerIndex = findHeaderRow(all);
  const hasHeader = headerIndex >= 0;
  all = hasHeader ? all.slice(headerIndex) : all;
  const first = all[0] ?? [];
  const headers = hasHeader ? first.map(String) : first.map((_, i) => `Column ${i + 1}`);
  // Without a header we fall back to the order: name, price, stock, cost, sku, unit
  const mapping = hasHeader
    ? detectColumns(headers)
    : { name: 0, selling_price: 1, opening_stock: 2, cost_price: 3, sku: 4, unit: 5 };
  for (const key of Object.keys(mapping) as ImportField[]) {
    if ((mapping[key] as number) >= first.length) delete mapping[key];
  }
  return { headers, rows: (hasHeader ? all.slice(1) : all).slice(0, 8), hasHeader, headerRow: hasHeader ? headerIndex + 1 : 0, mapping, kind };
}

export async function previewSource(source: ImportSource): Promise<PreviewData> {
  if (source.kind === 'paste') return toPreview(parseText(source.text), 'paste');
  if (source.kind === 'xlsx') return toPreview(await readExcel(source.data), 'xlsx');
  const rows = await new Promise<string[][]>((resolve, reject) => {
    Papa.parse<string[]>(source.file as never, {
      preview: 30,
      skipEmptyLines: 'greedy',
      complete: (r) => resolve(r.data),
      error: (e: Error) => reject(e),
    });
  });
  return toPreview(rows, 'csv');
}

export interface ImportProgress {
  rowsSent: number;
  created: number;
  updated: number;
  skipped: number;
  errors: { row_number: number; message: string }[];   // first MAX_KEPT_ISSUES only
  errorCount: number;                                     // true total
  warnings: { row_number: number; message: string }[];
  openingStockValueCents: number;
  done: boolean;
  bytesRead?: number;
}

export interface ImportOptions {
  organizationId: string;
  source: ImportSource;
  mapping: ColumnMapping;
  hasHeader: boolean;
  headerRow?: number;
  mode: 'create_or_update' | 'create_only';
  /** Prices in the file are in this currency (null = the business's main currency). */
  priceCurrency?: string | null;
  batchSize?: number;
  onProgress: (p: ImportProgress) => void;
  shouldStop?: () => boolean;
}

const MAX_KEPT_ISSUES = 2000;

async function sendWithRetry(fn: () => Promise<ImportBatchResult>, attempts = 4): Promise<ImportBatchResult> {
  let lastError: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      return await fn();
    } catch (e) {
      lastError = e;
      const status = (e as { status?: number }).status ?? 0;
      // Retry network problems, rate limits, conflicts and server hiccups; not validation errors.
      if (![0, 409, 429, 500, 502, 503, 504].includes(status)) throw e;
      await new Promise((r) => setTimeout(r, 800 * 2 ** i));
    }
  }
  throw lastError;
}

/** Stream every row to the API. Same batch key on retry means no duplicates. */
export async function runImport(opts: ImportOptions): Promise<ImportProgress> {
  const batchSize = opts.batchSize ?? 1000;
  const runId = createIdempotencyKey().slice(0, 18);
  const progress: ImportProgress = {
    rowsSent: 0, created: 0, updated: 0, skipped: 0, errors: [], errorCount: 0, warnings: [], openingStockValueCents: 0, done: false,
  };
  let pending: ImportRowPayload[] = [];
  let batchNo = 0;
  let rowNumber = 0; // spreadsheet row number shown to the user (header = row 1)

  const flush = async () => {
    if (!pending.length) return;
    const rows = pending;
    pending = [];
    batchNo += 1;
    const key = `${runId}-${batchNo}`;
    const result = await sendWithRetry(() => backendProductApi.importBatch(opts.organizationId, rows, opts.mode, key, opts.priceCurrency ?? null));
    progress.rowsSent += rows.length;
    progress.created += result.created;
    progress.updated += result.updated;
    progress.skipped += result.skipped;
    progress.openingStockValueCents += result.opening_stock_value_cents;
    progress.errorCount += result.errors.length;
    if (progress.errors.length < MAX_KEPT_ISSUES) progress.errors.push(...result.errors.slice(0, MAX_KEPT_ISSUES - progress.errors.length));
    if (progress.warnings.length < MAX_KEPT_ISSUES) progress.warnings.push(...result.warnings.slice(0, MAX_KEPT_ISSUES - progress.warnings.length));
    opts.onProgress({ ...progress });
  };

  const accept = async (rows: string[][]) => {
    for (const row of rows) {
      rowNumber += 1;
      if (opts.hasHeader && rowNumber <= (opts.headerRow ?? 1)) continue;
      const payload = rowToPayload(row, opts.mapping, rowNumber);
      if (payload) pending.push(payload);
      if (pending.length >= batchSize) {
        if (opts.shouldStop?.()) throw new Error('stopped');
        await flush();
      }
    }
  };

  try {
    if (opts.source.kind === 'paste') {
      await accept(parseText(opts.source.text));
    } else if (opts.source.kind === 'xlsx') {
      await accept(await readExcel(opts.source.data));
    } else {
      const source = opts.source;
      await new Promise<void>((resolve, reject) => {
        let failed = false;
        Papa.parse<string[]>(source.file as never, {
          skipEmptyLines: 'greedy',
          chunkSize: 1024 * 1024,
          chunk: (results, parser) => {
            parser.pause();
            accept(results.data)
              .then(() => {
                progress.bytesRead = results.meta.cursor;
                parser.resume();
              })
              .catch((e) => {
                failed = true;
                parser.abort();
                reject(e);
              });
          },
          complete: () => { if (!failed) resolve(); },
          error: (e: Error) => reject(e),
        });
      });
    }
    await flush();
  } catch (e) {
    if (e instanceof Error && e.message === 'stopped') {
      opts.onProgress({ ...progress });
      return progress;
    }
    throw e;
  }
  progress.done = true;
  opts.onProgress({ ...progress });
  return progress;
}

/** The columns the import understands, in template order (shown as a guide on the import screen). */
export const TEMPLATE_GUIDE: { column: string; need: 'Required' | 'Recommended' | 'Optional'; what: string; example: string }[] = [
  { column: 'Product name', need: 'Required', what: 'Name with size or pack, so similar items are easy to tell apart', example: 'Golden Rice 5kg' },
  { column: 'Selling price', need: 'Required', what: 'Price for one unit, numbers only (no currency sign)', example: '8.60' },
  { column: 'Cost price', need: 'Recommended', what: 'What you pay your supplier per unit; needed for profit', example: '7.10' },
  { column: 'Stock on hand', need: 'Recommended', what: 'Whole units you have now (new products only)', example: '40' },
  { column: 'Barcode', need: 'Optional', what: 'EAN/UPC under the bars; format the column as Text in Excel', example: '6001234567890' },
  { column: 'SKU', need: 'Optional', what: 'Your own unique item code', example: 'RIC-5KG' },
  { column: 'Reorder level', need: 'Optional', what: 'Low-stock alert when stock falls to this', example: '10' },
  { column: 'Unit', need: 'Optional', what: 'piece, kg, litre, box, bottle…', example: 'bag' },
  { column: 'Category', need: 'Optional', what: 'Groups products on your dashboard; created if new', example: 'Rice, Pasta & Grains' },
  { column: 'Description', need: 'Optional', what: 'Notes for your team', example: '' },
  { column: 'Active', need: 'Optional', what: 'yes or no (empty means yes)', example: 'yes' },
];

export const TEMPLATE_XLSX_PATH = '/templates/businessiq-products-template.xlsx';

export const TEMPLATE_CSV = [
  'Product name,Selling price,Cost price,Stock on hand,Barcode,SKU,Reorder level,Unit,Category,Description,Active',
  'Golden Rice 5kg,8.60,7.10,40,6001234567890,RIC-5KG,10,bag,"Rice, Pasta & Grains",,yes',
  'Sunbright Sunflower oil 1L,2.95,2.45,60,6009876543210,OIL-1L,12,bottle,Cooking Oils & Fats,,yes',
  'Fresh milk 500ml,0.85,0.68,120,,MLK-500,30,piece,Dairy & Eggs,Keep refrigerated,yes',
].join('\n');

export function errorsToCsv(errors: { row_number: number; message: string }[]): string {
  return ['row,problem', ...errors.map((e) => `${e.row_number},"${e.message.replace(/"/g, '""')}"`)].join('\n');
}

/** Web only: save text as a file. */
export function downloadText(filename: string, text: string) {
  if (typeof document === 'undefined') return;
  const blob = new Blob([text], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
