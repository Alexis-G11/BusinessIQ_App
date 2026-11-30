/** Column matching for sales reports: pure functions, no app dependencies (unit-testable). */
export type SalesField =
  | 'date' | 'receipt' | 'barcode' | 'sku' | 'product' | 'quantity'
  | 'unit_price' | 'line_total' | 'discount' | 'payment_method' | 'type' | 'currency';

export const SALES_FIELDS: { key: SalesField; label: string; help: string }[] = [
  { key: 'date', label: 'Date', help: 'When the sale happened (required)' },
  { key: 'receipt', label: 'Receipt number', help: 'Groups lines into one sale and prevents double counting' },
  { key: 'barcode', label: 'Barcode', help: 'Best way to find the product' },
  { key: 'sku', label: 'SKU / item code', help: 'Used if there is no barcode' },
  { key: 'product', label: 'Product name', help: 'Used if there is no barcode or SKU' },
  { key: 'quantity', label: 'Quantity', help: 'Units sold (1 if missing)' },
  { key: 'unit_price', label: 'Unit price', help: 'Price of one unit' },
  { key: 'line_total', label: 'Line total', help: 'Amount charged for the line' },
  { key: 'discount', label: 'Discount', help: 'Discount on the line' },
  { key: 'payment_method', label: 'Payment method', help: 'Cash, MoMo, card…' },
  { key: 'currency', label: 'Currency', help: 'Optional: USD, LRD… on each line when the till sells in more than one currency' },
  { key: 'type', label: 'Sale or refund', help: 'Optional: marks refund / return lines. A minus quantity or amount also counts as a refund' },
];

const SYNONYMS: Record<SalesField, string[]> = {
  date: ['date', 'sale date', 'transaction date', 'date time', 'datetime', 'created at', 'created', 'time', 'day', 'business date', 'itariki'],
  receipt: ['receipt', 'receipt no', 'receipt number', 'receipt id', 'invoice', 'invoice no', 'invoice number', 'ticket', 'ticket no', 'transaction', 'transaction id', 'transaction no', 'bill', 'bill no', 'order', 'order id', 'order no', 'document', 'doc no', 'sale id', 'sale no', 'rcpt'],
  barcode: ['barcode', 'bar code', 'ean', 'ean13', 'upc', 'gtin', 'scan code'],
  sku: ['sku', 'item code', 'product code', 'code', 'article', 'article code', 'plu', 'item id', 'product id', 'ref', 'reference'],
  product: ['product', 'product name', 'item', 'item name', 'description', 'item description', 'article name', 'name', 'goods', 'izina'],
  quantity: ['qty', 'quantity', 'units', 'qty sold', 'quantity sold', 'pcs', 'count', 'number sold'],
  unit_price: ['unit price', 'price', 'selling price', 'sale price', 'rate', 'retail price', 'sp', 'price each', 'igiciro'],
  line_total: ['line total', 'total', 'amount', 'net amount', 'net', 'net sales', 'sales', 'value', 'line amount', 'total amount', 'gross amount', 'subtotal', 'amount paid'],
  discount: ['discount', 'disc', 'discount amount', 'rebate', 'reduction'],
  payment_method: ['payment method', 'payment', 'payment type', 'tender', 'tender type', 'paid by', 'method', 'mode', 'pay mode', 'payment mode'],
  currency: ['currency', 'curr', 'ccy', 'currency code', 'cur'],
  type: ['type', 'transaction type', 'txn type', 'sale type', 'line type', 'sale or refund', 'refund', 'return', 'is refund', 'is return'],
};

export type SalesMapping = Partial<Record<SalesField, number>>;

const norm = (s: string) => s.toLowerCase().replace(/[_\-./()#*:]+/g, ' ').replace(/\s+/g, ' ').trim();

export function detectSalesColumns(headers: string[]): SalesMapping {
  const mapping: SalesMapping = {};
  const used = new Set<number>();
  const normalized = headers.map((h) => norm(String(h ?? '')));
  for (const pass of ['exact', 'partial'] as const) {
    for (const field of Object.keys(SYNONYMS) as SalesField[]) {
      if (mapping[field] !== undefined) continue;
      // "Type" is too common a word ("Product type", "Payment type"): exact names only.
      if (field === 'type' && pass === 'partial') continue;
      const idx = normalized.findIndex((h, i) => !used.has(i) && SYNONYMS[field].some((syn) =>
        pass === 'exact' ? h === syn : h.length > 2 && syn.length > 3 && h.includes(syn),
      ));
      if (idx >= 0) {
        mapping[field] = idx;
        used.add(idx);
      }
    }
  }
  return mapping;
}

/** What's missing before an upload can run (empty when ready). */
export function missingSalesFields(mapping: SalesMapping): string[] {
  const missing: string[] = [];
  if (mapping.date === undefined) missing.push('a Date column');
  if (mapping.barcode === undefined && mapping.sku === undefined && mapping.product === undefined) missing.push('a Barcode, SKU or Product name column');
  if (mapping.unit_price === undefined && mapping.line_total === undefined) missing.push('a Unit price or Line total column');
  return missing;
}

/** dd/mm or mm/dd? Look for a day above 12 in the sample; default day first. */
export function guessDateOrder(samples: string[]): 'dmy' | 'mdy' {
  for (const s of samples) {
    const m = /^(\d{1,2})[/.-](\d{1,2})[/.-]\d{2,4}/.exec(String(s).trim());
    if (!m) continue;
    if (Number(m[1]) > 12) return 'dmy';
    if (Number(m[2]) > 12) return 'mdy';
  }
  return 'dmy';
}


const REFUND_WORDS = ['refund', 'return', 'void', 'credit note', 'reversal', 'retour', 'rembourse'];
const isNegative = (v?: string) => {
  const t = String(v ?? '').trim();
  return t.startsWith('-') || (t.startsWith('(') && t.endsWith(')'));
};

/** Same rule as the server: a minus quantity or amount, or a refund word in the Type column. */
export function isRefundLine(line: { quantity?: string; unit_price?: string; line_total?: string; type?: string }): boolean {
  const kind = String(line.type ?? '').toLowerCase();
  return isNegative(line.quantity) || isNegative(line.unit_price) || isNegative(line.line_total) || REFUND_WORDS.some((w) => kind.includes(w));
}

/** Receipts with sale lines and receipts with refund lines in a file (for the preview). */
export function summarizeSales(rows: string[][], mapping: SalesMapping): { sales: number; refunds: number; lines: number } {
  const cell = (r: string[], f: SalesField) => (mapping[f] === undefined ? undefined : String(r[mapping[f] as number] ?? '').trim() || undefined);
  const sales = new Set<string>();
  const refunds = new Set<string>();
  let lines = 0;
  rows.forEach((r, i) => {
    const name = (cell(r, 'product') ?? '').toLowerCase();
    if (/^(sub[ -]?)?total|^grand total|^totals?$/.test(name)) return;
    if (!cell(r, 'barcode') && !cell(r, 'sku') && !name) return;
    lines += 1;
    const receipt = `${cell(r, 'date')?.slice(0, 10) ?? ''}|${cell(r, 'receipt') ?? `row ${i}`}`;
    const refund = isRefundLine({ quantity: cell(r, 'quantity'), unit_price: cell(r, 'unit_price'), line_total: cell(r, 'line_total'), type: cell(r, 'type') });
    (refund ? refunds : sales).add(receipt);
  });
  return { sales: sales.size, refunds: refunds.size, lines };
}
