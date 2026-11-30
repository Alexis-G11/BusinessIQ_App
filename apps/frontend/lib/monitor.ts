import { Platform } from 'react-native';
import { supabase } from '@/lib/supabase';

/**
 * Tell the BusinessIQ owner what goes wrong on people's screens, without them calling.
 *
 * Reported: screen crashes, requests that fail or cannot reach the server, and requests
 * that take very long (the free server waking up). Only where and what failed: no form
 * contents, amounts or names (the server scrubs messages again before storing).
 * Reports are batched, sent quietly, and never shown to or block the person.
 */

const API_URL = process.env.EXPO_PUBLIC_API_URL?.replace(/\/+$/, '');
const SLOW_MS = 15_000;
const FLUSH_MS = 20_000;
const MAX_QUEUE = 20;

type Problem = { where: string; kind: string; message: string; count: number };
const queue = new Map<string, Problem>();
let organizationId: string | undefined;
let started = false;
let sending = false;

function screen(): string {
  if (Platform.OS === 'web' && typeof window !== 'undefined') return window.location.pathname || '/';
  return 'app';
}

/** Strip IDs and numbers from an API path so reports group together. */
function plainPath(path: string): string {
  return path.split('?')[0]
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '<id>')
    .replace(/\d{3,}/g, '<n>');
}

export function setMonitorBusiness(id: string | undefined) {
  if (id) organizationId = id;
}

export function reportProblem(kind: string, message: string, where = screen()) {
  try {
    const key = `${where}|${kind}|${message}`;
    const hit = queue.get(key);
    if (hit) hit.count = Math.min(hit.count + 1, 100);
    else if (queue.size < MAX_QUEUE) queue.set(key, { where: where.slice(0, 200), kind: kind.slice(0, 100), message: message.slice(0, 500), count: 1 });
  } catch {
    // never let reporting cause a problem of its own
  }
}

/** Called by the API helper after every request. */
export function noteRequest(method: string, path: string, status: number, ms: number) {
  if (path.startsWith('/monitor/')) return;
  const what = `${method} ${plainPath(path)}`;
  if (status === 0) reportProblem('cannot reach server', what);
  else if (status >= 500) reportProblem(`server error ${status}`, what);
  // AI answers and bulk uploads are slow by nature; anything else this slow is worth knowing.
  else if (ms >= SLOW_MS && !/^\/(assistant|sales\/import|products\/import|business-data)/.test(path)) {
    reportProblem('slow', `${what} took ${Math.round(ms / 1000)} s`);
  }
}

async function flush() {
  if (sending || queue.size === 0 || !API_URL) return;
  sending = true;
  const batch = [...queue.values()];
  try {
    const { data: { session } } = await supabase.auth.getSession();
    if (!session?.access_token) return; // signed out: keep for later
    const res = await fetch(`${API_URL}/api/v1/monitor/problems`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.access_token}` },
      body: JSON.stringify({ organization_id: organizationId ?? null, problems: batch }),
    });
    if (res.ok || res.status === 422) queue.clear(); // sent (or unsendable): drop
  } catch {
    // offline or server asleep: try again next time
  } finally {
    sending = false;
  }
}

export function startMonitor() {
  if (started) return;
  started = true;
  setInterval(flush, FLUSH_MS);
  if (Platform.OS === 'web' && typeof window !== 'undefined') {
    window.addEventListener('error', (e) => {
      reportProblem(e.error?.name || 'Error', String(e.message || e.error?.message || 'Script error'));
    });
    window.addEventListener('unhandledrejection', (e) => {
      const r: any = e.reason;
      if (r?.name === 'AbortError') return;
      // Expected API refusals (wrong input, not allowed) are not app faults.
      if (typeof r?.status === 'number' && r.status > 0 && r.status < 500) return;
      reportProblem(r?.name || 'UnhandledRejection', String(r?.message ?? r ?? 'Unknown'));
    });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') void flush();
    });
  } else {
    const g: any = globalThis as any;
    const previous = g.ErrorUtils?.getGlobalHandler?.();
    g.ErrorUtils?.setGlobalHandler?.((error: Error, isFatal?: boolean) => {
      reportProblem(error?.name || 'Error', `${isFatal ? 'fatal: ' : ''}${error?.message ?? error}`);
      void flush();
      previous?.(error, isFatal);
    });
  }
}
