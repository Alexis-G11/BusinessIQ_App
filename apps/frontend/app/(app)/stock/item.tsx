/** One product's stock: On hand, Pending, Alert me at, change the number (with a reason), and its history. */
import React, { useCallback, useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { ArrowLeft } from 'lucide-react-native';
import { useBusiness } from '@/context/BusinessContext';
import { useLayout } from '@/hooks/useLayout';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { createIdempotencyKey } from '@/lib/backend';
import { onDataChanged } from '@/lib/events';
import { qty, stockApi, whenText, type StockRow } from '@/lib/stock';
import { ArrivalBadge, BLUE, Pill, StockBadge } from '@/components/stock/StockUi';
import { colors, fontSizes, fontWeights, spacing } from '@/theme';

type Reason = 'damaged' | 'expired' | 'lost' | 'count_correction' | 'found';
const REASONS: { key: Reason; label: string; ask: string; sign: -1 | 1 | 0 }[] = [
  { key: 'damaged', label: 'Damaged', ask: 'How many were damaged?', sign: -1 },
  { key: 'expired', label: 'Expired', ask: 'How many expired?', sign: -1 },
  { key: 'lost', label: 'Lost', ask: 'How many are lost or missing?', sign: -1 },
  { key: 'count_correction', label: 'Count fix', ask: 'How many did you count on the shelf?', sign: 0 },
  { key: 'found', label: 'Found extra', ask: 'How many extra did you find?', sign: 1 },
];
const WHAT: Record<string, string> = {
  sale: 'Sold', purchase: 'Arrived / bought', adjustment: 'Changed by hand', return: 'Returned', opening_balance: 'Starting stock',
};
const REASON_WORD: Record<string, string> = { damaged: 'Damaged', expired: 'Expired', lost: 'Lost', count_correction: 'Count fix', found: 'Found extra', other: 'Other' };

type Move = Awaited<ReturnType<typeof stockApi.history>>[number];

export default function StockItemScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const { currentBusiness } = useBusiness();
  const { isPhone } = useLayout();
  const [row, setRow] = useState<StockRow | null>(null);
  const [moves, setMoves] = useState<Move[]>([]);
  const [alertAt, setAlertAt] = useState('');
  const [reason, setReason] = useState<Reason | null>(null);
  const [n, setN] = useState('');
  const [note, setNote] = useState('');
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const org = currentBusiness?.id;

  const load = useCallback(async () => {
    if (!org || !id) return;
    const [list, hist] = await Promise.all([stockApi.items(org, { product_id: id, limit: 1 }, true), stockApi.history(org, id)]);
    const r = list.items[0] ?? null;
    setRow(r); setMoves(hist);
    if (r) setAlertAt(String(r.alert_at));
  }, [org, id]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => onDataChanged(() => { void load(); }), [load]);

  if (!row || !org) return <View style={styles.page} />;
  const r = REASONS.find((x) => x.key === reason);
  const v = parseInt(n.replace(/[^0-9]/g, ''), 10);
  const after = r ? (r.sign === 0 ? v : row.on_hand + r.sign * v) : NaN;

  const saveChange = async () => {
    if (!r || !(v >= 0) || n === '') return;
    setBusy('change'); setMsg(null);
    try {
      await stockApi.adjust(org, {
        product_id: row.product_id, reason: r.key, note: note.trim() || null,
        ...(r.sign === 0 ? { counted_quantity: v } : { quantity_change: r.sign * v }),
      }, createIdempotencyKey());
      setMsg({ ok: true, text: `Saved. On hand is now ${qty(after, row.unit)}.` });
      setReason(null); setN(''); setNote('');
      await load();
    } catch (e) { setMsg({ ok: false, text: e instanceof Error ? e.message : 'Could not save.' }); }
    finally { setBusy(null); }
  };
  const saveAlert = async () => {
    const a = parseInt(alertAt.replace(/[^0-9]/g, ''), 10);
    if (!(a >= 0)) return;
    setBusy('alert'); setMsg(null);
    try { await stockApi.setAlertAt(org, row.product_id, a); setMsg({ ok: true, text: `You'll be alerted when ${row.name} reaches ${a.toLocaleString()}.` }); await load(); }
    catch (e) { setMsg({ ok: false, text: e instanceof Error ? e.message : 'Could not save.' }); }
    finally { setBusy(null); }
  };

  return (
    <ScrollView style={styles.page} contentContainerStyle={[styles.content, isPhone && { padding: spacing.md }]}>
      <Pressable onPress={() => (router.canGoBack() ? router.back() : router.replace('/(app)/stock?tab=all' as never))} style={styles.back} accessibilityRole="link">
        <ArrowLeft size={16} color={colors.primary} /><Text style={styles.link}>Stock</Text>
      </Pressable>
      <View style={styles.titleRow}>
        <Text style={styles.title}>{row.name}</Text>
        <StockBadge status={row.status} />
      </View>

      <View style={styles.tiles}>
        <Card padding="lg" style={styles.tile}>
          <Text style={styles.tileLabel}>On hand</Text>
          <Text style={styles.tileBig}>{qty(row.on_hand, row.unit)}</Text>
          <Text style={styles.small}>Ready to sell</Text>
        </Card>
        <Card padding="lg" style={styles.tile}>
          <Text style={styles.tileLabel}>Pending</Text>
          <Text style={[styles.tileBig, { color: row.pending ? BLUE : colors.textSecondary }]}>{row.pending ? qty(row.pending, row.unit) : 'None'}</Text>
          {row.pending ? (
            <View style={styles.inline}>
              <Text style={styles.small}>{`Expected ${whenText(row.next_arrival!)}`}</Text>
              {row.arrival_status && row.arrival_status !== 'pending' ? <ArrivalBadge status={row.arrival_status} /> : null}
            </View>
          ) : <Text style={styles.small}>Nothing ordered</Text>}
          {row.pending ? <Pressable onPress={() => router.push(`/(app)/stock?tab=buy` as never)}><Text style={styles.link}>See in Buy more</Text></Pressable> : null}
        </Card>
        <Card padding="lg" style={styles.tile}>
          <Text style={styles.tileLabel}>Alert me at</Text>
          <View style={styles.inline}>
            <TextInput value={alertAt} onChangeText={setAlertAt} keyboardType="number-pad" style={[styles.input, { width: 100 }]} accessibilityLabel="Alert me at" />
            <Button label="Save" size="sm" variant="outline" loading={busy === 'alert'} disabled={alertAt === String(row.alert_at)} onPress={saveAlert} />
          </View>
          <Text style={styles.small}>Shows as Low stock at this number or below</Text>
        </Card>
      </View>

      {msg ? <Text style={[styles.msg, { color: msg.ok ? colors.success : colors.danger }]}>{msg.text}</Text> : null}

      <Card padding="lg" style={{ gap: spacing.sm }}>
        <Text style={styles.h}>Change the number</Text>
        <Text style={styles.small}>Sales and deliveries change stock by themselves. Use this only when something else happened. Choose why:</Text>
        <View style={styles.inline}>
          {REASONS.map((x) => <Pill key={x.key} label={x.label} active={reason === x.key} onPress={() => { setReason(x.key); setN(''); }} />)}
        </View>
        {r ? (
          <View style={{ gap: 8 }}>
            <Text style={styles.ask}>{r.ask}</Text>
            <View style={styles.inline}>
              <TextInput value={n} onChangeText={setN} keyboardType="number-pad" autoFocus style={[styles.input, { width: 120 }]} accessibilityLabel={r.ask} />
              {n !== '' && Number.isFinite(after) ? (
                <Text style={[styles.small, after < 0 && { color: colors.danger }]}>
                  {after < 0 ? `You only have ${qty(row.on_hand, row.unit)}.` : `On hand will be ${qty(after, row.unit)} (now ${row.on_hand.toLocaleString()}).`}
                </Text>
              ) : null}
            </View>
            <TextInput value={note} onChangeText={setNote} placeholder="Note (optional)" placeholderTextColor={colors.textSecondary} style={styles.input} />
            <View style={styles.inline}>
              <Button label="Save" loading={busy === 'change'} disabled={n === '' || !(after >= 0) || (r.sign === 0 && after === row.on_hand)} onPress={saveChange} />
              <Button label="Cancel" variant="ghost" onPress={() => setReason(null)} />
            </View>
          </View>
        ) : null}
      </Card>

      <Card padding="lg" style={{ gap: 4 }}>
        <Text style={styles.h}>Stock history</Text>
        {!moves.length ? <Text style={styles.small}>Nothing yet.</Text> : null}
        {moves.map((m) => (
          <View key={m.id} style={styles.move}>
            <View style={{ flex: 1 }}>
              <Text style={styles.moveWhat}>{m.movement_type === 'adjustment' && m.reason ? REASON_WORD[m.reason] ?? 'Changed by hand' : WHAT[m.movement_type] ?? m.movement_type}</Text>
              <Text style={styles.small}>{new Date(`${m.created_at}Z`).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}{m.note ? ` · ${m.note}` : ''}</Text>
            </View>
            <Text style={[styles.change, { color: m.quantity_change > 0 ? colors.success : colors.danger }]}>
              {`${m.quantity_change > 0 ? '+' : ''}${m.quantity_change.toLocaleString()}`}
            </Text>
            <Text style={styles.afterText}>{`${m.resulting_quantity.toLocaleString()} left`}</Text>
          </View>
        ))}
      </Card>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: colors.background },
  content: { padding: spacing.xl, gap: spacing.md, maxWidth: 900, width: '100%', alignSelf: 'center', paddingBottom: 60 } as object,
  back: { flexDirection: 'row', alignItems: 'center', gap: 6, alignSelf: 'flex-start' },
  link: { color: colors.primary, fontSize: 14, fontWeight: fontWeights.semibold },
  titleRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: spacing.md },
  title: { fontSize: fontSizes.xxl, fontWeight: fontWeights.bold, color: colors.text, flexShrink: 1 },
  tiles: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.md },
  tile: { flexGrow: 1, flexBasis: 220, gap: 6 },
  tileLabel: { fontSize: 13, color: colors.textSecondary, fontWeight: fontWeights.medium },
  tileBig: { fontSize: 26, fontWeight: fontWeights.bold, color: colors.text },
  small: { fontSize: 13, color: colors.textSecondary, lineHeight: 18 },
  inline: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 },
  input: { borderWidth: 1, borderColor: colors.border, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 9, fontSize: 15, color: colors.text, backgroundColor: colors.surface, outlineStyle: 'none' } as object,
  msg: { fontSize: fontSizes.md, fontWeight: fontWeights.semibold },
  h: { fontSize: fontSizes.lg, fontWeight: fontWeights.semibold, color: colors.text },
  ask: { fontSize: fontSizes.md, color: colors.text, fontWeight: fontWeights.medium },
  move: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, paddingVertical: 9, borderBottomWidth: 1, borderColor: colors.border },
  moveWhat: { fontSize: 14.5, color: colors.text, fontWeight: fontWeights.medium },
  change: { fontSize: 15, fontWeight: fontWeights.bold, width: 70, textAlign: 'right' },
  afterText: { fontSize: 13, color: colors.textSecondary, width: 80, textAlign: 'right' },
});
