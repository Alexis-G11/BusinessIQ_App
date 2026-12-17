/** Money in and out that is not a sale or an expense: owner money, moving cash to the bank, loans. */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { ArrowDownLeft, ArrowLeftRight, ArrowUpRight, Landmark } from 'lucide-react-native';
import { useBusiness } from '@/context/BusinessContext';
import { useLayout } from '@/hooks/useLayout';
import { createIdempotencyKey } from '@/lib/backend';
import { onDataChanged } from '@/lib/events';
import { formatCurrency } from '@/lib/format';
import { moneyToCents } from '@/lib/api';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { DateField } from '@/components/finance/RangeBar';
import { isoDay, moneyApi, type MoveKind, type Movement } from '@/lib/finance';
import { colors, fontSizes, fontWeights, spacing } from '@/theme';

const KINDS: { kind: MoveKind; title: string; help: string; Icon: typeof ArrowDownLeft }[] = [
  { kind: 'owner_in', title: 'I put money into the business', help: 'Starting cash, or extra money from your own pocket. Not a sale and not income.', Icon: ArrowDownLeft },
  { kind: 'owner_out', title: 'I took money out for myself', help: 'Money taken for personal use. Not a business expense.', Icon: ArrowUpRight },
  { kind: 'transfer', title: 'I moved money between cash and the bank', help: 'For example, taking cash to the bank or mobile money. Not income, not an expense.', Icon: ArrowLeftRight },
  { kind: 'loan_in', title: 'I received a loan', help: 'From a bank, SACCO or person. It is money you owe, not income.', Icon: Landmark },
  { kind: 'loan_out', title: 'I repaid a loan', help: 'Paying back money you borrowed.', Icon: Landmark },
];
const WHERE: [string, string][] = [['cash', 'Cash'], ['mobile_money', 'Mobile money'], ['bank', 'Bank']];

export default function MoneyScreen() {
  const { currentBusiness } = useBusiness();
  const { isPhone } = useLayout();
  const [kind, setKind] = useState<MoveKind | null>(null);
  const [amount, setAmount] = useState('');
  const [method, setMethod] = useState('cash');
  const [to, setTo] = useState('bank');
  const [party, setParty] = useState('');
  const [note, setNote] = useState('');
  const [day, setDay] = useState(isoDay(new Date()));
  const [list, setList] = useState<{ items: Movement[]; loans_owed: number } | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const key = useRef(createIdempotencyKey());
  const org = currentBusiness?.id;
  const cur = (currentBusiness?.currency ?? '').toUpperCase();
  const exp = currentBusiness?.currency_exponent ?? 2;
  const money = (c: number) => formatCurrency(c / 100, cur, exp);

  const load = useCallback(() => { if (org) moneyApi.list(org, true).then(setList).catch(() => undefined); }, [org]);
  useEffect(load, [load]);
  useEffect(() => onDataChanged(load), [load]);

  const save = async () => {
    if (!org || !kind) return;
    const cents = moneyToCents(amount, exp);
    if (!(cents > 0)) { setMsg({ ok: false, text: 'Enter the amount.' }); return; }
    setBusy(true); setMsg(null);
    try {
      await moneyApi.record(org, kind === 'transfer'
        ? { kind, amount_cents: cents, from_method: method, to_method: to, movement_date: day, note: note || undefined }
        : { kind, amount_cents: cents, method, party: party || undefined, movement_date: day, note: note || undefined }, key.current);
      key.current = createIdempotencyKey();
      setMsg({ ok: true, text: 'Saved. Your cash, bank and reports are updated.' });
      setAmount(''); setNote(''); setParty('');
      load();
    } catch (e) { setMsg({ ok: false, text: e instanceof Error ? e.message : 'Could not save.' }); }
    finally { setBusy(false); }
  };
  const k = KINDS.find((x) => x.kind === kind);

  return (
    <ScrollView style={styles.page} contentContainerStyle={[styles.content, isPhone && { padding: spacing.md }]}>
      <Text style={styles.title}>Cash, bank and owner money</Text>
      <Text style={styles.sub}>Money that moves without a sale or an expense. Recording it keeps your cash and reports right.</Text>
      <View style={styles.grid}>
        {KINDS.map(({ kind: kk, title, help, Icon }) => (
          <Pressable key={kk} onPress={() => { setKind(kk); setMsg(null); key.current = createIdempotencyKey(); }}
            style={[styles.option, kind === kk && styles.optionOn]} accessibilityRole="button">
            <Icon size={20} color={kind === kk ? colors.primary : colors.textSecondary} />
            <Text style={styles.optTitle}>{title}</Text>
            <Text style={styles.small}>{help}</Text>
          </Pressable>
        ))}
      </View>

      {k ? (
        <Card padding="lg" style={{ gap: spacing.sm }}>
          <Text style={styles.h}>{k.title}</Text>
          <Text style={styles.label}>Amount ({cur})</Text>
          <TextInput value={amount} onChangeText={setAmount} keyboardType="decimal-pad" style={styles.input} placeholder="0" placeholderTextColor={colors.textSecondary} />
          <Text style={styles.label}>{kind === 'transfer' ? 'From' : kind === 'owner_in' || kind === 'loan_in' ? 'Where did the money go?' : 'Where did the money come from?'}</Text>
          <View style={styles.pills}>
            {WHERE.map(([v, l]) => <Pill key={v} label={l} on={method === v} onPress={() => setMethod(v)} />)}
          </View>
          {kind === 'transfer' ? (
            <>
              <Text style={styles.label}>To</Text>
              <View style={styles.pills}>{WHERE.map(([v, l]) => <Pill key={v} label={l} on={to === v} onPress={() => setTo(v)} />)}</View>
              <Text style={styles.small}>Mobile money and bank are kept together in the books, so a move must be between cash and one of them.</Text>
            </>
          ) : null}
          {kind === 'loan_in' || kind === 'loan_out' ? (
            <>
              <Text style={styles.label}>Lender (optional)</Text>
              <TextInput value={party} onChangeText={setParty} style={styles.input} placeholder="e.g. Bank of Kigali, SACCO" placeholderTextColor={colors.textSecondary} />
            </>
          ) : null}
          <View style={styles.pills}><Text style={styles.label}>Date</Text><DateField label="Date" value={day} onChange={setDay} /></View>
          <Text style={styles.label}>Note (optional)</Text>
          <TextInput value={note} onChangeText={setNote} style={styles.input} />
          {msg ? <Text style={[styles.small, { color: msg.ok ? colors.success : colors.danger }]}>{msg.text}</Text> : null}
          <Button label="Save" onPress={save} loading={busy} />
        </Card>
      ) : null}

      {list ? (
        <Card padding="lg" style={{ gap: 4 }}>
          <View style={styles.pills}>
            <Text style={[styles.h, { flex: 1 }]}>Recorded</Text>
            {list.loans_owed ? <Text style={styles.small}>{`Loans still owed: ${formatCurrency(list.loans_owed, cur, exp)}`}</Text> : null}
          </View>
          {!list.items.length ? <Text style={styles.small}>Nothing recorded yet.</Text> : null}
          {list.items.map((m) => (
            <View key={m.id} style={styles.row}>
              <View style={{ flex: 1 }}>
                <Text style={styles.cell}>{m.label}{m.party ? `: ${m.party}` : ''}</Text>
                <Text style={styles.small}>{[m.movement_date, m.kind === 'transfer' ? `${m.from_method} → ${m.to_method}` : (m.from_method || m.to_method), m.note].filter(Boolean).join(' · ')}</Text>
              </View>
              <Text style={[styles.cell, { fontWeight: fontWeights.semibold }]}>{money(m.amount_cents)}</Text>
            </View>
          ))}
        </Card>
      ) : null}
    </ScrollView>
  );
}

function Pill({ label, on, onPress }: { label: string; on: boolean; onPress: () => void }) {
  return (
    <Pressable onPress={onPress} style={[styles.pill, on && styles.pillOn]}>
      <Text style={[styles.pillText, on && { color: '#fff' }]}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: colors.background },
  content: { padding: spacing.xl, gap: spacing.md, maxWidth: 900, width: '100%', alignSelf: 'center', paddingBottom: 60 } as object,
  title: { fontSize: fontSizes.xxl, fontWeight: fontWeights.bold, color: colors.text },
  sub: { fontWeight: fontWeights.semibold, fontSize: fontSizes.md, color: colors.text },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  option: { flexGrow: 1, flexBasis: 250, borderWidth: 1, borderColor: colors.border, borderRadius: 12, padding: spacing.md, gap: 4, backgroundColor: colors.surface },
  optionOn: { borderColor: colors.primary, borderWidth: 2, backgroundColor: '#F3FBF6' },
  optTitle: { fontSize: 15, fontWeight: fontWeights.semibold, color: colors.text },
  small: { fontSize: 12.5, color: colors.textSecondary, lineHeight: 18 },
  h: { fontSize: fontSizes.lg, fontWeight: fontWeights.semibold, color: colors.text },
  label: { fontSize: 13.5, fontWeight: fontWeights.medium, color: colors.text },
  input: { borderWidth: 1, borderColor: colors.border, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 9, fontSize: 15, color: colors.text, backgroundColor: colors.surface, outlineStyle: 'none' } as object,
  pills: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, alignItems: 'center' },
  pill: { paddingHorizontal: 12, paddingVertical: 7, borderRadius: 999, borderWidth: 1, borderColor: colors.border },
  pillOn: { backgroundColor: colors.text, borderColor: colors.text },
  pillText: { fontSize: 13.5, color: colors.text },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 8, borderBottomWidth: 1, borderColor: colors.border },
  cell: { fontSize: 14, color: colors.text },
});
