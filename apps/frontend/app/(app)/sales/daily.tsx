import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Platform, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { AlertTriangle, CheckCircle2, Trash2 } from 'lucide-react-native';
import { useBusiness } from '@/context/BusinessContext';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { FilterSelect } from '@/components/ui/FilterSelect';
import { MoneyInput, parseAmount } from '@/components/ui/MoneyInput';
import { CurrencySelect } from '@/components/ui/CurrencySelect';
import { useCurrencies } from '@/hooks/useCurrencies';
import { backendBookkeepingApi, type DailyTotals, type StockCountPreview, type TotalsMethod } from '@/lib/backend';
import { moneyToCents } from '@/lib/api';
import { formatCurrency } from '@/lib/format';
import { colors, fontSizes, fontWeights, spacing } from '@/theme';
import { PageTabs, SALES_TABS } from '@/components/nav/PageTabs';

const METHODS: { key: TotalsMethod; label: string }[] = [
  { key: 'cash', label: 'Cash' },
  { key: 'mobile_money', label: 'Mobile money' },
  { key: 'card', label: 'Card' },
  { key: 'bank', label: 'Bank transfer' },
  { key: 'other', label: 'Other' },
];

function isoDay(d: Date) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function dayOptions(count = 45) {
  const out: { key: string; label: string }[] = [];
  const now = new Date();
  for (let i = 0; i < count; i++) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i);
    const label = d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
    out.push({ key: isoDay(d), label: i === 0 ? `Today · ${label}` : i === 1 ? `Yesterday · ${label}` : label });
  }
  return out;
}

export default function DailyTotalsScreen() {
  const { currentBusiness } = useBusiness();
  const cur = useCurrencies();
  const [totalsCurrency, setTotalsCurrency] = useState<string | null>(null);
  const totalsIn = (totalsCurrency ?? cur.main).toUpperCase();
  const days = useMemo(() => dayOptions(), []);
  const [day, setDay] = useState(days[0].key);
  const [till, setTill] = useState('');
  const [amounts, setAmounts] = useState<Record<TotalsMethod, string>>({ cash: '', mobile_money: '', card: '', bank: '', other: '' });
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  const [recent, setRecent] = useState<DailyTotals[]>([]);

  const [countDay, setCountDay] = useState(days[0].key);
  const [counted, setCounted] = useState('');
  const [preview, setPreview] = useState<StockCountPreview | null>(null);
  const [countMessage, setCountMessage] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  const [counting, setCounting] = useState(false);

  const currency = (currentBusiness?.currency ?? '').toUpperCase();
  const exponent = currentBusiness?.currency_exponent ?? 2;
  const money = (cents: number) => formatCurrency(cents / 100, currency || 'USD', exponent);

  const load = useCallback(async () => {
    if (!currentBusiness) return;
    try {
      setRecent(await backendBookkeepingApi.listDailyTotals(currentBusiness.id));
    } catch { /* list is a convenience; the form still works */ }
  }, [currentBusiness]);
  useEffect(() => { void load(); }, [load]);

  useEffect(() => {
    if (!currentBusiness) return;
    backendBookkeepingApi.stockCountPreview(currentBusiness.id, countDay).then(setPreview).catch(() => setPreview(null));
  }, [currentBusiness, countDay]);

  const total = METHODS.reduce((sum, m) => sum + (parseAmount(amounts[m.key]) || 0), 0);

  const save = async () => {
    if (!currentBusiness) return;
    setMessage(null);
    let lines: { method: TotalsMethod; amount_cents: number }[];
    try {
      lines = METHODS.filter((m) => amounts[m.key].trim() !== '').map((m) => ({ method: m.key, amount_cents: moneyToCents(amounts[m.key], cur.exponentOf(totalsIn)), currency: totalsIn === cur.main ? null : totalsIn }));
    } catch (e) {
      setMessage({ tone: 'error', text: e instanceof Error ? e.message : 'Check the amounts.' });
      return;
    }
    if (!lines.some((l) => l.amount_cents > 0)) {
      setMessage({ tone: 'error', text: 'Enter at least one amount from the end-of-day report.' });
      return;
    }
    setSaving(true);
    try {
      const saved = await backendBookkeepingApi.recordDailyTotals(currentBusiness.id, { day, till: till.trim(), amounts: lines, note: note.trim() || undefined });
      setMessage({ tone: 'ok', text: `Recorded ${money(saved.total_cents)} of sales for ${days.find((d) => d.key === day)?.label ?? day}.` });
      setAmounts({ cash: '', mobile_money: '', card: '', bank: '', other: '' });
      setNote('');
      await load();
    } catch (e) {
      setMessage({ tone: 'error', text: e instanceof Error ? e.message : 'Could not save the totals.' });
    } finally {
      setSaving(false);
    }
  };

  const remove = async (item: DailyTotals) => {
    if (!currentBusiness) return;
    if (Platform.OS === 'web' && !window.confirm(`Delete the totals for ${item.day}${item.till ? ` (${item.till})` : ''}? Your books will be corrected.`)) return;
    try {
      await backendBookkeepingApi.deleteDailyTotals(currentBusiness.id, item.id);
      await load();
    } catch (e) {
      setMessage({ tone: 'error', text: e instanceof Error ? e.message : 'Could not delete.' });
    }
  };

  const countedCents = (() => { try { return counted.trim() ? moneyToCents(counted, exponent) : null; } catch { return null; } })();
  const used = preview && countedCents !== null ? preview.book_value_cents - countedCents : null;

  const saveCount = async () => {
    if (!currentBusiness || countedCents === null) {
      setCountMessage({ tone: 'error', text: `Enter the value of the stock you counted, at cost, in ${currency}.` });
      return;
    }
    setCounting(true);
    setCountMessage(null);
    try {
      const res = await backendBookkeepingApi.recordStockCount(currentBusiness.id, { as_of: countDay, counted_value_cents: countedCents });
      setCountMessage({ tone: 'ok', text: res.cost_of_goods_sold_cents >= 0
        ? `Saved. ${money(res.cost_of_goods_sold_cents)} of stock was sold or used since the last count; your profit now includes it.`
        : `Saved. You have ${money(-res.cost_of_goods_sold_cents)} more stock than the books showed; the books are corrected.` });
      setCounted('');
      setPreview(await backendBookkeepingApi.stockCountPreview(currentBusiness.id, countDay));
    } catch (e) {
      setCountMessage({ tone: 'error', text: e instanceof Error ? e.message : 'Could not save the count.' });
    } finally {
      setCounting(false);
    }
  };

  return (
    <ScrollView style={styles.page} contentContainerStyle={styles.content}>
      <PageTabs tabs={SALES_TABS} />
      <Text style={styles.title}>Daily totals</Text>
      <Text style={styles.subtitle}>
        Selling on another till or POS? Enter the totals from its end-of-day report (Z-report) once a day. Your revenue, cash and dashboard stay up to date without entering every sale.
      </Text>

      <Card>
        <Text style={styles.cardTitle}>End-of-day totals</Text>
        <View style={styles.grid}>
          <View style={styles.cell}><FilterSelect label="Day" value={day} options={days} onChange={setDay} minWidth={0} /></View>
          <View style={styles.cell}><Input label="Till or branch (optional)" value={till} onChangeText={setTill} placeholder="e.g. Till 2, Kimironko branch" /></View>
        </View>
        {cur.multi && (
          <View style={styles.grid}>
            <View style={styles.cell}>
              <CurrencySelect label="These figures are in" value={totalsIn} onChange={setTotalsCurrency} info={cur} minWidth={0} />
              <Text style={styles.hintText}>Till takes two currencies? Enter each one separately, with the till name plus the currency (e.g. "Till 1 LRD").</Text>
            </View>
          </View>
        )}
        <Text style={styles.section}>Money received, by payment method</Text>
        <View style={styles.grid}>
          {METHODS.map((m) => (
            <View key={m.key} style={styles.cell}>
              <MoneyInput label={m.label} value={amounts[m.key]} onChangeText={(v) => setAmounts((a) => ({ ...a, [m.key]: v }))} decimals={cur.exponentOf(totalsIn)} currency={totalsIn} />
            </View>
          ))}
          <View style={styles.cell}>
            <Text style={styles.totalLabel}>Total sales for the day</Text>
            <Text style={styles.totalValue}>{formatCurrency(total, totalsIn, cur.exponentOf(totalsIn))}</Text>
          </View>
        </View>
        <Input label="Note (optional)" value={note} onChangeText={setNote} placeholder="e.g. Z-report no. 381" />
        {message && <Notice tone={message.tone} text={message.text} />}
        <View style={{ alignSelf: 'flex-start' }}>
          <Button label="Record totals" onPress={save} loading={saving} disabled={saving} />
        </View>
      </Card>

      <Card>
        <Text style={styles.cardTitle}>Recorded days</Text>
        {recent.length === 0 ? (
          <Text style={styles.muted}>Nothing recorded yet.</Text>
        ) : recent.map((r) => (
          <View key={r.id} style={styles.recentRow}>
            <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 8 }}>
              <Text style={[styles.recentDay, { flex: 1 }]}>
                {new Date(`${r.day}T00:00:00`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })}
                {r.till ? ` · ${r.till}` : ''}
              </Text>
              <Text style={styles.recentTotal}>{money(r.total_cents)}</Text>
              <TouchableOpacity onPress={() => remove(r)} accessibilityRole="button" accessibilityLabel={`Delete totals for ${r.day}`} style={styles.iconBtn}>
                <Trash2 size={16} color={colors.textSecondary} />
              </TouchableOpacity>
            </View>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: 12, rowGap: 2 }}>
              {METHODS.filter((m) => r.by_method[m.key]).map((m) => (
                <Text key={m.key} style={styles.muted}>{m.label} {money(r.by_method[m.key] as number)}</Text>
              ))}
            </View>
          </View>
        ))}
      </Card>

      <Card>
        <Text style={styles.cardTitle}>Month-end stock count</Text>
        <Text style={styles.cardText}>
          Daily totals tell BusinessIQ what you earned but not what the goods cost you. Once a month, count your stock and enter its total value at cost (what you paid suppliers). BusinessIQ works out the cost of what you sold: stock at the last count + purchases − stock now.
        </Text>
        {preview && preview.item_level_sales_since_last_count > 0 && (
          <Notice tone="error" text={`${preview.item_level_sales_since_last_count.toLocaleString()} sales since the last count were recorded item by item (in BusinessIQ or uploaded), and those already include their cost. A value count would count that cost twice, so only use it if all your sales come in as daily totals.`} />
        )}
        <View style={styles.grid}>
          <View style={styles.cell}><FilterSelect label="Count date" value={countDay} options={days} onChange={setCountDay} minWidth={0} /></View>
          <View style={styles.cell}>
            <MoneyInput label="Stock counted, value at cost" value={counted} onChangeText={setCounted} decimals={exponent} currency={currency} />
          </View>
        </View>
        {preview && (
          <View style={styles.countSummary}>
            <Row label="Stock value in your books" value={money(preview.book_value_cents)} />
            <Row label="Stock you counted" value={countedCents === null ? '—' : money(countedCents)} />
            <Row label={used !== null && used < 0 ? 'Extra stock found' : 'Cost of goods sold since last count'} value={used === null ? '—' : money(Math.abs(used))} strong />
            <Text style={styles.muted}>{preview.last_count ? `Last count: ${new Date(`${preview.last_count}T00:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}` : 'This is your first count.'}</Text>
          </View>
        )}
        {countMessage && <Notice tone={countMessage.tone} text={countMessage.text} />}
        <View style={{ alignSelf: 'flex-start' }}>
          <Button label="Save stock count" variant="outline" onPress={saveCount} loading={counting} disabled={counting || countedCents === null} />
        </View>
      </Card>
    </ScrollView>
  );
}

function Notice({ tone, text }: { tone: 'ok' | 'error'; text: string }) {
  const Icon = tone === 'ok' ? CheckCircle2 : AlertTriangle;
  return (
    <View style={[styles.notice, tone === 'ok' ? { backgroundColor: colors.successBg } : { backgroundColor: colors.warningBg }]}>
      <Icon size={16} color={tone === 'ok' ? colors.success : colors.warning} />
      <Text style={styles.noticeText}>{text}</Text>
    </View>
  );
}

function Row({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <View style={styles.sumRow}>
      <Text style={[styles.sumLabel, strong && { color: colors.text, fontWeight: fontWeights.semibold }]}>{label}</Text>
      <Text style={[styles.sumValue, strong && { fontWeight: fontWeights.bold }]}>{value}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  hintText: { fontSize: fontSizes.xs, color: colors.textSecondary, marginTop: 4 } as any,
  page: { flex: 1, backgroundColor: colors.background } as any,
  content: { padding: spacing.xl, gap: spacing.lg, maxWidth: 960, width: '100%', alignSelf: 'center' } as any,
  title: { fontSize: fontSizes.xxl, fontWeight: fontWeights.bold, color: colors.text, letterSpacing: -0.5 } as any,
  subtitle: { fontSize: fontSizes.md, color: colors.textSecondary, lineHeight: 22, marginTop: -spacing.sm, maxWidth: 700 } as any,
  cardTitle: { fontSize: fontSizes.lg, fontWeight: fontWeights.semibold, color: colors.text, marginBottom: spacing.sm } as any,
  cardText: { fontSize: fontSizes.sm, color: colors.textSecondary, lineHeight: 20, marginBottom: spacing.md } as any,
  section: { fontSize: fontSizes.sm, fontWeight: fontWeights.semibold, color: colors.text, marginTop: spacing.sm, marginBottom: spacing.sm } as any,
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.md } as any,
  cell: { flexBasis: 240, flexGrow: 1 } as any,
  totalLabel: { fontSize: fontSizes.sm, color: colors.textSecondary, marginBottom: 6 } as any,
  totalValue: { fontSize: 26, fontWeight: fontWeights.bold, color: colors.text, fontVariant: ['tabular-nums'] } as any,
  muted: { fontSize: fontSizes.sm, color: colors.textSecondary } as any,
  recentRow: { gap: 4, paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: colors.border } as any,
  recentDay: { fontSize: fontSizes.md, fontWeight: fontWeights.semibold, color: colors.text } as any,
  recentTotal: { fontSize: fontSizes.md, fontWeight: fontWeights.bold, color: colors.text, fontVariant: ['tabular-nums'] } as any,
  iconBtn: { padding: 6 } as any,
  notice: { flexDirection: 'row', gap: spacing.sm, padding: spacing.md, borderRadius: 8, marginBottom: spacing.md, alignItems: 'flex-start' } as any,
  noticeText: { flex: 1, fontSize: fontSizes.sm, color: colors.text, lineHeight: 20 } as any,
  countSummary: { backgroundColor: colors.surfaceAlt, borderRadius: 8, padding: spacing.md, gap: 6, marginBottom: spacing.md } as any,
  sumRow: { flexDirection: 'row', justifyContent: 'space-between', gap: spacing.md } as any,
  sumLabel: { fontSize: fontSizes.sm, color: colors.textSecondary } as any,
  sumValue: { fontSize: fontSizes.sm, color: colors.text, fontVariant: ['tabular-nums'] } as any,
});
