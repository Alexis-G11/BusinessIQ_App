import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Platform, Pressable, RefreshControl, ScrollView, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { useRouter } from 'expo-router';
import { AlertTriangle, CheckCircle2, Info, PackageX, RefreshCw, ShoppingCart, Sparkles, X } from 'lucide-react-native';
import { useBusiness } from '@/context/BusinessContext';
import { useLiveDashboard } from '@/hooks/useLiveDashboard';
import { useLiveAnalytics } from '@/hooks/useLiveAnalytics';
import { FilterSelect } from '@/components/ui/FilterSelect';
import { FeedbackPrompt } from '@/components/feedback/FeedbackPrompt';
import { DataCheckNotice } from '@/components/setup/DataCheckNotice';
import { DashCard, GettingStarted, HealthPanel, MoneyByCurrencyPanel, ProductMatrix } from '@/components/analytics/DashboardParts';
import { Button } from '@/components/ui/Button';
import { ErrorState, LoadingState } from '@/components/ui/States';
import {
  ComboChart, Delta, Donut, FlashRow, FocusOverlay, Gauge, HeatScale, Heatmap, HourChart, KpiCard, Legend,
  LiveDot, OTHER, RankBars, SERIES, StackBar, Tile, Treemap, viz,
} from '@/components/analytics/visuals';
import { formatCompactCurrency, formatCurrency } from '@/lib/format';
import { backendAnalyticsApi, type DashboardData, type DashboardQuery, type InsightTone } from '@/lib/backend';
import { colors, fontWeights } from '@/theme';

const PERIODS: { key: string; label: string; query: DashboardQuery }[] = [
  { key: '7', label: '7 days', query: { days: 7 } },
  { key: '30', label: '30 days', query: { days: 30 } },
  { key: '90', label: '90 days', query: { days: 90 } },
  { key: 'this_month', label: 'This month', query: { period: 'this_month' } },
  { key: 'last_month', label: 'Last month', query: { period: 'last_month' } },
  { key: 'this_year', label: 'This year', query: { period: 'this_year' } },
];

const METHODS: Record<string, { label: string; color: string }> = {
  cash: { label: 'Cash', color: SERIES[0] },
  mobile_money: { label: 'Mobile money', color: SERIES[4] },
  card: { label: 'Card', color: SERIES[1] },
  bank_transfer: { label: 'Bank transfer', color: SERIES[3] },
  bank: { label: 'Bank', color: SERIES[3] },
  credit: { label: 'On credit', color: SERIES[2] },
};

const GAP = 12;

/** Lay tiles out in lines of 12 columns; a short line stretches to fill the width. */
type Span = { key: string; span: number; height?: number };
function flow(items: Span[], W: number) {
  const lines: Span[][] = [];
  let line: Span[] = [];
  let used = 0;
  items.forEach((it) => {
    if (used + it.span > 12 && line.length) { lines.push(line); line = []; used = 0; }
    line.push(it); used += it.span;
  });
  if (line.length) lines.push(line);
  const out: Record<string, { w: number; h?: number }> = {};
  lines.forEach((l) => {
    const total = l.reduce((a, b) => a + b.span, 0);
    const free = W - GAP * (l.length - 1);
    const h = Math.max(0, ...l.map((t) => t.height ?? 0)) || undefined;
    l.forEach((t) => { out[t.key] = { w: Math.floor((free * t.span) / total), h }; });
  });
  return out;
}

function useClock(ms = 1000) {
  const [, setTick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setTick((n) => n + 1), ms);
    return () => clearInterval(t);
  }, [ms]);
}

function ago(d: Date | null) {
  if (!d) return 'connecting…';
  const s = Math.max(0, Math.round((Date.now() - d.getTime()) / 1000));
  if (s < 5) return 'updated just now';
  if (s < 60) return `updated ${s}s ago`;
  return `updated ${Math.round(s / 60)} min ago`;
}

const dayFmt = (iso: string, o: Intl.DateTimeFormatOptions) => new Date(`${iso}T00:00:00`).toLocaleDateString('en-GB', o);

function bucketLabels(data: DashboardData) {
  const g = data.granularity;
  const axis = data.trend.map((t) => (g === 'month' ? dayFmt(t.start, { month: 'short', year: '2-digit' }) : dayFmt(t.start, { day: 'numeric', month: 'short' })));
  const tip = data.trend.map((t) => (
    g === 'month' ? dayFmt(t.start, { month: 'long', year: 'numeric' })
      : g === 'week' ? `Week of ${dayFmt(t.start, { day: 'numeric', month: 'short', year: 'numeric' })}`
        : dayFmt(t.start, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })
  ));
  return { axis, tip };
}

export default function AnalyticsScreen() {
  const router = useRouter();
  const { currentBusiness } = useBusiness();
  const [period, setPeriod] = useState('30');
  const [categoryId, setCategoryId] = useState<string>('all');
  const [categories, setCategories] = useState<{ id: string; name: string }[]>([]);
  const [focus, setFocus] = useState<string | null>(null);
  const [canvasW, setCanvasW] = useState(0);
  const { width: winW, height: winH } = useWindowDimensions();
  useClock();

  const query = useMemo<DashboardQuery>(() => ({
    ...(PERIODS.find((p) => p.key === period)?.query ?? { days: 30 }),
    categoryId: categoryId === 'all' ? null : categoryId,
    granularity: 'auto',
  }), [period, categoryId]);
  const { data, loading, refreshing, error, updatedAt, refresh } = useLiveDashboard(query);
  const liveQuery = useMemo<DashboardQuery>(
    () => (data ? { from: data.period_start, to: data.period_end } : { days: (query.days ?? 30) }),
    [data?.period_start, data?.period_end, query.days], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const onBooksChanged = useCallback(() => { void refresh(); }, [refresh]);
  const { live, liveLocked, newSaleId, reloadLive } = useLiveAnalytics(liveQuery, onBooksChanged);

  useEffect(() => {
    if (!currentBusiness) return;
    let alive = true;
    backendAnalyticsApi.categories(currentBusiness.id)
      .then((list) => alive && setCategories(list.filter((c) => c.product_count > 0).sort((a, b) => a.name.localeCompare(b.name))))
      .catch(() => alive && setCategories([]));
    return () => { alive = false; };
  }, [currentBusiness]);

  // A category keeps the same colour whatever the period or filter: it follows the
  // category (alphabetical order), never its rank.
  const categoryColor = useMemo(() => {
    const m: Record<string, string> = {};
    categories.forEach((c, i) => { m[c.id] = SERIES[i % SERIES.length]; });
    return m;
  }, [categories]);

  if (loading && !data) return <LoadingState message="Building your report..." />;
  if (error && !data) return <ErrorState message={error} onRetry={refresh} />;
  if (!data || !currentBusiness) return null;

  const cur = data.currency;
  const exp = data.currency_exponent;
  const money = (n: number) => formatCurrency(n, cur, exp);
  const compact = (n: number) => formatCompactCurrency(n, cur, exp);
  const fit = (n: number, max = 12) => (money(n).length > max ? compact(n) : money(n));
  const k = data.kpis;
  const vs = `vs prior ${data.period_days}d`;
  const filtered = !!data.category;
  const selectedCat = data.category?.id ?? null;
  const toggleCategory = (id: string) => {
    if (id === 'none' || id === 'other') return;
    setCategoryId((c) => (c === id ? 'all' : id));
  };

  const W = canvasW;
  const bp = W >= 1100 ? 'lg' : W >= 700 ? 'md' : 'sm';
  const pick = (lg: number, md: number) => (bp === 'lg' ? lg : bp === 'md' ? md : 12);
  const kpiSpan = bp === 'lg' ? 2 : bp === 'md' ? 4 : 6;
  const kpiW = W ? flow(Array.from({ length: 6 }, (_, i) => ({ key: `k${i}`, span: kpiSpan })), W).k0.w : 0;
  const box = flow([
    { key: 'combo', span: pick(8, 12), height: bp === 'sm' ? 330 : 360 },
    { key: 'hour', span: pick(4, 6), height: bp === 'sm' ? 330 : 360 },
    { key: 'donut', span: pick(0, 6) || 12, height: bp === 'sm' ? undefined : 360 },
    { key: 'tree', span: pick(6, 12), height: 340 },
    { key: 'products', span: pick(6, 12), height: bp === 'sm' ? undefined : 340 },
    { key: 'heat', span: pick(8, 12), height: 320 },
    { key: 'gauge', span: pick(4, 6), height: bp === 'sm' ? undefined : 320 },
    { key: 'expenses', span: pick(4, 6), height: bp === 'sm' ? undefined : 330 },
    { key: 'feed', span: pick(8, 12), height: bp === 'sm' ? undefined : 330 },
    { key: 'narrative', span: pick(5, 12) },
    { key: 'stock', span: pick(3, 6) },
    { key: 'owed', span: pick(4, 6) },
  ].filter((t) => !(bp === 'lg' && t.key === 'donut')), W);
  // Large screens: the donut shares a line with the heatmap instead of the gauge.
  if (bp === 'lg') {
    const third = Math.floor((W - GAP * 2) / 3);
    box.heat = { w: W - third * 2 - GAP * 2, h: 320 };
    box.gauge = { w: third, h: 320 };
    box.donut = { w: third, h: 320 };
  }

  // ---- data for visuals ----
  const { axis, tip } = bucketLabels(data);
  const cats = data.category_breakdown.filter((c) => c.revenue > 0).sort((a, b) => b.revenue - a.revenue);
  const shownCats = cats.slice(0, 15);
  const restCats = cats.slice(15);
  const treeItems = [
    ...shownCats.map((c) => ({
      key: c.category_id ?? 'none',
      label: c.name,
      value: c.revenue,
      color: c.category_id ? categoryColor[c.category_id] ?? OTHER : OTHER,
      sub: c.margin_pct !== null ? `Margin ${c.margin_pct.toFixed(1)}%` : undefined,
    })),
    ...(restCats.length ? [{ key: 'other', label: `Other (${restCats.length})`, value: restCats.reduce((a, b) => a + b.revenue, 0), color: OTHER }] : []),
  ];
  const payTotal = data.payment_methods.reduce((a, b) => a + b.amount, 0);
  const payItems = data.payment_methods.map((p) => ({
    key: p.method,
    label: METHODS[p.method]?.label ?? p.method.replace(/_/g, ' '),
    value: p.amount,
    color: METHODS[p.method]?.color ?? OTHER,
    count: p.count,
  }));
  const productRows = [...data.top_products].sort((a, b) => b.revenue - a.revenue).map((p) => ({
    key: p.product_id,
    label: p.name,
    value: p.revenue,
    note: `${p.quantity.toLocaleString()} sold${p.margin_pct !== null ? ` · ${p.margin_pct.toFixed(0)}% margin` : ''}${p.low_stock ? ' · low stock' : ''}`,
    noteTone: p.low_stock ? ('warn' as const) : undefined,
  }));
  const expenseRows = [...data.expense_breakdown].sort((a, b) => b.amount - a.amount).map((e) => ({ key: e.name, label: e.name, value: e.amount }));
  const expenseTotal = expenseRows.reduce((a, b) => a + b.value, 0);
  const aging = data.receivables_aging;

  const todayTotal = live ? live.today.by_hour.reduce((a, b) => a + b, 0) : 0;
  const cmpSoFar = live ? live.today.compare_by_hour.slice(0, live.today.current_hour + 1).reduce((a, b) => a + b, 0) : 0;
  const todayPct = cmpSoFar > 0 ? ((todayTotal - cmpSoFar) / cmpSoFar) * 100 : null;
  const compareDay = live ? dayFmt(live.today.compare_date, { weekday: 'long' }) : '';

  const heatNote = live
    ? live.heatmap.timed_sales === 0
      ? null
      : live.heatmap.timed_sales < live.heatmap.total_sales
        ? `Based on ${live.heatmap.timed_sales.toLocaleString()} of ${live.heatmap.total_sales.toLocaleString()} sales: uploaded or backdated sales have no time of day.`
        : `Based on ${live.heatmap.timed_sales.toLocaleString()} sales.`
    : null;

  const periodText = `${dayFmt(data.period_start, { day: 'numeric', month: 'short' })} – ${dayFmt(data.period_end, { day: 'numeric', month: 'short', year: 'numeric' })}`;
  const sm = bp === 'sm';

  // ---- visuals (also used full screen) ----
  const comboVisual = (h: number) => (
    <ComboChart
      labels={axis}
      tipLabels={tip}
      bars={data.trend.map((t) => t.revenue)}
      line={data.trend.map((t) => t.gross_profit)}
      barLabel="Revenue"
      lineLabel="Gross profit"
      extra={{ label: 'Sales', values: data.trend.map((t) => t.sales), format: (n) => n.toLocaleString() }}
      formatValue={money}
      height={h}
    />
  );
  const heatVisual = (h: number) => live && live.heatmap.timed_sales > 0
    ? <Heatmap revenue={live.heatmap.revenue} sales={live.heatmap.sales} formatValue={money} height={h} />
    : (
      <View style={[styles.emptyVisual, { height: h }]}>
        <Text style={styles.emptyText}>
          Busy hours appear once sales are recorded in BusinessIQ as they happen. Uploaded sales from another till have a date but no time of day.
        </Text>
      </View>
    );
  const treeVisual = (h: number) => treeItems.length
    ? <Treemap items={treeItems} height={h} formatValue={money} selected={selectedCat} onSelect={toggleCategory} />
    : <View style={[styles.emptyVisual, { height: h }]}><Text style={styles.emptyText}>No sales in this period.</Text></View>;

  const focusTitle: Record<string, string> = {
    combo: 'Revenue and gross profit',
    heat: 'Busy hours: revenue by weekday and hour',
    tree: 'Revenue by category',
  };
  const focusH = Math.max(320, winH - 170);

  return (
    <View style={styles.root}>
      <ScrollView
        style={styles.root}
        contentContainerStyle={{ paddingBottom: 28 }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { void refresh(); void reloadLive(); }} />}
      >
        {/* Title bar */}
        <View style={[styles.titleBar, sm && { paddingHorizontal: 14 }]}>
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={styles.title}>Analytics</Text>
            <Text style={styles.titleSub} numberOfLines={1}>{`${currentBusiness.name} · ${periodText}${filtered ? ` · ${data.category!.name}` : ''}`}</Text>
          </View>
          <View style={styles.livePill}>
            <LiveDot />
            <Text style={styles.liveText}>{sm ? 'Live' : `Live · ${ago(updatedAt)}`}</Text>
          </View>
          <Pressable
            onPress={() => { void refresh(); void reloadLive(); }}
            style={styles.iconBtn}
            accessibilityRole="button"
            accessibilityLabel="Refresh the report"
          >
            <RefreshCw size={16} color="#fff" />
          </Pressable>
        </View>

        <View style={[{ paddingHorizontal: sm ? 14 : 24, gap: 12 }]}>
          <DataCheckNotice />
          <FeedbackPrompt />
          {!data.has_activity ? <GettingStarted onGo={(path) => router.push(path as never)} /> : null}
        </View>

        {/* Slicers */}
        <View style={[styles.slicers, sm && { paddingHorizontal: 14 }]}>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.periods}>
            {PERIODS.map((p) => {
              const on = p.key === period;
              return (
                <Pressable key={p.key} onPress={() => setPeriod(p.key)} style={[styles.period, on && styles.periodOn]} accessibilityRole="button" accessibilityState={{ selected: on }}>
                  <Text style={[styles.periodText, on && styles.periodTextOn]}>{p.label}</Text>
                </Pressable>
              );
            })}
          </ScrollView>
          <View style={styles.slicerRight}>
            <FilterSelect
              label="Category"
              value={categoryId}
              options={[{ key: 'all', label: 'All categories' }, ...categories.map((c) => ({ key: c.id, label: c.name }))]}
              onChange={setCategoryId}
              minWidth={170}
            />
            {filtered ? (
              <Pressable onPress={() => setCategoryId('all')} style={styles.clearChip} accessibilityRole="button" accessibilityLabel="Clear the category filter">
                <Text style={styles.clearText} numberOfLines={1}>{data.category!.name}</Text>
                <X size={13} color={colors.primary} />
              </Pressable>
            ) : null}
          </View>
        </View>

        {/* Report canvas */}
        <View style={[styles.canvas, sm && { padding: 10 }]} onLayout={(e) => setCanvasW(e.nativeEvent.layout.width - (sm ? 20 : 32))}>
          {W > 0 && (
            <View style={{ gap: GAP }}>
              {!data.has_activity ? (
                <View style={styles.banner}>
                  <Info size={16} color={colors.info} />
                  <Text style={styles.bannerText}>No sales in this period yet. Record a sale and this report fills in by itself.</Text>
                  <Button label="Record a sale" size="sm" onPress={() => router.push('/sales/new' as never)} />
                </View>
              ) : null}
              {filtered ? (
                <View style={styles.banner}>
                  <Info size={16} color={colors.info} />
                  <Text style={styles.bannerText}>{`Sales visuals show ${data.category!.name} only. Expenses, cash and money owed are for the whole business.`}</Text>
                </View>
              ) : null}

              {/* KPI cards */}
              <View style={styles.row}>
                <KpiCard width={kpiW} label="Revenue" value={fit(k.revenue)} pct={k.revenue_change_pct} vs={vs} spark={data.sparklines.revenue} />
                <KpiCard width={kpiW} label="Gross profit" value={fit(k.gross_profit)} pct={k.gross_profit_change_pct} vs={vs} spark={data.sparklines.gross_profit} color={SERIES[1]} />
                <KpiCard width={kpiW} label="Net profit" value={fit(k.net_profit)} pct={k.net_profit_change_pct} vs={vs} spark={data.sparklines.net_profit} color={k.net_profit >= 0 ? SERIES[0] : viz.down} />
                <KpiCard width={kpiW} label="Sales" value={k.sales_count.toLocaleString()} pct={k.sales_count_change_pct} vs={vs} color={SERIES[3]} spark={data.trend.map((t) => t.sales)} />
                <KpiCard width={kpiW} label="Average sale" value={filtered ? '—' : fit(k.average_sale)} foot={filtered ? 'Whole business only' : `${k.units_sold.toLocaleString()} items sold`} color={SERIES[4]} vs={vs} />
                <KpiCard width={kpiW} label="Cash and bank" value={fit(k.cash_balance)} pct={k.cash_change_pct} vs="since period start" spark={data.sparklines.cash_balance} color={SERIES[2]} />
              </View>

              {/* Main visuals */}
              <View style={styles.row}>
                <Tile
                  title="Revenue and gross profit"
                  subtitle={`By ${data.granularity} · ${periodText}`}
                  width={box.combo.w}
                  height={box.combo.h}
                  onFocus={() => setFocus('combo')}
                >
                  <Legend items={[{ label: 'Revenue', color: SERIES[0] }, { label: 'Gross profit', color: SERIES[1] }]} />
                  <View style={{ marginTop: 8 }}>{comboVisual(box.combo.h! - 92)}</View>
                </Tile>

                <Tile
                  title="Today by hour"
                  subtitle={live ? `Compared with last ${compareDay}` : liveLocked ? 'Part of Full Business' : 'Loading…'}
                  width={box.hour.w}
                  height={box.hour.h}
                >
                  {live ? (
                    <>
                      <View style={styles.todayHead}>
                        <Text style={styles.todayValue} numberOfLines={1}>{fit(todayTotal, 14)}</Text>
                        <Delta pct={todayPct} label={`vs last ${compareDay} by now`} />
                      </View>
                      <Legend items={[{ label: 'Today', color: SERIES[0] }, { label: `Last ${compareDay}`, color: viz.muted, dashed: true }]} />
                      <View style={{ marginTop: 6 }}>
                        <HourChart
                          today={live.today.by_hour}
                          compare={live.today.compare_by_hour}
                          counts={live.today.sales_by_hour}
                          currentHour={live.today.current_hour}
                          compareLabel={`Last ${compareDay}`}
                          formatValue={money}
                          height={box.hour.h! - 150}
                        />
                      </View>
                    </>
                  ) : liveLocked ? (
                    <View style={[styles.emptyVisual, { gap: 10 }]}>
                      <Text style={styles.emptyText}>The live hour-by-hour view is part of Full Business.</Text>
                      <Button label="See plans" size="sm" onPress={() => router.push('/(app)/billing' as never)} />
                    </View>
                  ) : <View style={styles.emptyVisual}><Text style={styles.emptyText}>Loading live numbers…</Text></View>}
                </Tile>

                {bp !== 'lg' ? (
                  <Tile title="How customers paid" subtitle={`${data.payment_methods.reduce((a, b) => a + b.count, 0).toLocaleString()} payments`} width={box.donut.w} height={box.donut.h}>
                    <PaymentMix items={payItems} total={payTotal} money={money} compact={compact} />
                  </Tile>
                ) : null}
              </View>

              <View style={styles.row}>
                <Tile
                  title="Revenue by category"
                  subtitle={selectedCat ? 'Click the category again to clear the filter' : 'Click a category to filter the whole report'}
                  width={box.tree.w}
                  height={box.tree.h}
                  onFocus={() => setFocus('tree')}
                >
                  <View style={{ marginTop: 6 }}>{treeVisual(box.tree.h! - 66)}</View>
                </Tile>
                <Tile title="Top products" subtitle={`By revenue · ${data.top_products.length ? `top ${Math.min(8, data.top_products.length)}` : 'none yet'}`} width={box.products.w} height={box.products.h}>
                  <ScrollView style={{ marginTop: 8 }} showsVerticalScrollIndicator={false}>
                    {productRows.length
                      ? <RankBars items={productRows} formatValue={(n) => fit(n, 11)} max={7} />
                      : <Text style={styles.emptyText}>No products sold in this period.</Text>}
                  </ScrollView>
                </Tile>
              </View>

              <View style={styles.row}>
                <Tile
                  title="Busy hours"
                  subtitle="By weekday and hour"
                  width={box.heat.w}
                  height={box.heat.h}
                  onFocus={() => setFocus('heat')}
                  right={!sm && live && live.heatmap.timed_sales > 0 ? <HeatScale /> : undefined}
                >
                  <View style={{ marginTop: 6 }}>{heatVisual(box.heat.h! - (heatNote ? 86 : 66))}</View>
                  {heatNote ? <Text style={styles.note}>{heatNote}</Text> : null}
                </Tile>
                {bp === 'lg' ? (
                  <Tile title="How customers paid" subtitle={`${data.payment_methods.reduce((a, b) => a + b.count, 0).toLocaleString()} payments`} width={box.donut.w} height={box.donut.h}>
                    <PaymentMix items={payItems} total={payTotal} money={money} compact={compact} />
                  </Tile>
                ) : null}
                <Tile title="Gross margin" subtitle="Share of revenue left after the cost of goods" width={box.gauge.w} height={box.gauge.h}>
                  <View style={styles.center}>
                    <Gauge value={k.gross_margin_pct} max={Math.max(50, Math.ceil(((k.gross_margin_pct ?? 0) * 1.25) / 10) * 10)} label={`Net margin ${k.net_margin_pct === null ? '—' : `${k.net_margin_pct.toFixed(1)}%`}`} size={Math.min(230, box.gauge.w - 40)} />
                    <View style={styles.marginFoot}>
                      <MiniStat label="Cost of goods" value={fit(k.cost_of_goods_sold, 11)} />
                      <MiniStat label="Expenses" value={fit(k.expenses, 11)} />
                    </View>
                  </View>
                </Tile>
              </View>

              <View style={styles.row}>
                <Tile title="Expenses" subtitle={`${fit(expenseTotal, 14)} in this period`} width={box.expenses.w} height={box.expenses.h} right={<Delta pct={k.expenses_change_pct} invert />}>
                  <ScrollView style={{ marginTop: 8 }} showsVerticalScrollIndicator={false}>
                    {expenseRows.length
                      ? <RankBars items={expenseRows} color={SERIES[2]} formatValue={(n) => fit(n, 11)} max={7} />
                      : <Text style={styles.emptyText}>No expenses recorded in this period.</Text>}
                  </ScrollView>
                </Tile>
                <Tile
                  title="Latest sales"
                  subtitle="New sales appear here within seconds, from any phone or computer"
                  width={box.feed.w}
                  height={box.feed.h}
                  right={<View style={styles.liveTag}><LiveDot /><Text style={styles.liveTagText}>LIVE</Text></View>}
                >
                  <LiveFeed sales={live?.recent_sales ?? []} newId={newSaleId} money={(n) => fit(n, 12)} narrow={box.feed.w < 520} />
                </Tile>
              </View>

              <View style={styles.row}>
                <Tile title="What the numbers say" subtitle="Written from this report" width={box.narrative.w} right={<Sparkles size={15} color={colors.primary} />}>
                  <View style={{ gap: 10, marginTop: 8 }}>
                    {data.insights.length
                      ? data.insights.slice(0, 4).map((it, i) => <Insight key={i} tone={it.tone} title={it.title} detail={it.detail} />)
                      : <Text style={styles.emptyText}>Nothing unusual in this period.</Text>}
                  </View>
                </Tile>
                <Tile title="Stock" subtitle={`${data.inventory.active_products.toLocaleString()} products`} width={box.stock.w}>
                  <View style={{ gap: 10, marginTop: 8 }}>
                    <MiniStat label="Stock value at cost" value={fit(data.inventory.value, 13)} big />
                    <MiniStat label="Value at selling price" value={fit(k.inventory_retail_value, 13)} />
                    <View style={styles.stockRow}>
                      <StockCount icon={<AlertTriangle size={14} color={colors.warning} />} n={data.inventory.low_stock} label="low" />
                      <StockCount icon={<PackageX size={14} color={viz.down} />} n={data.inventory.out_of_stock} label="out" />
                    </View>
                    {data.inventory.low_stock + data.inventory.out_of_stock > 0 ? (
                      <Pressable onPress={() => router.push('/(app)/stock?tab=low' as never)} accessibilityRole="link">
                        <Text style={styles.link}>See what to reorder</Text>
                      </Pressable>
                    ) : null}
                  </View>
                </Tile>
                <Tile title="Money owed to you" subtitle="By how long it has been unpaid" width={box.owed.w}>
                  <View style={{ gap: 12, marginTop: 8 }}>
                    <View style={styles.owedHead}>
                      <MiniStat label="Customers owe you" value={fit(k.receivables, 13)} big />
                      <MiniStat label="You owe suppliers" value={fit(k.payables, 13)} />
                    </View>
                    <StackBar
                      formatValue={(n) => fit(n, 11)}
                      parts={[
                        { label: '0–30 days', value: aging['0_30'], color: '#F7C9A9' },
                        { label: '31–60 days', value: aging['31_60'], color: '#F29B65' },
                        { label: '61–90 days', value: aging['61_90'], color: '#E06A2C' },
                        { label: 'Over 90 days', value: aging.over_90, color: '#A8461A' },
                      ]}
                    />
                  </View>
                </Tile>
              </View>
            </View>
          )}
        </View>
        <View style={{ paddingHorizontal: sm ? 14 : 24, gap: 16, marginTop: 16 }}>
          <DashCard>
            <ProductMatrix narrow={sm} data={data} compact={(n: number) => formatCompactCurrency(n, data.currency, data.currency_exponent)} onOpen={() => router.push('/(app)/products' as never)} />
          </DashCard>
          <DashCard>
            <HealthPanel data={data} compact={(n: number) => formatCompactCurrency(n, data.currency, data.currency_exponent)} onAlerts={() => router.push('/(app)/stock?tab=low' as never)} />
          </DashCard>
          {(data.money_by_currency?.length ?? 0) > 0 ? (
            <DashCard>
              <MoneyByCurrencyPanel narrow={sm} data={data} onOpen={() => router.push('/(app)/settings/currencies' as never)} />
            </DashCard>
          ) : null}
        </View>
      </ScrollView>

      {focus ? (
        <FocusOverlay title={focusTitle[focus]} onClose={() => setFocus(null)}>
          {focus === 'combo' ? (
            <>
              <Legend items={[{ label: 'Revenue', color: SERIES[0] }, { label: 'Gross profit', color: SERIES[1] }]} />
              <View style={{ marginTop: 10 }}>{comboVisual(focusH - 40)}</View>
            </>
          ) : focus === 'heat' ? (
            <>
              <HeatScale />
              <View style={{ marginTop: 10 }}>{heatVisual(focusH - 40)}</View>
            </>
          ) : (
            <View style={{ marginTop: 10 }}>{treeVisual(focusH - 10)}</View>
          )}
        </FocusOverlay>
      ) : null}
    </View>
  );
}

/* ---------- small pieces ---------- */

function PaymentMix({ items, total, money, compact }: {
  items: { key: string; label: string; value: number; color: string; count: number }[];
  total: number; money: (n: number) => string; compact: (n: number) => string;
}) {
  if (!items.length) return <View style={styles.emptyVisual}><Text style={styles.emptyText}>No payments in this period.</Text></View>;
  return (
    <View style={styles.payWrap}>
      <Donut items={items} size={168} centerLabel="Collected" centerValue={compact(total)} formatValue={money} />
      <View style={styles.payLegend}>
        {items.map((it) => (
          <View key={it.key} style={styles.payRow}>
            <View style={[styles.sw, { backgroundColor: it.color }]} />
            <Text style={styles.payLabel} numberOfLines={1}>{it.label}</Text>
            <Text style={styles.payPct}>{`${total ? ((it.value / total) * 100).toFixed(0) : 0}%`}</Text>
          </View>
        ))}
      </View>
    </View>
  );
}

function LiveFeed({ sales, newId, money, narrow }: {
  sales: { id: string; reference: string | null; recorded_at: string | null; sale_date: string | null; status: string; payment_status: string; revenue: number; customer: string | null; items: number; first_item: string | null }[];
  newId: string | null; money: (n: number) => string; narrow: boolean;
}) {
  if (!sales.length) {
    return (
      <View style={styles.emptyVisual}>
        <ShoppingCart size={20} color={viz.faint} />
        <Text style={styles.emptyText}>No sales yet. They will appear here as they are recorded.</Text>
      </View>
    );
  }
  return (
    <View style={{ marginTop: 6 }}>
      {!narrow ? (
        <View style={[styles.feedRow, styles.feedHead]}>
          <Text style={[styles.feedTh, { width: 54 }]}>Time</Text>
          <Text style={[styles.feedTh, { width: 84 }]}>Receipt</Text>
          <Text style={[styles.feedTh, { flex: 1 }]}>Items</Text>
          <Text style={[styles.feedTh, { width: 110 }]}>Customer</Text>
          <Text style={[styles.feedTh, { width: 96, textAlign: 'right' }]}>Amount</Text>
        </View>
      ) : null}
      {sales.slice(0, narrow ? 6 : 7).map((s) => {
        const t = s.recorded_at ? new Date(s.recorded_at) : null;
        const sameDay = t && s.sale_date && s.recorded_at!.slice(0, 10) === s.sale_date;
        const when = t && sameDay
          ? t.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })
          : s.sale_date ? dayFmt(s.sale_date, { day: 'numeric', month: 'short' }) : '—';
        const what = s.first_item ? (s.items > 1 ? `${s.first_item} + ${s.items - 1} more` : s.first_item) : `${s.items} items`;
        const refunded = s.status === 'refunded';
        const unpaid = s.payment_status !== 'paid';
        return (
          <FlashRow key={s.id} active={s.id === newId} style={styles.feedRow}>
            {narrow ? (
              <View style={{ flex: 1, minWidth: 0 }}>
                <View style={styles.feedTop}>
                  <Text style={styles.feedWhat} numberOfLines={1}>{what}</Text>
                  <Text style={[styles.feedAmt, refunded && { color: viz.down }]}>{money(s.revenue)}</Text>
                </View>
                <Text style={styles.feedMeta} numberOfLines={1}>{`${when} · ${s.reference ?? 'Sale'} · ${s.customer ?? 'Walk-in'}${refunded ? ' · refunded' : unpaid ? ` · ${s.payment_status}` : ''}`}</Text>
              </View>
            ) : (
              <>
                <Text style={[styles.feedCell, { width: 54 }]}>{when}</Text>
                <Text style={[styles.feedCell, { width: 84, color: viz.muted }]} numberOfLines={1}>{s.reference ?? '—'}</Text>
                <Text style={[styles.feedCell, { flex: 1 }]} numberOfLines={1}>{what}</Text>
                <Text style={[styles.feedCell, { width: 110, color: viz.muted }]} numberOfLines={1}>{s.customer ?? 'Walk-in'}</Text>
                <View style={{ width: 96, alignItems: 'flex-end' }}>
                  <Text style={[styles.feedAmt, refunded && { color: viz.down }]}>{money(s.revenue)}</Text>
                  {refunded || unpaid ? <Text style={[styles.badge, refunded ? styles.badgeBad : styles.badgeWarn]}>{refunded ? 'refunded' : s.payment_status}</Text> : null}
                </View>
              </>
            )}
          </FlashRow>
        );
      })}
    </View>
  );
}

function MiniStat({ label, value, big }: { label: string; value: string; big?: boolean }) {
  return (
    <View style={{ flexShrink: 1 }}>
      <Text style={styles.miniLabel}>{label}</Text>
      <Text style={[styles.miniValue, big && { fontSize: 20 }]} numberOfLines={1}>{value}</Text>
    </View>
  );
}

function StockCount({ icon, n, label }: { icon: React.ReactNode; n: number; label: string }) {
  return (
    <View style={styles.stockCount}>
      {icon}
      <Text style={styles.stockN}>{n.toLocaleString()}</Text>
      <Text style={styles.miniLabel}>{label}</Text>
    </View>
  );
}

function Insight({ tone, title, detail }: { tone: InsightTone; title: string; detail: string }) {
  const Icon = tone === 'positive' ? CheckCircle2 : tone === 'warning' || tone === 'critical' ? AlertTriangle : Info;
  const color = tone === 'positive' ? colors.success : tone === 'warning' ? colors.warning : tone === 'critical' ? colors.danger : colors.info;
  return (
    <View style={styles.insight}>
      <Icon size={15} color={color} style={{ marginTop: 1 }} />
      <View style={{ flex: 1 }}>
        <Text style={styles.insightTitle}>{title}</Text>
        <Text style={styles.insightDetail}>{detail}</Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: viz.canvas },
  titleBar: { backgroundColor: colors.ink, paddingHorizontal: 16, paddingVertical: 14, flexDirection: 'row', alignItems: 'center', gap: 12 },
  title: { color: '#fff', fontSize: 20, fontWeight: fontWeights.bold, letterSpacing: -0.3 } as object,
  titleSub: { color: colors.textInverseSecondary, fontSize: 12, marginTop: 2 },
  livePill: { flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: colors.inkSurface, borderRadius: 999, paddingHorizontal: 12, paddingVertical: 7, borderWidth: 1, borderColor: colors.inkBorder },
  liveText: { color: '#E6F2EA', fontSize: 12, fontWeight: fontWeights.medium },
  iconBtn: { width: 34, height: 34, borderRadius: 8, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.inkSurface, borderWidth: 1, borderColor: colors.inkBorder },

  slicers: { backgroundColor: '#fff', borderBottomWidth: 1, borderBottomColor: viz.border, paddingHorizontal: 16, paddingVertical: 10, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 10, zIndex: 5 },
  periods: { flexDirection: 'row', gap: 4, backgroundColor: '#EEF1F4', borderRadius: 8, padding: 3 },
  period: { paddingHorizontal: 12, paddingVertical: 7, borderRadius: 6 },
  periodOn: { backgroundColor: '#fff', ...(Platform.OS === 'web' ? { boxShadow: '0 1px 2px rgba(12,17,13,0.12)' } : { elevation: 1 }) } as object,
  periodText: { fontSize: 12, color: viz.muted, fontWeight: fontWeights.medium },
  periodTextOn: { color: colors.ink, fontWeight: fontWeights.semibold },
  slicerRight: { flexDirection: 'row', alignItems: 'center', gap: 8, marginLeft: 'auto', flexWrap: 'wrap' } as object,
  clearChip: { flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: colors.mint, borderRadius: 999, paddingHorizontal: 10, paddingVertical: 6, maxWidth: 200 },
  clearText: { color: colors.primary, fontSize: 12, fontWeight: fontWeights.semibold, flexShrink: 1 },

  canvas: { padding: 16 },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: GAP },
  banner: { flexDirection: 'row', alignItems: 'center', gap: 10, backgroundColor: '#fff', borderRadius: 6, borderWidth: 1, borderColor: viz.border, padding: 12, flexWrap: 'wrap' },
  bannerText: { flex: 1, minWidth: 200, fontSize: 13, color: viz.ink },

  todayHead: { flexDirection: 'row', alignItems: 'baseline', flexWrap: 'wrap', gap: 10, marginBottom: 6 },
  todayValue: { fontSize: 24, fontWeight: fontWeights.bold, color: viz.ink, letterSpacing: -0.4 } as object,

  emptyVisual: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 8, padding: 16, backgroundColor: '#F7F9FA', borderRadius: 6, minHeight: 120 },
  emptyText: { fontSize: 12, color: viz.muted, textAlign: 'center', maxWidth: 360, lineHeight: 18 },
  note: { fontSize: 11, color: viz.faint, marginTop: 6 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12 },
  marginFoot: { flexDirection: 'row', gap: 28 },

  payWrap: { flex: 1, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'center', gap: 18, marginTop: 6 },
  payLegend: { gap: 8, minWidth: 130, flexShrink: 1 },
  payRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  sw: { width: 10, height: 10, borderRadius: 2 },
  payLabel: { fontSize: 12, color: viz.ink, flex: 1 },
  payPct: { fontSize: 12, fontWeight: fontWeights.semibold, color: viz.ink, minWidth: 34, textAlign: 'right' },

  feedRow: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 7, paddingHorizontal: 6, borderBottomWidth: 1, borderBottomColor: '#F0F3F6', borderRadius: 4 },
  feedHead: { borderBottomColor: viz.border, paddingTop: 0 },
  feedTh: { fontSize: 10, color: viz.faint, fontWeight: fontWeights.semibold, textTransform: 'uppercase', letterSpacing: 0.4 } as object,
  feedCell: { fontSize: 12, color: viz.ink },
  feedTop: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  feedWhat: { flex: 1, fontSize: 13, color: viz.ink, fontWeight: fontWeights.medium },
  feedMeta: { fontSize: 11, color: viz.muted, marginTop: 2 },
  feedAmt: { fontSize: 13, fontWeight: fontWeights.semibold, color: viz.ink },
  badge: { fontSize: 10, fontWeight: fontWeights.semibold, paddingHorizontal: 6, paddingVertical: 1, borderRadius: 4, marginTop: 2, overflow: 'hidden' },
  badgeWarn: { backgroundColor: colors.warningBg, color: colors.warning },
  badgeBad: { backgroundColor: colors.dangerBg, color: colors.danger },
  liveTag: { flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: colors.mint, borderRadius: 4, paddingHorizontal: 7, paddingVertical: 3 },
  liveTagText: { fontSize: 10, fontWeight: fontWeights.bold, color: colors.primary, letterSpacing: 0.6 } as object,

  miniLabel: { fontSize: 11, color: viz.muted },
  miniValue: { fontSize: 15, fontWeight: fontWeights.bold, color: viz.ink, marginTop: 2 },
  stockRow: { flexDirection: 'row', gap: 10 },
  stockCount: { flexDirection: 'row', alignItems: 'center', gap: 5, backgroundColor: '#F7F9FA', borderRadius: 6, paddingHorizontal: 10, paddingVertical: 7 },
  stockN: { fontSize: 14, fontWeight: fontWeights.bold, color: viz.ink },
  link: { fontSize: 12, color: colors.primary, fontWeight: fontWeights.semibold },
  owedHead: { flexDirection: 'row', gap: 20, flexWrap: 'wrap' },

  insight: { flexDirection: 'row', gap: 10 },
  insightTitle: { fontSize: 13, fontWeight: fontWeights.semibold, color: viz.ink },
  insightDetail: { fontSize: 12, color: viz.muted, marginTop: 2, lineHeight: 17 },
});
