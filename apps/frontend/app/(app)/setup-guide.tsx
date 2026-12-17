import React, { useCallback, useEffect, useState } from 'react';
import { ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { useRouter } from 'expo-router';
import { AlertCircle, CheckCircle2, ChevronDown, ChevronUp, Info, RefreshCw } from 'lucide-react-native';
import { useBusiness } from '@/context/BusinessContext';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { backendAnalyticsApi, type DataCheck, type DataCheckItem } from '@/lib/backend';
import { useLayout } from '@/hooks/useLayout';
import { ModuleManual } from '@/components/setup/ModuleManual';
import { colors, fontSizes, fontWeights, spacing } from '@/theme';

/**
 * The owner's manual: how to enter data so the numbers can be trusted, plus a
 * live check of this business's own records. Written for someone setting up
 * alone, with nobody from BusinessIQ beside them.
 */

type Section = { title: string; intro?: string; steps: string[] };

const MANUAL: Section[] = [
  {
    title: 'Before you start: have these ready',
    intro: 'Setting up takes one to three hours for a small shop. Do it on a quiet day, before you open or after you close.',
    steps: [
      'A list of everything you sell, with the price you sell it for.',
      'What you pay your supplier for each item (the cost price). Use your latest supplier invoices.',
      'Time to count everything on your shelves and in your store room on the same day.',
      'The names of customers who buy on credit and the suppliers you buy from.',
    ],
  },
  {
    title: 'Step 1: Add your products',
    intro: 'Go to Products & Services. Add products one at a time, or upload your price list as a spreadsheet (Products, then Import).',
    steps: [
      'Use the unit you sell in. If you buy a carton of 24 sodas and sell them one by one, the product is "Soda 500ml", unit "bottle".',
      'Cost price is per unit you sell: a carton of 24 costing 12,000 means a cost price of 500 per bottle.',
      'Never leave the cost price empty. Without it, BusinessIQ counts the item as free and your profit looks bigger than it is.',
      'One product per item. Do not make "Rice 25kg" twice; search before you add.',
      'Set a reorder level: the stock level where you want to be warned to buy more.',
    ],
  },
  {
    title: 'Step 2: Count your opening stock',
    intro: 'Your stock numbers start from this count, so every later stock figure depends on it.',
    steps: [
      'Count everything on the same day, before you sell anything that day.',
      'Count the shelves and the store room. Do not guess, and do not copy an old list.',
      'Enter the count as the product\'s stock when you add it, or later in Stock: open the product, choose Change the number, then Count fix (in Inventory).',
      'If you skip this, BusinessIQ will show stock below zero and the stock alerts will be wrong.',
    ],
  },
  {
    title: 'Step 3: Customers, suppliers and money owed',
    steps: [
      'Add the customers who buy on credit, and the suppliers you buy from.',
      'From your start day, record every credit sale to the customer and every supplier delivery not yet paid. Receivables and Payables then show who owes what.',
      'Debts from before your start day cannot be entered yet. Keep them in your notebook until they are paid, and do not record them as sales or purchases: that would count stock and sales twice.',
    ],
  },
  {
    title: 'Every day you open',
    intro: 'This is what keeps your numbers true. Five minutes at closing time is enough.',
    steps: [
      'Record your sales: each sale in Sales & POS, or the day\'s totals in Daily totals, or upload your till\'s export. Pick one way and stay with it.',
      'Do not record the same sales twice: if you upload from your till, do not also enter them by hand.',
      'When goods arrive from a supplier, record the purchase. That is what adds them to your stock.',
      'When you pay rent, salaries, transport or any other cost, record it in Expenses.',
      'No internet? Write the sales on paper, then enter them when the internet is back, with the correct date. Do it the same day or the next day.',
      'Closed for the day? Nothing to enter. BusinessIQ learns your closing days by itself.',
    ],
  },
  {
    title: 'Every week',
    steps: [
      'Download a copy of your data: Settings, then Your data, then Download all my data. Keep it on your computer or phone. It is your backup.',
      'Open this page and fix anything marked "Fix" below.',
    ],
  },
  {
    title: 'Every month',
    steps: [
      'Count your stock again and enter it in Stock: open the product, choose Change the number, then Count fix (in Inventory). It corrects theft, breakage and mistakes.',
      'Update cost prices when your supplier changes prices.',
    ],
  },
  {
    title: 'When you make a mistake',
    steps: [
      'Wrong price or name on a product: open the product and edit it. Past sales keep the price they were sold at.',
      'Wrong day totals: open Daily totals, delete that day and enter it again.',
      'Wrong stock: count the item and enter the real number with Count stock.',
      'A single sale, expense or purchase cannot be undone in the app yet, so check the amount and date before you save.',
      'Sales entered on the wrong date make the daily chart and the forecast wrong for those days, but your totals for the month stay right.',
    ],
  },
  {
    title: 'What the numbers can do, and when',
    steps: [
      'From day one: sales, profit, stock levels, what customers owe you and what you owe suppliers. These are exact sums of what you entered.',
      'After 14 days of sales: a 14-day sales forecast. It is a guide. Expect real sales inside the "likely" range about 8 days in 10.',
      'After about 4 weeks: warnings about unusual days, because by then BusinessIQ knows your normal Monday, Saturday and so on.',
      'After about 2 months: patterns like busier days around payday.',
      'If you enter wrong figures, every one of these will be wrong too. The app cannot know what you did not record.',
    ],
  },
];

function StatusIcon({ status }: { status: DataCheckItem['status'] }) {
  if (status === 'ok') return <CheckCircle2 size={20} color={colors.success} />;
  if (status === 'fix') return <AlertCircle size={20} color={colors.danger} />;
  return <Info size={20} color={colors.warning} />;
}

function Readiness({ r }: { r: DataCheck['readiness'] }) {
  const rows = [
    { label: 'Sales, profit, stock and balances', ready: true, note: 'Ready now' },
    { label: 'Sales forecast', ready: r.forecast_ready, note: r.forecast_ready ? 'Ready' : `${r.forecast_needs} more days of sales` },
    { label: 'Unusual-day warnings', ready: r.alerts_ready, note: r.alerts_ready ? 'Ready' : `About ${r.alerts_needs} more days` },
    { label: 'Payday and monthly patterns', ready: r.patterns_ready, note: r.patterns_ready ? 'Ready' : `About ${r.patterns_needs} more days` },
  ];
  return (
    <View style={{ gap: spacing.sm }}>
      {rows.map((row) => (
        <View key={row.label} style={styles.readyRow}>
          {row.ready ? <CheckCircle2 size={18} color={colors.success} /> : <Info size={18} color={colors.textSecondary} />}
          <Text style={styles.readyLabel}>{row.label}</Text>
          <Text style={[styles.readyNote, row.ready && { color: colors.success }]}>{row.note}</Text>
        </View>
      ))}
    </View>
  );
}

export default function SetupGuideScreen() {
  const router = useRouter();
  const { currentBusiness } = useBusiness();
  const { isPhone } = useLayout();
  const [check, setCheck] = useState<DataCheck | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<Record<number, boolean>>({ 0: true });

  const load = useCallback(async (fresh = false) => {
    if (!currentBusiness) return;
    setLoading(true); setError(null);
    try { setCheck(await backendAnalyticsApi.dataCheck(currentBusiness.id, fresh)); }
    catch (e) { setError(e instanceof Error ? e.message : 'Could not check your data.'); }
    finally { setLoading(false); }
  }, [currentBusiness?.id]);

  useEffect(() => { load(); }, [load]);

  const fixes = check?.checks.filter((c) => c.status !== 'ok') ?? [];
  const oks = check?.checks.filter((c) => c.status === 'ok') ?? [];

  return (
    <ScrollView style={styles.container} contentContainerStyle={[styles.content, isPhone && { padding: spacing.md }]}>
      <View>
        <Text style={[styles.pageTitle, isPhone && { fontSize: fontSizes.xl }]}>Setup guide and manual</Text>
        <Text style={styles.pageSubtitle}>
          BusinessIQ can only be as accurate as what you enter. Follow this guide, check your data here every week, and learn what each part of BusinessIQ does further down.
        </Text>
      </View>

      <Card>
        <View style={styles.cardHead}>
          <Text style={styles.cardTitle}>Your data check</Text>
          <TouchableOpacity onPress={() => load(true)} accessibilityRole="button" accessibilityLabel="Check again" style={styles.refresh}>
            <RefreshCw size={16} color={colors.primary} />
            <Text style={styles.refreshText}>{loading ? 'Checking…' : 'Check again'}</Text>
          </TouchableOpacity>
        </View>
        {error ? <Text style={styles.error}>{error}</Text> : null}
        {check && (
          <Text style={styles.summary}>
            {check.to_fix === 0 ? 'Nothing to fix. Keep entering your records every day.' : `${check.to_fix} thing${check.to_fix === 1 ? '' : 's'} to fix. Start at the top.`}
          </Text>
        )}
        {[...fixes, ...oks].map((c) => (
          <View key={c.key} style={styles.checkRow}>
            <View style={styles.checkIcon}><StatusIcon status={c.status} /></View>
            <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
              <Text style={styles.checkTitle}>{c.title}</Text>
              <Text style={styles.checkDetail}>{c.detail}</Text>
              {c.action && c.status !== 'ok' ? (
                <View style={{ flexDirection: 'row', marginTop: 6 }}>
                  <Button label={c.action.label} size="sm" variant={c.status === 'fix' ? 'primary' : 'outline'} onPress={() => router.push(c.action!.route as any)} />
                </View>
              ) : null}
            </View>
          </View>
        ))}
      </Card>

      {check && (
        <Card>
          <Text style={styles.cardTitle}>What your numbers can do now</Text>
          <Text style={styles.cardText}>Based on {check.readiness.recorded_days} days with sales recorded.</Text>
          <View style={{ marginTop: spacing.md }}><Readiness r={check.readiness} /></View>
        </Card>
      )}

      <Text style={styles.sectionTitle}>Getting set up</Text>
      {MANUAL.map((s, i) => (
        <Card key={s.title}>
          <TouchableOpacity onPress={() => setOpen((o) => ({ ...o, [i]: !o[i] }))} accessibilityRole="button" style={styles.secHead}>
            <Text style={[styles.cardTitle, { flex: 1 }]}>{s.title}</Text>
            {open[i] ? <ChevronUp size={20} color={colors.textSecondary} /> : <ChevronDown size={20} color={colors.textSecondary} />}
          </TouchableOpacity>
          {open[i] && (
            <View style={{ marginTop: spacing.sm, gap: spacing.sm }}>
              {s.intro ? <Text style={styles.cardText}>{s.intro}</Text> : null}
              {s.steps.map((t, j) => (
                <View key={j} style={styles.step}>
                  <Text style={styles.bullet}>•</Text>
                  <Text style={styles.stepText}>{t}</Text>
                </View>
              ))}
            </View>
          )}
        </Card>
      ))}

      <ModuleManual />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.background },
  content: { padding: spacing.lg, gap: spacing.md, maxWidth: 860, width: '100%', alignSelf: 'center' } as any,
  pageTitle: { fontSize: fontSizes.xxl, fontWeight: fontWeights.bold, color: colors.text },
  pageSubtitle: { fontWeight: fontWeights.semibold, fontSize: fontSizes.md, color: colors.text, marginTop: 4, lineHeight: 22 },
  sectionTitle: { fontSize: fontSizes.lg, fontWeight: fontWeights.semibold, color: colors.text, marginTop: spacing.sm },
  cardHead: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: spacing.sm } as any,
  cardTitle: { fontSize: fontSizes.lg, fontWeight: fontWeights.semibold, color: colors.text },
  cardText: { fontSize: fontSizes.md, color: colors.textSecondary, lineHeight: 22 },
  refresh: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingVertical: 6 },
  refreshText: { color: colors.primary, fontWeight: fontWeights.semibold, fontSize: fontSizes.sm },
  summary: { fontSize: fontSizes.md, color: colors.text, marginTop: spacing.sm, marginBottom: spacing.xs },
  error: { color: colors.danger, marginTop: spacing.sm },
  checkRow: { flexDirection: 'row', gap: spacing.sm, paddingVertical: spacing.md, borderTopWidth: 1, borderTopColor: colors.border },
  checkIcon: { paddingTop: 1 },
  checkTitle: { fontSize: fontSizes.md, fontWeight: fontWeights.semibold, color: colors.text },
  checkDetail: { fontSize: fontSizes.sm, color: colors.textSecondary, lineHeight: 20 },
  readyRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, flexWrap: 'wrap' } as any,
  readyLabel: { flex: 1, minWidth: 160, fontSize: fontSizes.md, color: colors.text },
  readyNote: { fontSize: fontSizes.sm, color: colors.textSecondary, fontWeight: fontWeights.medium },
  secHead: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  step: { flexDirection: 'row', gap: spacing.sm },
  bullet: { fontSize: fontSizes.md, color: colors.primary, lineHeight: 22 },
  stepText: { flex: 1, minWidth: 0, fontSize: fontSizes.md, color: colors.text, lineHeight: 22 },
});
