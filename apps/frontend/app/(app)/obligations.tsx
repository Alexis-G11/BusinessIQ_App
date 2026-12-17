/** Financial Obligations: money customers owe you and money you owe suppliers, in one place. */
import React, { useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { ArrowDownLeft, ArrowUpRight } from 'lucide-react-native';
import { useBusiness } from '@/context/BusinessContext';
import { onDataChanged } from '@/lib/events';
import { formatCurrency } from '@/lib/format';
import { owedApi } from '@/lib/finance';
import { OwedScreen } from '@/components/finance/OwedScreen';
import { colors, fontWeights, spacing } from '@/theme';

type Tab = 'receivables' | 'payables';
interface Side { total: number; overdue: number; due7: number }

export default function ObligationsScreen() {
  const params = useLocalSearchParams<{ tab?: string }>();
  const router = useRouter();
  const { currentBusiness } = useBusiness();
  const tab: Tab = params.tab === 'payables' ? 'payables' : 'receivables';
  const [sides, setSides] = useState<Record<Tab, Side | null>>({ receivables: null, payables: null });
  const org = currentBusiness?.id;
  const cur = (currentBusiness?.currency ?? '').toUpperCase();
  const exp = currentBusiness?.currency_exponent ?? 2;
  const money = (c: number) => formatCurrency(c / 100, cur, exp);

  useEffect(() => {
    if (!org) return;
    const load = () => (['receivables', 'payables'] as Tab[]).forEach((w) =>
      owedApi.register(org, w, {}, true).then((r) => setSides((s) => ({
        ...s, [w]: { total: r.summary.total_cents, overdue: r.summary.overdue_cents, due7: r.summary.due_7_cents },
      }))).catch(() => undefined));
    load();
    return onDataChanged(load);
  }, [org]);

  const head = (
    <View style={{ gap: spacing.sm }}>
      <Text style={styles.title}>Financial Obligations</Text>
      <Text style={styles.sub}>Who owes you, who you owe, and what is late, in one place.</Text>
      <View style={styles.row}>
        {(['receivables', 'payables'] as Tab[]).map((w) => {
          const s = sides[w];
          const on = tab === w;
          const Icon = w === 'receivables' ? ArrowDownLeft : ArrowUpRight;
          return (
            <Pressable key={w} onPress={() => router.setParams({ tab: w } as never)} accessibilityRole="tab"
              accessibilityState={{ selected: on }} style={[styles.side, on && styles.sideOn]}>
              <View style={styles.inline}>
                <Icon size={18} color={on ? colors.primary : colors.textSecondary} />
                <Text style={styles.sideTitle}>{w === 'receivables' ? 'Money owed to you' : 'Money you owe'}</Text>
              </View>
              <Text style={styles.big}>{s ? money(s.total) : '…'}</Text>
              {s ? (
                <Text style={[styles.small, s.overdue > 0 && { color: '#B42318' }]}>
                  {s.overdue > 0 ? `${money(s.overdue)} overdue` : 'Nothing overdue'}
                  {s.due7 > 0 ? ` · ${money(s.due7)} due in the next 7 days` : ''}
                </Text>
              ) : null}
            </Pressable>
          );
        })}
      </View>
    </View>
  );
  return <OwedScreen key={tab} which={tab} top={head} />;
}

const styles = StyleSheet.create({
  title: { fontSize: 26, fontWeight: fontWeights.bold, color: colors.text },
  sub: { fontWeight: fontWeights.semibold, fontSize: 15, color: colors.text },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  side: { flexGrow: 1, flexBasis: 260, borderWidth: 1, borderColor: colors.border, borderRadius: 12, padding: spacing.md, gap: 4, backgroundColor: colors.surface },
  sideOn: { borderColor: colors.primary, borderWidth: 2, backgroundColor: '#F3FBF6' },
  inline: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  sideTitle: { fontSize: 15, fontWeight: fontWeights.semibold, color: colors.text },
  big: { fontSize: 24, fontWeight: fontWeights.bold, color: colors.text },
  small: { fontSize: 13, color: colors.textSecondary },
});
