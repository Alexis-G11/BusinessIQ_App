/**
 * Expenses: what the business spends in a period, paid or not. Unpaid bills still count as an expense
 * of the period and also show in Payables until paid. Each expense can hold photos of its receipt.
 */
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Modal, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useRouter } from 'expo-router';
import { FileSpreadsheet, Paperclip, Plus, Search, X } from 'lucide-react-native';
import { useBusiness } from '@/context/BusinessContext';
import { useLayout } from '@/hooks/useLayout';
import { emitDataChanged, onDataChanged } from '@/lib/events';
import { formatCurrency } from '@/lib/format';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { DateField, RangeBar } from '@/components/finance/RangeBar';
import { MoneyInput, parseAmount } from '@/components/ui/MoneyInput';
import { ensureExpenseCategory, expenseCategoryLabel } from '@/lib/api';
import { expensesApi, isoDay, makeRange, STATUS_TONE, type ExpenseRow, type ExpensesOverview, type RangeKey } from '@/lib/finance';
import { reportsApi } from '@/lib/reports';
import { colors, fontSizes, fontWeights, spacing } from '@/theme';

type Status = 'all' | 'paid' | 'unpaid' | 'overdue';

const CATEGORY_KEYS = ['rent', 'utilities', 'salaries', 'supplies', 'marketing', 'transport',
  'maintenance', 'professional_fees', 'insurance', 'taxes', 'other'] as const;
const METHODS = [['cash', 'Cash'], ['mobile_money', 'Mobile money'], ['bank', 'Bank'], ['card', 'Card'], ['other', 'Other']] as const;

export default function ExpensesScreen() {
  const router = useRouter();
  const { currentBusiness } = useBusiness();
  const { isPhone } = useLayout();
  const [rk, setRk] = useState<RangeKey>('this_month');
  const [custom, setCustom] = useState({ from: isoDay(new Date(new Date().getFullYear(), new Date().getMonth(), 1)), to: isoDay(new Date()) });
  const range = useMemo(() => makeRange(rk, custom), [rk, custom]);
  const [status, setStatus] = useState<Status>('all');
  const [q, setQ] = useState('');
  const [rows, setRows] = useState<ExpenseRow[] | null>(null);
  const [ov, setOv] = useState<ExpensesOverview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<ExpenseRow | null>(null);
  const org = currentBusiness?.id;
  const cur = (currentBusiness?.currency ?? '').toUpperCase();
  const exp = currentBusiness?.currency_exponent ?? 2;
  const money = (c: number) => formatCurrency(c / 100, cur, exp);

  const load = useCallback(async (fresh = false) => {
    if (!org) return;
    try {
      const [r, o] = await Promise.all([
        expensesApi.list(org, { from: range.from, to: range.to, status, q: q.trim() || undefined }, fresh),
        expensesApi.overview(org, range, fresh),
      ]);
      setRows(r); setOv(o); setError(null);
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not load expenses.'); }
  }, [org, range, status, q]);
  useEffect(() => { const h = setTimeout(() => { void load(); }, q ? 300 : 0); return () => clearTimeout(h); }, [load, q]);
  useEffect(() => onDataChanged(() => { void load(true); }), [load]);

  const c = ov?.current;
  const p = ov?.previous;
  const change = c && p && p.total_cents > 0 ? ((c.total_cents - p.total_cents) / p.total_cents) * 100 : null;
  const excel = () => org && reportsApi.excel(org, 'expenses', { mode: 'custom', from: range.from, to: range.to, label: range.label,
    cmpFrom: range.prevFrom, cmpTo: range.prevTo, cmpLabel: 'the period before' }, true).catch((e) => setError(e.message));

  return (
    <ScrollView style={styles.page} contentContainerStyle={[styles.content, isPhone && { padding: spacing.md }]}>
      <View style={styles.titleRow}>
        <View style={{ flex: 1, minWidth: 220 }}>
          <Text style={styles.title}>Expenses</Text>
          <Text style={styles.sub}>What your business spends. Bills not paid yet still count, and also show in Payables.</Text>
        </View>
        <Button label="Excel" variant="outline" size="sm" onPress={excel} leftIcon={<FileSpreadsheet size={15} color={colors.text} />} />
        <Button label="Add expense" onPress={() => router.push('/(app)/expenses/new' as never)} leftIcon={<Plus size={16} color="#fff" />} />
      </View>
      <RangeBar value={rk} onChange={setRk} custom={custom} onCustom={setCustom} />

      {c ? (
        <View style={styles.cards}>
          <Kpi label={`Total (${range.label.toLowerCase()})`} value={money(c.total_cents)}
            note={change === null ? undefined : `${change >= 0 ? 'Up' : 'Down'} ${Math.abs(change).toFixed(0)}% from ${money(p!.total_cents)} the period before`} />
          <Kpi label="Paid" value={money(c.paid_cents)} />
          <Kpi label="Not paid yet" value={money(c.unpaid_cents)} note="Owed to suppliers" />
          <Kpi label="Overdue bills (all)" value={money(ov!.overdue_cents)} bad={ov!.overdue_cents > 0} />
          <Kpi label="Number of expenses" value={c.count.toLocaleString()} />
        </View>
      ) : null}

      {ov && ov.categories.length ? (
        <Card padding="md" style={{ gap: 8 }}>
          <Text style={styles.section}>Where the money went</Text>
          {ov.categories.slice(0, 8).map((k) => {
            const share = c && c.total_cents ? (k.total_cents / c.total_cents) * 100 : 0;
            return (
              <View key={k.name} style={styles.catRow}>
                <Text style={[styles.cell, { width: 150 }]} numberOfLines={1}>{k.name}</Text>
                <View style={styles.barTrack}><View style={[styles.bar, { width: `${Math.max(2, share)}%` as never }]} /></View>
                <Text style={[styles.cell, styles.r, { width: 120 }]}>{money(k.total_cents)}</Text>
                <Text style={[styles.small, styles.r, { width: 52 }]}>{`${share.toFixed(1)}%`}</Text>
              </View>
            );
          })}
        </Card>
      ) : null}

      <View style={styles.tools}>
        <View style={styles.tabs}>
          {(['all', 'paid', 'unpaid', 'overdue'] as Status[]).map((k) => (
            <Pressable key={k} onPress={() => setStatus(k)} style={[styles.tab, status === k && styles.tabOn]}>
              <Text style={[styles.tabText, status === k && styles.tabTextOn]}>{{ all: 'All', paid: 'Paid', unpaid: 'Not paid', overdue: 'Overdue' }[k]}</Text>
            </Pressable>
          ))}
        </View>
        <View style={styles.search}>
          <Search size={16} color={colors.textSecondary} />
          <TextInput value={q} onChangeText={setQ} placeholder="Find: description, number, category or supplier" placeholderTextColor={colors.textSecondary} style={styles.searchInput} />
        </View>
      </View>
      {error ? <Text style={styles.err}>{error}</Text> : null}

      <Card padding="xs" style={{ padding: 0, overflow: 'hidden' }}>
        {rows && !rows.length ? <Text style={[styles.small, { padding: spacing.lg }]}>No expenses in this period.</Text> : null}
        {rows?.map((e) => {
          const tone = STATUS_TONE[e.payment_status];
          return (
            <Pressable key={e.id} onPress={() => setOpen(e)} style={({ pressed }) => [styles.row, pressed && { backgroundColor: colors.surfaceAlt }]}>
              <View style={{ flex: 1, minWidth: 180, gap: 2 }}>
                <Text style={styles.name} numberOfLines={1}>{e.description}</Text>
                <Text style={styles.small}>{[e.incurred_at, e.reference, e.category_name, e.supplier_name].filter(Boolean).join(' · ')}</Text>
              </View>
              {e.attachments ? <View style={styles.inline}><Paperclip size={14} color={colors.textSecondary} /><Text style={styles.small}>{e.attachments}</Text></View> : null}
              <View style={{ alignItems: 'flex-end', minWidth: 130, gap: 3 }}>
                <Text style={styles.amount}>{money(e.amount_cents)}</Text>
                <View style={[styles.badge, { backgroundColor: tone.bg }]}>
                  <Text style={[styles.badgeText, { color: tone.fg }]}>{tone.label}{e.balance_cents && e.due_date ? ` · due ${e.due_date}` : ''}</Text>
                </View>
              </View>
            </Pressable>
          );
        })}
      </Card>

      {open && org ? <ExpenseDetail key={open.id} org={org} e={open} money={money} decimals={exp} currency={cur} onClose={() => setOpen(null)}
        onPay={() => { setOpen(null); router.push(`/(app)/payments/new?supplier=${open.supplier_id}&owed=${open.balance_cents}` as never); }}
        onSaved={(x) => { setOpen(x); emitDataChanged('expenses'); }}
        onDeleted={() => { setOpen(null); emitDataChanged('expenses'); }} /> : null}
    </ScrollView>
  );
}

function Kpi({ label, value, note, bad }: { label: string; value: string; note?: string; bad?: boolean }) {
  return (
    <Card padding="md" style={styles.kpi}>
      <Text style={styles.kpiLabel}>{label}</Text>
      <Text style={[styles.kpiValue, bad && { color: '#B42318' }]}>{value}</Text>
      {note ? <Text style={styles.small}>{note}</Text> : null}
    </Card>
  );
}

function ExpenseDetail({ org, e, money, decimals, currency, onClose, onPay, onSaved, onDeleted }: {
  org: string; e: ExpenseRow; money: (c: number) => string; decimals: number; currency: string; onClose: () => void; onPay: () => void; onSaved: (e: ExpenseRow) => void; onDeleted: () => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const [amount, setAmount] = useState((e.amount_cents / 100).toFixed(decimals));
  const [day, setDay] = useState(e.incurred_at);
  const [category, setCategory] = useState<(typeof CATEGORY_KEYS)[number] | null>(null);
  const [method, setMethod] = useState<string | null>(null);
  const [desc, setDesc] = useState(e.description);
  const [notes, setNotes] = useState(e.notes ?? '');
  const [due, setDue] = useState(e.due_date ?? '');
  const [files, setFiles] = useState<{ id: string; filename: string; size: number }[]>([]);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const loadFiles = useCallback(() => { expensesApi.attachments(org, e.id).then(setFiles).catch(() => undefined); }, [org, e.id]);
  useEffect(loadFiles, [loadFiles]);
  const save = async () => {
    setBusy(true); setMsg(null);
    try {
      const cents = Math.round(parseAmount(amount) * 100);
      if (!e.currency && !(cents > 0)) throw new Error('Enter an amount greater than 0.');
      const x = await expensesApi.edit(org, e.id, {
        description: desc, notes,
        ...(due && due !== e.due_date ? { due_date: due } : {}),
        ...(!e.currency && cents !== e.amount_cents ? { amount_cents: cents } : {}),
        ...(day && day !== e.incurred_at ? { incurred_at: day } : {}),
        ...(category ? { category_id: await ensureExpenseCategory(org, category, expenseCategoryLabel(category)) } : {}),
        ...(method ? { payment_method: method } : {}),
      });
      setMsg({ ok: true, text: 'Saved.' }); onSaved(x);
    } catch (err) { setMsg({ ok: false, text: err instanceof Error ? err.message : 'Could not save.' }); }
    finally { setBusy(false); }
  };
  const remove = async () => {
    setBusy(true); setMsg(null);
    try { await expensesApi.remove(org, e.id); onDeleted(); }
    catch (err) { setMsg({ ok: false, text: err instanceof Error ? err.message : 'Could not delete.' }); setBusy(false); }
  };
  const pick = () => {
    if (Platform.OS !== 'web') return;
    const input = document.createElement('input');
    input.type = 'file'; input.accept = 'image/*,application/pdf';
    input.setAttribute('capture', 'environment');
    input.onchange = async () => {
      const f = input.files?.[0];
      if (!f) return;
      setBusy(true); setMsg(null);
      try { await expensesApi.upload(org, e.id, f, f.name); loadFiles(); setMsg({ ok: true, text: 'Receipt added.' }); }
      catch (err) { setMsg({ ok: false, text: err instanceof Error ? err.message : 'Could not add the file.' }); }
      finally { setBusy(false); }
    };
    input.click();
  };
  const tone = STATUS_TONE[e.payment_status];
  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose}>
      <Pressable style={styles.overlay} onPress={onClose}>
        <Pressable style={styles.sheet} onPress={() => undefined}>
          <View style={styles.inline}>
            <Text style={[styles.name, { flex: 1, fontSize: 17 }]}>{e.reference ?? 'Expense'}</Text>
            <Pressable onPress={onClose} accessibilityLabel="Close"><X size={20} color={colors.text} /></Pressable>
          </View>
          <ScrollView style={{ maxHeight: 520 }} contentContainerStyle={{ gap: 8 }}>
          <View style={styles.facts}>
            <Fact label="Amount" value={money(e.amount_cents)} />
            <Fact label="Paid" value={money(e.amount_paid_cents)} />
            <Fact label="Still owed" value={money(e.balance_cents)} />
            <Fact label="Status" value={tone.label + (e.days_overdue ? ` (${e.days_overdue} days late)` : '')} />
            <Fact label="Date" value={e.incurred_at} />
            <Fact label="Category" value={e.category_name} />
            <Fact label="Paid to" value={e.supplier_name ?? '—'} />
            <Fact label="How it was paid" value={e.payment_method ? e.payment_method.replace('_', ' ') : 'Not paid yet'} />
          </View>
          {!e.currency ? (
            <>
              <MoneyInput label="Amount" value={amount} onChangeText={setAmount} decimals={decimals} currency={currency} />
              <View style={styles.inline}><Text style={styles.label}>Date</Text><DateField label="Date" value={day} onChange={setDay} /></View>
              <Text style={styles.label}>Category</Text>
              <View style={styles.inline}>
                {CATEGORY_KEYS.map((k) => {
                  const on = category ? category === k : expenseCategoryLabel(k).toLowerCase() === e.category_name.toLowerCase();
                  return <Chip key={k} label={expenseCategoryLabel(k)} on={on} onPress={() => setCategory(k)} />;
                })}
              </View>
              {e.payment_method ? (
                <>
                  <Text style={styles.label}>How it was paid</Text>
                  <View style={styles.inline}>
                    {METHODS.map(([k, label]) => <Chip key={k} label={label} on={(method ?? e.payment_method) === k} onPress={() => setMethod(k)} />)}
                  </View>
                </>
              ) : null}
            </>
          ) : <Text style={styles.small}>This expense is in another currency. To change the amount, delete it and add it again.</Text>}
          <Text style={styles.label}>Description</Text>
          <TextInput value={desc} onChangeText={setDesc} style={styles.input} />
          <Text style={styles.label}>Notes</Text>
          <TextInput value={notes} onChangeText={setNotes} style={[styles.input, { minHeight: 60 }]} multiline />
          {e.balance_cents ? (
            <View style={styles.inline}><Text style={styles.label}>Due date</Text><DateField label="Due date" value={due} onChange={setDue} /></View>
          ) : null}
          <Text style={styles.label}>Receipts</Text>
          {files.map((f) => (
            <Pressable key={f.id} onPress={() => expensesApi.open(org, f.id)} style={styles.inline}>
              <Paperclip size={14} color={colors.primary} /><Text style={styles.link}>{f.filename}</Text>
              <Text style={styles.small}>{`${Math.round(f.size / 1024)} KB`}</Text>
            </Pressable>
          ))}
          {msg ? <Text style={[styles.small, { color: msg.ok ? colors.success : colors.danger }]}>{msg.text}</Text> : null}
          <View style={styles.inline}>
            <Button label="Save changes" onPress={save} loading={busy} />
            <Button label="Add a receipt photo or PDF" variant="outline" onPress={pick} disabled={busy} leftIcon={<Paperclip size={14} color={colors.text} />} />
            {e.balance_cents && e.supplier_id ? <Button label={`Pay ${money(e.balance_cents)}`} variant="outline" onPress={onPay} /> : null}
          </View>
          {confirming ? (
            <View style={{ gap: 8 }}>
              <Text style={[styles.small, { color: colors.danger }]}>Delete this expense of {money(e.amount_cents)}? Its payments and receipt files are removed too. You can't undo this.</Text>
              <View style={styles.inline}>
                <Button label="Yes, delete it" onPress={remove} loading={busy} />
                <Button label="Keep it" variant="outline" onPress={() => setConfirming(false)} disabled={busy} />
              </View>
            </View>
          ) : (
            <Pressable onPress={() => setConfirming(true)} disabled={busy} accessibilityRole="button">
              <Text style={[styles.link, { color: colors.danger }]}>Delete this expense</Text>
            </Pressable>
          )}
          </ScrollView>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

function Chip({ label, on, onPress }: { label: string; on: boolean; onPress: () => void }) {
  return (
    <Pressable onPress={onPress} style={[styles.chip, on && styles.chipOn]} accessibilityRole="button">
      <Text style={[styles.small, on && { color: '#fff' }]}>{label}</Text>
    </Pressable>
  );
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.fact}>
      <Text style={styles.small}>{label}</Text>
      <Text style={styles.factValue}>{value}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: colors.background },
  content: { padding: spacing.xl, gap: spacing.md, maxWidth: 1100, width: '100%', alignSelf: 'center', paddingBottom: 60 } as object,
  titleRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-end', gap: spacing.sm },
  title: { fontSize: fontSizes.xxl, fontWeight: fontWeights.bold, color: colors.text },
  sub: { fontWeight: fontWeights.semibold, fontSize: fontSizes.md, color: colors.text },
  cards: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  kpi: { flexGrow: 1, flexBasis: 170, gap: 2 },
  kpiLabel: { fontSize: 12.5, color: colors.textSecondary },
  kpiValue: { fontSize: 19, fontWeight: fontWeights.bold, color: colors.text },
  section: { fontSize: 14, fontWeight: fontWeights.semibold, color: colors.text },
  catRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  barTrack: { flex: 1, height: 10, backgroundColor: colors.surfaceAlt, borderRadius: 5, overflow: 'hidden', minWidth: 60 },
  bar: { height: 10, backgroundColor: colors.primary, borderRadius: 5 },
  tools: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm, alignItems: 'center' },
  chip: { paddingHorizontal: 10, paddingVertical: 7, borderRadius: 999, borderWidth: 1, borderColor: colors.border },
  chipOn: { backgroundColor: colors.primary, borderColor: colors.primary },
  tabs: { flexDirection: 'row', gap: 4, backgroundColor: colors.surfaceAlt, padding: 3, borderRadius: 10 },
  tab: { paddingHorizontal: 12, paddingVertical: 7, borderRadius: 8 },
  tabOn: { backgroundColor: colors.surface },
  tabText: { fontSize: 13.5, color: colors.textSecondary, fontWeight: fontWeights.medium },
  tabTextOn: { color: colors.text, fontWeight: fontWeights.semibold },
  search: { flexDirection: 'row', alignItems: 'center', gap: 8, borderWidth: 1, borderColor: colors.border, borderRadius: 10, paddingHorizontal: 10, backgroundColor: colors.surface, flexGrow: 1, minWidth: 240 },
  searchInput: { flex: 1, paddingVertical: 9, fontSize: 14, color: colors.text, outlineStyle: 'none' } as object,
  err: { color: colors.danger, fontSize: fontSizes.sm },
  row: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: spacing.md, padding: spacing.md, paddingHorizontal: spacing.lg, borderBottomWidth: 1, borderColor: colors.border },
  name: { fontSize: 15, fontWeight: fontWeights.semibold, color: colors.text },
  amount: { fontSize: 15, fontWeight: fontWeights.bold, color: colors.text },
  small: { fontSize: 12.5, color: colors.textSecondary },
  cell: { fontSize: 13.5, color: colors.text },
  r: { textAlign: 'right' },
  inline: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 },
  badge: { paddingHorizontal: 8, paddingVertical: 2, borderRadius: 999 },
  badgeText: { fontSize: 12, fontWeight: fontWeights.semibold },
  overlay: { flex: 1, backgroundColor: 'rgba(16,24,40,.45)', alignItems: 'center', justifyContent: 'center', padding: spacing.md },
  sheet: { backgroundColor: colors.surface, borderRadius: 14, padding: spacing.lg, width: '100%', maxWidth: 620, gap: 8 },
  facts: { flexDirection: 'row', flexWrap: 'wrap', gap: 1, backgroundColor: colors.border, borderRadius: 10, overflow: 'hidden' },
  fact: { flexGrow: 1, flexBasis: 130, backgroundColor: colors.surfaceAlt, padding: 9, gap: 2 },
  factValue: { fontSize: 14, fontWeight: fontWeights.semibold, color: colors.text },
  label: { fontSize: 13.5, fontWeight: fontWeights.medium, color: colors.text, marginTop: 4 },
  input: { borderWidth: 1, borderColor: colors.border, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 8, fontSize: 14.5, color: colors.text, outlineStyle: 'none' } as object,
  link: { color: colors.primary, fontSize: 14, textDecorationLine: 'underline' },
});
