import { backendRequest } from '@/lib/backend';

export type HealthStatus = 'critical' | 'weak' | 'moderate' | 'good' | 'excellent' | 'strong' | 'improving' | 'stable'
  | 'declining' | 'volatile' | 'insufficient';

export interface HealthArea {
  key: 'profitability' | 'cash' | 'sales' | 'debts' | 'inventory';
  title: string; status: HealthStatus; label: string; headline: string; why: string[]; rule: string;
  facts: { label: string; value: string; note?: string | null }[]; actions: string[]; ask: string;
}
export interface HealthReport {
  as_of: string; provisional: boolean; generated_at: string;
  overall: { status: HealthStatus | 'good'; label: string; headline: string; why: string[] };
  dimensions: HealthArea[];
  targets: { net_margin: number | null; gross_margin: number | null; cash_buffer_days: number; supplier_terms_days: number };
  benchmarks: string;
}
export interface HealthDay { day: string; overall: string; statuses: Record<string, string>; final: boolean;
  figures: { revenue_30?: number; net_profit_30?: number; net_margin_30?: number | null; cash?: number } }

export const healthApi = {
  get(org: string, asOf?: string, fresh = false): Promise<HealthReport> {
    return backendRequest(`/health${asOf ? `?as_of=${asOf}` : ''}`, { organizationId: org, fresh });
  },
  history(org: string, days = 30): Promise<{ days: HealthDay[] }> {
    return backendRequest(`/health/history?days=${days}`, { organizationId: org, fresh: true });
  },
  saveTargets(org: string, body: { net_margin: number | null; gross_margin: number | null; cash_buffer_days: number; supplier_terms_days: number }) {
    return backendRequest('/health/targets', { method: 'PUT', organizationId: org, body });
  },
};

/** Traffic colours by severity: red, orange, yellow, green, grey. */
export function tone(status: string): { fg: string; bg: string; dot: string } {
  switch (status) {
    case 'critical': return { fg: '#B42318', bg: '#FEE4E2', dot: '#DC2626' };
    case 'weak': case 'declining': case 'volatile': return { fg: '#9A3412', bg: '#FFEDD5', dot: '#F97316' };
    case 'moderate': return { fg: '#8A5A00', bg: '#FFF4D6', dot: '#EAB308' };
    case 'insufficient': return { fg: '#475467', bg: '#F2F4F7', dot: '#98A2B3' };
    default: return { fg: '#0E7A3E', bg: '#E3F5EA', dot: '#16A34A' };
  }
}
