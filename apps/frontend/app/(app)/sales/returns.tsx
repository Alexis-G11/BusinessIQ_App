/**
 * Returns: a customer brings goods back, today or weeks later. Find the sale by receipt number, customer, phone or
 * product, record what came back and how the customer is paid back. Every return recorded is listed below.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useRouter } from 'expo-router';
import { RotateCcw, Search, X } from 'lucide-react-native';
import { useBusiness } from '@/context/BusinessContext';
import { backendRequest } from '@/lib/backend';
import { emitDataChanged } from '@/lib/events';
import { formatCurrency } from '@/lib/format';
import { itemsText } from '@/lib/saleText';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { ReturnGoods } from '@/components/finance/ReturnGoods';
import { PageTabs, SALES_TABS } from '@/components/nav/PageTabs';
import { useLayout } from '@/hooks/useLayout';
import { colors, fontSizes, fontWeights, spacing } from '@/theme';

interface SaleRow {
  id: string; reference: string | null; receipt_number?: string | null; invoice_number?: string | null; sale_date: string;
  status: string; customer_name: string | null; total_cents: number; balance_cents: number; notes?: string | null;
  items?: { name: string; quantity: number }[];
}

export default function ReturnsScreen() {
  const router = useRouter();
  const { currentBusiness } = useBusiness();
  const { isPhone } = useLayout();
  const org = currentBusiness?.id;
  const cur = (currentBusiness?.currency ?? '').toUpperCase();
  const exp = currentBusiness?.currency_exponent ?? 2;
  const money = (c: number) => formatCurrency(c / 100, cur, exp);
  const [q, setQ] = useState('');
  const [query, setQuery] = useState('');
  const [sales, setSales] = useState<SaleRow[] | null>(null);
  const [returns, setReturns] = useState<SaleRow[] | null>(null);
  const [picked, setPicked] = useState<SaleRow | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => { const t = setTimeout(() => setQuery(q.trim()), 300); return () => clearTimeout(t); }, [q]);

  const loadSales = useCallback(async () => {
    if (!org) return;
    try {
      const qs = new URLSearchParams({ status: 'completed', limit: query ? '50' : '20', with_customer: 'false' });
      if (query) qs.set('q', query);
      setSales(await backendRequest<SaleRow[]>(`/sales?${qs.toString()}`, { organizationId: org, fresh: true }));
      setError(null);
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not load sales.'); }
  }, [org, query]);
  const loadReturns = useCallback(async () => {
    if (!org) return;
    try { setReturns(await backendRequest<SaleRow[]>('/sales?status=refunded&limit=100', { organizationId: org, fresh: true })); }
    catch { setReturns([]); }
  }, [org]);
  useEffect(() => { void loadSales(); }, [loadSales]);
  useEffect(() => { void loadReturns(); }, [loadReturns]);

  const number = (s: SaleRow) => s.receipt_number || s.invoice_number || s.reference || 'Sale';

  return (
    <ScrollView style={styles.page} contentContainerStyle={[styles.content, isPhone && { padding: spacing.md }]}>
      <PageTabs tabs={SALES_TABS} />
      <View style={{ gap: 4 }}>
        <Text style={styles.title}>Returns</Text>
        <Text style={styles.subtitle}>A customer brought something back? Find the sale, from any day, and record what came back.</Text>
      </View>

      {done ? (
        <Card padding="md" style={{ backgroundColor: '#ECFDF3', flexDirection: 'row', alignItems: 'center', gap: 10 }}>
          <Text style={[styles.cell, { flex: 1, color: '#067647', fontWeight: fontWeights.semibold }]}>{done}</Text>
          <Pressable onPress={() => setDone(null)} accessibilityLabel="Close"><X size={16} color="#067647" /></Pressable>
        </Card>
      ) : null}

      <Card padding="lg" style={{ gap: spacing.sm }}>
        <Text style={styles.h}>1. Find the sale</Text>
        <View style={styles.searchBox}>
          <Search size={18} color={colors.textSecondary} />
          <TextInput value={q} onChangeText={setQ} placeholder="Receipt number, customer name or phone, or product"
            placeholderTextColor={colors.textSecondary} style={styles.searchInput} autoFocus accessibilityLabel="Find the sale" />
          {q ? <Pressable onPress={() => setQ('')} accessibilityLabel="Clear"><X size={16} color={colors.textSecondary} /></Pressable> : null}
        </View>
        <Text style={styles.small}>{query ? 'Sales that match:' : 'Latest sales. Type to find an older one: the receipt number is on the paper the customer brings.'}</Text>
        {error ? <Text style={{ color: colors.danger }}>{error}</Text> : null}
        {sales && !sales.length ? <Text style={styles.small}>No sale found. Check the receipt number, or try the customer's name or a product.</Text> : null}
        {(sales ?? []).map((s) => (
          <View key={s.id} style={styles.row}>
            <View style={{ flex: 1, minWidth: 180 }}>
              <Text style={styles.name} numberOfLines={2}>{itemsText(s.items, 4) || number(s)}</Text>
              <Text style={styles.small}>{`${number(s)} · ${s.sale_date}${s.customer_name ? ` · ${s.customer_name}` : ''}`}</Text>
            </View>
            <Text style={styles.amount}>{money(s.total_cents)}</Text>
            <Button label="Record a return" size="sm" variant="outline" onPress={() => setPicked(s)} leftIcon={<RotateCcw size={14} color={colors.text} />} />
          </View>
        ))}
        <Text style={styles.small}>2. Then choose what came back, how many, and how the customer is paid back. Stock goes back on the shelf if you say so.</Text>
      </Card>

      <Card padding="lg" style={{ gap: 4 }}>
        <Text style={styles.h}>{`Returns recorded${returns?.length ? ` (${returns.length})` : ''}`}</Text>
        {returns && !returns.length ? <Text style={styles.small}>No returns yet.</Text> : null}
        {(returns ?? []).map((r) => (
          <View key={r.id} style={styles.row}>
            <View style={{ flex: 1, minWidth: 180 }}>
              <Text style={styles.name} numberOfLines={2}>{itemsText(r.items, 4) || r.reference}</Text>
              <Text style={styles.small}>{`${r.reference} · ${r.sale_date}${r.customer_name ? ` · ${r.customer_name}` : ''}${r.notes ? ` · ${r.notes}` : ''}`}</Text>
            </View>
            <Text style={[styles.amount, { color: '#B42318' }]}>{`− ${money(r.total_cents)}`}</Text>
          </View>
        ))}
      </Card>

      {picked && org ? (
        <ReturnGoods org={org} saleId={picked.id} owed={picked.balance_cents} money={money} onClose={() => setPicked(null)}
          onDone={(ref) => {
            setDone(`Return ${ref} recorded for ${number(picked)}. Stock, money and reports are updated.`);
            setPicked(null);
            emitDataChanged('sales');
            void loadSales(); void loadReturns();
          }} />
      ) : null}
      <Button label="Open Sales history" variant="ghost" onPress={() => router.push('/(app)/sales' as never)} />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: colors.background },
  content: { padding: spacing.xl, gap: spacing.md, maxWidth: 1000, width: '100%', alignSelf: 'center', paddingBottom: 60 } as object,
  title: { fontSize: fontSizes.xxl, fontWeight: fontWeights.bold, color: colors.text },
  subtitle: { fontSize: fontSizes.md, fontWeight: fontWeights.semibold, color: colors.text },
  h: { fontSize: 16, fontWeight: fontWeights.semibold, color: colors.text },
  small: { fontSize: 12.5, color: colors.textSecondary },
  cell: { fontSize: 14, color: colors.text },
  name: { fontSize: 14.5, fontWeight: fontWeights.semibold, color: colors.text },
  amount: { fontSize: 14, fontWeight: fontWeights.semibold, color: colors.text, minWidth: 96, textAlign: 'right' },
  row: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 10, paddingVertical: 10, borderTopWidth: 1, borderColor: colors.border },
  searchBox: { flexDirection: 'row', alignItems: 'center', gap: 8, borderWidth: 1, borderColor: colors.border, borderRadius: 12, paddingHorizontal: 12, backgroundColor: colors.surface },
  searchInput: { flex: 1, paddingVertical: 12, fontSize: 15, color: colors.text, outlineStyle: 'none' } as object,
});
