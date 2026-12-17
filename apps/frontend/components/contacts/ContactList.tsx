/** Customers or suppliers, one under the other: name, what is owed, and a plain status. Tap opens the profile. */
import React, { useCallback, useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useRouter } from 'expo-router';
import { ChevronRight, Plus, Search, Users } from 'lucide-react-native';
import { useBusiness } from '@/context/BusinessContext';
import { useLayout } from '@/hooks/useLayout';
import { backendRequest } from '@/lib/backend';
import { onDataChanged } from '@/lib/events';
import { formatCurrency } from '@/lib/format';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/States';
import { CONTACT_TABS, PageTabs } from '@/components/nav/PageTabs';
import { colors, fontSizes, fontWeights, spacing } from '@/theme';

export interface ContactRow {
  id: string; name: string; phone: string | null; email: string | null; owed_cents: number; overdue_cents: number;
  open_count: number; last_date: string | null; status: 'paid' | 'partial' | 'owes' | 'overdue';
}
export const CONTACT_STATUS: Record<ContactRow['status'], { label: string; fg: string; bg: string }> = {
  paid: { label: 'Paid', fg: '#067647', bg: '#ECFDF3' },
  partial: { label: 'Partly paid', fg: '#B54708', bg: '#FFFAEB' },
  owes: { label: 'Not paid yet', fg: '#344054', bg: '#F2F4F7' },
  overdue: { label: 'Overdue', fg: '#B42318', bg: '#FEF3F2' },
};

export function ContactList({ kind }: { kind: 'customer' | 'supplier' }) {
  const router = useRouter();
  const { currentBusiness } = useBusiness();
  const { isPhone } = useLayout();
  const [q, setQ] = useState('');
  const [rows, setRows] = useState<ContactRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const org = currentBusiness?.id;
  const cur = (currentBusiness?.currency ?? '').toUpperCase();
  const exp = currentBusiness?.currency_exponent ?? 2;
  const money = (c: number) => formatCurrency(c / 100, cur, exp);
  const customers = kind === 'customer';

  const load = useCallback(() => {
    if (!org) return;
    backendRequest<{ items: ContactRow[] }>(`/${customers ? 'customers' : 'suppliers'}/balances${q.trim() ? `?q=${encodeURIComponent(q.trim())}` : ''}`,
      { organizationId: org, fresh: true })
      .then((r) => { setRows(r.items); setError(null); })
      .catch((e) => setError(e instanceof Error ? e.message : 'Could not load the list.'));
  }, [org, q, customers]);
  useEffect(() => { const h = setTimeout(load, q ? 300 : 0); return () => clearTimeout(h); }, [load, q]);
  useEffect(() => onDataChanged(load), [load]);

  const total = (rows ?? []).reduce((s, r) => s + r.owed_cents, 0);
  const late = (rows ?? []).filter((r) => r.status === 'overdue').length;

  return (
    <ScrollView style={styles.page} contentContainerStyle={[styles.content, isPhone && { padding: spacing.md }]}>
      <PageTabs tabs={CONTACT_TABS} />
      <View style={styles.head}>
        <View style={{ flex: 1, minWidth: 220 }}>
          <Text style={styles.title}>{customers ? 'Customers' : 'Suppliers'}</Text>
          <Text style={styles.sub}>
            {rows ? `${rows.length.toLocaleString()} ${customers ? 'customers' : 'suppliers'}` : 'Loading…'}
            {total > 0 ? ` · ${money(total)} ${customers ? 'owed to you' : 'you owe'}` : ''}
            {late ? ` · ${late} overdue` : ''}
          </Text>
        </View>
        <Button label={customers ? 'Add customer' : 'Add supplier'} leftIcon={<Plus size={18} color="#fff" />}
          onPress={() => router.push(`/(app)/${customers ? 'customers' : 'suppliers'}/new` as never)} />
      </View>
      <View style={styles.search}>
        <Search size={18} color={colors.textSecondary} />
        <TextInput value={q} onChangeText={setQ} placeholder={`Find a ${kind}: name or phone`} placeholderTextColor={colors.textSecondary} style={styles.input} />
      </View>
      {error ? <Text style={{ color: colors.danger }}>{error}</Text> : null}
      {rows && !rows.length ? (
        <Card><EmptyState title={q ? 'Nobody found' : `No ${kind}s yet`} message={q ? 'Try another name or number.' : `Add your ${kind}s so you can track what is owed.`}
          icon={<Users size={28} color={colors.textSecondary} />} /></Card>
      ) : (
        <Card padding="xs" style={{ padding: 0, overflow: 'hidden' }}>
          <View style={[styles.row, styles.headRow]}>
            <Text style={[styles.colHead, { flex: 1 }]}>{customers ? 'Customer' : 'Supplier'}</Text>
            <Text style={[styles.colHead, styles.amountCol]}>{customers ? 'Owes you' : 'You owe'}</Text>
            <Text style={[styles.colHead, styles.statusCol]}>Status</Text>
            <View style={{ width: 18 }} />
          </View>
          {(rows ?? []).map((r) => {
            const st = CONTACT_STATUS[r.status];
            return (
              <Pressable key={r.id} onPress={() => router.push(`/(app)/contact?kind=${kind}&id=${r.id}` as never)}
                style={({ pressed }) => [styles.row, pressed && { backgroundColor: colors.surfaceAlt }]} accessibilityRole="button">
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text style={styles.name} numberOfLines={1}>{r.name}</Text>
                  <Text style={styles.small} numberOfLines={1}>{[r.phone, r.email].filter(Boolean).join(' · ') || 'No phone yet'}</Text>
                </View>
                <View style={styles.amountCol}>
                  <Text style={[styles.amount, r.owed_cents === 0 && { color: colors.textSecondary }]}>{money(r.owed_cents)}</Text>
                  {r.overdue_cents > 0 ? <Text style={[styles.small, { color: '#B42318' }]}>{`${money(r.overdue_cents)} late`}</Text> : null}
                </View>
                <View style={styles.statusCol}>
                  <View style={[styles.badge, { backgroundColor: st.bg }]}><Text style={[styles.badgeText, { color: st.fg }]}>{st.label}</Text></View>
                </View>
                <ChevronRight size={18} color={colors.textSecondary} />
              </Pressable>
            );
          })}
        </Card>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: colors.background },
  content: { padding: spacing.xl, gap: spacing.md, maxWidth: 1000, width: '100%', alignSelf: 'center', paddingBottom: 60 } as object,
  head: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-end', gap: spacing.sm },
  title: { fontSize: fontSizes.xxl, fontWeight: fontWeights.bold, color: colors.text },
  sub: { fontWeight: fontWeights.semibold, fontSize: fontSizes.md, color: colors.text, marginTop: 4 },
  search: { flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border, borderRadius: 10, paddingHorizontal: 12, minHeight: 48 },
  input: { flex: 1, fontSize: 15, color: colors.text, outlineStyle: 'none' } as object,
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, paddingVertical: 12, paddingHorizontal: spacing.lg, borderBottomWidth: 1, borderColor: colors.border },
  headRow: { backgroundColor: colors.surfaceAlt, paddingVertical: 8 },
  colHead: { fontSize: 12.5, fontWeight: fontWeights.semibold, color: colors.textSecondary },
  amountCol: { width: 140, alignItems: 'flex-end', textAlign: 'right' } as object,
  statusCol: { width: 110, alignItems: 'flex-start' },
  name: { fontSize: 15, fontWeight: fontWeights.semibold, color: colors.text },
  small: { fontSize: 12.5, color: colors.textSecondary },
  amount: { fontSize: 15, fontWeight: fontWeights.bold, color: colors.text },
  badge: { paddingHorizontal: 9, paddingVertical: 3, borderRadius: 999 },
  badgeText: { fontSize: 12, fontWeight: fontWeights.semibold },
});
