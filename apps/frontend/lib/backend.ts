import { supabase } from '@/lib/supabase';
import { emitDataChanged, onDataChanged } from '@/lib/events';
import { noteRequest, setMonitorBusiness } from '@/lib/monitor';
import type { SubscriptionStatus } from '@/types';

const API_URL = process.env.EXPO_PUBLIC_API_URL?.replace(/\/+$/, '');

if (!API_URL) {
  throw new Error('Set EXPO_PUBLIC_API_URL before starting the app.');
}

export interface BackendMe {
  is_owner: boolean;
  user: {
    id: string;
    full_name: string;
    email: string;
    phone_number: string | null;
    pending_phone_number: string | null;
    phone_verified: boolean;
    created_at: string;
  };
  organization: {
    id: string;
    name: string;
    industry: string | null;
    business_size: string | null;
    country: string | null;
    currency: string;
    currency_exponent: number;
    timezone: string;
    subscription_status: SubscriptionStatus;
    trial_started_at: string | null;
    trial_ends_at: string | null;
    deletion_scheduled_for?: string | null;
    created_at: string;
    updated_at: string;
  };
}

export interface BackendOrganizationMembership {
  organization: BackendMe['organization'] & {
    legal_name: string | null;
    business_type: string | null;
    address: Record<string, unknown> | null;
    phone: string | null;
    email: string | null;
    tax_identifier: string | null;
    fiscal_year_start: string | null;
  };
  membership_id: string;
  user_id: string;
  is_owner: boolean;
  role: string | null;
}

export interface SignUpPayload {
  full_name: string;
  phone_number: string;
  email: string;
  password: string;
}

export interface AccountSetupState {
  ready: boolean;
  needs_onboarding: boolean;
  phone_number: string | null;
  phone_verification_required: boolean;
  mfa_enabled: boolean;
}

export interface OnboardPayload {
  full_name: string;
  phone_number: string | null;
}

export interface PublicConfig {
  billing_enabled: boolean;
  require_phone_verification: boolean;
  trial_days: number;
  assistant_enabled: boolean;
}

/** The server's reason as one sentence. A list of field errors used to show as "[object Object]". */
export function readableDetail(detail: unknown, status: number): string {
  if (typeof detail === 'string') return detail;
  if (Array.isArray(detail)) {
    const parts = detail.map((d) => {
      if (typeof d === 'string') return d;
      const e = d as { loc?: unknown[]; msg?: string };
      const field = String(e.loc?.filter((x) => typeof x === 'string' && x !== 'body').pop() ?? '').replace(/_/g, ' ');
      const msg = String(e.msg ?? '').replace(/^Value error, /, '');
      return field && !msg.toLowerCase().startsWith(field.toLowerCase()) ? `${field[0].toUpperCase()}${field.slice(1)}: ${msg}` : msg;
    }).filter(Boolean);
    if (parts.length) return parts.slice(0, 3).join(' ');
  }
  if (detail && typeof detail === 'object' && 'message' in detail) return String((detail as { message: unknown }).message);
  return `Something went wrong (${status}). Please try again.`;
}

export class BackendError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
    this.name = 'BackendError';
  }
}

/*
 * Read cache. Pages you just visited open instantly: a GET answered in the last
 * FRESH_MS is reused, identical GETs in flight are shared, and any successful
 * write (sale, payment, product…) clears everything so nothing stale is shown.
 * Entries are per signed-in user and per business.
 */
const FRESH_MS = 15_000;
const KEEP_MS = 10 * 60_000;
type CacheEntry = { at: number; data: unknown };
const readCache = new Map<string, CacheEntry>();
const inFlight = new Map<string, Promise<unknown>>();
let cacheUser: string | null = null;

export function clearBackendCache() {
  readCache.clear();
  inFlight.clear();
}

// Writes made outside this client (e.g. directly through Supabase) announce
// themselves on the event bus: drop cached reads then too.
onDataChanged(() => clearBackendCache());

function cacheKey(path: string, organizationId?: string) {
  return `${cacheUser ?? '-'}|${organizationId ?? '-'}|${path}`;
}

/** Last answer for a GET (even if older than FRESH_MS), for showing something while refreshing. */
export function peekBackendCache<T>(path: string, organizationId?: string): T | undefined {
  const hit = readCache.get(cacheKey(path, organizationId));
  return hit && Date.now() - hit.at < KEEP_MS ? (hit.data as T) : undefined;
}

function abortable<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(new DOMException('Aborted', 'AbortError'));
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new DOMException('Aborted', 'AbortError'));
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (v) => { signal.removeEventListener('abort', onAbort); resolve(v); },
      (e) => { signal.removeEventListener('abort', onAbort); reject(e); },
    );
  });
}

export async function backendRequest<T>(
  path: string,
  options: {
    method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
    signal?: AbortSignal;
    body?: unknown;
    organizationId?: string;
    idempotencyKey?: string;
    /** Skip the read cache (pull-to-refresh, live polling). */
    fresh?: boolean;
  } = {},
): Promise<T> {
  const method = options.method ?? 'GET';
  const cacheable = method === 'GET' && !path.startsWith('/auth') && !path.startsWith('/billing');
  if (cacheable) {
    const { data: { session } } = await supabase.auth.getSession();
    const user = session?.user?.id ?? null;
    if (user !== cacheUser) {
      clearBackendCache();
      cacheUser = user;
    }
    const key = cacheKey(path, options.organizationId);
    const hit = readCache.get(key);
    if (!options.fresh && hit && Date.now() - hit.at < FRESH_MS) return hit.data as T;
    let pending = options.fresh ? undefined : inFlight.get(key);
    if (!pending) {
      // The shared request is not tied to one caller's abort signal, so leaving a
      // page doesn't throw away an answer the next page may need.
      pending = sendRequest<T>(path, { ...options, signal: undefined }).then(
        (data) => {
          readCache.set(key, { at: Date.now(), data });
          return data;
        },
      ).finally(() => {
        if (inFlight.get(key) === pending) inFlight.delete(key);
      });
      inFlight.set(key, pending);
    }
    return abortable(pending as Promise<T>, options.signal);
  }
  return sendRequest<T>(path, options);
}

async function sendRequest<T>(
  path: string,
  options: {
    method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
    signal?: AbortSignal;
    body?: unknown;
    organizationId?: string;
    idempotencyKey?: string;
  },
): Promise<T> {
  const { data: { session } } = await supabase.auth.getSession();
  const isForm = typeof FormData !== 'undefined' && options.body instanceof FormData;
  const headers: Record<string, string> = isForm ? {} : { 'Content-Type': 'application/json' };
  if (session?.access_token) headers.Authorization = `Bearer ${session.access_token}`;
  if (options.organizationId) headers['X-Organization-Id'] = options.organizationId;
  if (options.idempotencyKey) headers['Idempotency-Key'] = options.idempotencyKey;

  const method = options.method ?? 'GET';
  setMonitorBusiness(options.organizationId);
  const started = Date.now();
  let response: Response;
  try {
    response = await fetch(`${API_URL}/api/v1${path}`, {
      method,
      headers,
      body: options.body === undefined ? undefined : isForm ? (options.body as FormData) : JSON.stringify(options.body),
      signal: options.signal,
    });
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') throw error;
    noteRequest(method, path, 0, Date.now() - started);
    throw new BackendError('Cannot reach the BusinessIQ API. Check the API URL and that the backend is running.', 0);
  }
  noteRequest(method, path, response.status, Date.now() - started);

  const text = await response.text();
  let result: unknown;
  try {
    result = text ? JSON.parse(text) : null;
  } catch {
    result = null;
  }
  if (!response.ok) {
    const detail = typeof result === 'object' && result !== null && 'detail' in result
      ? readableDetail((result as { detail: unknown }).detail, response.status)
      : `BusinessIQ API request failed (${response.status}).`;
    throw new BackendError(detail, response.status);
  }
  // Any successful write (sale, payment, expense, stock…) refreshes live views.
  if ((options.method ?? 'GET') !== 'GET') {
    // Anything may have changed: never serve a cached page from before this write.
    clearBackendCache();
    if (!path.startsWith('/assistant') && !path.startsWith('/auth')) emitDataChanged('any');
  }
  return result as T;
}

/** Download a file the API makes (e.g. an Excel copy of a product list). Web only. */
export async function downloadFromApi(path: string, organizationId: string, body: unknown, filename: string): Promise<void> {
  const { data: { session } } = await supabase.auth.getSession();
  const res = await fetch(`${API_URL}/api/v1${path}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Organization-Id': organizationId,
      ...(session?.access_token ? { Authorization: `Bearer ${session.access_token}` } : {}),
    },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new BackendError('Could not make the file. Try again.', res.status);
  const blob = await res.blob();
  if (typeof document === 'undefined') return;
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

export function createIdempotencyKey(): string {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
}

export const backendAuthApi = {
  signUp(payload: SignUpPayload): Promise<{ message: string }> {
    return backendRequest('/auth/signup', { method: 'POST', body: payload });
  },
  resendConfirmation(email: string): Promise<{ message: string }> {
    return backendRequest('/auth/resend-confirmation', { method: 'POST', body: { email } });
  },
  completeSignup(): Promise<AccountSetupState> {
    return backendRequest('/auth/complete-signup', { method: 'POST' });
  },
  onboard(payload: OnboardPayload): Promise<AccountSetupState> {
    return backendRequest('/auth/onboard', { method: 'POST', body: payload });
  },
  syncMfa(): Promise<AccountSetupState> {
    return backendRequest('/auth/mfa/sync', { method: 'POST' });
  },
  completePhoneVerification(phone_number: string): Promise<{ ready: boolean }> {
    return backendRequest('/auth/phone-verification/complete', {
      method: 'POST',
      body: { phone_number },
    });
  },
  meForOrganization(organizationId: string): Promise<BackendMe> {
    return backendRequest('/auth/me', { organizationId });
  },
  profile(): Promise<BackendMe['user']> {
    return backendRequest('/auth/profile');
  },
  updateProfile(payload: { full_name?: string }): Promise<BackendMe['user']> {
    return backendRequest('/auth/profile', { method: 'PATCH', body: payload });
  },
};

export interface BackendOrganizationCreate {
  name: string;
  legal_name?: string | null;
  business_type?: string | null;
  industry?: string | null;
  business_size?: string | null;
  country?: string | null;
  currency: string;
  timezone: string;
  address?: string | null;
  phone?: string | null;
  email?: string | null;
  tax_identifier?: string | null;
  fiscal_year_start?: string | null;
}

export type BackendOrganizationProfile = BackendOrganizationMembership['organization'];

export interface BackendOrganizationSettingsUpdate {
  name: string;
  legal_name: string | null;
  business_type: 'sole_proprietor' | 'llc' | 'corporation' | 'partnership' | 'other' | null;
  industry: string | null;
  business_size: 'micro' | 'small' | 'medium' | null;
  timezone: string;
  address: string | null;
  phone: string | null;
  email: string | null;
  tax_identifier: string | null;
  fiscal_year_start: string | null;
}

export const backendOrganizationApi = {
  list(): Promise<BackendOrganizationMembership[]> {
    return backendRequest('/organizations');
  },
  create(payload: BackendOrganizationCreate): Promise<BackendOrganizationMembership> {
    return backendRequest('/organizations', { method: 'POST', body: payload });
  },
  getSettings(organizationId: string): Promise<BackendOrganizationProfile> {
    return backendRequest('/organizations/settings', { organizationId });
  },
  updateSettings(organizationId: string, payload: BackendOrganizationSettingsUpdate): Promise<BackendOrganizationProfile> {
    return backendRequest('/organizations/settings', { method: 'PATCH', organizationId, body: payload });
  },
};

export interface BackendAuditEvent {
  id: string;
  organization_id: string;
  actor_user_id: string;
  actor_name: string;
  action: string;
  target_type: string;
  target_id: string | null;
  details: Record<string, unknown>;
  occurred_at: string;
}

export const backendAuditApi = {
  listEvents(organizationId: string, limit = 50): Promise<BackendAuditEvent[]> {
    return backendRequest(`/audit/events?limit=${limit}`, { organizationId });
  },
};

export interface BackendIncomeStatement {
  organization_id: string;
  period_start: string;
  period_end: string;
  currency: string;
  currency_basis: 'business_currency';
  accounting_basis: 'accrual';
  source: 'posted_journal_entries';
  lines: { account_code: string; account_name: string; account_type: string; amount: string }[];
  revenue: string;
  cost_of_goods_sold: string;
  gross_profit: string;
  operating_expenses: string;
  operating_income: string;
  other_income: string;
  other_expenses: string;
  net_income: string;
}

export interface BackendBalanceSheet {
  organization_id: string;
  as_of: string;
  currency: string;
  currency_basis: 'business_currency';
  accounting_basis: 'accrual';
  source: 'posted_journal_entries';
  has_activity: boolean;
  assets: BackendIncomeStatement['lines'];
  liabilities: BackendIncomeStatement['lines'];
  equity_accounts: BackendIncomeStatement['lines'];
  current_earnings: string;
  total_assets: string;
  total_liabilities: string;
  total_equity: string;
  liabilities_and_equity: string;
  difference: string;
  is_balanced: boolean;
}

export const backendReportsApi = {
  incomeStatement(organizationId: string, fromDate: string, toDate: string): Promise<BackendIncomeStatement> {
    const query = new URLSearchParams({ from: fromDate, to: toDate });
    return backendRequest(`/reports/income-statement?${query.toString()}`, { organizationId });
  },
  balanceSheet(organizationId: string, asOf: string): Promise<BackendBalanceSheet> {
    const query = new URLSearchParams({ as_of: asOf });
    return backendRequest(`/reports/balance-sheet?${query.toString()}`, { organizationId });
  },
  cashFlow(organizationId: string, fromDate: string, toDate: string): Promise<BackendCashFlow> {
    const query = new URLSearchParams({ from: fromDate, to: toDate });
    return backendRequest(`/reports/cash-flow?${query.toString()}`, { organizationId });
  },
};

export interface BackendCashFlow {
  period_start: string;
  period_end: string;
  currency: string;
  method: string;
  opening_cash: string;
  net_change: string;
  closing_cash: string;
  closing_cash_in_books: string;
  is_reconciled: boolean;
  sections: { key: string; label: string; total: string; lines: { label: string; amount: string }[] }[];
}

export type AssignableBusinessRole = 'manager' | 'accountant' | 'employee' | 'inventory_staff' | 'analyst';

export interface BackendInvitation {
  id: string;
  email: string;
  role: string;
  expires_at: string;
  accepted_at: string | null;
  revoked_at: string | null;
  created_at: string;
}

export interface BackendMember {
  id: string;
  user_id: string;
  full_name: string;
  email: string;
  is_owner: boolean;
  role: string | null;
  joined_at: string;
}

export const backendMembershipApi = {
  listMembers(organizationId: string): Promise<BackendMember[]> {
    return backendRequest('/memberships/members', { organizationId });
  },
  updateMemberRole(organizationId: string, membershipId: string, role: AssignableBusinessRole): Promise<BackendMember> {
    return backendRequest(`/memberships/members/${encodeURIComponent(membershipId)}`, {
      method: 'PATCH', organizationId, body: { role },
    });
  },
  removeMember(organizationId: string, membershipId: string): Promise<void> {
    return backendRequest(`/memberships/members/${encodeURIComponent(membershipId)}`, {
      method: 'DELETE', organizationId,
    });
  },
  createInvitation(organizationId: string, email: string, role: AssignableBusinessRole): Promise<{
    id: string;
    email: string;
    role: AssignableBusinessRole;
    token: string;
    expires_at: string;
  }> {
    return backendRequest('/memberships/invitations', {
      method: 'POST',
      organizationId,
      body: { email, role },
    });
  },
  listInvitations(organizationId: string): Promise<BackendInvitation[]> {
    return backendRequest('/memberships/invitations', { organizationId });
  },
  revokeInvitation(organizationId: string, invitationId: string): Promise<void> {
    return backendRequest(`/memberships/invitations/${encodeURIComponent(invitationId)}`, {
      method: 'DELETE',
      organizationId,
    });
  },
  acceptInvitation(token: string): Promise<{
    organization_id: string;
    organization_name: string;
    membership_id: string;
    role: AssignableBusinessRole;
  }> {
    return backendRequest('/memberships/invitations/accept', {
      method: 'POST',
      body: { token },
    });
  },
};


// ---------------------------------------------------------------------------
// Public configuration (no sign-in needed)
// ---------------------------------------------------------------------------

let configPromise: Promise<PublicConfig> | null = null;
export function getPublicConfig(): Promise<PublicConfig> {
  if (!configPromise) {
    configPromise = fetch(`${API_URL}/api/v1/config`)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error('config'))))
      .catch(() => {
        configPromise = null;
        return { billing_enabled: false, require_phone_verification: true, trial_days: 14, assistant_enabled: false };
      });
  }
  return configPromise;
}

// ---------------------------------------------------------------------------
// Product import, lookup
// ---------------------------------------------------------------------------

export interface ImportRowPayload {
  row_number: number;
  product_id?: string | null;
  name?: string | null;
  sku?: string | null;
  barcode?: string | null;
  unit?: string | null;
  category?: string | null;
  description?: string | null;
  cost_price?: string | null;
  selling_price?: string | null;
  reorder_level?: string | null;
  opening_stock?: string | null;
  active?: string | null;
}

export interface ImportBatchResult {
  received: number;
  created: number;
  updated: number;
  skipped: number;
  errors: { row_number: number; message: string }[];
  warnings: { row_number: number; message: string }[];
  opening_stock_units: number;
  opening_stock_value_cents: number;
}

export interface BackendProduct {
  id: string;
  name: string;
  description: string | null;
  sku: string | null;
  barcode: string | null;
  unit: string | null;
  category_id: string | null;
  supplier_id: string | null;
  cost_price_cents: number;
  selling_price_cents: number;
  stock_quantity: number;
  reorder_level: number;
  is_active: boolean;
  created_at: string;
}

export const backendProductApi = {
  importBatch(
    organizationId: string,
    rows: ImportRowPayload[],
    mode: 'create_or_update' | 'create_only',
    idempotencyKey: string,
    priceCurrency: string | null = null,
    source: 'file' | 'typed' | 'ai' | 'chat' | 'paste' | 'spreadsheet' = 'spreadsheet',
    upload?: { id: string; fileName?: string | null },
  ): Promise<ImportBatchResult> {
    return backendRequest('/products/import', {
      method: 'POST', organizationId, idempotencyKey,
      body: { rows, mode, price_currency: priceCurrency, source, upload_id: upload?.id ?? null, file_name: upload?.fileName ?? null },
    });
  },
  /** Product lists added recently, newest first, with how many of their products are still here. */
  uploads(organizationId: string): Promise<{ uploads: ProductUpload[] }> {
    return backendRequest('/products/uploads', { organizationId, fresh: true });
  },
  /** Remove products: a whole upload (batch_id) or chosen ones. Never-used products are deleted, others hidden. */
  remove(organizationId: string, body: { batch_id?: string; batch_ids?: string[]; product_ids?: string[] }):
    Promise<{ deleted: number; archived: number; kept_names: string[]; stock_value_removed_cents: number }> {
    return backendRequest('/products/remove', { method: 'POST', organizationId, body });
  },
  /** Read a list typed in BusinessIQ, one product per line. Nothing is saved. */
  readTyped(organizationId: string, text: string): Promise<ProductPreview> {
    return backendRequest('/products/import/typed', { method: 'POST', organizationId, body: { text } });
  },
  /** Read an uploaded list (Excel, Word, PDF). Nothing is saved. */
  readFile(organizationId: string, form: FormData): Promise<ProductPreview> {
    return backendRequest('/products/import/read', { method: 'POST', organizationId, body: form });
  },
  /** Check rows again after the owner edits them. Nothing is saved. */
  checkRows(organizationId: string, rows: Record<string, string | number | null>[]): Promise<ProductPreview> {
    return backendRequest('/products/import/check', { method: 'POST', organizationId, body: { rows } });
  },
  /** AI product entry (Growth and Pro): what the owner wrote, as preview rows. Nothing is saved. */
  aiRead(organizationId: string, messages: string[]): Promise<ProductPreview & { reply: string; questions: string[] }> {
    return backendRequest('/products/ai/read', { method: 'POST', organizationId, body: { messages } });
  },
  lookup(organizationId: string, code: string): Promise<BackendProduct> {
    return backendRequest(`/products/lookup?code=${encodeURIComponent(code)}`, { organizationId });
  },
  search(organizationId: string, opts: { q?: string; limit?: number; offset?: number; lowStock?: boolean; activeOnly?: boolean }): Promise<BackendProduct[]> {
    const params = new URLSearchParams({
      limit: String(opts.limit ?? 50),
      offset: String(opts.offset ?? 0),
      active_only: String(opts.activeOnly ?? false),
    });
    if (opts.q) params.set('q', opts.q);
    if (opts.lowStock) params.set('low_stock', 'true');
    return backendRequest(`/products?${params.toString()}`, { organizationId });
  },
  count(organizationId: string, activeOnly = false): Promise<{ count: number }> {
    return backendRequest(`/products/count?active_only=${activeOnly}`, { organizationId });
  },
};

// ---------------------------------------------------------------------------
// Analytics (live dashboard, alerts)
// ---------------------------------------------------------------------------

export type InsightTone = 'positive' | 'neutral' | 'warning' | 'critical';

export interface StockAlertItem {
  product_id: string;
  name: string;
  sku: string | null;
  barcode: string | null;
  unit: string | null;
  stock: number;
  reorder_level: number;
  units_sold_30d: number;
  avg_daily_units: number;
  days_of_cover: number | null;
  suggested_reorder: number;
  cost_price: number;
  severity: 'out_of_stock' | 'low_stock' | 'stockout_risk';
}

export interface StockAlerts {
  generated_at: string;
  window_days: number;
  out_of_stock_count: number;
  low_stock_count: number;
  stockout_risk_count: number;
  items: StockAlertItem[];
}

export interface DashboardQuery {
  days?: number;
  period?: 'this_month' | 'last_month' | 'this_year';
  from?: string;
  to?: string;
  categoryId?: string | null;
  granularity?: 'auto' | 'day' | 'week' | 'month';
}

export interface MoneyByCurrency {
  currency: string;
  main: boolean;
  rate: number | null;
  cash: number;
  bank: number;
  total: number;
  value_in_main: number;
}

export interface DashboardData {
  money_by_currency?: MoneyByCurrency[];
  organization_id: string;
  currency: string;
  currency_exponent: number;
  accounting_basis: string;
  source: string;
  period_days: number;
  period_start: string;
  period_end: string;
  previous_period_start: string;
  previous_period_end: string;
  generated_at: string;
  has_activity: boolean;
  granularity: 'day' | 'week' | 'month';
  category: { id: string; name: string } | null;
  sparklines: { revenue: number[]; gross_profit: number[]; net_profit: number[]; cash_balance: number[] };
  trend: { start: string; revenue: number; costs: number; profit: number; gross_profit: number; sales: number }[];
  category_breakdown: { category_id: string | null; name: string; revenue: number; gross_profit: number; margin_pct: number | null; quantity: number }[];
  data_quality: { products_missing_cost: number; products_priced_below_cost: number; revenue_share_without_cost_pct: number };
  kpis: {
    revenue: number; revenue_previous: number; revenue_change_pct: number | null;
    cost_of_goods_sold: number; gross_profit: number; gross_profit_previous: number; gross_profit_change_pct: number | null; gross_margin_pct: number | null;
    expenses: number; expenses_previous: number; expenses_change_pct: number | null;
    net_profit: number; net_profit_previous: number; net_profit_change_pct: number | null; net_margin_pct: number | null;
    cash_balance: number; cash_balance_start: number; cash_change_pct: number | null; cash_on_hand: number; bank_balance: number;
    receivables: number; payables: number; inventory_value: number; inventory_retail_value: number;
    sales_count: number; sales_count_previous: number; sales_count_change_pct: number | null;
    units_sold: number; average_sale: number; customers_served: number; customers_total: number;
    today_sales_count: number; today_revenue: number;
  };
  series: { date: string; revenue: number; costs: number; gross_profit: number; profit: number; cash_in: number; cash_out: number; cash_balance: number; sales: number }[];
  expense_breakdown: { name: string; amount: number }[];
  top_products: {
    product_id: string; name: string; category: string; quantity: number; revenue: number; gross_profit: number;
    margin_pct: number | null; stock: number; low_stock: boolean; days_of_cover: number | null;
  }[];
  payment_methods: { method: string; amount: number; count: number }[];
  receivables_aging: { '0_30': number; '31_60': number; '61_90': number; over_90: number };
  top_debtors: { customer_id: string; name: string; amount: number; oldest_sale: string | null }[];
  inventory: {
    active_products: number; out_of_stock: number; low_stock: number; stockout_risk: number; value: number;
    alerts: StockAlertItem[];
  };
  forecast: null | {
    label: 'forecast'; method: string; horizon_days: number; interval: string;
    points: { date: string; value: number; low: number; high: number }[];
    total: number; total_low: number; total_high: number;
    backtest_mae: number | null; naive_mae: number | null; history_days: number;
  };
  forecast_note: string | null;
  anomalies: { date: string; value: number; direction: 'high' | 'low'; kind?: 'high' | 'low' | 'no_sales'; expected?: number }[];
  insights: { tone: InsightTone; title: string; detail: string }[];
}

function dashboardPath(query: DashboardQuery): string {
  const params = new URLSearchParams();
  if (query.period) {
    params.set('period', query.period);
  } else if (query.from && query.to) {
    params.set('from', query.from);
    params.set('to', query.to);
  } else {
    params.set('days', String(query.days ?? 30));
  }
  if (query.categoryId) params.set('category_id', query.categoryId);
  params.set('granularity', query.granularity ?? 'auto');
  return `/analytics/dashboard?${params.toString()}`;
}

export const backendAnalyticsApi = {
  dashboard(organizationId: string, query: DashboardQuery, signal?: AbortSignal, fresh = false): Promise<DashboardData> {
    return backendRequest(dashboardPath(query), { organizationId, signal, fresh });
  },
  cachedDashboard(organizationId: string, query: DashboardQuery): DashboardData | undefined {
    return peekBackendCache<DashboardData>(dashboardPath(query), organizationId);
  },
  categories(organizationId: string): Promise<{ id: string; name: string; product_count: number }[]> {
    return backendRequest('/categories', { organizationId });
  },
  alerts(organizationId: string, limit = 100, fresh = false): Promise<StockAlerts> {
    return backendRequest(`/analytics/alerts?limit=${limit}`, { organizationId, fresh });
  },
  dataCheck(organizationId: string, fresh = false): Promise<DataCheck> {
    return backendRequest('/analytics/data-check', { organizationId, fresh });
  },
  live(organizationId: string, query: DashboardQuery, signal?: AbortSignal): Promise<LiveAnalytics> {
    return backendRequest(livePath(query), { organizationId, signal, fresh: true });
  },
  cachedLive(organizationId: string, query: DashboardQuery): LiveAnalytics | undefined {
    return peekBackendCache<LiveAnalytics>(livePath(query), organizationId);
  },
};

function livePath(query: DashboardQuery): string {
  const params = new URLSearchParams();
  if (query.from && query.to) {
    params.set('from', query.from);
    params.set('to', query.to);
  } else {
    params.set('days', String(Math.max(7, query.days ?? 30)));
  }
  return `/analytics/live?${params.toString()}`;
}

export interface LiveSale {
  id: string;
  reference: string | null;
  sale_date: string | null;
  recorded_at: string | null;
  status: string;
  payment_status: string;
  revenue: number;
  total: number;
  customer: string | null;
  items: number;
  first_item: string | null;
}

export interface LiveAnalytics {
  organization_id: string;
  currency: string;
  timezone: string;
  pulse: string;
  generated_at: string;
  period_start: string;
  period_end: string;
  today: {
    date: string;
    current_hour: number;
    by_hour: number[];
    sales_by_hour: number[];
    compare_date: string;
    compare_by_hour: number[];
  };
  heatmap: { revenue: number[][]; sales: number[][]; timed_sales: number; total_sales: number };
  recent_sales: LiveSale[];
}

export interface DataCheckItem {
  key: string;
  status: 'ok' | 'fix' | 'info';
  title: string;
  detail: string;
  count: number | null;
  action: { label: string; route: string } | null;
}

export interface DataCheck {
  checks: DataCheckItem[];
  to_fix: number;
  as_of: string;
  readiness: {
    recorded_days: number;
    span_days: number;
    forecast_ready: boolean;
    alerts_ready: boolean;
    patterns_ready: boolean;
    forecast_needs: number;
    alerts_needs: number;
    patterns_needs: number;
  };
}

// ---------------------------------------------------------------------------
// AI assistant
// ---------------------------------------------------------------------------

export interface AssistantReply {
  reply: string;
  tools_used: { name: string; input: Record<string, unknown> }[];
  messages_remaining_today: number;
  model: string;
}

export const backendAssistantApi = {
  status(organizationId: string): Promise<{ enabled: boolean; daily_limit: number; model: string }> {
    return backendRequest('/assistant/status', { organizationId });
  },
  chat(organizationId: string, messages: { role: 'user' | 'assistant'; content: string }[]): Promise<AssistantReply> {
    return backendRequest('/assistant/chat', { method: 'POST', organizationId, body: { messages } });
  },
};

// ---------------------------------------------------------------------------
// Billing
// ---------------------------------------------------------------------------

export interface BillingStatus {
  plan: PlanKey;
  effective_plan: PlanKey;
  features: string[];
  max_users: number;
  max_extra_currencies: number;
  billing_enabled: boolean;
  free_access: boolean;
  subscription_status: string;
  trial_ends_at: string | null;
  trial_days_remaining: number | null;
  has_access: boolean;
  phone_verification_required: boolean;
  can_manage_billing: boolean;
  has_stripe_customer: boolean;
}

export const backendBillingApi = {
  status(organizationId: string): Promise<BillingStatus> {
    return backendRequest('/billing/status', { organizationId });
  },
  switchPlan(organizationId: string, plan: PlanKey): Promise<{ plan: PlanKey; name: string }> {
    return backendRequest('/billing/plan', { method: 'POST', organizationId, body: { plan } });
  },
  checkout(organizationId: string): Promise<{ url: string }> {
    return backendRequest('/billing/checkout-session', { method: 'POST', organizationId });
  },
  portal(organizationId: string): Promise<{ url: string }> {
    return backendRequest('/billing/portal-session', { method: 'POST', organizationId });
  },
  plans(organizationId: string): Promise<{ plans: PlanInfo[]; feature_names: Record<string, string> }> {
    return backendRequest('/billing/plans', { organizationId });
  },
};

export type PlanKey = 'simple' | 'full';

export interface PlanInfo {
  key: PlanKey;
  name: string;
  price_usd: number;
  tagline: string;
  features: string[];
  max_users: number;
  max_extra_currencies: number;
}

// ---------------------------------------------------------------------------
// Sales recorded in another system (POS export)
// ---------------------------------------------------------------------------

export interface SalesImportRowPayload {
  row_number: number;
  date?: string;
  receipt?: string;
  barcode?: string;
  sku?: string;
  product?: string;
  quantity?: string;
  unit_price?: string;
  line_total?: string;
  discount?: string;
  payment_method?: string;
  type?: string;
  currency?: string;
}

export interface SalesImportResult {
  receipts_created: number;
  receipts_already_imported: number;
  lines_imported: number;
  revenue_cents: number;
  refunds_created?: number;
  refunded_cents?: number;
  errors: { row_number: number; message: string }[];
  warnings: { row_number: number; message: string }[];
}

export const backendSalesImportApi = {
  importBatch(
    organizationId: string,
    rows: SalesImportRowPayload[],
    dateOrder: 'dmy' | 'mdy',
    defaultPaymentMethod: string,
    currency: string | null = null,
  ): Promise<SalesImportResult> {
    return backendRequest('/sales/import', {
      method: 'POST',
      organizationId,
      body: { rows, date_order: dateOrder, default_payment_method: defaultPaymentMethod, currency },
    });
  },
};

// ---------------------------------------------------------------------------
// Daily totals (from a till's end-of-day report) and stock counts
// ---------------------------------------------------------------------------

export type TotalsMethod = 'cash' | 'mobile_money' | 'card' | 'bank' | 'other';

export interface DailyTotals {
  id: string;
  day: string;
  till: string;
  total_cents: number;
  by_method: Partial<Record<TotalsMethod, number>>;
  note: string | null;
}

export interface StockCountPreview {
  as_of: string;
  book_value_cents: number;
  last_count: string | null;
  item_level_sales_since_last_count: number;
}

export const backendBookkeepingApi = {
  listDailyTotals(organizationId: string): Promise<DailyTotals[]> {
    return backendRequest('/bookkeeping/daily-totals', { organizationId, fresh: true });
  },
  recordDailyTotals(organizationId: string, body: { day: string; till: string; amounts: { method: TotalsMethod; amount_cents: number; currency?: string | null }[]; note?: string }): Promise<DailyTotals> {
    return backendRequest('/bookkeeping/daily-totals', { method: 'POST', organizationId, body });
  },
  deleteDailyTotals(organizationId: string, id: string): Promise<null> {
    return backendRequest(`/bookkeeping/daily-totals/${id}`, { method: 'DELETE', organizationId });
  },
  stockCountPreview(organizationId: string, asOf?: string): Promise<StockCountPreview> {
    return backendRequest(`/bookkeeping/stock-count${asOf ? `?as_of=${asOf}` : ''}`, { organizationId, fresh: true });
  },
  recordStockCount(organizationId: string, body: { as_of: string; counted_value_cents: number; note?: string }): Promise<{ book_value_cents: number; counted_value_cents: number; cost_of_goods_sold_cents: number }> {
    return backendRequest('/bookkeeping/stock-count', { method: 'POST', organizationId, body });
  },
};

// ---------------------------------------------------------------------------
// Feedback about BusinessIQ itself, from the businesses using it
// ---------------------------------------------------------------------------
export type FeedbackKind = 'review' | 'problem' | 'idea';
export type FeedbackStatusValue = 'new' | 'published' | 'hidden';

export interface FeedbackInput {
  rating: number;
  kind: FeedbackKind;
  comment?: string | null;
  allow_public: boolean;
  public_name?: string | null;
  public_business?: string | null;
  public_location?: string | null;
  organization_id?: string | null;
  page?: string | null;
}

export interface FeedbackState {
  last_submitted_at: string | null;
  account_created_at: string | null;
  is_platform_admin: boolean;
}

export interface PublicReviewsData {
  average: number | null;
  count: number;
  distribution: Record<string, number>;
  reviews: { rating: number; comment: string | null; name: string | null; business: string | null; location: string | null; date: string }[];
}

export interface AdminFeedbackItem {
  id: string;
  created_at: string;
  rating: number;
  kind: FeedbackKind;
  comment: string | null;
  allow_public: boolean;
  public_name: string | null;
  public_business: string | null;
  public_location: string | null;
  status: FeedbackStatusValue;
  published_at: string | null;
  page: string | null;
  user_email: string | null;
  business_name: string | null;
  industry: string | null;
  country: string | null;
}

export const backendFeedbackApi = {
  submit(body: FeedbackInput): Promise<{ id: string }> {
    return backendRequest('/feedback', { method: 'POST', body });
  },
  status(): Promise<FeedbackState> {
    return backendRequest('/feedback/status', { fresh: true });
  },
  async publicReviews(): Promise<PublicReviewsData> {
    const response = await fetch(`${API_URL}/api/v1/public/reviews`);
    if (!response.ok) throw new BackendError('Could not load reviews.', response.status);
    return response.json();
  },
  adminList(status?: FeedbackStatusValue): Promise<AdminFeedbackItem[]> {
    return backendRequest(`/admin/feedback${status ? `?status=${status}` : ''}`, { fresh: true });
  },
  adminSetStatus(id: string, status: FeedbackStatusValue): Promise<AdminFeedbackItem> {
    return backendRequest(`/admin/feedback/${id}`, { method: 'PATCH', body: { status } });
  },
  adminExport(): Promise<unknown> {
    return backendRequest('/admin/feedback/export', { fresh: true });
  },
  pilot(): Promise<PilotOverview> {
    return backendRequest('/admin/pilot', { fresh: true });
  },
  setPlan(organizationId: string, plan: PlanKey, status: 'active' | 'trialing' | 'past_due' | 'canceled' = 'active'): Promise<{ plan: PlanKey; subscription_status: string }> {
    return backendRequest(`/admin/organizations/${organizationId}/plan`, { method: 'PATCH', body: { plan, status } });
  },
};

export interface PilotShop {
  id: string;
  name: string;
  plan: PlanKey;
  subscription_status: string;
  created_at: string;
  status: 'active' | 'quiet' | 'inactive' | 'not started';
  last_activity_at: string | null;
  members: number;
  products: number;
  entries_last_7_days: number;
  days_with_sales: number | null;
  to_fix: string[];
  assistant_messages_last_7_days: number;
  errors_last_7_days: number;
  open_problem_reports: number;
}

export interface PilotProblem {
  source: 'server' | 'app';
  where: string;
  kind: string;
  message: string;
  count: number;
  shop: string | null;
  first_seen_at: string;
  last_seen_at: string;
}

export interface PilotOverview {
  as_of: string;
  summary: { shops: number; active_today: number; errors_last_7_days: number; open_problem_reports: number };
  shops: PilotShop[];
  problems: PilotProblem[];
}

// ---------------------------------------------------------------------------
// Your data: download everything, delete the business
// ---------------------------------------------------------------------------
export interface DeletionState {
  scheduled_for: string | null;
  requested_at: string | null;
  grace_days: number;
}

export const backendBusinessDataApi = {
  /** The whole business as a zip of CSV files. */
  async download(organizationId: string): Promise<{ blob: Blob; filename: string }> {
    const { data: { session } } = await supabase.auth.getSession();
    const response = await fetch(`${API_URL}/api/v1/business-data/export`, {
      headers: {
        ...(session?.access_token ? { Authorization: `Bearer ${session.access_token}` } : {}),
        'X-Organization-Id': organizationId,
      },
    });
    if (!response.ok) {
      let detail = 'Could not prepare your download. Try again in a minute.';
      try {
        const body = await response.json();
        if (body?.detail != null) detail = readableDetail(body.detail, response.status);
      } catch { /* not JSON */ }
      throw new BackendError(detail, response.status);
    }
    const match = /filename="([^"]+)"/.exec(response.headers.get('Content-Disposition') ?? '');
    return { blob: await response.blob(), filename: match?.[1] ?? 'businessiq-data.zip' };
  },
  startFresh(organizationId: string, confirmName: string): Promise<void> {
    return backendRequest('/business-data/reset', { method: 'POST', organizationId, body: { confirm_name: confirmName } });
  },
  deletion(organizationId: string): Promise<DeletionState> {
    return backendRequest('/business-data/deletion', { organizationId, fresh: true });
  },
  requestDeletion(organizationId: string, confirmName: string): Promise<DeletionState> {
    return backendRequest('/business-data/deletion', { method: 'POST', organizationId, body: { confirm_name: confirmName } });
  },
  cancelDeletion(organizationId: string): Promise<DeletionState> {
    return backendRequest('/business-data/deletion', { method: 'DELETE', organizationId });
  },
};

// ---------------------------------------------------------------------------
// Currencies: the business's other currencies and the rates the owner sets
// ---------------------------------------------------------------------------
export interface BusinessCurrency {
  currency: string;
  currency_exponent: number;
  rate: string | null;            // 1 unit of this currency = rate units of the main currency
  rate_effective_on: string | null;
  held: { cash_cents: number; bank_cents: number; value_main_cents: number };
}

export interface CurrenciesState {
  main: string;
  main_exponent: number;
  currencies: BusinessCurrency[];
}

export const backendCurrencyApi = {
  list(organizationId: string, fresh = false): Promise<CurrenciesState> {
    return backendRequest('/currencies', { organizationId, fresh });
  },
  add(organizationId: string, currency: string, rate: string): Promise<BusinessCurrency> {
    return backendRequest('/currencies', { method: 'POST', organizationId, body: { currency, rate } });
  },
  setRate(organizationId: string, currency: string, rate: string, effectiveOn?: string): Promise<{ revaluation_main_cents: number }> {
    return backendRequest(`/currencies/${currency}/rate`, { method: 'POST', organizationId, body: { rate, effective_on: effectiveOn ?? null } });
  },
  history(organizationId: string, currency: string): Promise<{ rate: string; effective_on: string; created_at: string | null }[]> {
    return backendRequest(`/currencies/${currency}/rates`, { organizationId, fresh: true });
  },
  remove(organizationId: string, currency: string): Promise<null> {
    return backendRequest(`/currencies/${currency}`, { method: 'DELETE', organizationId });
  },
};

export interface WhatsAppStatus {
  enabled: boolean;
  included_in_plan: boolean;
  business_number: string | null;
  link: { phone: string | null; connected_at: string | null; last_message_at: string | null } | null;
}

export interface WhatsAppCode {
  code: string;
  expires_at: string;
  business_number: string | null;
  whatsapp_url: string | null;
}

export const whatsappApi = {
  status(organizationId: string): Promise<WhatsAppStatus> {
    return backendRequest('/whatsapp/status', { organizationId, fresh: true });
  },
  startLink(organizationId: string): Promise<WhatsAppCode> {
    return backendRequest('/whatsapp/link', { method: 'POST', organizationId });
  },
  unlink(organizationId: string): Promise<void> {
    return backendRequest('/whatsapp/link', { method: 'DELETE', organizationId });
  },
};

// Whether WhatsApp bookkeeping is switched on (one answer per business per session).
const waLive = new Map<string, Promise<boolean>>();
export function whatsappLive(organizationId: string): Promise<boolean> {
  let p = waLive.get(organizationId);
  if (!p) {
    p = whatsappApi.status(organizationId).then((s) => s.enabled).catch(() => {
      waLive.delete(organizationId);
      return false;
    });
    waLive.set(organizationId, p);
  }
  return p;
}

// ---------------------------------------------------------------------------
// Invoices and receipts
// ---------------------------------------------------------------------------

export type DocStatus = 'paid' | 'partial' | 'unpaid' | 'overdue';

export interface DocumentRow {
  kind: 'invoice' | 'receipt';
  number: string;
  sale_id: string | null;
  payment_id: string | null;
  date: string;
  due_date: string | null;
  customer_id: string | null;
  customer_name: string | null;
  customer_phone: string | null;
  items: string;
  total_cents: number;
  paid_cents: number;
  balance_cents: number;
  status: DocStatus;
  payment_kind: 'sale' | 'installment' | 'final' | null;
}

export interface DocumentSummary {
  owed_cents: number;
  open_invoices: number;
  overdue_cents: number;
  overdue_invoices: number;
  due_this_week_cents: number;
  collected_this_month_cents: number;
  receipts_this_month: number;
}

export interface DocParty { name: string; lines: string[] }

export interface DocumentDetail {
  kind: 'invoice' | 'receipt';
  number: string;
  title: string;
  status: DocStatus;
  issue_date: string;
  due_date: string | null;
  business: DocParty;
  customer: DocParty | null;
  lines: { description: string; quantity: number | null; unit_price_cents: number | null; amount_cents: number }[];
  subtotal_cents: number;
  discount_cents: number;
  tax_cents: number;
  total_cents: number;
  paid_cents: number;
  balance_cents: number;
  payments: { date: string; receipt_number: string | null; method: string; amount_cents: number; payment_id: string | null }[];
  currency: string;
  currency_exponent: number;
  note: string | null;
  sale_id: string | null;
  payment_id: string | null;
  sale_reference: string | null;
  related: { kind: 'invoice' | 'receipt'; number: string; sale_id?: string; payment_id?: string; left_after_cents?: number; total_cents?: number }[];
  customer_phone: string | null;
  customer_id: string | null;
}

export interface DocumentQuery {
  kind?: 'all' | 'invoice' | 'receipt';
  status?: 'all' | 'open' | 'paid' | 'partial' | 'unpaid' | 'overdue';
  q?: string;
  limit?: number;
  offset?: number;
}

export const documentsApi = {
  list(organizationId: string, query: DocumentQuery = {}): Promise<{ rows: DocumentRow[]; total: number }> {
    const p = new URLSearchParams();
    if (query.kind && query.kind !== 'all') p.set('kind', query.kind);
    if (query.status && query.status !== 'all') p.set('status', query.status);
    if (query.q?.trim()) p.set('q', query.q.trim());
    p.set('limit', String(query.limit ?? 50));
    p.set('offset', String(query.offset ?? 0));
    return backendRequest(`/documents?${p.toString()}`, { organizationId, fresh: true });
  },
  summary(organizationId: string): Promise<DocumentSummary> {
    return backendRequest('/documents/summary', { organizationId, fresh: true });
  },
  sale(organizationId: string, saleId: string, as: 'auto' | 'invoice' | 'receipt' = 'auto'): Promise<DocumentDetail> {
    return backendRequest(`/documents/sale/${saleId}?as=${as}`, { organizationId, fresh: true });
  },
  payment(organizationId: string, paymentId: string): Promise<DocumentDetail> {
    return backendRequest(`/documents/payment/${paymentId}`, { organizationId, fresh: true });
  },
  issueInvoice(organizationId: string, saleId: string): Promise<DocumentDetail> {
    return backendRequest(`/documents/sale/${saleId}/invoice`, { method: 'POST', organizationId });
  },
  setDueDate(organizationId: string, saleId: string, dueDate: string): Promise<DocumentDetail> {
    return backendRequest(`/documents/sale/${saleId}/due-date`, { method: 'PATCH', organizationId, body: { due_date: dueDate } });
  },
  settings(organizationId: string): Promise<{ invoice_due_days: number; document_note: string | null }> {
    return backendRequest('/documents/settings', { organizationId, fresh: true });
  },
  saveSettings(organizationId: string, body: { invoice_due_days: number; document_note: string | null }) {
    return backendRequest<{ invoice_due_days: number; document_note: string | null }>('/documents/settings', { method: 'PUT', organizationId, body });
  },
};


// ---------------------------------------------------------------------------
// Product upload preview
// ---------------------------------------------------------------------------

export type PreviewField = 'name' | 'category' | 'cost_price' | 'selling_price' | 'unit' | 'opening_stock' | 'barcode' | 'sku' | 'reorder_level' | 'description';

/** One product list that was added (a file, a typed list, or AI). Undo removes all of its products. */
export interface ProductUpload { batches: string[]; products: number; at: string; file_name: string | null; source: string | null }

export interface PreviewRow {
  row_number: number;
  /** The row in the owner's own file, and what was written there. */
  file_row?: number | null;
  found?: Partial<Record<PreviewField, string>>;
  values: Record<PreviewField, string>;
  source: 'file' | 'typed' | 'ai' | 'chat';
  issues: { field: PreviewField | null; level: 'error' | 'warning'; message: string }[];
  status: 'new' | 'update' | 'error';
  product_id: string | null;
  match: { name: string; by: 'barcode' | 'sku' | 'name' | 'chosen'; sku: string | null } | null;
}

export interface ProductPreview {
  rows: PreviewRow[];
  counts: { new: number; update: number; error: number; warning: number };
  file_kind?: string;
  notes?: string[];
  unreadable?: string[];
  used_ai?: boolean;
  /** What was wrong or left out in the uploaded file, most serious first. */
  file_check?: { level: 'error' | 'warning' | 'info'; message: string }[];
  columns?: { understood: { heading: string; as: string }[]; ignored: string[] };
  /** Exactly what to change in the owner's file: row, column, what was found, and how to fix it. */
  fixes?: { level: 'error' | 'warning'; row: number | null; column: string | null; heading: string | null; product: string; found: string; problem: string; fix: string }[];
}
