/** The Stock page: Running low, Buy more (pending arrivals) and All stock. */
import { backendRequest, createIdempotencyKey } from '@/lib/backend';

export type StockStatus = 'in' | 'low' | 'out';
export type ArrivalStatus = 'pending' | 'due_today' | 'overdue';

export interface StockRow {
  product_id: string; name: string; sku: string | null; barcode: string | null; unit: string | null;
  category: string | null; on_hand: number; pending: number; next_arrival: string | null;
  arrival_status: ArrivalStatus | null; alert_at: number; status: StockStatus; value_cents: number;
}
export interface StockList {
  total: number; items: StockRow[];
  counts: { all: number; in: number; low: number; out: number; pending: number; value_cents: number };
}

export interface LowRow {
  product_id: string; name: string; unit: string | null; stock: number; reorder_level: number;
  status: 'out' | 'low' | 'soon'; days_of_cover: number | null; avg_daily_units: number;
  pending: number; next_arrival: string | null; buy: number; cost_price: number | null;
  supplier: string | null; supplier_id: string | null;
}
export interface LowList { items: LowRow[]; out_count: number; low_count: number; soon_count: number }

export interface PendingItem {
  id: string; order_id: string; order_reference: string; product_id: string; name: string; unit: string | null;
  sku: string | null; barcode: string | null; on_hand: number; ordered: number; received: number; pending: number;
  unit_cost_cents: number; expected_date: string; status: ArrivalStatus; part_arrived: boolean;
}
export interface PendingOrder {
  id: string; reference: string; supplier_id: string | null; supplier_name: string | null; pay_method: string | null;
  order_date: string; expected_date: string; status: ArrivalStatus; items: number; units: number; value_cents: number;
}
export interface PendingList {
  total: number; item_ids: string[]; items: PendingItem[]; orders: PendingOrder[];
  counts: { pending: number; due_today: number; overdue: number; orders: number };
}
export interface ReceiveResult { orders_received: string[]; problems: string[]; items_complete: number; units_still_pending: number }
export interface AlertSettings {
  email_enabled: boolean; emails: string[]; sms_enabled: boolean; phones: string[];
  sends_to_emails: string[]; sends_to_phones: string[];
  suggested_email: string | null; email_ready: boolean; sms_ready: boolean; last_sent_on: string | null;
  recent: { kind: 'low' | 'due' | 'overdue'; what: string | null; email: string; sms: string; when: string }[];
}
export interface StockNotification { kind: 'due_today' | 'overdue' | 'out' | 'low'; title: string; detail: string; item_id?: string }

const qs = (p: Record<string, string | number | undefined | null>) =>
  Object.entries(p).filter(([, v]) => v !== undefined && v !== null && v !== '')
    .map(([k, v]) => `${k}=${encodeURIComponent(String(v))}`).join('&');

export const stockApi = {
  items(org: string, p: { show?: string; q?: string; product_id?: string; limit?: number; offset?: number }, fresh = false): Promise<StockList> {
    return backendRequest(`/stock/items?${qs(p)}`, { organizationId: org, fresh });
  },
  setAlertAt(org: string, productId: string, alertAt: number) {
    return backendRequest<{ alert_at: number; status: StockStatus }>(`/stock/items/${productId}/alert-at`,
      { method: 'PATCH', organizationId: org, body: { alert_at: alertAt } });
  },
  low(org: string, fresh = false): Promise<LowList> {
    return backendRequest('/stock/low?limit=300', { organizationId: org, fresh });
  },
  notifications(org: string, fresh = false): Promise<{ count: number; items: StockNotification[]; out: number; low: number; due_today: number; overdue: number }> {
    return backendRequest('/stock/notifications', { organizationId: org, fresh });
  },
  pending(org: string, p: { when?: string; supplier_id?: string; q?: string; order_id?: string; limit?: number; offset?: number }, fresh = false): Promise<PendingList> {
    return backendRequest(`/stock/pending?${qs(p)}`, { organizationId: org, fresh });
  },
  createOrder(org: string, body: {
    supplier_id: string | null; expected_date: string; pay_method: string | null; note?: string | null;
    items: { product_id: string; quantity: number; unit_cost_cents?: number | null }[];
  }, key: string): Promise<{ id: string; reference: string; items: number }> {
    return backendRequest('/stock/orders', { method: 'POST', organizationId: org, idempotencyKey: key, body });
  },
  receive(org: string, items: { item_id: string; quantity?: number }[], key = createIdempotencyKey()): Promise<ReceiveResult> {
    return backendRequest('/stock/receive', { method: 'POST', organizationId: org, idempotencyKey: key, body: { items } });
  },
  change(org: string, itemIds: string[], change: { new_date?: string; cancel?: boolean }) {
    return backendRequest<{ changed: number }>('/stock/pending/change',
      { method: 'POST', organizationId: org, body: { item_ids: itemIds, ...change } });
  },
  alertSettings(org: string): Promise<AlertSettings> {
    return backendRequest('/stock/alert-settings', { organizationId: org, fresh: true });
  },
  saveAlertSettings(org: string, body: { email_enabled: boolean; emails: string[]; sms_enabled: boolean; phones: string[] }): Promise<AlertSettings> {
    return backendRequest('/stock/alert-settings', { method: 'PUT', organizationId: org, body });
  },
  testEmail(org: string): Promise<{ sent: boolean; email: string; sms: string }> {
    return backendRequest('/stock/alert-settings/test', { method: 'POST', organizationId: org });
  },
  adjust(org: string, body: { product_id: string; reason: 'count_correction' | 'damaged' | 'expired' | 'lost' | 'found';
    quantity_change?: number; counted_quantity?: number; note?: string | null }, key = createIdempotencyKey()) {
    return backendRequest<{ resulting_quantity: number; quantity_change: number }>('/inventory/adjustments',
      { method: 'POST', organizationId: org, idempotencyKey: key, body });
  },
  match(org: string, names: string[]): Promise<{ results: { typed: string; several: boolean; product: KnownProduct | null }[] }> {
    return backendRequest('/stock/match', { method: 'POST', organizationId: org, body: { names } });
  },
  async searchProducts(org: string, q: string): Promise<KnownProduct[]> {
    const rows = await backendRequest<Array<{ id: string; name: string; unit: string | null; stock_quantity: number; cost_price_cents: number; barcode: string | null }>>(
      `/products?q=${encodeURIComponent(q)}&limit=15`, { organizationId: org });
    return rows.map((r) => ({ id: r.id, name: r.name, unit: r.unit, on_hand: r.stock_quantity, cost_cents: r.cost_price_cents, barcode: r.barcode }));
  },
  history(org: string, productId: string) {
    return backendRequest<Array<{ id: string; movement_type: string; quantity_change: number; resulting_quantity: number;
      reason: string | null; note: string | null; reference_type: string | null; created_at: string }>>(
      `/inventory/movements?product_id=${productId}&limit=100`, { organizationId: org, fresh: true });
  },
};

/** A date as owners say it: Today, Tomorrow, Yesterday, or "Fri 5 Dec". */
export function friendlyDate(iso: string, today = new Date()): string {
  const d = new Date(`${iso}T00:00:00`);
  const t = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  const days = Math.round((d.getTime() - t.getTime()) / 86400000);
  if (days === 0) return 'Today';
  if (days === 1) return 'Tomorrow';
  if (days === -1) return 'Yesterday';
  return d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
}

/** For use inside a sentence: "today", "tomorrow", or "on Sat 5 Dec". */
export function whenText(iso: string): string {
  const d = friendlyDate(iso);
  return ['Today', 'Tomorrow', 'Yesterday'].includes(d) ? d.toLowerCase() : `on ${d}`;
}

export function isoDate(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function addDays(n: number, from = new Date()): string {
  const d = new Date(from.getFullYear(), from.getMonth(), from.getDate() + n);
  return isoDate(d);
}

export const qty = (n: number, unit?: string | null) => `${n.toLocaleString()}${unit ? ` ${unit}` : ''}`;

/** Lines handed from Running low to the order form (too many for a link). */
export interface KnownProduct { id: string; name: string; unit: string | null; on_hand: number; cost_cents: number; barcode?: string | null }
export let orderDraft: { product_id: string; quantity: number; supplier_id?: string | null; product?: KnownProduct }[] = [];
export function setOrderDraft(lines: typeof orderDraft) { orderDraft = lines; }
