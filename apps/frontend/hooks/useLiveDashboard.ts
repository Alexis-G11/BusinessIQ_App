import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, Platform } from 'react-native';
import { useBusiness } from '@/context/BusinessContext';
import { backendAnalyticsApi, peekBackendCache, type DashboardData, type DashboardQuery, type StockAlerts } from '@/lib/backend';
import { onDataChanged } from '@/lib/events';

const POLL_MS = 30_000;

function isVisible() {
  if (Platform.OS === 'web' && typeof document !== 'undefined') return document.visibilityState === 'visible';
  return AppState.currentState === 'active';
}

/**
 * The dashboard stays live three ways:
 *  1. it refetches ~0.5 s after anything is recorded in this app (sale, payment…),
 *  2. it polls every 30 s while the screen is visible (changes from other devices),
 *  3. it refetches when the app/tab comes back to the foreground.
 */
export function useLiveDashboard(query: number | DashboardQuery) {
  const q: DashboardQuery = typeof query === 'number' ? { days: query } : query;
  const key = JSON.stringify(q);
  const { currentBusiness } = useBusiness();
  // Show the last numbers for this view straight away (if any), then refresh.
  const cached = currentBusiness ? backendAnalyticsApi.cachedDashboard(currentBusiness.id, q) ?? null : null;
  const [data, setData] = useState<DashboardData | null>(cached);
  const [loading, setLoading] = useState(!cached);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [updatedAt, setUpdatedAt] = useState<Date | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const load = useCallback(async (mode: 'initial' | 'background' = 'background') => {
    if (!currentBusiness) return;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const view = JSON.parse(key) as DashboardQuery;
    const shown = backendAnalyticsApi.cachedDashboard(currentBusiness.id, view);
    if (mode === 'initial' && shown) {
      setData(shown);
      setLoading(false);
      setRefreshing(true);
    } else if (mode === 'initial') {
      setLoading(true);
    } else {
      setRefreshing(true);
    }
    try {
      // Opening the page may reuse an answer from the last few seconds; live
      // updates (after a sale, polling, pull-to-refresh) always ask the server.
      const next = await backendAnalyticsApi.dashboard(currentBusiness.id, view, controller.signal, mode !== 'initial');
      if (!controller.signal.aborted) {
        setData(next);
        setError(null);
        setUpdatedAt(new Date());
      }
    } catch (e) {
      if ((e as Error).name === 'AbortError') return;
      setError(e instanceof Error ? e.message : 'Could not load the dashboard.');
    } finally {
      if (!controller.signal.aborted) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, [currentBusiness, key]);

  useEffect(() => {
    void load('initial');
    return () => abortRef.current?.abort();
  }, [load]);

  useEffect(() => onDataChanged(() => {
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => void load(), 500);
  }), [load]);

  useEffect(() => {
    const timer = setInterval(() => { if (isVisible()) void load(); }, POLL_MS);
    const onVisible = () => { if (isVisible()) void load(); };
    let removeWeb: (() => void) | undefined;
    if (Platform.OS === 'web' && typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisible);
      removeWeb = () => document.removeEventListener('visibilitychange', onVisible);
    }
    const sub = AppState.addEventListener('change', onVisible);
    return () => {
      clearInterval(timer);
      removeWeb?.();
      sub.remove();
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
  }, [load]);

  return { data, loading, refreshing, error, updatedAt, refresh: () => load() };
}

export function useStockAlerts(limit = 100) {
  const { currentBusiness } = useBusiness();
  const cached = currentBusiness
    ? peekBackendCache<StockAlerts>(`/analytics/alerts?limit=${limit}`, currentBusiness.id) ?? null
    : null;
  const [data, setData] = useState<StockAlerts | null>(cached);
  const [loading, setLoading] = useState(!cached);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (fresh = false) => {
    if (!currentBusiness) return;
    try {
      setData(await backendAnalyticsApi.alerts(currentBusiness.id, limit, fresh));
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load alerts.');
    } finally {
      setLoading(false);
    }
  }, [currentBusiness, limit]);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => onDataChanged(() => { void load(true); }), [load]);
  useEffect(() => {
    const timer = setInterval(() => { if (isVisible()) void load(true); }, 60_000);
    return () => clearInterval(timer);
  }, [load]);

  return { data, loading, error, refresh: () => load(true) };
}
