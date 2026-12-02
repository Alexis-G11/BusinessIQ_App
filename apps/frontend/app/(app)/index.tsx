import React, { useEffect, useMemo, useState } from 'react';
import { Platform, Pressable, RefreshControl, ScrollView, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { useRouter } from 'expo-router';
import { AlertTriangle, CheckCircle2, FileSpreadsheet, Info, Receipt, RefreshCw, ShoppingCart } from 'lucide-react-native';
import { useBusiness } from '@/context/BusinessContext';
import { useLiveDashboard } from '@/hooks/useLiveDashboard';
import { TimeSeriesChart } from '@/components/charts/TimeSeriesChart';
import { Sparkline } from '@/components/charts/Sparkline';
import { FeedbackPrompt } from '@/components/feedback/FeedbackPrompt';
import { DataCheckNotice } from '@/components/setup/DataCheckNotice';
import { FilterSelect } from '@/components/ui/FilterSelect';
import { Button } from '@/components/ui/Button';
import { ErrorState, LoadingState } from '@/components/ui/States';
import { fitFontSize, formatCompactCurrency, formatCurrency } from '@/lib/format';
import { backendAnalyticsApi, type DashboardData, type DashboardQuery, type InsightTone } from '@/lib/backend';
import { colors, fontSizes, fontWeights, spacing } from '@/theme';

const GAP = 16;
const TOPBAR = 64;

const RANGES: { key: string; label: string; query: DashboardQuery }[] = [
  { key: '7', label: 'Last 7 days', query: { days: 7 } },
  { key: '30', label: 'Last 30 days', query: { days: 30 } },
  { key: '90', label: 'Last 90 days', query: { days: 90 } },
  { key: 'this_month', label: 'This month', query: { period: 'this_month' } },
  { key: 'last_month', label: 'Last month', query: { period: 'last_month' } },
  { key: 'this_year', label: 'Year to date', query: { period: 'this_year' } },
  { key: '365', label: 'Last 12 months', query: { days: 365 } },
];
const GRANULARITY = [
  { key: 'auto', label: 'Automatic' },
  { key: 'day', label: 'Day' },
  { key: 'week', label: 'Week' },
  { key: 'month', label: 'Month' },
];

function useClock(ms = 5000) {
  const [, setTick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setTick((n) => n + 1), ms);
    return () => clearInterval(t);
  }, [ms]);
}

function shortDate(iso: string) {
  return new Date(`${iso}T00:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
}

export default function DashboardScreen() {
  const router = useRouter();
  const { currentBusiness } = useBusiness();
  const [range, setRange] = useState('30');
  const [categoryId, setCategoryId] = useState<string>('all');
  const [granularity, setGranularity] = useState<'auto' | 'day' | 'week' | 'month'>('auto');
  const [categories, setCategories] = useState<{ id: string; name: string }[]>([]);

  const query = useMemo<DashboardQuery>(() => ({
    ...(RANGES.find((r) => r.key === range)?.query ?? { days: 30 }),
    categoryId: categoryId === 'all' ? null : categoryId,
    granularity,
  }), [range, categoryId, granularity]);
  const { data, loading, refreshing, error, updatedAt, refresh } = useLiveDashboard(query);

  useEffect(() => {
    if (!currentBusiness) return;
    let alive = true;
    backendAnalyticsApi.categories(currentBusiness.id)
      .then((list) => alive && setCategories(list.filter((c) => c.product_count > 0).sort((a, b) => a.name.localeCompare(b.name))))
      .catch(() => alive && setCategories([]));
    return () => { alive = false; };
  }, [currentBusiness]);

  const { width, height } = useWindowDimensions();
  const desktop = width >= 1100;
  const narrow = width < 640;
  useClock();

  if (loading && !data) return <LoadingState message="Loading your numbers..." />;
  if (error && !data) return <ErrorState message={error} onRetry={refresh} />;
  if (!data || !currentBusiness) return null;

  // Desktop: the whole board fits the window (8 / 15 / 45 / 32 split of the height).
  const pad = narrow ? spacing.md : 20;
  const avail = Math.max(720, height - TOPBAR - pad * 2 - GAP * 3);
  const h = desktop
    ? { header: Math.max(52, avail * 0.08), kpi: Math.max(124, avail * 0.15), primary: Math.max(300, avail * 0.45), support: Math.max(232, avail * 0.32) }
    : { header: 0, kpi: 0, primary: 340, support: 0 };

  const cur = data.currency;
  const exp = data.currency_exponent;
  const money = (n: number) => formatCurrency(n, cur, exp);
  const compact = (n: number) => formatCompactCurrency(n, cur, exp);
  const fit = (n: number) => (money(n).length > (narrow ? 9 : 14) ? compact(n) : money(n));
  const k = data.kpis;
  const filtered = !!data.category;
  const vs = `vs prior ${data.period_days}d`;

  const categoryOptions = [{ key: 'all', label: 'All categories' }, ...categories.map((c) => ({ key: c.id, label: c.name }))];

  return (
    <ScrollView
      style={styles.page}
      contentContainerStyle={[styles.content, { padding: pad }]}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} />}
    >
      {/* Header bar */}
      <View style={[styles.header, desktop && { minHeight: h.header }]}>
        <View style={{ flexShrink: 1, gap: 2 }}>
          <Text style={[styles.title, narrow && { fontSize: fontSizes.xl }]} numberOfLines={1}>
            {filtered ? `${data.category!.name} performance` : 'Business overview'}
          </Text>
          <View style={styles.refreshRow}>
            <View style={[styles.liveDot, refreshing && { backgroundColor: colors.warning }]} />
            <Text style={styles.meta}>
              Last refreshed {updatedAt ? updatedAt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '—'}
              {'  ·  '}{shortDate(data.period_start)} – {shortDate(data.period_end)}
            </Text>
            <Pressable onPress={refresh} accessibilityRole="button" accessibilityLabel="Refresh now" style={styles.iconBtn} hitSlop={8}>
              <RefreshCw size={14} color={colors.textSecondary} />
            </Pressable>
          </View>
        </View>
        <View style={[styles.filters, narrow && { width: '100%', flexWrap: 'wrap' }]}>
          <FilterSelect label="Date range" value={range} options={RANGES} onChange={setRange} minWidth={narrow ? 150 : 160} grow={narrow} />
          <FilterSelect label="Category" value={categoryId} options={categoryOptions} onChange={setCategoryId} minWidth={narrow ? 150 : 170} grow={narrow} />
          <FilterSelect label="Show by" value={granularity} options={GRANULARITY} onChange={(g) => setGranularity(g as typeof granularity)} minWidth={narrow ? 120 : 120} grow={narrow} />
        </View>
      </View>

      <DataCheckNotice />
      <FeedbackPrompt />

      {!data.has_activity ? (
        <GettingStarted onGo={(path) => router.push(path as never)} />
      ) : (
        <>
          {/* KPI row */}
          <View style={[styles.row, { flexWrap: desktop ? 'nowrap' : 'wrap' }, narrow && { gap: 10 }, desktop && { height: h.kpi }]}>
            <KpiCard label={filtered ? 'Category revenue' : 'Revenue'} value={fit(k.revenue)} full={money(k.revenue)} change={k.revenue_change_pct} vs={vs} spark={data.sparklines.revenue} narrow={narrow} />
            <KpiCard label="Gross profit" value={fit(k.gross_profit)} full={money(k.gross_profit)} change={k.gross_profit_change_pct} vs={vs} spark={data.sparklines.gross_profit} narrow={narrow}
              note={k.gross_margin_pct !== null ? `${k.gross_margin_pct}% margin` : undefined} />
            <KpiCard label={filtered ? 'Net profit (whole business)' : 'Net profit'} value={fit(k.net_profit)} full={money(k.net_profit)} change={k.net_profit_change_pct} vs={vs}
              spark={data.sparklines.net_profit} narrow={narrow} negative={k.net_profit < 0} />
            <KpiCard label="Cash and bank" value={fit(k.cash_balance)} full={money(k.cash_balance)} change={k.cash_change_pct} vs="in period"
              spark={data.sparklines.cash_balance} narrow={narrow} />
          </View>

          {/* Primary zone: trend (60) + ranking (40) */}
          <View style={[styles.row, { flexWrap: desktop ? 'nowrap' : 'wrap' }, desktop && { height: h.primary }]}>
            <View style={[styles.card, desktop ? { flex: 3 } : styles.full]}>
              <TrendPanel data={data} height={desktop ? undefined : 280} money={money} compact={compact} />
            </View>
            <View style={[styles.card, desktop ? { flex: 2 } : styles.full]}>
              <RankingPanel data={data} money={money} compact={compact} onOpenCategory={(id) => id && setCategoryId(id)} />
            </View>
          </View>

          {/* Supporting zone */}
          <View style={[styles.row, { flexWrap: desktop ? 'nowrap' : 'wrap' }, desktop && { height: h.support }]}>
            <View style={[styles.card, desktop ? { flex: 5 } : styles.full]}>
              <ProductMatrix narrow={narrow} data={data} compact={compact} onOpen={() => router.push('/(app)/products' as never)} />
            </View>
            <View style={[styles.card, desktop ? { flex: 3 } : styles.full]}>
              <ExpensePanel data={data} money={money} compact={compact} />
            </View>
            <View style={[styles.card, desktop ? { flex: 3.4 } : styles.full]}>
              <HealthPanel data={data} compact={compact} onAlerts={() => router.push('/(app)/stock?tab=low' as never)} />
            </View>
          </View>
          {(data.money_by_currency?.length ?? 0) > 0 && (
            <View style={[styles.card, styles.full]}>
              <MoneyByCurrencyPanel narrow={narrow} data={data} onOpen={() => router.push('/(app)/settings/currencies' as never)} />
            </View>
          )}
        </>
      )}
    </ScrollView>
  );
}

/* -------------------------------------------------------- money by currency */

function MoneyByCurrencyPanel({ data, onOpen, narrow }: { data: DashboardData; onOpen: () => void; narrow: boolean }) {
  const rows = data.money_by_currency ?? [];
  const main = data.currency.toUpperCase();
  const fmt = (n: number, code: string) => formatCurrency(n, code, code === main ? data.currency_exponent : 2);
  const rateText = (r: typeof rows[number]) => {
    if (r.main || !r.rate) return '';
    return r.rate >= 1 ? `1 ${r.currency} = ${r.rate.toLocaleString('en-US', { maximumFractionDigits: 4 })} ${main}`
      : `1 ${main} = ${(1 / r.rate).toLocaleString('en-US', { maximumFractionDigits: 2 })} ${r.currency}`;
  };
  return (
    <>
      <View style={styles.panelHead}>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={styles.panelTitle}>Money by currency</Text>
          <Text style={styles.panelMeta}>What you hold right now, in each currency · values in {main} at today's rates</Text>
        </View>
        <Pressable onPress={onOpen} accessibilityRole="link" hitSlop={8}><Text style={styles.link}>Rates</Text></Pressable>
      </View>
      {narrow ? (
        <View style={{ gap: 10 }}>
          {rows.map((r) => (
            <View key={r.currency} style={styles.fxCard}>
              <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline', gap: 8, flexWrap: 'wrap' }}>
                <Text style={styles.fxCode}>{r.currency}{r.main ? ' (main)' : ''}</Text>
                {!r.main && <Text style={styles.fxRate}>{rateText(r)}</Text>}
              </View>
              <View style={styles.fxGrid}>
                {[['Cash', r.cash, r.currency], ['MoMo, bank, card', r.bank, r.currency], ['Total', r.total, r.currency], [`Worth in ${main}`, r.value_in_main, main]].map(([label, n, code]) => (
                  <View key={label as string} style={styles.fxGridCell}>
                    <Text style={styles.fxGridLabel}>{label as string}</Text>
                    <Text style={[styles.fxGridValue, { fontSize: fitFontSize(fmt(n as number, code as string), 15, 12, 12) }, (n as number) < 0 && { color: colors.danger }]}>{fmt(n as number, code as string)}</Text>
                  </View>
                ))}
              </View>
            </View>
          ))}
        </View>
      ) : (
      <View style={styles.fxTable}>
        <View style={[styles.fxRow, styles.fxHeadRow]}>
          {['Currency', 'Cash', 'MoMo, bank, card', 'Total', `Worth in ${main}`].map((h, i) => (
            <Text key={h} style={[styles.fxCell, styles.fxHead, i === 0 && styles.fxFirst, i === 0 && { textAlign: 'left' }]}>{h}</Text>
          ))}
        </View>
        {rows.map((r) => (
          <View key={r.currency} style={styles.fxRow}>
            <View style={[styles.fxCell, styles.fxFirst]}>
              <Text style={styles.fxCode}>{r.currency}{r.main ? ' (main)' : ''}</Text>
              {!r.main && <Text style={styles.fxRate}>{rateText(r)}</Text>}
            </View>
            <Text style={[styles.fxCell, styles.fxNum, r.cash < 0 && { color: colors.danger }]}>{fmt(r.cash, r.currency)}</Text>
            <Text style={[styles.fxCell, styles.fxNum, r.bank < 0 && { color: colors.danger }]}>{fmt(r.bank, r.currency)}</Text>
            <Text style={[styles.fxCell, styles.fxNum, styles.fxStrong]}>{fmt(r.total, r.currency)}</Text>
            <Text style={[styles.fxCell, styles.fxNum]}>{fmt(r.value_in_main, main)}</Text>
          </View>
        ))}
      </View>
      )}
    </>
  );
}

/* ----------------------------------------------------------------- KPI card */

function KpiCard({ label, value, full, change, vs, spark, note, negative, narrow }: {
  label: string; value: string; full: string; change: number | null; vs: string; spark: number[];
  note?: string; negative?: boolean; narrow: boolean;
}) {
  const up = change !== null && change > 0;
  const down = change !== null && change < 0;
  const tone = change === null || change === 0 ? 'flat' : up ? 'good' : 'bad';
  const badge = {
    good: { bg: colors.successBg, fg: colors.success },
    bad: { bg: colors.dangerBg, fg: colors.danger },
    flat: { bg: colors.surfaceAlt, fg: colors.textSecondary },
  }[tone];
  const pct = change === null ? '' : `${up ? '▲' : down ? '▼' : '■'} ${up ? '+' : ''}${change.toFixed(1)}%`;
  const deltaText = change === null ? (narrow ? 'No comparison' : 'No earlier figures to compare') : narrow ? pct : `${pct} ${vs}`;

  return (
    <View style={[styles.card, styles.kpi, narrow ? styles.kpiHalf : { flex: 1, minWidth: 230 }]} accessible accessibilityLabel={`${label}: ${full}. ${pct || 'No earlier figures'} ${vs}`}>
      <View style={styles.kpiHead}>
        <Text style={styles.kpiLabel} numberOfLines={1}>{label}</Text>
        {note && !narrow ? <Text style={styles.kpiNote} numberOfLines={1}>{note}</Text> : null}
      </View>
      <Text style={[styles.kpiValue, { fontSize: narrow ? fitFontSize(value, 22, 9, 15) : fitFontSize(value, 26, 13, 18) }, negative && { color: colors.danger }]}>{value}</Text>
      <View style={[styles.kpiBody, narrow && { flexDirection: 'column', alignItems: 'stretch', gap: 6 }]}>
        <View style={[styles.badge, { backgroundColor: badge.bg }]}>
          <Text style={[styles.badgeText, { color: badge.fg }]} numberOfLines={1}>{deltaText}</Text>
        </View>
        <View style={[styles.kpiSpark, narrow && { maxWidth: undefined }]}>
          <Sparkline values={spark} height={narrow ? 22 : 28} />
        </View>
      </View>
    </View>
  );
}

/* ------------------------------------------------------------- Trend panel */

function TrendPanel({ data, height, money, compact }: { data: DashboardData; height?: number; money: (n: number) => string; compact: (n: number) => string }) {
  const filtered = !!data.category;
  const labels = data.trend.map((t) => t.start);
  const showForecast = data.granularity === 'day' && !!data.forecast;
  const fc = showForecast && data.forecast ? {
    labels: data.forecast.points.map((p) => p.date),
    values: data.forecast.points.map((p) => p.value),
    low: data.forecast.points.map((p) => p.low),
    high: data.forecast.points.map((p) => p.high),
  } : null;
  const unit = { day: 'Daily', week: 'Weekly', month: 'Monthly' }[data.granularity];
  const totalCosts = data.trend.reduce((a, t) => a + t.costs, 0);

  return (
    <>
      <View style={styles.panelHead}>
        <View style={{ flexShrink: 1 }}>
          <Text style={styles.panelTitle}>{filtered ? 'Revenue and cost of goods' : 'Revenue and costs'}</Text>
          <Text style={styles.panelMeta} numberOfLines={2}>
            {unit} · revenue {money(data.kpis.revenue)} · costs {money(totalCosts)}
          </Text>
        </View>
        {showForecast && data.forecast && (
          <View style={{ alignItems: 'flex-end' }}>
            <Text style={styles.panelMeta}>Next {data.forecast.horizon_days} days</Text>
            <Text style={styles.forecastFigure}>{compact(data.forecast.total)}</Text>
            <Text style={styles.panelMeta}>likely {compact(data.forecast.total_low)} – {compact(data.forecast.total_high)}</Text>
          </View>
        )}
      </View>
      <TimeSeriesChart
        labels={labels}
        series={[
          { key: 'revenue', label: 'Revenue', color: colors.primary, values: data.trend.map((t) => t.revenue), area: true },
          { key: 'costs', label: filtered ? 'Cost of goods' : 'Costs', color: colors.neutralData, values: data.trend.map((t) => t.costs) },
        ]}
        forecast={fc}
        height={height}
        granularity={data.granularity}
        formatValue={money}
        formatAxis={compact}
      />
    </>
  );
}

/* ----------------------------------------------------------- Ranking panel */

function RankingPanel({ data, money, compact, onOpenCategory }: {
  data: DashboardData; money: (n: number) => string; compact: (n: number) => string; onOpenCategory: (id: string | null) => void;
}) {
  const filtered = !!data.category;
  const [mode, setMode] = useState<'categories' | 'products'>(filtered ? 'products' : 'categories');
  const effective = filtered ? 'products' : mode;
  const source = effective === 'categories'
    ? data.category_breakdown.map((c) => ({ key: c.category_id ?? 'none', id: c.category_id, label: c.name, value: c.revenue, margin: c.margin_pct }))
    : data.top_products.map((p) => ({ key: p.product_id, id: null as string | null, label: p.name, value: p.revenue, margin: p.margin_pct }));
  const total = effective === 'categories' ? source.reduce((a, b) => a + b.value, 0) : data.kpis.revenue;
  const top = source.slice(0, 8);
  const rest = source.slice(8);
  const rows = rest.length
    ? [...top, { key: '__other', id: null, label: `Other (${rest.length})`, value: rest.reduce((a, b) => a + b.value, 0), margin: null }]
    : top;
  const max = Math.max(1, ...rows.map((r) => r.value));

  return (
    <>
      <View style={styles.panelHead}>
        <View style={{ flexShrink: 1 }}>
          <Text style={styles.panelTitle}>{effective === 'categories' ? 'Top categories' : 'Top products'}</Text>
          <Text style={styles.panelMeta}>By revenue, after discounts</Text>
        </View>
        {!filtered && (
          <View style={styles.segment} accessibilityRole="tablist">
            {(['categories', 'products'] as const).map((m) => (
              <Pressable key={m} onPress={() => setMode(m)} style={[styles.segmentItem, mode === m && styles.segmentActive]} accessibilityRole="tab" accessibilityState={{ selected: mode === m }}>
                <Text style={[styles.segmentText, mode === m && styles.segmentTextActive]}>{m === 'categories' ? 'Categories' : 'Products'}</Text>
              </Pressable>
            ))}
          </View>
        )}
      </View>
      {rows.length === 0 ? (
        <Text style={styles.empty}>No sales in this period.</Text>
      ) : (
        <ScrollView style={{ flex: 1 }} contentContainerStyle={{ gap: 10 }}>
          {rows.map((r) => {
            const share = total > 0 ? (r.value / total) * 100 : 0;
            const other = r.key === '__other';
            const clickable = effective === 'categories' && !!r.id;
            return (
              <Pressable
                key={r.key}
                disabled={!clickable}
                onPress={() => onOpenCategory(r.id)}
                accessibilityRole={clickable ? 'button' : undefined}
                accessibilityLabel={`${r.label}: ${money(r.value)}, ${share.toFixed(1)}% of revenue${clickable ? '. Filter the dashboard to this category' : ''}`}
                style={({ hovered }: any) => [styles.rankRow, hovered && clickable && { backgroundColor: colors.surfaceAlt }]}
              >
                <View style={styles.rankTop}>
                  <Text style={styles.rankLabel} numberOfLines={1}>{r.label}</Text>
                  <Text style={styles.rankValue}>{compact(r.value)}</Text>
                  <Text style={styles.rankShare}>{share.toFixed(1)}%</Text>
                </View>
                <View style={styles.track}>
                  <View style={[styles.bar, { width: `${Math.max(1.5, (r.value / max) * 100)}%`, backgroundColor: other ? colors.neutralData : colors.primary }]} />
                </View>
              </Pressable>
            );
          })}
        </ScrollView>
      )}
    </>
  );
}

/* ---------------------------------------------------------- Product matrix */

function ProductMatrix({ data, compact, onOpen, narrow }: { data: DashboardData; compact: (n: number) => string; onOpen: () => void; narrow?: boolean }) {
  const rows = data.top_products;
  const max = Math.max(1, ...rows.map((r) => r.revenue));
  return (
    <>
      <View style={styles.panelHead}>
        <View>
          <Text style={styles.panelTitle}>Product performance</Text>
          <Text style={styles.panelMeta}>Best sellers in this period, with stock left</Text>
        </View>
        <Pressable onPress={onOpen} accessibilityRole="link" hitSlop={8}><Text style={styles.link}>All products</Text></Pressable>
      </View>
      {rows.length === 0 ? (
        <Text style={styles.empty}>No products sold in this period.</Text>
      ) : narrow ? (
        <View>
          {rows.map((p) => {
            const cover = p.days_of_cover === null ? '' : p.days_of_cover > 99 ? ', 99+ days left' : `, ${Math.round(p.days_of_cover)} days left`;
            return (
              <View key={p.product_id} style={styles.pmRow}>
                <View style={{ flexDirection: 'row', gap: 8, alignItems: 'flex-start' }}>
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <Text style={styles.td} numberOfLines={2}>{p.name}</Text>
                    <Text style={styles.tdSub} numberOfLines={1}>{p.category}</Text>
                  </View>
                  <Text style={[styles.td, { fontWeight: fontWeights.semibold, fontVariant: ['tabular-nums'] }]}>{compact(p.revenue)}</Text>
                </View>
                <View style={[styles.pmBar, { width: `${(p.revenue / max) * 100}%` }]} />
                <Text style={[styles.tdSub, { marginTop: 4 }, p.low_stock && { color: colors.warning, fontWeight: fontWeights.semibold }]}>
                  {p.quantity.toLocaleString()} sold · margin {p.margin_pct === null ? '—' : `${p.margin_pct.toFixed(1)}%`} · {p.stock.toLocaleString()} in stock{cover}
                </Text>
              </View>
            );
          })}
        </View>
      ) : (
        <ScrollView style={{ flex: 1 }} horizontal={false}>
          <View style={[styles.tr, styles.thRow]}>
            <Text style={[styles.th, { flex: 3 }]}>Product</Text>
            <Text style={[styles.th, styles.num, { flex: 0.8 }]}>Units</Text>
            <Text style={[styles.th, { flex: 1.3, paddingLeft: 8 }]}>Revenue</Text>
            <Text style={[styles.th, styles.num, { flex: 0.9 }]}>Margin</Text>
            <Text style={[styles.th, styles.num, { flex: 1.1 }]}>Stock · days left</Text>
          </View>
          {rows.map((p) => {
            const lowMargin = p.margin_pct !== null && p.margin_pct < 0;
            const cover = p.days_of_cover === null ? '' : p.days_of_cover > 99 ? ' · 99+ d' : ` · ${Math.round(p.days_of_cover)} d`;
            return (
              <View key={p.product_id} style={styles.tr} accessible accessibilityLabel={`${p.name}: ${p.quantity} units, ${compact(p.revenue)}, margin ${p.margin_pct ?? 'unknown'}%, ${p.stock} in stock`}>
                <View style={{ flex: 3, paddingRight: 8 }}>
                  <Text style={styles.td} numberOfLines={2}>{p.name}</Text>
                  <Text style={styles.tdSub} numberOfLines={1}>{p.category}</Text>
                </View>
                <Text style={[styles.td, styles.num, { flex: 0.8 }]}>{p.quantity.toLocaleString()}</Text>
                <View style={{ flex: 1.3, paddingLeft: 8, justifyContent: 'center' }}>
                  <View style={[styles.dataBar, { width: `${(p.revenue / max) * 100}%` }]} />
                  <Text style={[styles.td, { fontVariant: ['tabular-nums'] }]}>{compact(p.revenue)}</Text>
                </View>
                <Text style={[styles.td, styles.num, { flex: 0.9 }, lowMargin && { color: colors.danger }]}>
                  {p.margin_pct === null ? '—' : `${p.margin_pct.toFixed(1)}%`}
                </Text>
                <View style={[{ flex: 1.1, flexDirection: 'row', justifyContent: 'flex-end', alignItems: 'center', gap: 4 }]}>
                  {p.low_stock && <AlertTriangle size={12} color={colors.warning} />}
                  <Text style={[styles.td, styles.num, p.low_stock && { color: colors.warning, fontWeight: fontWeights.semibold }]}>
                    {p.stock.toLocaleString()}{cover}
                  </Text>
                </View>
              </View>
            );
          })}
        </ScrollView>
      )}
    </>
  );
}

/* ---------------------------------------------------------- Expense panel */

function ExpensePanel({ data, money, compact }: { data: DashboardData; money: (n: number) => string; compact: (n: number) => string }) {
  const items = data.expense_breakdown;
  const total = items.reduce((a, b) => a + b.amount, 0);
  const top = items.slice(0, 6);
  const rest = items.slice(6);
  const rows = rest.length ? [...top, { name: `Other (${rest.length})`, amount: rest.reduce((a, b) => a + b.amount, 0) }] : top;
  const max = Math.max(1, ...rows.map((r) => r.amount));
  return (
    <>
      <View style={styles.panelHead}>
        <View>
          <Text style={styles.panelTitle}>Where money went</Text>
          <Text style={styles.panelMeta}>Expenses {money(total)}{data.category ? ' · whole business' : ''}</Text>
        </View>
      </View>
      {rows.length === 0 ? (
        <Text style={styles.empty}>No expenses recorded in this period.</Text>
      ) : (
        <ScrollView style={{ flex: 1 }} contentContainerStyle={{ gap: 9 }}>
          {rows.map((r) => (
            <View key={r.name} accessible accessibilityLabel={`${r.name}: ${money(r.amount)}`}>
              <View style={styles.rankTop}>
                <Text style={styles.rankLabel} numberOfLines={1}>{r.name}</Text>
                <Text style={styles.rankValue}>{compact(r.amount)}</Text>
              </View>
              <View style={styles.track}>
                <View style={[styles.bar, { width: `${Math.max(1.5, (r.amount / max) * 100)}%`, backgroundColor: colors.neutralData }]} />
              </View>
            </View>
          ))}
        </ScrollView>
      )}
    </>
  );
}

/* ----------------------------------------------------------- Health panel */

const TONE: Record<InsightTone, { color: string; Icon: typeof Info }> = {
  positive: { color: colors.success, Icon: CheckCircle2 },
  neutral: { color: colors.textSecondary, Icon: Info },
  warning: { color: colors.warning, Icon: AlertTriangle },
  critical: { color: colors.danger, Icon: AlertTriangle },
};

function HealthPanel({ data, compact, onAlerts }: { data: DashboardData; compact: (n: number) => string; onAlerts: () => void }) {
  const inv = data.inventory;
  const out = inv.out_of_stock;
  const low = Math.max(0, inv.low_stock - out);
  const ok = Math.max(0, inv.active_products - inv.low_stock);
  const total = Math.max(1, inv.active_products);
  const aging = data.receivables_aging;
  const owed = aging['0_30'] + aging['31_60'] + aging['61_90'] + aging.over_90;
  const overdue = aging['61_90'] + aging.over_90;
  const insights = data.insights.filter((i) => i.tone !== 'positive').slice(0, 2);

  return (
    <>
      <View style={styles.panelHead}>
        <View>
          <Text style={styles.panelTitle}>Business health</Text>
          <Text style={styles.panelMeta}>{inv.active_products.toLocaleString()} products tracked</Text>
        </View>
        {inv.low_stock > 0 && (
          <Pressable onPress={onAlerts} accessibilityRole="link" hitSlop={8}><Text style={styles.link}>Stock alerts</Text></Pressable>
        )}
      </View>
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ gap: 12 }}>
        <View accessible accessibilityLabel={`Stock: ${ok} in stock, ${low} running low, ${out} out of stock`}>
          <View style={styles.stack}>
            {ok > 0 && <View style={{ flex: ok / total, backgroundColor: colors.success }} />}
            {low > 0 && <View style={{ flex: Math.max(low / total, 0.02), backgroundColor: colors.warning }} />}
            {out > 0 && <View style={{ flex: Math.max(out / total, 0.02), backgroundColor: colors.danger }} />}
          </View>
          <View style={styles.legendRow}>
            <Legend color={colors.success} label="In stock" value={ok} />
            <Legend color={colors.warning} label="Low" value={low} />
            <Legend color={colors.danger} label="Out" value={out} />
          </View>
        </View>

        <View style={styles.statLine}>
          <Text style={styles.statLabel}>Customers owe you</Text>
          <Text style={styles.statValue}>{compact(owed)}</Text>
        </View>
        {owed > 0 && (
          <Text style={[styles.panelMeta, overdue > 0 && { color: colors.danger }]}>
            {overdue > 0 ? `${compact(overdue)} is more than 60 days old` : 'All of it is less than 60 days old'}
          </Text>
        )}

        {insights.map((i) => {
          const t = TONE[i.tone];
          return (
            <View key={i.title} style={styles.insight}>
              <t.Icon size={14} color={t.color} style={{ marginTop: 2 }} />
              <View style={{ flex: 1 }}>
                <Text style={styles.insightTitle}>{i.title}</Text>
                <Text style={styles.insightText} numberOfLines={2}>{i.detail}</Text>
              </View>
            </View>
          );
        })}
      </ScrollView>
    </>
  );
}

function Legend({ color, label, value }: { color: string; label: string; value: number }) {
  return (
    <View style={styles.legend}>
      <View style={[styles.legendDot, { backgroundColor: color }]} />
      <Text style={styles.legendText}>{label} <Text style={{ color: colors.text, fontWeight: fontWeights.semibold }}>{value.toLocaleString()}</Text></Text>
    </View>
  );
}

/* --------------------------------------------------------- Getting started */

function GettingStarted({ onGo }: { onGo: (path: string) => void }) {
  const steps = [
    { title: 'Bring in your products', text: 'Type your products one per line, or upload a list from Excel, Word or PDF. Include the stock you have now.', path: '/(app)/products/import', cta: 'Add products', Icon: FileSpreadsheet },
    { title: 'Record your first sale', text: 'Use the point of sale. Revenue, profit and stock update the moment you save.', path: '/(app)/sales/new', cta: 'Open point of sale', Icon: ShoppingCart },
    { title: 'Add an expense', text: 'Rent, transport, salaries: every cost you record shows up in your profit straight away.', path: '/(app)/expenses/new', cta: 'Record expense', Icon: Receipt },
  ];
  return (
    <View style={[styles.card, { gap: spacing.md }]}>
      <View>
        <Text style={styles.panelTitle}>Let’s fill your dashboard</Text>
        <Text style={styles.panelMeta}>Three steps and this page becomes a live picture of your business.</Text>
      </View>
      <View style={styles.steps}>
        {steps.map((s, i) => (
          <View key={s.path} style={styles.step}>
            <Text style={styles.stepNo}>{i + 1}</Text>
            <View style={{ flex: 1, gap: 4 }}>
              <Text style={styles.stepTitle}>{s.title}</Text>
              <Text style={styles.stepText}>{s.text}</Text>
              <View style={{ alignSelf: 'flex-start', marginTop: spacing.sm }}>
                <Button label={s.cta} size="sm" variant={i === 0 ? 'primary' : 'outline'} onPress={() => onGo(s.path)} leftIcon={<s.Icon size={14} color={i === 0 ? colors.textInverse : colors.primary} />} />
              </View>
            </View>
          </View>
        ))}
      </View>
    </View>
  );
}

/* ------------------------------------------------------------------ styles */

const styles = StyleSheet.create({
  fxCard: { borderWidth: 1, borderColor: colors.border, borderRadius: 10, padding: 12, gap: 8 } as any,
  fxGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 } as any,
  fxGridCell: { flexBasis: '46%', flexGrow: 1, minWidth: 0 } as any,
  fxGridLabel: { fontSize: fontSizes.xs, color: colors.textSecondary } as any,
  fxGridValue: { fontSize: fontSizes.md, fontWeight: fontWeights.semibold, color: colors.text, fontVariant: ['tabular-nums'] } as any,
  pmBar: { height: 4, borderRadius: 2, backgroundColor: colors.primary, opacity: 0.35, marginTop: 6 } as any,
  pmRow: { paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: colors.border } as any,
  fxTable: { marginTop: 8 },
  fxRow: { flexDirection: 'row', alignItems: 'center', borderBottomWidth: 1, borderBottomColor: colors.gridline, paddingVertical: 8 },
  fxHeadRow: { paddingVertical: 6 },
  fxCell: { flex: 1, fontSize: fontSizes.sm, color: colors.text, paddingHorizontal: 6 } as any,
  fxFirst: { flex: 1.3 } as any,
  fxHead: { fontSize: fontSizes.xs, color: colors.textSecondary, fontWeight: fontWeights.medium, textAlign: 'right' } as any,
  fxNum: { textAlign: 'right', fontVariant: ['tabular-nums'] } as any,
  fxStrong: { fontWeight: fontWeights.semibold } as any,
  fxCode: { fontSize: fontSizes.sm, fontWeight: fontWeights.semibold, color: colors.text },
  fxRate: { fontSize: fontSizes.xs, color: colors.textSecondary, marginTop: 2 },
  page: { flex: 1, backgroundColor: colors.background } as any,
  content: { gap: GAP, maxWidth: 1600, width: '100%', alignSelf: 'center' } as any,
  header: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 12 } as any,
  title: { fontSize: 22, fontWeight: fontWeights.bold, color: colors.text, letterSpacing: -0.4 } as any,
  refreshRow: { flexDirection: 'row', alignItems: 'center', gap: 6 } as any,
  liveDot: { width: 7, height: 7, borderRadius: 4, backgroundColor: colors.live } as any,
  meta: { fontSize: 12, color: colors.textSecondary, fontVariant: ['tabular-nums'] } as any,
  iconBtn: { padding: 4, borderRadius: 6 } as any,
  filters: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 } as any,

  row: { flexDirection: 'row', gap: GAP } as any,
  full: { width: '100%' } as any,
  kpiHalf: { flexBasis: '40%', flexGrow: 1, minHeight: 0, padding: 12 } as any,
  card: {
    backgroundColor: colors.surface, borderRadius: 10, borderWidth: 1, borderColor: colors.border,
    padding: 16, overflow: 'hidden',
  } as any,

  kpi: { justifyContent: 'space-between', gap: 4, minHeight: 118, paddingVertical: 14 } as any,
  kpiLabel: { fontSize: 13, color: colors.textSecondary, fontWeight: fontWeights.medium } as any,
  kpiHead: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline', gap: 8 } as any,
  kpiBody: { flexDirection: 'row', alignItems: 'flex-end', justifyContent: 'space-between', gap: 10 } as any,
  kpiValue: { fontSize: 28, fontWeight: fontWeights.bold, color: colors.text, letterSpacing: -0.6, fontVariant: ['tabular-nums'] } as any,
  kpiSpark: { flex: 1, maxWidth: 120, minWidth: 56 } as any,
  kpiNote: { fontSize: 12, color: colors.textSecondary } as any,
  badge: { alignSelf: 'flex-start', borderRadius: 6, paddingHorizontal: 7, paddingVertical: 3 } as any,
  badgeText: { fontSize: 12, fontWeight: fontWeights.semibold, fontVariant: ['tabular-nums'] } as any,

  panelHead: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12, marginBottom: 12, flexWrap: 'wrap' } as any,
  panelTitle: { fontSize: 15, fontWeight: fontWeights.semibold, color: colors.text } as any,
  panelMeta: { fontSize: 12, color: colors.textSecondary, marginTop: 2, fontVariant: ['tabular-nums'] } as any,
  forecastFigure: { fontSize: 18, fontWeight: fontWeights.bold, color: colors.text, fontVariant: ['tabular-nums'] } as any,
  link: { fontSize: 13, color: colors.primary, fontWeight: fontWeights.semibold } as any,
  empty: { fontSize: fontSizes.sm, color: colors.textSecondary, paddingVertical: spacing.lg } as any,

  segment: { flexDirection: 'row', backgroundColor: colors.surfaceAlt, borderRadius: 8, padding: 3 } as any,
  segmentItem: { paddingHorizontal: 10, paddingVertical: 5, borderRadius: 6 } as any,
  segmentActive: { backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border } as any,
  segmentText: { fontSize: 12, color: colors.textSecondary } as any,
  segmentTextActive: { color: colors.text, fontWeight: fontWeights.semibold } as any,

  rankRow: { borderRadius: 6, paddingVertical: 2, ...(Platform.OS === 'web' ? { cursor: 'default' } : {}) } as any,
  rankTop: { flexDirection: 'row', alignItems: 'baseline', gap: 8, marginBottom: 4 } as any,
  rankLabel: { flex: 1, fontSize: 13, color: colors.text } as any,
  rankValue: { fontSize: 13, fontWeight: fontWeights.semibold, color: colors.text, fontVariant: ['tabular-nums'] } as any,
  rankShare: { width: 46, textAlign: 'right', fontSize: 12, color: colors.textSecondary, fontVariant: ['tabular-nums'] } as any,
  track: { height: 8, borderRadius: 4, backgroundColor: colors.surfaceAlt, overflow: 'hidden' } as any,
  bar: { height: 8, borderRadius: 4 } as any,

  tr: { flexDirection: 'row', alignItems: 'center', paddingVertical: 5, borderBottomWidth: 1, borderBottomColor: colors.gridline } as any,
  thRow: { paddingTop: 0, paddingBottom: 6, borderBottomColor: colors.border } as any,
  th: { fontSize: 11, color: colors.textSecondary, fontWeight: fontWeights.semibold } as any,
  td: { fontSize: 13, color: colors.text } as any,
  tdSub: { fontSize: 11, color: colors.textSecondary } as any,
  num: { textAlign: 'right', fontVariant: ['tabular-nums'] } as any,
  dataBar: { position: 'absolute', left: 8, top: 2, bottom: 2, backgroundColor: colors.mint, borderRadius: 3 } as any,

  stack: { flexDirection: 'row', height: 10, borderRadius: 5, overflow: 'hidden', gap: 2, backgroundColor: colors.surfaceAlt } as any,
  legendRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 12, marginTop: 8 } as any,
  legend: { flexDirection: 'row', alignItems: 'center', gap: 5 } as any,
  legendDot: { width: 8, height: 8, borderRadius: 2 } as any,
  legendText: { fontSize: 12, color: colors.textSecondary } as any,
  statLine: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline', paddingTop: 10, borderTopWidth: 1, borderTopColor: colors.gridline } as any,
  statLabel: { fontSize: 13, color: colors.textSecondary } as any,
  statValue: { fontSize: 16, fontWeight: fontWeights.bold, color: colors.text, fontVariant: ['tabular-nums'] } as any,
  insight: { flexDirection: 'row', gap: 8, paddingTop: 10, borderTopWidth: 1, borderTopColor: colors.gridline } as any,
  insightTitle: { fontSize: 13, fontWeight: fontWeights.semibold, color: colors.text } as any,
  insightText: { fontSize: 12, color: colors.textSecondary, marginTop: 1 } as any,

  steps: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.lg } as any,
  step: { flexDirection: 'row', gap: spacing.md, flexBasis: 260, flexGrow: 1 } as any,
  stepNo: { width: 28, height: 28, borderRadius: 14, backgroundColor: colors.mint, color: colors.primary, textAlign: 'center', lineHeight: 28, fontWeight: fontWeights.bold } as any,
  stepTitle: { fontSize: fontSizes.md, fontWeight: fontWeights.semibold, color: colors.text } as any,
  stepText: { fontSize: fontSizes.sm, color: colors.textSecondary, lineHeight: 20 } as any,
});
