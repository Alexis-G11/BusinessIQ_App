import { useCallback, useEffect, useState } from 'react';
import { contactApi, expenseApi, inventoryApi, invoiceApi, listTable, paymentApi, productApi, purchaseApi, saleApi } from '@/lib/api';
import { useBusiness } from '@/context/BusinessContext';
import type { Sale, Expense, Product, Contact, Invoice, Payment, Purchase } from '@/types';
import type { InventorySummary } from '@/lib/api';
import { useLiveDashboard } from '@/hooks/useLiveDashboard';

function useBackendBusinessData<T>(load: (businessId: string) => Promise<T[]>) {
  const { currentBusiness } = useBusiness();
  const [data, setData] = useState<T[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const fetch = useCallback(async () => {
    if (!currentBusiness) {
      setData([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      setData(await load(currentBusiness.id));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load business data');
      setData([]);
    } finally {
      setLoading(false);
    }
  }, [currentBusiness, load]);

  useEffect(() => {
    fetch();
  }, [fetch]);

  return { data, loading, error, refetch: fetch };
}

export function useBusinessData<T extends { business_id: string }>(
  table: 'products' | 'contacts' | 'sales' | 'expenses' | 'invoices' | 'payments' | 'purchases',
  orderBy?: string,
  ascending: boolean = false,
  limit?: number
) {
  const { currentBusiness } = useBusiness();
  const [data, setData] = useState<T[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const fetch = useCallback(async () => {
    if (!currentBusiness) {
      setData([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const result = await listTable<T>(table, currentBusiness.id, { orderBy, ascending, limit });
      setData(result);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load data');
      setData([]);
    } finally {
      setLoading(false);
    }
  }, [currentBusiness, table, orderBy, ascending, limit]);

  useEffect(() => {
    fetch();
  }, [fetch]);

  return { data: data as T[], loading, error, refetch: fetch };
}

export function useSales() {
  return useBackendBusinessData<Sale>(saleApi.list);
}

export function useExpenses() {
  return useBackendBusinessData<Expense>(expenseApi.list);
}

export function useProducts() {
  return useBackendBusinessData<Product>(productApi.list);
}

export function useContacts(type?: 'customer' | 'supplier') {
  const load = useCallback((businessId: string) => contactApi.list(businessId, type), [type]);
  return useBackendBusinessData<Contact>(load);
}

export function useInvoices() {
  return useBackendBusinessData<Invoice>(invoiceApi.list);
}

export function usePayments() {
  return useBackendBusinessData<Payment>(paymentApi.list);
}

export function usePurchases() {
  return useBackendBusinessData<Purchase>(purchaseApi.list);
}

export function useInventorySummary() {
  const { currentBusiness } = useBusiness();
  const [data, setData] = useState<InventorySummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const fetch = useCallback(async () => {
    if (!currentBusiness) {
      setData(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      setData(await inventoryApi.summary(currentBusiness.id));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load inventory summary');
      setData(null);
    } finally {
      setLoading(false);
    }
  }, [currentBusiness]);

  useEffect(() => {
    fetch();
  }, [fetch]);

  return { data, loading, error, refetch: fetch };
}

export interface DashboardStats {
  revenue: number;
  expenses: number;
  profit: number;
  salesCount: number;
  productsCount: number;
  lowStockCount: number;
  customersCount: number;
  receivables: number;
  payables: number;
  todaySales: number;
  todayExpenses: number;
  monthRevenue: number;
  monthExpenses: number;
  topProducts: { name: string; revenue: number; qty: number }[];
  salesByDay: { label: string; value: number }[];
  expenseByCategory: { label: string; value: number; color: string }[];
}

const CATEGORY_COLORS = ['#0E7A3E', '#3B6FD4', '#5FA77E', '#2E4A3A', '#94C9A9', '#5B665E', '#B7791F', '#C2410C'];

/**
 * Summary figures for the overview pages, taken from the server dashboard
 * (posted ledger entries) for the last 30 days, so every page agrees.
 */
export function useDashboardStats(): { stats: DashboardStats | null; loading: boolean; error: string | null } {
  const { data, loading, error } = useLiveDashboard(30);
  if (!data) return { stats: null, loading, error };
  const k = data.kpis;
  const last7 = data.series.slice(-7);
  const todayCosts = data.series[data.series.length - 1]?.costs ?? 0;
  return {
    stats: {
      revenue: k.revenue,
      expenses: k.expenses,
      profit: k.net_profit,
      salesCount: k.sales_count,
      productsCount: data.inventory.active_products,
      lowStockCount: data.inventory.low_stock,
      customersCount: k.customers_total,
      receivables: k.receivables,
      payables: k.payables,
      todaySales: k.today_revenue,
      todayExpenses: todayCosts,
      monthRevenue: k.revenue,
      monthExpenses: k.expenses,
      topProducts: data.top_products.map((p) => ({ name: p.name, revenue: p.revenue, qty: p.quantity })),
      salesByDay: last7.map((d) => ({
        label: new Date(`${d.date}T00:00:00`).toLocaleDateString('en-US', { weekday: 'short' }),
        value: d.revenue,
      })),
      expenseByCategory: data.expense_breakdown.map((e, i) => ({
        label: e.name.replace(/ Expense$/, ''),
        value: e.amount,
        color: CATEGORY_COLORS[i % CATEGORY_COLORS.length],
      })),
    },
    loading,
    error,
  };
}
