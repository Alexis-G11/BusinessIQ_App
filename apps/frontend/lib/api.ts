/**
 * Supabase API service — real backend.
 *
 * All functions use the Supabase client defined in lib/supabase.ts.
 * Thin client over the BusinessIQ API and Supabase Auth.
 */

import { Platform } from 'react-native';
import * as WebBrowser from 'expo-web-browser';
import * as Linking from 'expo-linking';
import { supabase } from '@/lib/supabase';
import {
  type AccountSetupState,
  type OnboardPayload,
  backendAuthApi,
  backendOrganizationApi,
  backendRequest,
  createIdempotencyKey,
  type BackendOrganizationMembership,
} from '@/lib/backend';
import type {
  Profile,
  Business,
  Membership,
  BusinessType,
  BusinessRole,
  Product,
  Contact,
  Sale,
  SaleItem,
  Expense,
  Invoice,
  Payment,
  Purchase,
  ExpenseCategory,
  PaymentMethod,
  SaleStatus,
  InvoiceStatus,
  ContactType,
  SubscriptionPlan,
  SubscriptionStatus,
} from '@/types';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface AuthSession {
  user: { id: string; email: string };
  access_token: string;
}

export function moneyToCents(value: string | number, currencyExponent = 2): number {
  const raw = String(value).trim().replace(/[,\s]/g, '').replace(/^(\d+)\.0+$/, currencyExponent === 0 ? '$1' : '$&');
  if (!raw) return 0;
  if (!Number.isInteger(currencyExponent) || currencyExponent < 0 || currencyExponent > 2) {
    throw new Error('This currency precision is not supported.');
  }
  const match = currencyExponent === 0
    ? /^(\d+)$/.exec(raw)
    : new RegExp(`^(?:(\\d+)(?:\\.(\\d{0,${currencyExponent}}))?|\\.(\\d{1,${currencyExponent}}))$`).exec(raw);
  if (!match) throw new Error(`Enter an amount with no more than ${currencyExponent} decimal place${currencyExponent === 1 ? '' : 's'}.`);
  const whole = Number(match[1] ?? '0');
  const fractional = Number((match[2] ?? match[3] ?? '').padEnd(2, '0') || '0');
  const cents = whole * 100 + fractional;
  if (!Number.isSafeInteger(cents)) throw new Error('This amount is too large.');
  return cents;
}

export function productFromBackend(row: {
  id: string;
  name: string;
  description: string | null;
  sku: string | null;
  barcode: string | null;
  unit: string | null;
  category_id: string | null;
  cost_price_cents: number;
  selling_price_cents: number;
  price_currency?: string | null;
  stock_quantity: number;
  reorder_level: number;
  is_active: boolean;
  created_at: string;
}, businessId: string): Product {
  return {
    id: row.id,
    business_id: businessId,
    category_id: row.category_id,
    name: row.name,
    sku: row.sku,
    barcode: row.barcode,
    description: row.description,
    cost_price: row.cost_price_cents / 100,
    selling_price: row.selling_price_cents / 100,
    price_currency: row.price_currency ?? null,
    stock_quantity: row.stock_quantity,
    reorder_threshold: row.reorder_level,
    unit: row.unit ?? 'piece',
    is_active: row.is_active,
    created_at: row.created_at,
    updated_at: row.created_at,
  };
}

// ---------------------------------------------------------------------------
// Auth API
// ---------------------------------------------------------------------------

export const authApi = {
  async getSession(): Promise<AuthSession | null> {
    const { data } = await supabase.auth.getSession();
    if (!data.session) return null;
    return {
      user: { id: data.session.user.id, email: data.session.user.email ?? '' },
      access_token: data.session.access_token,
    };
  },

  async signIn(email: string, password: string): Promise<AuthSession> {
    const { data, error } = await supabase.auth.signInWithPassword({ email, password });
    if (error) throw error;
    return {
      user: { id: data.user.id, email: data.user.email ?? '' },
      access_token: data.session!.access_token,
    };
  },

  async completeAccountSetup(): Promise<AccountSetupState> {
    return backendAuthApi.completeSignup();
  },

  async onboard(payload: OnboardPayload): Promise<AccountSetupState> {
    return backendAuthApi.onboard(payload);
  },

  /** Where Supabase sends people back after Google, magic links and email confirmation. */
  redirectUrl(): string {
    if (Platform.OS === 'web' && typeof window !== 'undefined') return `${window.location.origin}/auth/callback`;
    return Linking.createURL('/auth/callback');
  },

  async signInWithGoogle(): Promise<void> {
    const redirectTo = authApi.redirectUrl();
    if (Platform.OS === 'web') {
      const { error } = await supabase.auth.signInWithOAuth({
        provider: 'google',
        options: { redirectTo, queryParams: { prompt: 'select_account' } },
      });
      if (error) throw error;
      return; // the browser leaves for Google and returns to /auth/callback
    }
    const { data, error } = await supabase.auth.signInWithOAuth({
      provider: 'google',
      options: { redirectTo, skipBrowserRedirect: true },
    });
    if (error) throw error;
    const result = await WebBrowser.openAuthSessionAsync(data.url, redirectTo);
    if (result.type !== 'success') throw new Error('Google sign-in was cancelled.');
    const url = new URL(result.url);
    const code = url.searchParams.get('code');
    if (code) {
      const { error: exchangeError } = await supabase.auth.exchangeCodeForSession(code);
      if (exchangeError) throw exchangeError;
      return;
    }
    const hash = new URLSearchParams(url.hash.replace(/^#/, ''));
    const access_token = hash.get('access_token');
    const refresh_token = hash.get('refresh_token');
    if (!access_token || !refresh_token) throw new Error('Google sign-in did not complete.');
    const { error: sessionError } = await supabase.auth.setSession({ access_token, refresh_token });
    if (sessionError) throw sessionError;
  },

  /** Passwordless sign-in for existing accounts (never creates new accounts). */
  async sendMagicLink(email: string): Promise<void> {
    const { error } = await supabase.auth.signInWithOtp({
      email,
      options: { shouldCreateUser: false, emailRedirectTo: authApi.redirectUrl() },
    });
    // Do not reveal whether the address has an account.
    if (error && !/not found|signups not allowed/i.test(error.message)) throw error;
  },

  async assuranceLevel(): Promise<{ current: string | null; next: string | null }> {
    const { data, error } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
    if (error) return { current: null, next: null };
    return { current: data.currentLevel, next: data.nextLevel };
  },

  async listTotpFactors(): Promise<{ id: string; friendly_name?: string; status: string; created_at: string }[]> {
    const { data, error } = await supabase.auth.mfa.listFactors();
    if (error) throw error;
    return (data?.all ?? []).filter((f) => f.factor_type === 'totp') as never;
  },

  async enrollTotp(): Promise<{ factorId: string; qrCode: string; secret: string; uri: string }> {
    // Remove abandoned, unverified enrolments first so the name stays free.
    const existing = await authApi.listTotpFactors();
    await Promise.all(existing.filter((f) => f.status !== 'verified').map((f) => supabase.auth.mfa.unenroll({ factorId: f.id })));
    const { data, error } = await supabase.auth.mfa.enroll({
      factorType: 'totp',
      friendlyName: `Authenticator ${new Date().toISOString().slice(0, 10)}`,
      issuer: 'BusinessIQ',
    });
    if (error) throw error;
    return { factorId: data.id, qrCode: data.totp.qr_code, secret: data.totp.secret, uri: data.totp.uri };
  },

  async verifyTotp(factorId: string, code: string): Promise<void> {
    const { error } = await supabase.auth.mfa.challengeAndVerify({ factorId, code: code.replace(/\s/g, '') });
    if (error) throw new Error(/invalid/i.test(error.message) ? 'That code is not right. Check the time on your phone and try again.' : error.message);
    await backendAuthApi.syncMfa();
  },

  async unenrollTotp(factorId: string): Promise<void> {
    const { error } = await supabase.auth.mfa.unenroll({ factorId });
    if (error) throw error;
    await supabase.auth.refreshSession();
    await backendAuthApi.syncMfa();
  },

  async signOutEverywhere(): Promise<void> {
    await supabase.auth.signOut({ scope: 'global' });
  },

  async changePassword(password: string): Promise<void> {
    const { error } = await supabase.auth.updateUser({ password });
    if (error) throw error;
  },

  async signUp(email: string, password: string, fullName: string, phone: string): Promise<void> {
    // The business (with its currency) is created on the first screen after sign-in.
    await backendAuthApi.signUp({ email, password, full_name: fullName, phone_number: phone });
  },

  async resendConfirmation(email: string): Promise<void> {
    await backendAuthApi.resendConfirmation(email);
  },

  async sendPhoneVerification(phone: string): Promise<void> {
    const { error } = await supabase.auth.updateUser({ phone });
    if (error) throw error;
  },

  async verifyPhoneCode(phone: string, token: string): Promise<void> {
    const { error } = await supabase.auth.verifyOtp({
      phone,
      token,
      type: 'phone_change',
    });
    if (error) throw error;
  },

  async completePhoneVerification(phone: string): Promise<void> {
    await backendAuthApi.completePhoneVerification(phone);
  },

  async sendPasswordRecoveryCode(email: string): Promise<void> {
    const { error } = await supabase.auth.resetPasswordForEmail(email);
    // Same message whether or not the address exists.
    if (error && !/not found/i.test(error.message)) throw error;
  },

  async updatePasswordWithRecoveryCode(email: string, token: string, password: string): Promise<void> {
    const { error: verifyError } = await supabase.auth.verifyOtp({
      email,
      token,
      type: 'recovery',
    });
    if (verifyError) throw verifyError;

    const { error: updateError } = await supabase.auth.updateUser({ password });
    if (updateError) throw updateError;
  },

  async signOut(): Promise<void> {
    await supabase.auth.signOut();
  },

  onAuthStateChange(callback: (session: AuthSession | null) => void) {
    const { data } = supabase.auth.onAuthStateChange((_event, session) => {
      if (session) {
        callback({ user: { id: session.user.id, email: session.user.email ?? '' }, access_token: session.access_token });
      } else {
        callback(null);
      }
    });
    return { unsubscribe: () => data.subscription.unsubscribe() };
  },
};

// ---------------------------------------------------------------------------
// Profile API
// ---------------------------------------------------------------------------

export const profileApi = {
  async get(userId: string): Promise<Profile | null> {
    const user = await backendAuthApi.profile();
    if (user.id !== userId) throw new Error('Authenticated user does not match the requested profile.');
    return {
      id: user.id,
      email: user.email,
      full_name: user.full_name,
      phone: user.phone_number ?? user.pending_phone_number,
      phone_verified: user.phone_verified,
      created_at: user.created_at,
      updated_at: user.created_at,
    };
  },

  async update(userId: string, updates: Partial<Pick<Profile, 'full_name' | 'phone' | 'phone_verified'>>): Promise<void> {
    const profile = await backendAuthApi.profile();
    if (profile.id !== userId) throw new Error('Authenticated user does not match the requested profile.');
    if (Object.hasOwn(updates, 'phone_verified') || Object.hasOwn(updates, 'phone')) {
      throw new Error('Phone changes require the phone verification workflow.');
    }
    const payload: { full_name?: string } = {};
    if (Object.hasOwn(updates, 'full_name')) payload.full_name = updates.full_name ?? undefined;
    await backendAuthApi.updateProfile(payload);
  },
};

// ---------------------------------------------------------------------------
// Business + Membership API
// ---------------------------------------------------------------------------

export const businessApi = {
  async listForUser(userId: string): Promise<{ businesses: Business[]; memberships: Membership[] }> {
    const rows = await backendOrganizationApi.list();
    if (rows.some((row) => row.user_id !== userId)) {
      throw new Error('Authenticated user does not match the requested businesses.');
    }
    return {
      businesses: rows.map((row) => businessFromOrganization(row, userId)),
      memberships: rows.map((row) => membershipFromOrganization(row)),
    };
  },

  async create(userId: string, data: Partial<Business>): Promise<Business> {
    const name = data.name?.trim();
    if (!name) throw new Error('A business name is required.');
    const created = await backendOrganizationApi.create({
      name,
      legal_name: data.legal_name,
      business_type: data.business_type,
      industry: data.industry,
      business_size: data.business_size ?? undefined,
      country: data.country?.trim() || undefined,
      currency: data.currency ?? 'USD',
      timezone: data.timezone ?? 'UTC',
      address: data.address?.trim() || undefined,
      phone: data.phone?.trim() || undefined,
      email: data.email?.trim() || undefined,
      tax_identifier: data.tax_id?.trim() || undefined,
    });
    if (created.user_id !== userId) throw new Error('Business creation returned an unexpected owner.');
    return businessFromOrganization(created, userId);
  },
};

function businessFromOrganization(row: BackendOrganizationMembership, userId: string): Business {
  const org = row.organization;
  const knownStatuses: SubscriptionStatus[] = [
    'trialing', 'active', 'pending_verification', 'past_due', 'canceled', 'expired',
  ];
  const status = knownStatuses.includes(org.subscription_status)
    ? org.subscription_status
    : 'expired';
  const knownBusinessTypes: BusinessType[] = [
    'sole_proprietor', 'llc', 'corporation', 'partnership', 'other',
  ];
  const address = org.address?.formatted;

  return {
    id: org.id,
    owner_id: row.is_owner ? userId : '',
    name: org.name,
    legal_name: org.legal_name,
    industry: org.industry,
    business_type: knownBusinessTypes.includes(org.business_type as BusinessType)
      ? org.business_type as BusinessType
      : 'other',
    country: org.country,
    currency: org.currency,
    currency_exponent: org.currency_exponent,
    timezone: org.timezone,
    address: typeof address === 'string' ? address : null,
    phone: org.phone,
    email: org.email,
    tax_id: org.tax_identifier,
    fiscal_year_start: org.fiscal_year_start,
    logo_url: null,
    subscription_plan: null,
    subscription_status: status,
    trial_started_at: org.trial_started_at,
    trial_ends_at: org.trial_ends_at,
    deletion_scheduled_for: org.deletion_scheduled_for ?? null,
    created_at: org.created_at,
    updated_at: org.updated_at,
  };
}

function membershipFromOrganization(row: BackendOrganizationMembership): Membership {
  const roles: Record<string, BusinessRole> = {
    owner: 'owner',
    admin: 'admin',
    manager: 'manager',
    accountant: 'accountant',
    analyst: 'viewer',
    employee: 'staff',
    inventory_staff: 'staff',
  };
  return {
    id: row.membership_id,
    business_id: row.organization.id,
    user_id: row.user_id,
    role: roles[row.role ?? ''] ?? 'staff',
    invited_email: null,
    status: 'active',
    created_at: row.organization.created_at,
    updated_at: row.organization.updated_at,
  };
}

// ---------------------------------------------------------------------------
// Generic table helpers (used by hooks)
// ---------------------------------------------------------------------------

export async function listTable<T extends { business_id: string }>(
  table: 'products' | 'contacts' | 'sales' | 'expenses' | 'invoices' | 'payments' | 'purchases',
  businessId: string,
  opts?: { orderBy?: string; ascending?: boolean; limit?: number; filter?: (row: T) => boolean }
): Promise<T[]> {
  let query = supabase.from(table).select('*').eq('business_id', businessId);

  if (opts?.orderBy) {
    query = query.order(opts.orderBy, { ascending: opts.ascending ?? false });
  }
  if (opts?.limit) {
    query = query.limit(opts.limit);
  }

  const { data, error } = await query;
  if (error) throw error;

  let rows = (data ?? []) as T[];
  if (opts?.filter) rows = rows.filter(opts.filter);
  return rows;
}

// ---------------------------------------------------------------------------
// Products API
// ---------------------------------------------------------------------------

export const productApi = {
  async list(businessId: string): Promise<Product[]> {
    const rows = await backendRequest<Parameters<typeof productFromBackend>[0][]>(
      '/products?active_only=false&limit=200',
      { organizationId: businessId },
    );
    return rows.map((row) => productFromBackend(row, businessId));
  },

  async create(
    businessId: string,
    data: Partial<Product>,
    idempotencyKey = createIdempotencyKey(),
    currencyExponent = 2,
    priceExponent = currencyExponent,
  ): Promise<Product> {
    // Stock the business already has is booked as opening stock (Inventory / Owner capital).
    const openingStock = Math.max(0, Math.floor(Number(data.stock_quantity) || 0));
    const row = await backendRequest<Parameters<typeof productFromBackend>[0]>('/products', {
      method: 'POST',
      organizationId: businessId,
      idempotencyKey,
      body: {
        name: data.name ?? 'Untitled',
        description: data.description ?? null,
        sku: data.sku ?? null,
        barcode: data.barcode ?? null,
        unit: data.unit ?? 'piece',
        category_id: data.category_id ?? null,
        supplier_id: null,
        cost_price_cents: moneyToCents(data.cost_price ?? 0, currencyExponent),
        selling_price_cents: moneyToCents(data.selling_price ?? 0, priceExponent),
        price_currency: data.price_currency ?? null,
        reorder_level: data.reorder_threshold ?? 5,
        initial_stock: openingStock,
      },
    });
    return productFromBackend(row, businessId);
  },

  async get(businessId: string, productId: string): Promise<Product> {
    const row = await backendRequest<Parameters<typeof productFromBackend>[0]>(`/products/${productId}`, { organizationId: businessId, fresh: true });
    return productFromBackend(row, businessId);
  },

  /** Edit a product's details and prices. Stock is not edited here: count it in Inventory. */
  async update(
    businessId: string,
    productId: string,
    data: Partial<Product>,
    currencyExponent = 2,
    priceExponent = currencyExponent,
  ): Promise<Product> {
    const body: Record<string, unknown> = {};
    if (data.name !== undefined) body.name = data.name;
    if (data.sku !== undefined) body.sku = data.sku;
    if (data.barcode !== undefined) body.barcode = data.barcode;
    if (data.description !== undefined) body.description = data.description;
    if (data.unit !== undefined) body.unit = data.unit;
    if (data.cost_price !== undefined) body.cost_price_cents = moneyToCents(data.cost_price ?? 0, currencyExponent);
    if (data.selling_price !== undefined) body.selling_price_cents = moneyToCents(data.selling_price ?? 0, priceExponent);
    if (data.reorder_threshold !== undefined) body.reorder_level = data.reorder_threshold;
    if (data.is_active !== undefined) body.is_active = data.is_active;
    const row = await backendRequest<Parameters<typeof productFromBackend>[0]>(`/products/${productId}`, {
      method: 'PATCH', organizationId: businessId, body,
    });
    return productFromBackend(row, businessId);
  },

  async createBatch(_businessId: string, _userId: string, _products: Partial<Product>[]): Promise<Product[]> {
    throw new Error('Bulk product import is not available through the BusinessIQ API yet.');
  },
};

export interface InventorySummary {
  active_products: number;
  units_in_stock: number;
  inventory_value_cents: number;
  out_of_stock: number;
  low_stock: number;
  valuation_method: 'weighted_average';
}

export const inventoryApi = {
  summary(businessId: string): Promise<InventorySummary> {
    return backendRequest('/inventory/summary', { organizationId: businessId });
  },
  adjust(
    businessId: string,
    body: {
      product_id: string;
      counted_quantity: number;
      reason: 'count_correction' | 'damaged' | 'expired' | 'lost' | 'found' | 'other';
      note: string | null;
    },
    idempotencyKey: string,
  ): Promise<{
    id: string;
    product_id: string;
    quantity_change: number;
    resulting_quantity: number;
    movement_type: string;
  }> {
    return backendRequest('/inventory/adjustments', {
      method: 'POST',
      organizationId: businessId,
      idempotencyKey,
      body,
    });
  },
};

// ---------------------------------------------------------------------------
// Subscription API
// ---------------------------------------------------------------------------

export const subscriptionApi = {
  async getStatus(businessId: string): Promise<{
    plan: SubscriptionPlan | null;
    status: SubscriptionStatus;
    trial_ends_at: string | null;
    daysRemaining: number;
    isTrialActive: boolean;
    hasAccess: boolean;
  }> {
    const { organization } = await backendAuthApi.meForOrganization(businessId);
    if (organization.id !== businessId) throw new Error('Requested business does not match the active BusinessIQ organization.');

    const status = organization.subscription_status;
    const trialEndsAt = organization.trial_ends_at;
    const trialEndMs = trialEndsAt ? Date.parse(trialEndsAt) : Number.NaN;
    const remainingMs = trialEndMs - Date.now();
    const isTrialActive = status === 'trialing' && remainingMs > 0;

    return {
      plan: null,
      status,
      trial_ends_at: trialEndsAt,
      daysRemaining: isTrialActive ? Math.ceil(remainingMs / 86_400_000) : 0,
      isTrialActive,
      hasAccess: status === 'active' || isTrialActive,
    };
  },

  async pay(businessId: string): Promise<{ success: boolean; plan: SubscriptionPlan; status: SubscriptionStatus }> {
    void businessId;
    throw new Error('Online billing is not available yet. Subscription status can only be changed by the BusinessIQ billing service.');
  },

  async createBatch(businessId: string, _userId: string, products: Partial<Product>[]): Promise<Product[]> {
    return productApi.createBatch(businessId, _userId, products);
  },
};

// ---------------------------------------------------------------------------
// Contact API
// ---------------------------------------------------------------------------

export const contactApi = {
  async list(businessId: string, type?: ContactType): Promise<Contact[]> {
    const [customers, suppliers] = await Promise.all([
      type === 'supplier'
        ? Promise.resolve([])
        : backendRequest<Array<{ id: string; name: string; email: string | null; phone: string | null; address: string | null; notes: string | null; created_at: string }>>(
            '/customers?limit=200',
            { organizationId: businessId },
          ),
      type === 'customer'
        ? Promise.resolve([])
        : backendRequest<Array<{ id: string; name: string; phone: string | null; email: string | null; address: string | null; created_at: string }>>(
            '/suppliers?limit=200',
            { organizationId: businessId },
          ),
    ]);

    return [
      ...customers.map((customer): Contact => ({
        id: customer.id,
        business_id: businessId,
        type: 'customer',
        name: customer.name,
        email: customer.email,
        phone: customer.phone,
        address: customer.address,
        notes: customer.notes,
        opening_balance: 0,
        created_at: customer.created_at,
        updated_at: customer.created_at,
      })),
      ...suppliers.map((supplier): Contact => ({
        id: supplier.id,
        business_id: businessId,
        type: 'supplier',
        name: supplier.name,
        email: supplier.email,
        phone: supplier.phone,
        address: supplier.address,
        notes: null,
        opening_balance: 0,
        created_at: supplier.created_at,
        updated_at: supplier.created_at,
      })),
    ];
  },

  async create(businessId: string, data: Partial<Contact>): Promise<Contact> {
    const type = data.type ?? 'customer';
    const path = type === 'customer' ? '/customers' : '/suppliers';
    const body = type === 'customer'
      ? {
          name: data.name ?? 'Unknown',
          email: data.email ?? null,
          phone: data.phone ?? null,
          address: data.address ?? null,
          notes: data.notes ?? null,
        }
      : {
          name: data.name ?? 'Unknown',
          contact_name: data.name ?? 'Unknown',
          email: data.email ?? null,
          phone: data.phone ?? null,
          address: data.address ?? null,
        };
    const row = await backendRequest<{
      id: string;
      name: string;
      email: string | null;
      phone: string | null;
      address: string | null;
      notes?: string | null;
      created_at: string;
    }>(path, { method: 'POST', organizationId: businessId, body });
    return {
      id: row.id,
      business_id: businessId,
      type,
      name: row.name,
      email: row.email,
      phone: row.phone,
      address: row.address,
      notes: row.notes ?? null,
      opening_balance: 0,
      created_at: row.created_at,
      updated_at: row.created_at,
    };
  },
};

// ---------------------------------------------------------------------------
// Expenses API
// ---------------------------------------------------------------------------

export const expenseApi = {
  async list(businessId: string): Promise<Expense[]> {
    const rows = await backendRequest<Array<{
      id: string;
      category_name: string;
      description: string;
      amount_cents: number;
      amount_paid_cents: number;
      payment_method: 'cash' | 'bank' | 'card' | 'mobile_money' | 'other' | null;
      incurred_at: string;
      supplier_id: string | null;
      notes: string | null;
      created_by: string | null;
      created_at: string;
    }>>('/expenses?limit=100', { organizationId: businessId });
    return rows.map((row) => ({
      id: row.id,
      business_id: businessId,
      category: expenseCategoryValue(row.category_name),
      category_name: row.category_name,
      description: row.description,
      amount: row.amount_cents / 100,
      payment_method: row.payment_method === 'bank' ? 'bank_transfer' : row.payment_method,
      expense_date: row.incurred_at,
      supplier_id: row.supplier_id,
      recurring: false,
      recurring_interval: 'none',
      notes: row.notes,
      created_by: row.created_by ?? '',
      created_at: row.created_at,
    }));
  },

  async create(
    businessId: string,
    data: Partial<Omit<Expense, 'amount'>> & { amount?: number | string; currency?: string | null;
      unpaid?: boolean; supplier_id?: string | null; due_date?: string | null },
    idempotencyKey = createIdempotencyKey(),
    currencyExponent = 2,
  ): Promise<Expense> {
    const category = data.category ?? 'other';
    const categoryName = expenseCategoryLabel(category);
    const categoryId = await ensureExpenseCategory(businessId, category, categoryName);
    const amountCents = moneyToCents(data.amount ?? 0, currencyExponent);
    const paymentMethod = data.payment_method === 'bank_transfer' ? 'bank' : data.payment_method ?? 'cash';
    const row = await backendRequest<{
      id: string;
      category_name: string;
      description: string;
      amount_cents: number;
      amount_paid_cents: number;
      payment_method: 'cash' | 'bank' | 'card' | 'mobile_money' | 'other' | null;
      incurred_at: string;
      supplier_id: string | null;
      notes: string | null;
      created_by: string | null;
      created_at: string;
    }>('/expenses', {
      method: 'POST',
      organizationId: businessId,
      idempotencyKey,
      body: {
        category_id: categoryId,
        amount_cents: amountCents,
        amount_paid_cents: data.unpaid ? 0 : amountCents,
        payment_method: data.unpaid ? null : paymentMethod,
        incurred_at: data.expense_date ?? new Date().toISOString().slice(0, 10),
        supplier_id: data.supplier_id ?? null,
        due_date: data.unpaid ? data.due_date ?? null : null,
        description: data.description ?? '',
        notes: data.notes ?? null,
        currency: data.currency ?? null,
      },
    });
    return {
      id: row.id,
      business_id: businessId,
      category,
      category_name: row.category_name,
      description: row.description,
      amount: row.amount_cents / 100,
      payment_method: row.payment_method === 'bank' ? 'bank_transfer' : row.payment_method,
      expense_date: row.incurred_at,
      supplier_id: row.supplier_id,
      recurring: false,
      recurring_interval: 'none',
      notes: row.notes,
      created_by: row.created_by ?? '',
      created_at: row.created_at,
    };
  },
};

export function expenseCategoryLabel(category: ExpenseCategory): string {
  const labels: Record<ExpenseCategory, string> = {
    rent: 'Rent',
    utilities: 'Utilities',
    salaries: 'Salaries',
    supplies: 'Supplies',
    marketing: 'Marketing',
    transport: 'Transport',
    maintenance: 'Maintenance',
    professional_fees: 'Professional Fees',
    insurance: 'Insurance',
    taxes: 'Taxes',
    other: 'Other',
  };
  return labels[category];
}

function expenseCategoryValue(categoryName: string): ExpenseCategory {
  const normalized = categoryName.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
  const values: ExpenseCategory[] = [
    'rent', 'utilities', 'salaries', 'supplies', 'marketing', 'transport',
    'maintenance', 'professional_fees', 'insurance', 'taxes', 'other',
  ];
  return values.includes(normalized as ExpenseCategory) ? normalized as ExpenseCategory : 'other';
}

export async function ensureExpenseCategory(
  businessId: string,
  category: ExpenseCategory,
  name: string,
): Promise<string> {
  type ExpenseCategoryRow = { id: string; name: string; account_id: string };
  const listCategories = () => backendRequest<ExpenseCategoryRow[]>('/expense-categories', {
    organizationId: businessId,
  });
  let categories = await listCategories();
  const existing = categories.find((item) => item.name.trim().toLowerCase() === name.toLowerCase());
  if (existing) return existing.id;

  const accounts = await backendRequest<Array<{ id: string; account_code: string; name: string }>>(
    '/expense-accounts', { organizationId: businessId },
  );
  const accountCodes: Record<ExpenseCategory, string> = {
    rent: '6000', utilities: '6200', salaries: '6100', supplies: '6300',
    marketing: '6900', transport: '6900', maintenance: '6900', professional_fees: '6900',
    insurance: '6900', taxes: '6900', other: '6900',
  };
  const account = accounts.find((item) => item.account_code === accountCodes[category])
    ?? accounts.find((item) => item.account_code === '6900')
    ?? accounts[0];
  if (!account) throw new Error('No active expense account is configured for this business.');

  try {
    const created = await backendRequest<ExpenseCategoryRow>('/expense-categories', {
      method: 'POST',
      organizationId: businessId,
      body: { name, account_id: account.id },
    });
    return created.id;
  } catch (error) {
    // Another request may have created the same category concurrently.
    categories = await listCategories();
    const concurrent = categories.find((item) => item.name.trim().toLowerCase() === name.toLowerCase());
    if (concurrent) return concurrent.id;
    throw error;
  }
}

// ---------------------------------------------------------------------------
// Sales API
// ---------------------------------------------------------------------------

export const saleApi = {
  async list(businessId: string): Promise<Sale[]> {
    const rows = await backendRequest<Array<{
      id: string;
      reference: string | null;
      sale_date: string;
      status: string;
      customer_id: string | null;
      customer_name: string | null;
      total_cents: number;
      amount_paid_cents: number;
      created_at: string;
    }>>('/sales?limit=200', { organizationId: businessId });
    return rows.map((row) => ({
      id: row.id,
      business_id: businessId,
      sale_number: row.reference ?? row.id,
      customer_id: row.customer_id,
      contact_name: row.customer_name,
      total: row.total_cents / 100,
      paid_amount: row.amount_paid_cents / 100,
      sale_date: row.sale_date,
      status: row.status as SaleStatus,
      payment_method: null,
      notes: null,
      created_by: '',
      created_at: row.created_at,
      updated_at: row.created_at,
    }));
  },

  quote(
    businessId: string,
    data: { items: { product_id: string; quantity: number }[]; discount_cents: number; discount_percent?: number | null; currency?: string | null },
  ): Promise<{
    subtotal_cents: number;
    discount_cents: number;
    tax_cents: number;
    total_cents: number;
    currency: string;
    main_currency: string;
    rates: Record<string, string>;
  }> {
    return backendRequest('/sales/quote', {
      method: 'POST',
      organizationId: businessId,
      body: data,
    });
  },

  async create(
    businessId: string,
    data: {
      customer_id: string | null;
      discount_cents: number;
      discount_percent?: number | null;
      items: { product_id: string; quantity: number }[];
      payments: { method: 'cash' | 'bank' | 'card' | 'mobile_money' | 'other'; amount_cents: number; currency?: string | null }[];
      currency?: string | null;
      due_date?: string | null;
    },
    notes: string | null = null,
    idempotencyKey = createIdempotencyKey(),
  ): Promise<{ id: string; reference: string | null; total_cents: number; tax_cents: number;
    invoice_number: string | null; receipt_number: string | null; due_date: string | null }> {
    return backendRequest('/sales', {
      method: 'POST',
      organizationId: businessId,
      idempotencyKey,
      body: { ...data, notes },
    });
  },
};

// ---------------------------------------------------------------------------
// Invoices API
// ---------------------------------------------------------------------------

export const INVOICE_TERMS_DAYS = 30;

export const invoiceApi = {
  /**
   * Invoices are sales to a named customer, recorded in the books like every
   * other sale. Unpaid ones are what customers owe (Receivables); payment terms
   * are 30 days from the sale date.
   */
  async list(businessId: string, max = 1000): Promise<Invoice[]> {
    type Row = { id: string; reference: string | null; sale_date: string; customer_id: string | null; customer_name: string | null;
      total_cents: number; amount_paid_cents: number; balance_cents: number; payment_status: string; created_at: string };
    const out: Invoice[] = [];
    const today = new Date().toISOString().slice(0, 10);
    for (let offset = 0; offset < max; offset += 200) {
      const rows = await backendRequest<Row[]>(`/sales?with_customer=true&limit=200&offset=${offset}`, { organizationId: businessId });
      for (const r of rows) {
        const due = new Date(`${r.sale_date}T00:00:00`);
        due.setDate(due.getDate() + INVOICE_TERMS_DAYS);
        const dueDate = due.toISOString().slice(0, 10);
        const status: InvoiceStatus = r.payment_status === 'paid' ? 'paid'
          : dueDate < today ? 'overdue'
          : r.payment_status === 'partial' ? 'partial' : 'sent';
        out.push({
          id: r.id, business_id: businessId, invoice_number: r.reference ?? r.id.slice(0, 8), customer_id: r.customer_id ?? '',
          contact_name: r.customer_name ?? 'Customer', issue_date: r.sale_date, due_date: dueDate,
          subtotal: r.total_cents / 100, discount: 0, tax: 0, total: r.total_cents / 100, paid_amount: r.amount_paid_cents / 100,
          status, notes: null, created_by: '', created_at: r.created_at,
        });
      }
      if (rows.length < 200) break;
    }
    return out;
  },

  async create(businessId: string, userId: string, data: {
    invoice_number: string;
    customer_id: string;
    contact_name: string;
    issue_date: string;
    due_date: string;
    subtotal: number;
    discount: number;
    tax: number;
    total: number;
    notes: string | null;
  }): Promise<Invoice> {
    const { data: invoice, error } = await supabase.from('invoices').insert({
      business_id: businessId,
      invoice_number: data.invoice_number,
      customer_id: data.customer_id,
      contact_name: data.contact_name,
      issue_date: data.issue_date,
      due_date: data.due_date,
      subtotal: data.subtotal,
      discount: data.discount,
      tax: data.tax,
      total: data.total,
      paid_amount: 0,
      status: 'draft',
      notes: data.notes,
      created_by: userId,
    }).select().single();
    if (error) throw error;
    return invoice as Invoice;
  },

  async updateStatus(invoiceId: string, status: InvoiceStatus): Promise<void> {
    const updates: Record<string, unknown> = { status };
    if (status === 'paid') updates.paid_amount = undefined; // will be set by trigger or manually
    const { error } = await supabase.from('invoices').update(updates).eq('id', invoiceId);
    if (error) throw error;
  },
};

// ---------------------------------------------------------------------------
// Payments API
// ---------------------------------------------------------------------------

async function businessExponent(businessId: string): Promise<number> {
  const rows = await backendRequest<Array<{ organization: { id: string }; currency_exponent?: number }>>('/organizations');
  const match = rows.find((r) => r.organization?.id === businessId);
  return match?.currency_exponent ?? 2;
}

const METHOD_LABEL: Record<string, string> = { cash: 'Cash', mobile_money: 'Mobile money', card: 'Card', bank: 'Bank transfer', other: 'Other' };

export const paymentApi = {
  /** Money in (sales, customer payments) and out (supplier payments), newest first. */
  async list(businessId: string, max = 1000): Promise<Payment[]> {
    type Row = {
      id: string; customer_id: string | null; customer_name: string | null; supplier_id: string | null; supplier_name: string | null;
      method: string; direction: 'in' | 'out'; amount_cents: number; payment_date: string; created_at: string;
    };
    const out: Payment[] = [];
    for (let offset = 0; offset < max; offset += 200) {
      const rows = await backendRequest<Row[]>(`/payments?limit=200&offset=${offset}`, { organizationId: businessId });
      for (const r of rows) {
        out.push({
          id: r.id,
          business_id: businessId,
          payment_number: `PAY-${r.id.slice(0, 8).toUpperCase()}`,
          contact_id: r.customer_id ?? r.supplier_id ?? '',
          contact_name: r.customer_name ?? r.supplier_name ?? (r.direction === 'in' ? 'Sale (walk-in customer)' : 'Payment out'),
          contact_type: r.direction === 'in' ? 'customer' : 'supplier',
          amount: r.amount_cents / 100,
          payment_method: (METHOD_LABEL[r.method] ?? r.method) as Payment['payment_method'],
          payment_date: r.payment_date,
          reference: null,
          invoice_id: null,
          notes: null,
          created_by: '',
          created_at: r.created_at,
        });
      }
      if (rows.length < 200) break;
    }
    return out;
  },

  async create(businessId: string, userId: string, data: {
    contact_id: string;
    contact_name: string;
    contact_type: ContactType;
    amount: number;
    payment_method: PaymentMethod;
    payment_date: string;
    reference: string | null;
    notes: string | null;
    currency?: string | null;
    currency_exponent?: number;
    sale_id?: string | null;
  }): Promise<Payment> {
    // Customer payments settle what they owe (oldest sales first); supplier
    // payments settle what you owe. Both are posted to the books by the API.
    const business = data.currency_exponent ?? await businessExponent(businessId);
    const amountCents = moneyToCents(data.amount.toFixed(business), business);
    const currency = data.currency ?? null;
    const method = data.payment_method === 'bank_transfer' ? 'bank' : data.payment_method === 'credit' ? 'other' : data.payment_method;
    const note = [data.reference, data.notes].filter(Boolean).join(' · ') || null;
    const path = data.contact_type === 'customer' ? '/payments/customer' : '/payments/supplier';
    const body = data.contact_type === 'customer'
      ? { customer_id: data.contact_id, amount_cents: amountCents, method, payment_date: data.payment_date, note, currency, sale_id: data.sale_id ?? null }
      : { supplier_id: data.contact_id, amount_cents: amountCents, method, payment_date: data.payment_date, note, currency };
    const row = await backendRequest<{ id: string; created_at?: string }>(path, {
      method: 'POST', organizationId: businessId, body, idempotencyKey: createIdempotencyKey(),
    });
    return {
      id: row.id, business_id: businessId, payment_number: `PAY-${row.id.slice(0, 8).toUpperCase()}`,
      contact_id: data.contact_id, contact_name: data.contact_name, contact_type: data.contact_type, amount: data.amount,
      payment_method: data.payment_method, payment_date: data.payment_date, reference: data.reference, invoice_id: null,
      notes: data.notes, created_by: userId, created_at: row.created_at ?? new Date().toISOString(),
    };
  },
};

// ---------------------------------------------------------------------------
// Purchases API
// ---------------------------------------------------------------------------

export const purchaseApi = {
  async list(businessId: string): Promise<Purchase[]> {
    const rows = await backendRequest<Array<{
      id: string;
      reference: string;
      supplier_id: string | null;
      supplier_name: string | null;
      purchase_date: string;
      status: string;
      total_cents: number;
      amount_paid_cents: number;
      balance_cents: number;
      created_at: string;
    }>>('/purchases?limit=200', { organizationId: businessId });
    return rows.map((row) => ({
      id: row.id,
      business_id: businessId,
      purchase_number: row.reference,
      supplier_id: row.supplier_id ?? '',
      contact_name: row.supplier_name ?? 'Unassigned supplier',
      total: row.total_cents / 100,
      paid_amount: row.amount_paid_cents / 100,
      status: row.status as Purchase['status'],
      notes: null,
      created_by: '',
      created_at: row.created_at,
    }));
  },

  create(businessId: string, data: {
    supplier_id: string;
    currency?: string | null;
    items: { product_id: string; quantity: number; unit_cost_cents: number }[];
    amount_paid_cents: number;
    payment_method: 'cash' | 'bank' | 'card' | 'mobile_money' | 'other' | null;
    note: string | null;
  }, idempotencyKey = createIdempotencyKey()): Promise<{ reference: string; total_cents: number; balance_cents: number }> {
    return backendRequest('/purchases', {
      method: 'POST',
      organizationId: businessId,
      idempotencyKey,
      body: data,
    });
  },
};

// ---------------------------------------------------------------------------
// Team API
// ---------------------------------------------------------------------------

export const teamApi = {
  async invite(businessId: string, email: string, role: BusinessRole, _inviterId: string): Promise<Membership> {
    const { data: mem, error } = await supabase.from('memberships').insert({
      business_id: businessId,
      role,
      invited_email: email,
      status: 'invited',
    }).select().single();
    if (error) throw error;
    return mem as Membership;
  },

  async listForBusiness(businessId: string): Promise<Membership[]> {
    const { data, error } = await supabase.from('memberships').select('*').eq('business_id', businessId);
    if (error) throw error;
    return (data ?? []) as Membership[];
  },

  async updateRole(membershipId: string, role: BusinessRole): Promise<void> {
    const { error } = await supabase.from('memberships').update({ role, updated_at: new Date().toISOString() }).eq('id', membershipId);
    if (error) throw error;
  },

  async remove(membershipId: string): Promise<void> {
    const { error } = await supabase.from('memberships').update({ status: 'removed', updated_at: new Date().toISOString() }).eq('id', membershipId);
    if (error) throw error;
  },
};
