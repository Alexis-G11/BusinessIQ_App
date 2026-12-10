/**
 * Sales history: look up past sales. Recording a sale is in Sell (POS), uploading in Upload sales,
 * so this page only finds and opens sales, with filters by date, customer, product, payment and status.
 */
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useRouter } from 'expo-router';
import { Search, ShoppingCart, X } from 'lucide-react-native';
import { useBusiness } from '@/context/BusinessContext';
import { useContacts } from '@/hooks/useBusinessData';
import { backendRequest } from '@/lib/backend';
import { onDataChanged } from '@/lib/events';
import { formatCurrency } from '@/lib/format';
import { isoDay, makeRange, type RangeKey } from '@/lib/finance';
import { Card } from '@/components/ui/Card';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { SearchPicker } from '@/components/ui/SearchPicker';
import { RangeBar } from '@/components/finance/RangeBar';
import { EmptyState } from '@/components/ui/States';
import { PageTabs, SALES_TABS } from '@/components/nav/PageTabs';
import { itemsText } from '@/lib/saleText';
import { useLayout } from '@/hooks/useLayout';
import { colors, fontSizes, fontWeights, spacing } from '@/theme';

interface Row {
  id: string; reference: string | null; sale_date: string; status: string; customer_name: string | null;
  total_cents: number; amount_paid_cents: number; balance_cents: number; payment_status: string;
  items?: { name: string; quantity: number }[];
}
const METHODS: [string, string][] = [['', 'Any payment'], ['cash', 'Cash'], ['mobile_money', 'Mobile money'], ['card', 'Card'], ['bank', 'Bank'], ['credit', 'On credit']];
const STATUSES: [string, string][] = [['', 'Any'], ['paid', 'Paid'], ['partial', 'Part paid'], ['unpaid', 'Not paid'], ['refunded', 'Returned'], ['voided', 'Cancelled']];
const PAGE = 100;

export default function SalesHistoryScreen() {
  const router = useRouter();
  const { currentBusiness } = useBusiness();
  const { isPhone } = useLayout();
  const { data: customers } = useContacts('customer');
  const [rk, setRk] = useState<RangeKey>('last30');
  const [custom, setCustom] = useState({ from: isoDay(new Date(Date.now() - 29 * 86400000)), to: isoDay(new Date()) });
  const range = useMemo(() => makeRange(rk, custom), [rk, custom]);
  const [q, setQ] = useState('');
  const [customer, setCustomer] = useState<string | null>(null);
  const [product, setProduct] = useState<{ id: string; name: string } | null>(null);
  const [productQ, setProductQ] = useState('');
  const [found, setFound] = useState<{ id: string; name: string }[]>([]);
  const [method, setMethod] = useState('');
  const [status, setStatus] = useState('');
  const [rows, setRows] = useState<Row[] | null>(null);
  const [more, setMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const org = currentBusiness?.id;
  const cur = (currentBusiness?.currency ?? '').toUpperCase();
  const exp = currentBusiness?.currency_exponent ?? 2;
  const money = (c: number) => formatCurrency(c / 100, cur, exp);

  const params = useCallback((offset: number) => {
    const p = new URLSearchParams({ date_from: range.from, date_to: range.to, limit: String(PAGE), offset: String(offset) });
    if (q.trim()) p.set('q', q.trim());
    if (customer) p.set('customer_id', customer);
    if (product) p.set('product_id', product.id);
    if (method) p.set('method', method);
    if (['paid', 'partial', 'unpaid'].includes(status)) p.set('payment_status', status);
    if (['refunded', 'voided'].includes(status)) p.set('status', status);
    return p.toString();
  }, [range, q, customer, product, method, status]);

  const load = useCallback(async (append = false) => {
    if (!org) return;
    try {
      const got = await backendRequest<Row[]>(`/sales?${params(append ? rows?.length ?? 0 : 0)}`, { organizationId: org, fresh: true });
      setRows((r) => (append && r ? [...r, ...got] : got));
      setMore(got.length === PAGE);
      setError(null);
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not load sales.'); }
  }, [org, params, rows?.length]);
  useEffect(() => { const h = setTimeout(() => { void load(false); }, q ? 300 : 0); return () => clearTimeout(h); }, [org, params]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => onDataChanged(() => { void load(false); }), [load]);

  // Product filter: search the server, so it works with thousands of products.
  useEffect(() => {
    if (!org || productQ.trim().length < 2) { setFound([]); return; }
    const h = setTimeout(() => {
      backendRequest<{ items: { id: string; name: string }[] } | { id: string; name: string }[]>(
        `/products?q=${encodeURIComponent(productQ.trim())}&limit=8`, { organizationId: org })
        .then((r) => setFound(Array.isArray(r) ? r.slice(0, 8) : r.items.slice(0, 8))).catch(() => setFound([]));
    }, 250);
    return () => clearTimeout(h);
  }, [org, productQ]);

  const total = (rows ?? []).filter((r) => r.status === 'completed').reduce((s, r) => s + r.total_cents, 0);
  const anyFilter = q || customer || product || method || status;

  return (
    <ScrollView style={styles.page} contentContainerStyle={[styles.content, isPhone && { padding: spacing.md }]}>
      <PageTabs tabs={SALES_TABS} />
      <View>
        <Text style={styles.title}>Sales history</Text>
        <Text style={styles.sub}>
          {rows ? `${rows.length.toLocaleString()}${more ? '+' : ''} sales · ${money(total)}` : 'Loading…'} · {range.label}
        </Text>
      </View>

      <RangeBar value={rk} onChange={setRk} custom={custom} onCustom={setCustom} />
      <View style={styles.search}>
        <Search size={18} color={colors.textSecondary} />
        <TextInput value={q} onChangeText={setQ} placeholder="Find a sale: number, receipt or customer name"
          placeholderTextColor={colors.textSecondary} style={styles.searchInput} />
      </View>
      <View style={styles.filters}>
        <View style={{ flexGrow: 1, flexBasis: 220 }}>
          <SearchPicker label="Customer" value={customer} onChange={setCustomer} placeholder="Any customer" searchPlaceholder="Find a customer"
            items={(customers ?? []).map((c) => ({ key: c.id, label: c.name, detail: c.phone ?? undefined }))} />
        </View>
        <View style={{ flexGrow: 1, flexBasis: 220, gap: 4 }}>
          <Text style={styles.label}>Product</Text>
          {product ? (
            <Pressable onPress={() => { setProduct(null); setProductQ(''); }} style={[styles.search, { minHeight: 44 }]}>
              <Text style={[styles.cell, { flex: 1 }]} numberOfLines={1}>{product.name}</Text><X size={16} color={colors.textSecondary} />
            </Pressable>
          ) : (
            <View>
              <TextInput value={productQ} onChangeText={setProductQ} placeholder="Any product: type to find"
                placeholderTextColor={colors.textSecondary} style={[styles.search, styles.searchInput, { minHeight: 44 }]} />
              {found.map((p) => (
                <Pressable key={p.id} onPress={() => { setProduct(p); setFound([]); }} style={styles.found}>
                  <Text style={styles.cell}>{p.name}</Text>
                </Pressable>
              ))}
            </View>
          )}
        </View>
      </View>
      <View style={styles.filters}>
        <Chips options={METHODS} value={method} onChange={setMethod} />
        <Chips options={STATUSES} value={status} onChange={setStatus} />
        {anyFilter ? <Button label="Clear filters" variant="ghost" size="sm"
          onPress={() => { setQ(''); setCustomer(null); setProduct(null); setProductQ(''); setMethod(''); setStatus(''); }} /> : null}
      </View>
      {error ? <Text style={{ color: colors.danger }}>{error}</Text> : null}

      {rows && !rows.length ? (
        <Card><EmptyState title="No sales found" message={anyFilter ? 'Try fewer filters or a longer period.' : 'No sales in this period.'}
          icon={<ShoppingCart size={28} color={colors.textSecondary} />} /></Card>
      ) : (
        <Card padding="xs" style={{ padding: 0, overflow: 'hidden' }}>
          {(rows ?? []).map((s) => {
            const st = s.status !== 'completed' ? s.status : s.payment_status;
            const tone = st === 'paid' ? 'success' : st === 'partial' ? 'warning' : st === 'unpaid' ? 'danger' : 'neutral';
            const label = { paid: 'Paid', partial: 'Part paid', unpaid: 'Not paid', refunded: 'Returned', voided: 'Cancelled' }[st] ?? st;
            return (
              <Pressable key={s.id} onPress={() => router.push(`/(app)/sales/${s.id}` as never)}
                style={({ pressed }) => [styles.row, pressed && { backgroundColor: colors.surfaceAlt }]}>
                <View style={{ flex: 1, minWidth: 200 }}>
                  <Text style={styles.name} numberOfLines={1}>{s.customer_name ?? 'Walk-in customer'}</Text>
                  {s.items?.length ? <Text style={styles.items} numberOfLines={2}>{itemsText(s.items)}</Text> : null}
                  <Text style={styles.small}>{[s.sale_date, s.reference].filter(Boolean).join(' · ')}</Text>
                </View>
                <View style={{ alignItems: 'flex-end', gap: 3 }}>
                  <Text style={styles.amount}>{money(s.total_cents)}</Text>
                  {s.balance_cents > 0 && s.status === 'completed' ? <Text style={styles.small}>{`${money(s.balance_cents)} still owed`}</Text> : null}
                </View>
                <Badge label={label} tone={tone as never} />
              </Pressable>
            );
          })}
        </Card>
      )}
      {more ? <Button label="Show more sales" variant="outline" onPress={() => load(true)} /> : null}
    </ScrollView>
  );
}

function Chips({ options, value, onChange }: { options: [string, string][]; value: string; onChange: (v: string) => void }) {
  return (
    <View style={styles.chips}>
      {options.map(([k, l]) => (
        <Pressable key={k || 'any'} onPress={() => onChange(k)} style={[styles.chip, value === k && styles.chipOn]}>
          <Text style={[styles.chipText, value === k && { color: '#fff' }]}>{l}</Text>
        </Pressable>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: colors.background },
  content: { padding: spacing.xl, gap: spacing.md, paddingBottom: 60 } as object,
  title: { fontSize: fontSizes.xxl, fontWeight: fontWeights.bold, color: colors.text },
  sub: { fontWeight: fontWeights.semibold, fontSize: fontSizes.md, color: colors.text, marginTop: 4 },
  search: { flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border, borderRadius: 10, paddingHorizontal: 12, minHeight: 48 },
  searchInput: { flex: 1, fontSize: 15, color: colors.text, outlineStyle: 'none' } as object,
  filters: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.md, alignItems: 'flex-end' },
  label: { fontSize: 13.5, fontWeight: fontWeights.medium, color: colors.text },
  found: { paddingVertical: 9, paddingHorizontal: 12, backgroundColor: colors.surface, borderBottomWidth: 1, borderColor: colors.border },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  chip: { paddingHorizontal: 12, paddingVertical: 7, borderRadius: 999, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface },
  chipOn: { backgroundColor: colors.text, borderColor: colors.text },
  chipText: { fontSize: 13.5, color: colors.text },
  row: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: spacing.md, paddingVertical: 12, paddingHorizontal: spacing.lg, borderBottomWidth: 1, borderColor: colors.border },
  name: { fontSize: 15, fontWeight: fontWeights.semibold, color: colors.text },
  amount: { fontSize: 15, fontWeight: fontWeights.bold, color: colors.text },
  small: { fontSize: 12.5, color: colors.textSecondary },
  items: { fontSize: 13.5, color: colors.text, marginVertical: 2 },
  cell: { fontSize: 14, color: colors.text },
});
