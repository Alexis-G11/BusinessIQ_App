import React, { useCallback, useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { useRouter } from 'expo-router';
import { RefreshCw } from 'lucide-react-native';
import { Card } from '@/components/ui/Card';
import { Badge } from '@/components/ui/Badge';
import { ErrorState, LoadingState } from '@/components/ui/States';
import { Platform } from 'react-native';
import { backendFeedbackApi, type PilotOverview, type PilotShop, type PlanKey } from '@/lib/backend';
import { useLayout } from '@/hooks/useLayout';
import { colors, fontSizes, fontWeights, spacing } from '@/theme';

/** For the BusinessIQ owner only (PLATFORM_ADMIN_EMAILS on the server). */

const PLAN_NAME: Record<PlanKey, string> = { starter: 'Starter', growth: 'Growth', pro: 'Pro' };
const PLAN_PRICE: Record<PlanKey, number> = { starter: 5, growth: 12, pro: 19 };

const STATUS: Record<PilotShop['status'], { label: string; tone: 'success' | 'warning' | 'danger' | 'neutral' }> = {
  active: { label: 'Active today', tone: 'success' },
  quiet: { label: 'Quiet 1–3 days', tone: 'warning' },
  inactive: { label: 'Inactive 3+ days', tone: 'danger' },
  'not started': { label: 'Not started', tone: 'neutral' },
};

const n = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;

function utc(s: string | null) {
  if (!s) return null;
  return new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(s) ? s : `${s}Z`);
}

function ago(s: string | null): string {
  const d = utc(s);
  if (!d) return 'never';
  const mins = Math.round((Date.now() - d.getTime()) / 60000);
  if (mins < 2) return 'just now';
  if (mins < 60) return `${mins} min ago`;
  const h = Math.round(mins / 60);
  if (h < 24) return `${h} h ago`;
  const days = Math.round(h / 24);
  return days === 1 ? 'yesterday' : `${days} days ago`;
}

function Tile({ label, value, tone }: { label: string; value: number; tone?: 'danger' }) {
  return (
    <Card style={styles.tile}>
      <Text style={styles.tileLabel}>{label}</Text>
      <Text style={[styles.tileValue, tone === 'danger' && value > 0 && { color: colors.danger }]}>{value}</Text>
    </Card>
  );
}

export default function AdminMonitorScreen() {
  const router = useRouter();
  const { isPhone } = useLayout();
  const [data, setData] = useState<PilotOverview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const load = useCallback(() => {
    setLoading(true);
    setError(null);
    backendFeedbackApi.pilot()
      .then(setData)
      .catch((e) => setError(e instanceof Error ? e.message : 'Could not load the monitor.'))
      .finally(() => setLoading(false));
  }, []);
  useEffect(load, [load]);

  const [saving, setSaving] = useState<string | null>(null);
  const setPlan = async (shop: PilotShop, plan: PlanKey) => {
    const msg = `Put ${shop.name} on ${PLAN_NAME[plan]} ($${PLAN_PRICE[plan]}/month) and mark it paid?`;
    if (Platform.OS === 'web' && typeof window !== 'undefined' && !window.confirm(msg)) return;
    setSaving(shop.id);
    try {
      await backendFeedbackApi.setPlan(shop.id, plan, 'active');
      load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not change the plan.');
    } finally {
      setSaving(null);
    }
  };

  if (error && !data) return <ErrorState message={error} onRetry={load} />;
  if (!data) return <LoadingState message="Loading the pilot monitor..." />;

  return (
    <ScrollView style={styles.container} contentContainerStyle={[styles.content, isPhone && { padding: spacing.md }]}>
      <View style={styles.head}>
        <View style={{ flex: 1, minWidth: 220 }}>
          <Text style={[styles.title, isPhone && { fontSize: fontSizes.xl }]}>Pilot monitor</Text>
          <Text style={styles.subtitle}>How each shop is doing and what went wrong, recorded automatically. Only you can see this.</Text>
        </View>
        <TouchableOpacity onPress={load} style={styles.refresh} accessibilityRole="button">
          <RefreshCw size={16} color={colors.primary} />
          <Text style={styles.refreshText}>{loading ? 'Refreshing…' : `Updated ${ago(data.as_of)}`}</Text>
        </TouchableOpacity>
      </View>

      <View style={styles.tiles}>
        <Tile label="Shops" value={data.summary.shops} />
        <Tile label="Active today" value={data.summary.active_today} />
        <Tile label="Problems this week" value={data.summary.errors_last_7_days} tone="danger" />
        <Tile label="Problem reports from shops" value={data.summary.open_problem_reports} tone="danger" />
      </View>

      <Text style={styles.section}>Shops</Text>
      {data.shops.length === 0 && <Text style={styles.muted}>No shops yet.</Text>}
      {data.shops.map((s) => (
        <Card key={s.id}>
          <View style={styles.shopHead}>
            <Text style={styles.shopName}>{s.name}</Text>
            <Badge label={STATUS[s.status].label} tone={STATUS[s.status].tone} />
          </View>
          <Text style={styles.meta}>
            Last active {ago(s.last_activity_at)} · {s.members} staff · {n(s.products, 'product')} · {n(s.entries_last_7_days, 'record')} this week
            {s.days_with_sales !== null ? ` · ${n(s.days_with_sales, 'day')} with sales` : ''}
          </Text>
          <Text style={styles.meta}>
            Assistant: {n(s.assistant_messages_last_7_days, 'question')} this week · Problems: {s.errors_last_7_days} this week
            {s.open_problem_reports ? ` · ${s.open_problem_reports} problem report${s.open_problem_reports === 1 ? '' : 's'} waiting` : ''}
          </Text>
          <View style={styles.planRow}>
            <Text style={styles.meta}>
              Plan: <Text style={{ fontWeight: fontWeights.semibold, color: colors.text }}>{PLAN_NAME[s.plan] ?? s.plan}</Text>
              {' · '}{s.subscription_status === 'active' ? 'paid' : s.subscription_status}
            </Text>
            <View style={styles.planBtns}>
              {(['starter', 'growth', 'pro'] as PlanKey[]).map((k) => {
                const on = s.plan === k && s.subscription_status === 'active';
                return (
                  <Pressable key={k} disabled={on || saving === s.id} onPress={() => void setPlan(s, k)} accessibilityRole="button"
                    style={[styles.planBtn, on && styles.planBtnOn]}>
                    <Text style={[styles.planBtnText, on && styles.planBtnTextOn]}>{PLAN_NAME[k]} ${PLAN_PRICE[k]}</Text>
                  </Pressable>
                );
              })}
            </View>
          </View>
          {s.to_fix.length > 0 ? (
            <View style={styles.fixes}>
              <Text style={styles.fixHead}>Their records need:</Text>
              {s.to_fix.map((t) => <Text key={t} style={styles.fix}>• {t}</Text>)}
            </View>
          ) : (
            <Text style={[styles.meta, { color: colors.success, marginTop: 6 }]}>Records look complete.</Text>
          )}
        </Card>
      ))}

      <Text style={styles.section}>Recent problems</Text>
      {data.problems.length === 0 && <Text style={styles.muted}>Nothing has gone wrong yet.</Text>}
      {data.problems.length > 0 && (
        <Card>
          {data.problems.map((p, i) => (
            <View key={`${p.where}-${p.kind}-${p.last_seen_at}-${i}`} style={[styles.problem, i > 0 && styles.problemBorder]}>
              <View style={styles.problemHead}>
                <Text style={styles.problemKind}>{p.kind}{p.count > 1 ? ` ×${p.count}` : ''}</Text>
                <Text style={styles.problemWhen}>{ago(p.last_seen_at)}</Text>
              </View>
              <Text style={styles.problemWhere}>{p.shop ?? 'No shop'} · {p.source === 'server' ? 'Server' : 'Screen'} · {p.where}</Text>
              <Text style={styles.problemMsg}>{p.message}</Text>
            </View>
          ))}
        </Card>
      )}

      <Pressable onPress={() => router.push('/(app)/admin-feedback' as never)} accessibilityRole="link" style={{ paddingVertical: spacing.sm }}>
        <Text style={styles.link}>See what shops wrote in feedback and problem reports</Text>
      </Pressable>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.background },
  content: { padding: spacing.lg, gap: spacing.md, maxWidth: 960, width: '100%', alignSelf: 'center' } as any,
  head: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-start', gap: spacing.sm } as any,
  title: { fontSize: fontSizes.xxl, fontWeight: fontWeights.bold, color: colors.text },
  subtitle: { fontSize: fontSizes.md, color: colors.textSecondary, marginTop: 4, lineHeight: 22 },
  refresh: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingVertical: 8 },
  refreshText: { color: colors.primary, fontSize: fontSizes.sm, fontWeight: fontWeights.semibold },
  tiles: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.md } as any,
  tile: { flexGrow: 1, flexShrink: 1, flexBasis: 160, minWidth: 140 } as any,
  tileLabel: { fontSize: fontSizes.sm, color: colors.textSecondary },
  tileValue: { fontSize: fontSizes.xxl, fontWeight: fontWeights.bold, color: colors.text, marginTop: 4 },
  section: { fontSize: fontSizes.lg, fontWeight: fontWeights.semibold, color: colors.text, marginTop: spacing.sm },
  muted: { color: colors.textSecondary, fontSize: fontSizes.md },
  shopHead: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: spacing.sm } as any,
  shopName: { fontSize: fontSizes.lg, fontWeight: fontWeights.semibold, color: colors.text, flexShrink: 1 },
  meta: { fontSize: fontSizes.sm, color: colors.textSecondary, marginTop: 4, lineHeight: 20 },
  planRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: spacing.sm, marginTop: spacing.sm } as any,
  planBtns: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 } as any,
  planBtn: { borderWidth: 1, borderColor: colors.border, borderRadius: 999, paddingHorizontal: 10, paddingVertical: 5 },
  planBtnOn: { backgroundColor: colors.primary, borderColor: colors.primary },
  planBtnText: { fontSize: fontSizes.xs, fontWeight: fontWeights.semibold, color: colors.text },
  planBtnTextOn: { color: '#fff' },
  fixes: { marginTop: spacing.sm, backgroundColor: colors.dangerBg, borderRadius: 8, padding: spacing.sm, gap: 2 },
  fixHead: { fontSize: fontSizes.sm, fontWeight: fontWeights.semibold, color: colors.text },
  fix: { fontSize: fontSizes.sm, color: colors.text, lineHeight: 20 },
  problem: { paddingVertical: spacing.sm, gap: 2 },
  problemBorder: { borderTopWidth: 1, borderTopColor: colors.border },
  problemHead: { flexDirection: 'row', justifyContent: 'space-between', gap: spacing.sm },
  problemKind: { fontSize: fontSizes.md, fontWeight: fontWeights.semibold, color: colors.text, flexShrink: 1 },
  problemWhen: { fontSize: fontSizes.sm, color: colors.textSecondary },
  problemWhere: { fontSize: fontSizes.sm, color: colors.textSecondary },
  problemMsg: { fontSize: fontSizes.sm, color: colors.text, lineHeight: 20 },
  link: { color: colors.primary, fontWeight: fontWeights.semibold, fontSize: fontSizes.md },
});
