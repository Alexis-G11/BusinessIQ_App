/** All stock: On hand, Pending (with the date), Alert me at, and the traffic light, for any number of products. */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { useRouter } from 'expo-router';
import { Search } from 'lucide-react-native';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { onDataChanged } from '@/lib/events';
import { formatCurrency } from '@/lib/format';
import { friendlyDate, qty, stockApi, type StockList, type StockRow } from '@/lib/stock';
import { ArrivalBadge, BLUE, Pill, StockBadge } from '@/components/stock/StockUi';
import { colors, fontSizes, fontWeights, spacing } from '@/theme';

type Show = 'all' | 'in' | 'low' | 'out' | 'pending';
const PAGE = 100;

export function AllStock({ org, currency, exponent, isPhone }: { org: string; currency: string; exponent: number; isPhone: boolean }) {
  const router = useRouter();
  const [show, setShow] = useState<Show>('all');
  const [q, setQ] = useState('');
  const [data, setData] = useState<StockList | null>(null);
  const [rows, setRows] = useState<StockRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const seq = useRef(0);

  const load = useCallback(async (fresh = false) => {
    const n = ++seq.current;
    try {
      const res = await stockApi.items(org, { show, q: q.trim() || undefined, limit: PAGE }, fresh);
      if (n !== seq.current) return;
      setData(res); setRows(res.items); setError(null);
    } catch (e) {
      if (n === seq.current) setError(e instanceof Error ? e.message : 'Could not load stock.');
    }
  }, [org, show, q]);

  useEffect(() => { const t = setTimeout(() => { void load(); }, q ? 300 : 0); return () => clearTimeout(t); }, [load, q]);
  useEffect(() => onDataChanged(() => { void load(true); }), [load]);
  useEffect(() => { const t = setInterval(() => { void load(true); }, 60000); return () => clearInterval(t); }, [load]);

  const more = async () => {
    setLoadingMore(true);
    try {
      const res = await stockApi.items(org, { show, q: q.trim() || undefined, limit: PAGE, offset: rows.length });
      setRows((r) => [...r, ...res.items]);
    } finally { setLoadingMore(false); }
  };

  const c = data?.counts;
  const money = (cents: number) => formatCurrency(cents / 100, currency.toUpperCase(), exponent);

  return (
    <View style={{ gap: spacing.md }}>
      <View style={styles.pills}>
        <Pill label={`All${c ? ` (${c.all.toLocaleString()})` : ''}`} active={show === 'all'} onPress={() => setShow('all')} />
        <Pill label={`In stock${c ? ` (${c.in.toLocaleString()})` : ''}`} active={show === 'in'} onPress={() => setShow('in')} />
        <Pill label={`Low${c ? ` (${c.low.toLocaleString()})` : ''}`} active={show === 'low'} onPress={() => setShow('low')} tone="orange" />
        <Pill label={`Out${c ? ` (${c.out.toLocaleString()})` : ''}`} active={show === 'out'} onPress={() => setShow('out')} tone="red" />
        <Pill label={`On the way${c ? ` (${c.pending.toLocaleString()})` : ''}`} active={show === 'pending'} onPress={() => setShow('pending')} />
      </View>
      {c ? <Text style={styles.small}>{`Your stock is worth ${money(c.value_cents)} at buying price.`}</Text> : null}

      <View style={styles.search}>
        <Search size={17} color={colors.textSecondary} />
        <TextInput value={q} onChangeText={setQ} placeholder="Find a product: name, SKU or scan a barcode"
          placeholderTextColor={colors.textSecondary} style={styles.searchInput} accessibilityLabel="Find a product" />
      </View>

      {error ? <Text style={styles.err}>{error}</Text> : null}

      <Card padding="xs" style={{ padding: 0, overflow: 'hidden' }}>
        {!isPhone ? (
          <View style={[styles.row, styles.head]}>
            <Text style={[styles.h, { flex: 3 }]}>Product</Text>
            <Text style={[styles.h, styles.num]}>On hand</Text>
            <Text style={[styles.h, { flex: 1.6 }]}>Pending</Text>
            <Text style={[styles.h, styles.num]}>Alert me at</Text>
            <Text style={[styles.h, { flex: 1.4 }]}>Status</Text>
          </View>
        ) : null}
        {rows.map((r) => (
          <Pressable key={r.product_id} onPress={() => router.push(`/(app)/stock/item?id=${r.product_id}` as never)}
            style={({ pressed }) => [isPhone ? styles.card : styles.row, pressed && { backgroundColor: colors.surfaceAlt }]}
            accessibilityRole="button" accessibilityLabel={`${r.name}, ${r.on_hand} on hand`}>
            {isPhone ? (
              <>
                <View style={styles.cardTop}>
                  <Text style={styles.name} numberOfLines={2}>{r.name}</Text>
                  <StockBadge status={r.status} />
                </View>
                <View style={styles.cardNums}>
                  <Text style={styles.cardNum}><Text style={styles.label}>On hand </Text>{qty(r.on_hand, r.unit)}</Text>
                  {r.pending ? <Text style={[styles.cardNum, { color: BLUE }]}>{`+${qty(r.pending, r.unit)} ${friendlyDate(r.next_arrival!)}`}</Text> : null}
                  <Text style={styles.cardNum}><Text style={styles.label}>Alert at </Text>{r.alert_at.toLocaleString()}</Text>
                </View>
              </>
            ) : (
              <>
                <View style={{ flex: 3 }}>
                  <Text style={styles.name} numberOfLines={1}>{r.name}</Text>
                  {r.category || r.sku ? <Text style={styles.small} numberOfLines={1}>{[r.category, r.sku].filter(Boolean).join(' · ')}</Text> : null}
                </View>
                <Text style={[styles.cell, styles.num, styles.strong]}>{qty(r.on_hand, r.unit)}</Text>
                <View style={{ flex: 1.6, gap: 3 }}>
                  {r.pending ? (
                    <>
                      <Text style={[styles.cell, { color: BLUE }]}>{`${qty(r.pending, r.unit)} · ${friendlyDate(r.next_arrival!)}`}</Text>
                      {r.arrival_status && r.arrival_status !== 'pending' ? <ArrivalBadge status={r.arrival_status} /> : null}
                    </>
                  ) : <Text style={[styles.cell, styles.muted]}>None</Text>}
                </View>
                <Text style={[styles.cell, styles.num]}>{r.alert_at.toLocaleString()}</Text>
                <View style={{ flex: 1.4 }}><StockBadge status={r.status} /></View>
              </>
            )}
          </Pressable>
        ))}
        {data && !rows.length ? <Text style={[styles.small, { padding: spacing.lg }]}>{q ? 'No product matches.' : 'Nothing here.'}</Text> : null}
      </Card>
      {data && rows.length < data.total ? (
        <Button label={`Show more (${(data.total - rows.length).toLocaleString()} left)`} variant="outline" loading={loadingMore} onPress={more} />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  pills: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  search: { flexDirection: 'row', alignItems: 'center', gap: 8, borderWidth: 1, borderColor: colors.border, borderRadius: 10, paddingHorizontal: 12, backgroundColor: colors.surface },
  searchInput: { flex: 1, paddingVertical: 11, fontSize: 15, color: colors.text, outlineStyle: 'none' } as object,
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, paddingHorizontal: spacing.lg, paddingVertical: 12, borderBottomWidth: 1, borderColor: colors.border },
  head: { paddingVertical: 10, backgroundColor: colors.surfaceAlt },
  h: { fontSize: 12.5, fontWeight: fontWeights.semibold, color: colors.textSecondary },
  num: { flex: 1.1, textAlign: 'right' },
  cell: { fontSize: 14.5, color: colors.text },
  strong: { fontWeight: fontWeights.semibold },
  muted: { color: colors.textSecondary },
  name: { fontSize: 15, fontWeight: fontWeights.semibold, color: colors.text, flexShrink: 1 },
  small: { fontSize: 12.5, color: colors.textSecondary },
  label: { color: colors.textSecondary, fontWeight: fontWeights.regular },
  card: { padding: spacing.md, borderBottomWidth: 1, borderColor: colors.border, gap: 8 },
  cardTop: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 },
  cardNums: { flexDirection: 'row', flexWrap: 'wrap', gap: 14 },
  cardNum: { fontSize: 14, color: colors.text, fontWeight: fontWeights.semibold },
  err: { color: colors.danger, fontSize: fontSizes.sm },
});
