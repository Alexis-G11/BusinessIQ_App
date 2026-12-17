import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useRouter } from 'expo-router';
import { AlertTriangle, CalendarClock, FileText, HandCoins, Plus, Receipt, Search, Settings2, Wallet } from 'lucide-react-native';
import { useBusiness } from '@/context/BusinessContext';
import { Card } from '@/components/ui/Card';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Table, TableHeader, HeaderCell, TableRow, Cell, cellText } from '@/components/ui/Table';
import { EmptyState, ErrorState, LoadingState } from '@/components/ui/States';
import { documentsApi, type DocumentQuery, type DocumentRow, type DocumentSummary } from '@/lib/backend';
import { money } from '@/lib/documentHtml';
import { onDataChanged } from '@/lib/events';
import { colors, fontSizes, fontWeights, spacing } from '@/theme';
import { PageTabs, SALES_TABS } from '@/components/nav/PageTabs';

const PAGE = 50;
const KINDS: { key: NonNullable<DocumentQuery['kind']>; label: string }[] = [
  { key: 'all', label: 'All' }, { key: 'invoice', label: 'Invoices' }, { key: 'receipt', label: 'Receipts' },
];
const STATUSES: { key: NonNullable<DocumentQuery['status']>; label: string }[] = [
  { key: 'all', label: 'Any status' }, { key: 'open', label: 'Still owed' }, { key: 'overdue', label: 'Overdue' },
  { key: 'partial', label: 'Partially paid' }, { key: 'unpaid', label: 'Unpaid' }, { key: 'paid', label: 'Paid' },
];
const STATUS_TONE = { paid: 'success', partial: 'warning', unpaid: 'neutral', overdue: 'danger' } as const;
const STATUS_TEXT = { paid: 'Paid', partial: 'Partially paid', unpaid: 'Unpaid', overdue: 'Overdue' } as const;

const shortDate = (iso: string | null) =>
  iso ? new Date(`${iso}T00:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '—';

export default function InvoicesScreen() {
  const router = useRouter();
  const { currentBusiness } = useBusiness();
  const [kind, setKind] = useState<NonNullable<DocumentQuery['kind']>>('all');
  const [status, setStatus] = useState<NonNullable<DocumentQuery['status']>>('all');
  const [q, setQ] = useState('');
  const [rows, setRows] = useState<DocumentRow[] | null>(null);
  const [total, setTotal] = useState(0);
  const [summary, setSummary] = useState<DocumentSummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const seq = useRef(0);

  const currency = (currentBusiness?.currency ?? 'USD').toUpperCase();
  const exp = currentBusiness?.currency_exponent ?? 2;
  const m = (c: number) => money(c, currency, exp);

  const load = useCallback(async (keep = 0) => {
    if (!currentBusiness) return;
    const mine = ++seq.current;
    try {
      const [list, sum] = await Promise.all([
        documentsApi.list(currentBusiness.id, { kind, status, q, limit: Math.max(PAGE, keep), offset: 0 }),
        documentsApi.summary(currentBusiness.id),
      ]);
      if (mine !== seq.current) return;
      setRows(list.rows);
      setTotal(list.total);
      setSummary(sum);
      setError(null);
    } catch (e) {
      if (mine === seq.current) setError(e instanceof Error ? e.message : 'Could not load documents.');
    }
  }, [currentBusiness, kind, status, q]);

  useEffect(() => {
    const t = setTimeout(() => void load(), q ? 300 : 0);
    return () => clearTimeout(t);
  }, [load, q]);

  // Live: a sale or payment anywhere shows up here without a refresh.
  const shown = rows?.length ?? 0;
  useEffect(() => onDataChanged(() => { void load(shown); }), [load, shown]);
  useEffect(() => {
    const t = setInterval(() => {
      if (Platform.OS !== 'web' || document.visibilityState === 'visible') void load(shown);
    }, 20000);
    return () => clearInterval(t);
  }, [load, shown]);

  const more = async () => {
    if (!currentBusiness || !rows) return;
    setLoadingMore(true);
    try {
      const next = await documentsApi.list(currentBusiness.id, { kind, status, q, limit: PAGE, offset: rows.length });
      setRows([...rows, ...next.rows]);
      setTotal(next.total);
    } finally {
      setLoadingMore(false);
    }
  };

  const open = (r: DocumentRow) => {
    if (r.payment_id) router.push(`/(app)/invoices/view?payment=${r.payment_id}` as never);
    else router.push(`/(app)/invoices/view?sale=${r.sale_id}&as=${r.kind}` as never);
  };

  if (error && !rows) return <ErrorState message={error} onRetry={() => load()} />;
  if (!rows || !summary) return <LoadingState message="Loading invoices and receipts..." />;

  return (
    <ScrollView style={styles.container} contentContainerStyle={styles.content}>
      <PageTabs tabs={SALES_TABS} />
      <View style={styles.header}>
        <View style={{ flexShrink: 1, minWidth: 220 }}>
          <Text style={styles.pageTitle}>Invoices & receipts</Text>
          <Text style={styles.pageSubtitle}>
            Made automatically: a receipt when a sale is paid in full, an invoice when money is still owed, and a receipt for every payment after that.
          </Text>
        </View>
        <View style={styles.headerButtons}>
          <Button label="Settings" variant="outline" onPress={() => setShowSettings((v) => !v)} leftIcon={<Settings2 size={16} color={colors.text} />} />
          <Button label="Receive payment" variant="outline" onPress={() => router.push('/(app)/payments/new' as never)} leftIcon={<HandCoins size={16} color={colors.text} />} />
          <Button label="New sale" onPress={() => router.push('/(app)/sales/new' as never)} leftIcon={<Plus size={16} color={colors.textInverse} />} />
        </View>
      </View>

      {showSettings && currentBusiness ? <DocumentSettingsCard orgId={currentBusiness.id} onDone={() => setShowSettings(false)} /> : null}

      <View style={styles.cards}>
        <SummaryCard icon={<Wallet size={16} color={colors.primary} />} label="Customers owe you" value={m(summary.owed_cents)}
          foot={`${summary.open_invoices} open invoice${summary.open_invoices === 1 ? '' : 's'}`} onPress={() => { setKind('invoice'); setStatus('open'); }} />
        <SummaryCard icon={<AlertTriangle size={16} color={colors.danger} />} label="Overdue" value={m(summary.overdue_cents)} danger={summary.overdue_cents > 0}
          foot={`${summary.overdue_invoices} invoice${summary.overdue_invoices === 1 ? '' : 's'} past the due date`} onPress={() => { setKind('invoice'); setStatus('overdue'); }} />
        <SummaryCard icon={<CalendarClock size={16} color={colors.warning} />} label="Due in the next 7 days" value={m(summary.due_this_week_cents)}
          foot="Remind these customers" onPress={() => { setKind('invoice'); setStatus('open'); }} />
        <SummaryCard icon={<Receipt size={16} color={colors.success} />} label="Collected this month" value={m(summary.collected_this_month_cents)}
          foot={`${summary.receipts_this_month.toLocaleString()} receipts`} onPress={() => { setKind('receipt'); setStatus('all'); }} />
      </View>

      <View style={styles.filters}>
        <View style={styles.tabs}>
          {KINDS.map((k) => (
            <Pressable key={k.key} onPress={() => setKind(k.key)} style={[styles.tab, kind === k.key && styles.tabOn]} accessibilityRole="button" accessibilityState={{ selected: kind === k.key }}>
              <Text style={[styles.tabText, kind === k.key && styles.tabTextOn]}>{k.label}</Text>
            </Pressable>
          ))}
        </View>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips}>
          {STATUSES.map((s) => (
            <Pressable key={s.key} onPress={() => setStatus(s.key)} style={[styles.chip, status === s.key && styles.chipOn]} accessibilityRole="button" accessibilityState={{ selected: status === s.key }}>
              <Text style={[styles.chipText, status === s.key && styles.chipTextOn]}>{s.label}</Text>
            </Pressable>
          ))}
        </ScrollView>
        <View style={styles.searchWrap}>
          <Search size={17} color={colors.textSecondary} />
          <TextInput style={styles.searchInput} placeholder="Search number, customer or phone" value={q} onChangeText={setQ} placeholderTextColor={colors.textSecondary} />
        </View>
      </View>

      {rows.length === 0 ? (
        <Card>
          <EmptyState
            title={q || status !== 'all' || kind !== 'all' ? 'Nothing matches' : 'No invoices or receipts yet'}
            message={q || status !== 'all' || kind !== 'all' ? 'Try another search or filter.' : 'Record a sale and its receipt or invoice appears here by itself.'}
            icon={<FileText size={28} color={colors.textSecondary} />}
          />
        </Card>
      ) : (
        <Card padding="md">
          <Text style={styles.count}>{`${total.toLocaleString()} document${total === 1 ? '' : 's'}`}</Text>
          <Table breakpoint={900}>
            <TableHeader>
              <HeaderCell flex={1.2}>Number</HeaderCell>
              <HeaderCell flex={1.5}>Customer</HeaderCell>
              <HeaderCell flex={0.9}>Date</HeaderCell>
              <HeaderCell flex={0.9}>Due</HeaderCell>
              <HeaderCell flex={1.8}>Items</HeaderCell>
              <HeaderCell flex={1} align="right">Paid</HeaderCell>
              <HeaderCell flex={1} align="right">Still owed</HeaderCell>
              <HeaderCell flex={1}>Status</HeaderCell>
            </TableHeader>
            {rows.map((r) => (
              <TableRow key={`${r.kind}-${r.number}`} onPress={() => open(r)}>
                <Cell flex={1.2} phone="meta">
                  <View style={styles.numCell}>
                    {r.kind === 'invoice' ? <FileText size={14} color={colors.info} /> : <Receipt size={14} color={colors.success} />}
                    <Text style={[cellText.main, styles.mono]} numberOfLines={1}>{r.number}</Text>
                  </View>
                  {r.kind === 'receipt' && r.payment_kind && r.payment_kind !== 'sale' ? (
                    <Text style={styles.sub}>{r.payment_kind === 'final' ? 'Final payment' : 'Installment'}</Text>
                  ) : null}
                </Cell>
                <Cell flex={1.5} phone="title">
                  <Text style={cellText.main} numberOfLines={1}>{r.customer_name ?? 'Walk-in customer'}</Text>
                  {r.customer_phone ? <Text style={styles.sub} numberOfLines={1}>{r.customer_phone}</Text> : null}
                </Cell>
                <Cell flex={0.9} phone="meta"><Text style={cellText.meta}>{shortDate(r.date)}</Text></Cell>
                <Cell flex={0.9} phone={r.kind === 'invoice' && r.status !== 'paid' ? 'meta' : 'hide'}>
                  <Text style={[cellText.meta, r.status === 'overdue' && { color: colors.danger, fontWeight: fontWeights.semibold }]}>
                    {r.kind === 'invoice' && r.status !== 'paid' ? `Due ${shortDate(r.due_date)}` : '—'}
                  </Text>
                </Cell>
                <Cell flex={1.8} phone="hide"><Text style={cellText.meta} numberOfLines={2}>{r.items}</Text></Cell>
                <Cell flex={1} align="right" phone="figure">
                  <Text style={cellText.figure}>{m(r.paid_cents)}</Text>
                  {r.kind === 'invoice' ? <Text style={styles.sub}>{`of ${m(r.total_cents)}`}</Text> : null}
                </Cell>
                <Cell flex={1} align="right" phone={r.balance_cents > 0 ? 'meta' : 'hide'}>
                  <Text style={[cellText.figure, r.balance_cents > 0 ? { color: r.status === 'overdue' ? colors.danger : colors.warning } : { color: colors.textSecondary }]}>
                    {r.balance_cents > 0 ? m(r.balance_cents) : '—'}
                  </Text>
                </Cell>
                <Cell flex={1} phone="end">
                  <Badge label={STATUS_TEXT[r.status]} tone={STATUS_TONE[r.status]} />
                </Cell>
              </TableRow>
            ))}
          </Table>
          {rows.length < total ? (
            <View style={{ alignItems: 'center', marginTop: spacing.md }}>
              <Button label={`Show more (${(total - rows.length).toLocaleString()} left)`} variant="outline" loading={loadingMore} onPress={more} />
            </View>
          ) : null}
        </Card>
      )}
    </ScrollView>
  );
}

function SummaryCard({ icon, label, value, foot, onPress, danger }: { icon: React.ReactNode; label: string; value: string; foot: string; onPress: () => void; danger?: boolean }) {
  return (
    <Pressable onPress={onPress} style={[styles.card, danger && { borderColor: '#FCA5A5' }]} accessibilityRole="button">
      <View style={styles.cardHead}>{icon}<Text style={styles.cardLabel}>{label}</Text></View>
      <Text style={[styles.cardValue, danger && { color: colors.danger }]} numberOfLines={1} adjustsFontSizeToFit>{value}</Text>
      <Text style={styles.cardFoot}>{foot}</Text>
    </Pressable>
  );
}

function DocumentSettingsCard({ orgId, onDone }: { orgId: string; onDone: () => void }) {
  const [days, setDays] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  useEffect(() => {
    void documentsApi.settings(orgId).then((s) => { setDays(String(s.invoice_due_days)); setNote(s.document_note ?? ''); }).catch(() => undefined);
  }, [orgId]);
  const save = async () => {
    const n = Number(days);
    if (!Number.isInteger(n) || n < 0 || n > 365) { setMsg('Days must be a whole number from 0 to 365.'); return; }
    setBusy(true);
    try {
      await documentsApi.saveSettings(orgId, { invoice_due_days: n, document_note: note.trim() || null });
      onDone();
    } catch (e) {
      setMsg(e instanceof Error ? e.message : 'Could not save.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card padding="md">
      <Text style={styles.setTitle}>What goes on your invoices</Text>
      <Text style={styles.setLabel}>Days customers have to pay (when you don't choose a due date)</Text>
      <TextInput value={days} onChangeText={setDays} keyboardType="number-pad" style={[styles.setInput, { width: 120 }]} />
      <Text style={styles.setLabel}>How to pay you (printed at the bottom)</Text>
      <TextInput value={note} onChangeText={setNote} multiline placeholder="e.g. Pay by MTN MoMo to 0788 123 456 (Cityline Ltd) or cash at the shop." style={[styles.setInput, { minHeight: 70 }]} placeholderTextColor={colors.textSecondary} />
      <Text style={styles.setHint}>Your business name, address, phone, email and tax ID come from Settings → Business.</Text>
      {msg ? <Text style={{ color: colors.danger, fontSize: fontSizes.sm }}>{msg}</Text> : null}
      <View style={{ flexDirection: 'row', gap: 8, marginTop: spacing.sm }}>
        <Button label="Save" loading={busy} onPress={save} />
        <Button label="Cancel" variant="outline" onPress={onDone} />
      </View>
    </Card>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.background },
  content: { padding: spacing.xl, gap: spacing.lg },
  header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: 12 },
  headerButtons: { flexDirection: 'row', gap: 8, flexWrap: 'wrap', flexShrink: 1, maxWidth: '100%' } as object,
  pageTitle: { fontSize: fontSizes.xxl, fontWeight: fontWeights.bold, color: colors.text },
  pageSubtitle: { fontWeight: fontWeights.semibold, fontSize: fontSizes.sm, color: colors.text, marginTop: 4, maxWidth: 620, lineHeight: 20 },
  cards: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.md },
  card: { flexGrow: 1, flexBasis: 200, minWidth: 160, backgroundColor: colors.surface, borderRadius: 10, borderWidth: 1, borderColor: colors.border, padding: spacing.md, gap: 4 } as object,
  cardHead: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  cardLabel: { fontSize: fontSizes.sm, color: colors.textSecondary, fontWeight: fontWeights.medium },
  cardValue: { fontSize: 22, fontWeight: fontWeights.bold, color: colors.text },
  cardFoot: { fontSize: 12, color: colors.textSecondary },
  filters: { gap: spacing.sm },
  tabs: { flexDirection: 'row', alignSelf: 'flex-start', backgroundColor: colors.surfaceAlt, borderRadius: 8, padding: 3, gap: 3 },
  tab: { paddingHorizontal: 14, paddingVertical: 7, borderRadius: 6 },
  tabOn: { backgroundColor: colors.surface, ...(Platform.OS === 'web' ? { boxShadow: '0 1px 2px rgba(0,0,0,0.12)' } : {}) } as object,
  tabText: { fontSize: fontSizes.sm, color: colors.textSecondary, fontWeight: fontWeights.medium },
  tabTextOn: { color: colors.text, fontWeight: fontWeights.semibold },
  chips: { flexDirection: 'row', gap: 6 },
  chip: { borderWidth: 1, borderColor: colors.border, borderRadius: 999, paddingHorizontal: 12, paddingVertical: 6, backgroundColor: colors.surface },
  chipOn: { backgroundColor: colors.ink, borderColor: colors.ink },
  chipText: { fontSize: 12, color: colors.text },
  chipTextOn: { color: '#fff', fontWeight: fontWeights.semibold },
  searchWrap: { flexDirection: 'row', alignItems: 'center', backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border, borderRadius: 10, paddingHorizontal: spacing.md, minHeight: 44, gap: spacing.sm },
  searchInput: { flex: 1, fontSize: fontSizes.md, color: colors.text, outlineStyle: 'none' } as object,
  count: { fontSize: 12, color: colors.textSecondary, marginBottom: 6 },
  numCell: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  mono: { fontFamily: Platform.OS === 'web' ? 'ui-monospace, Menlo, monospace' : undefined, fontSize: 13 } as object,
  sub: { fontSize: 11, color: colors.textSecondary, marginTop: 2 },
  setTitle: { fontSize: fontSizes.md, fontWeight: fontWeights.semibold, color: colors.text, marginBottom: spacing.sm },
  setLabel: { fontSize: fontSizes.sm, color: colors.textSecondary, marginTop: spacing.sm, marginBottom: 4 },
  setInput: { borderWidth: 1, borderColor: colors.border, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 8, fontSize: fontSizes.sm, color: colors.text, backgroundColor: colors.surface } as object,
  setHint: { fontSize: 12, color: colors.textSecondary, marginTop: spacing.sm },
});
