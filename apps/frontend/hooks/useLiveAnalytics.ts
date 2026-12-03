import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, Platform } from 'react-native';
import { useBusiness } from '@/context/BusinessContext';
import { backendAnalyticsApi, type DashboardQuery, type LiveAnalytics } from '@/lib/backend';
import { onDataChanged } from '@/lib/events';

/** How often the small "anything new?" request runs while the page is open. */
const PULSE_MS = 8_000;

function isVisible() {
  if (Platform.OS === 'web' && typeof document !== 'undefined') return document.visibilityState === 'visible';
  return AppState.currentState === 'active';
}

/**
 * The live half of the Analytics page: today by hour, the weekday/hour heatmap
 * and the latest sales. It asks the server every few seconds while the page is
 * visible. When the books changed (a sale or expense from any device), it calls
 * `onChange` so the page can reload the heavier dashboard numbers too.
 */
export function useLiveAnalytics(query: DashboardQuery, onChange: () => void) {
  const key = JSON.stringify({ from: query.from, to: query.to, days: query.days });
  const { currentBusiness } = useBusiness();
  const cached = currentBusiness ? backendAnalyticsApi.cachedLive(currentBusiness.id, query) ?? null : null;
  const [data, setData] = useState<LiveAnalytics | null>(cached);
  const [error, setError] = useState<string | null>(null);
  const [locked, setLocked] = useState(false);
  const [newSaleId, setNewSaleId] = useState<string | null>(null);
  const pulseRef = useRef<string | null>(cached?.pulse ?? null);
  const latestRef = useRef<string | null>(cached?.recent_sales[0]?.id ?? null);
  const abortRef = useRef<AbortController | null>(null);
  const changeRef = useRef(onChange);
  changeRef.current = onChange;

  const load = useCallback(async () => {
    if (!currentBusiness) return;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      const next = await backendAnalyticsApi.live(currentBusiness.id, JSON.parse(key) as DashboardQuery, controller.signal);
      if (controller.signal.aborted) return;
      const changed = pulseRef.current !== null && pulseRef.current !== next.pulse;
      const newest = next.recent_sales[0]?.id ?? null;
      if (latestRef.current !== null && newest && newest !== latestRef.current) setNewSaleId(newest);
      latestRef.current = newest;
      pulseRef.current = next.pulse;
      setData(next);
      setError(null);
      if (changed) changeRef.current();
    } catch (e) {
      if ((e as Error).name === 'AbortError') return;
      if ((e as { status?: number }).status === 402) { setLocked(true); return; }
      setError(e instanceof Error ? e.message : 'Could not load live numbers.');
    }
  }, [currentBusiness, key]);

  useEffect(() => {
    void load();
    return () => abortRef.current?.abort();
  }, [load]);

  // Something recorded on this device: check straight away.
  useEffect(() => onDataChanged(() => { setTimeout(() => void load(), 400); }), [load]);

  useEffect(() => {
    const timer = setInterval(() => { if (isVisible()) void load(); }, PULSE_MS);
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
    };
  }, [load]);

  // The "new sale" highlight fades after a few seconds.
  useEffect(() => {
    if (!newSaleId) return;
    const t = setTimeout(() => setNewSaleId(null), 6000);
    return () => clearTimeout(t);
  }, [newSaleId]);

  return { live: data, liveError: error, liveLocked: locked, newSaleId, reloadLive: load };
}
