/** Expenses, money owed (receivables and payables), statements, owner money/transfers/loans and returns. */
import { backendRequest, BackendError, createIdempotencyKey } from '@/lib/backend';
import { supabase } from '@/lib/supabase';

const API_URL = process.env.EXPO_PUBLIC_API_URL ?? 'http://localhost:8000';
const pad = (n: number) => String(n).padStart(2, '0');
export const isoDay = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

// ---------------------------------------------------------------- shared date filter

export type RangeKey = 'today' | 'yesterday' | 'last7' | 'last30' | 'this_week' | 'last_week' | 'this_month' | 'last_month' | 'this_year' | 'custom';
export const RANGES: [RangeKey, string][] = [
  ['today', 'Today'], ['yesterday', 'Yesterday'], ['last7', 'Last 7 days'], ['last30', 'Last 30 days'],
  ['this_week', 'This week'], ['last_week', 'Last week'], ['this_month', 'This month'], ['last_month', 'Last month'],
  ['this_year', 'This year'], ['custom', 'Custom'],
];
export interface Range { key: RangeKey; from: string; to: string; prevFrom: string; prevTo: string; label: string }

export function makeRange(key: RangeKey, custom?: { from: string; to: string }, now = new Date()): Range {
  const d = (y: number, m: number, day: number) => new Date(y, m, day);
  const t = d(now.getFullYear(), now.getMonth(), now.getDate());
  const add = (x: Date, n: number) => d(x.getFullYear(), x.getMonth(), x.getDate() + n);
  let from = t; let to = t;
  if (key === 'yesterday') { from = to = add(t, -1); }
  else if (key === 'last7') { from = add(t, -6); }
  else if (key === 'last30') { from = add(t, -29); }
  else if (key === 'this_week') { from = add(t, -((t.getDay() + 6) % 7)); }
  else if (key === 'last_week') { const mon = add(t, -((t.getDay() + 6) % 7)); from = add(mon, -7); to = add(mon, -1); }
  else if (key === 'this_month') { from = d(t.getFullYear(), t.getMonth(), 1); }
  else if (key === 'last_month') { from = d(t.getFullYear(), t.getMonth() - 1, 1); to = d(t.getFullYear(), t.getMonth(), 0); }
  else if (key === 'this_year') { from = d(t.getFullYear(), 0, 1); }
  else if (key === 'custom' && custom) { from = new Date(`${custom.from}T00:00:00`); to = new Date(`${custom.to}T00:00:00`); if (from > to) [from, to] = [to, from]; }
  const len = Math.round((to.getTime() - from.getTime()) / 86400000) + 1;
  let pf = add(from, -len); let pt = add(from, -1);
  if (key === 'this_month' || key === 'last_month') { pf = d(from.getFullYear(), from.getMonth() - 1, 1); pt = add(from, -1); }
  if (key === 'this_year') { pf = d(from.getFullYear() - 1, 0, 1); pt = d(from.getFullYear() - 1, now.getMonth(), now.getDate()); }
  return { key, from: isoDay(from), to: isoDay(to), prevFrom: isoDay(pf), prevTo: isoDay(pt), label: RANGES.find(([k]) => k === key)![1] };
}

// ---------------------------------------------------------------- expenses

export interface ExpenseRow {
  id: string; reference: string | null; category_name: string; supplier_id: string | null; supplier_name: string | null;
  amount_cents: number; amount_paid_cents: number; balance_cents: number;
  payment_status: 'paid' | 'partial' | 'unpaid' | 'overdue'; payment_method: string | null; incurred_at: string;
  description: string; notes: string | null; due_date: string | null; days_overdue: number; attachments: number;
  currency?: string | null;
}
export interface ExpensesOverview {
  current: { count: number; total_cents: number; paid_cents: number; unpaid_cents: number };
  previous: { count: number; total_cents: number; paid_cents: number; unpaid_cents: number } | null;
  overdue_cents: number; categories: { name: string; total_cents: number; count: number }[];
}

export const expensesApi = {
  list(org: string, p: { from: string; to: string; status?: string; q?: string; offset?: number }, fresh = false): Promise<ExpenseRow[]> {
    const q = new URLSearchParams({ date_from: p.from, date_to: p.to, limit: '200', offset: String(p.offset ?? 0),
      ...(p.status && p.status !== 'all' ? { status: p.status } : {}), ...(p.q ? { q: p.q } : {}) });
    return backendRequest(`/expenses?${q}`, { organizationId: org, fresh });
  },
  overview(org: string, r: Range, fresh = false): Promise<ExpensesOverview> {
    return backendRequest(`/expenses/overview?date_from=${r.from}&date_to=${r.to}&prev_from=${r.prevFrom}&prev_to=${r.prevTo}`, { organizationId: org, fresh });
  },
  edit(org: string, id: string, body: {
    description?: string; notes?: string; due_date?: string;
    category_id?: string; amount_cents?: number; incurred_at?: string; payment_method?: string;
  }): Promise<ExpenseRow> {
    return backendRequest(`/expenses/${id}`, { method: 'PATCH', organizationId: org, body });
  },
  remove(org: string, id: string): Promise<void> {
    return backendRequest(`/expenses/${id}`, { method: 'DELETE', organizationId: org });
  },
  attachments(org: string, id: string): Promise<{ id: string; filename: string; size: number; content_type: string }[]> {
    return backendRequest(`/expenses/${id}/attachments`, { organizationId: org, fresh: true });
  },
  upload(org: string, id: string, file: Blob, name: string) {
    const f = new FormData();
    f.append('file', file, name);
    return backendRequest(`/expenses/${id}/attachments`, { method: 'POST', organizationId: org, body: f });
  },
  async open(org: string, attachmentId: string) {
    const { data: { session } } = await supabase.auth.getSession();
    const res = await fetch(`${API_URL}/api/v1/expenses/attachments/${attachmentId}`, {
      headers: { 'X-Organization-Id': org, ...(session?.access_token ? { Authorization: `Bearer ${session.access_token}` } : {}) },
    });
    if (!res.ok) throw new BackendError('Could not open the file.', res.status);
    const url = URL.createObjectURL(await res.blob());
    window.open(url, '_blank');
  },
};

// ---------------------------------------------------------------- money owed

export interface OwedDoc {
  id: string; number: string | null; party_id: string; party: string; date: string; due_date: string | null;
  amount_cents: number; paid_cents: number; balance_cents: number; status: 'paid' | 'partial' | 'unpaid' | 'overdue';
  days_overdue: number; kind: 'invoice' | 'purchase' | 'bill'; description?: string;
}
export interface OwedParty { id: string; name: string; phone: string | null; owed_cents: number; overdue_cents: number; count: number; oldest_due: string | null }
export interface OwedRegister {
  as_of: string; total_documents: number; documents: OwedDoc[]; parties: OwedParty[];
  summary: { total_cents: number; overdue_cents: number; due_7_cents: number; due_30_cents: number; open_count: number;
    collected_cents?: number; paid_cents?: number; fully_paid_count?: number; period: { from: string; to: string };
    aging: { key: string; label: string; amount_cents: number; count: number }[] };
}
export interface Statement {
  party: { name: string; phone: string | null; email: string | null; address: string | null }; kind: 'customer' | 'supplier';
  opening: number; closing: number; from: string; to: string;
  lines: { date: string; entry: string; description: string | null; increase: number; decrease: number; balance: number; source_type: string | null; source_id: string | null }[];
}

export const owedApi = {
  register(org: string, which: 'receivables' | 'payables', p: { from?: string; to?: string; status?: string; q?: string }, fresh = false): Promise<OwedRegister> {
    const q = new URLSearchParams({ ...(p.from ? { from: p.from } : {}), ...(p.to ? { to: p.to } : {}), status: p.status ?? 'open', ...(p.q ? { q: p.q } : {}) });
    return backendRequest(`/owed/${which}?${q}`, { organizationId: org, fresh });
  },
  statement(org: string, which: 'receivables' | 'payables', partyId: string, from: string, to: string): Promise<Statement> {
    return backendRequest(`/owed/${which}/statement/${partyId}?from=${from}&to=${to}`, { organizationId: org, fresh: true });
  },
  async excel(org: string, which: 'receivables' | 'payables') {
    const { data: { session } } = await supabase.auth.getSession();
    const res = await fetch(`${API_URL}/api/v1/owed/${which}.xlsx`, {
      headers: { 'X-Organization-Id': org, ...(session?.access_token ? { Authorization: `Bearer ${session.access_token}` } : {}) },
    });
    if (!res.ok) throw new BackendError('Could not make the Excel file.', res.status);
    const url = URL.createObjectURL(await res.blob());
    const a = document.createElement('a');
    a.href = url; a.download = `businessiq-${which}-${isoDay(new Date())}.xlsx`; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  },
};

// ---------------------------------------------------------------- owner money, transfers, loans; returns

export type MoveKind = 'owner_in' | 'owner_out' | 'transfer' | 'loan_in' | 'loan_out';
export interface Movement { id: string; kind: MoveKind; label: string; amount_cents: number; from_method: string | null; to_method: string | null;
  party: string | null; movement_date: string; note: string | null }

export const moneyApi = {
  list(org: string, fresh = false): Promise<{ items: Movement[]; loans_owed: number }> {
    return backendRequest('/money', { organizationId: org, fresh });
  },
  record(org: string, body: { kind: MoveKind; amount_cents: number; method?: string; from_method?: string; to_method?: string;
    party?: string; movement_date?: string; note?: string }, key = createIdempotencyKey()): Promise<Movement> {
    return backendRequest('/money', { method: 'POST', organizationId: org, idempotencyKey: key, body });
  },
  returnGoods(org: string, saleId: string, body: { items: { product_id: string; quantity: number }[]; refund: string; restock: boolean; note?: string },
    key = createIdempotencyKey()): Promise<{ reference: string; total_cents: number }> {
    return backendRequest(`/sales/${saleId}/return`, { method: 'POST', organizationId: org, idempotencyKey: key, body });
  },
};

export const STATUS_TONE: Record<string, { fg: string; bg: string; label: string }> = {
  paid: { fg: '#0E7A3E', bg: '#E3F5EA', label: 'Paid' },
  partial: { fg: '#1D4ED8', bg: '#EAF1FF', label: 'Part paid' },
  unpaid: { fg: '#8A5A00', bg: '#FFF4D6', label: 'Unpaid' },
  overdue: { fg: '#B42318', bg: '#FEE4E2', label: 'Overdue' },
};

// ---------------------------------------------------------------- receipts and invoices kept on a contact's page

export interface ContactFile { id: string; title: string | null; doc_date: string | null; filename: string; content_type: string; size: number; created_at: string }
export type ContactKind = 'customer' | 'supplier';

export const contactFilesApi = {
  list(org: string, kind: ContactKind, id: string): Promise<{ files: ContactFile[] }> {
    return backendRequest(`/${kind}s/${id}/files`, { organizationId: org, fresh: true });
  },
  upload(org: string, kind: ContactKind, id: string, file: Blob, name: string, title?: string, docDate?: string): Promise<ContactFile> {
    const f = new FormData();
    f.append('file', file, name);
    if (title) f.append('title', title);
    if (docDate) f.append('doc_date', docDate);
    return backendRequest(`/${kind}s/${id}/files`, { method: 'POST', organizationId: org, body: f });
  },
  remove(org: string, kind: ContactKind, fileId: string): Promise<{ deleted: boolean }> {
    return backendRequest(`/${kind}s/files/${fileId}`, { method: 'DELETE', organizationId: org });
  },
  async open(org: string, kind: ContactKind, fileId: string) {
    const { data: { session } } = await supabase.auth.getSession();
    const res = await fetch(`${API_URL}/api/v1/${kind}s/files/${fileId}`, {
      headers: { 'X-Organization-Id': org, ...(session?.access_token ? { Authorization: `Bearer ${session.access_token}` } : {}) },
    });
    if (!res.ok) throw new BackendError('Could not open the file. Try again.', res.status);
    const url = URL.createObjectURL(await res.blob());
    window.open(url, '_blank');
  },
};
