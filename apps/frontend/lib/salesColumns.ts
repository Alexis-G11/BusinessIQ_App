/** Column matching for sales reports: pure functions, no app dependencies (unit-testable). */
export type SalesField =
  | 'date' | 'receipt' | 'barcode' | 'sku' | 'product' | 'quantity'
  | 'unit_price' | 'line_total' | 'discount' | 'payment_method';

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

