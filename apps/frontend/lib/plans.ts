import { useEffect, useState } from 'react';
import { backendBillingApi, type BillingStatus, type PlanInfo } from '@/lib/backend';

/**
 * Which page needs which plan feature (mirrors PATH_FEATURES in the API's app/plans.py).
 * Pages not listed are in every plan.
 */
const ROUTE_FEATURES: [string, string][] = [
  ['/sales/import', 'sales_import'],
  ['/purchases', 'purchases'],
  ['/suppliers', 'purchases'],
  ['/payables', 'receivables'],
  ['/receivables', 'receivables'],
  ['/obligations', 'receivables'],
  ['/analytics', 'analytics'],
  ['/reports', 'full_reports'],
  ['/settings/whatsapp', 'voice_bookkeeping'],
  ['/customers', 'credit'],
  ['/invoices', 'credit'],
  ['/payments', 'credit'],
  ['/alerts', 'stock_alerts'],
  ['/stock/order', 'purchases'],
  ['/health', 'business_health'],
  ['/ai-assistant', 'ai_assistant'],
  ['/products/ai', 'ai_products'],
  ['/settings/activity', 'activity_log'],
];

export function featureForPath(pathname: string): string | null {
  const path = pathname.replace('/(app)', '') || '/';
  let best: [string, string] | null = null;
  for (const entry of ROUTE_FEATURES) {
    if ((path === entry[0] || path.startsWith(entry[0] + '/')) && (!best || entry[0].length > best[0].length)) best = entry;
  }
  return best ? best[1] : null;
}

// One answer per business for the session; refreshed when the Plan page loads.
const cache = new Map<string, Promise<BillingStatus>>();
const listeners = new Set<() => void>();

export function refreshPlan(businessId: string) {
  cache.delete(businessId);
  listeners.forEach((l) => l());
}

export function usePlan(businessId: string | undefined) {
  const [status, setStatus] = useState<BillingStatus | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const l = () => setTick((t) => t + 1);
    listeners.add(l);
    return () => { listeners.delete(l); };
  }, []);
  useEffect(() => {
    if (!businessId) return;
    let alive = true;
    let p = cache.get(businessId);
    if (!p) {
      p = backendBillingApi.status(businessId);
      cache.set(businessId, p);
      p.catch(() => cache.delete(businessId));
    }
    p.then((s) => { if (alive) setStatus(s); }).catch(() => undefined);
    return () => { alive = false; };
  }, [businessId, tick]);
  const has = (feature: string | null) => !feature || !status || !Array.isArray(status.features) || status.features.includes(feature);
  return { status, has };
}

let plansCache: Promise<{ plans: PlanInfo[]; feature_names: Record<string, string> }> | null = null;
export function usePlans(businessId: string | undefined) {
  const [data, setData] = useState<{ plans: PlanInfo[]; feature_names: Record<string, string> } | null>(null);
  useEffect(() => {
    if (!businessId) return;
    plansCache ??= backendBillingApi.plans(businessId);
    plansCache.then(setData).catch(() => { plansCache = null; });
  }, [businessId]);
  return data;
}
