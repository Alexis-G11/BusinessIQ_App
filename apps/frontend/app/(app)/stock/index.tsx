/** Stock: three tabs. Running low (what to buy), Buy more (what is on the way), All stock. */
import React, { useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { Lock } from 'lucide-react-native';
import { useBusiness } from '@/context/BusinessContext';
import { useLayout } from '@/hooks/useLayout';
import { usePlan } from '@/lib/plans';
import { onDataChanged } from '@/lib/events';
import { stockApi } from '@/lib/stock';
import { AllStock } from '@/components/stock/AllStock';
import { BuyMore } from '@/components/stock/BuyMore';
import { RunningLow } from '@/components/stock/RunningLow';
import { colors, fontSizes, fontWeights, spacing } from '@/theme';

type Tab = 'low' | 'buy' | 'all';

export default function StockScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ tab?: string; when?: string; item?: string }>();
  const { currentBusiness } = useBusiness();
  const { isPhone } = useLayout();
  const { has } = usePlan(currentBusiness?.id);
  const canLow = has('stock_alerts');
  const canBuy = has('purchases');
  const asked = (params.tab as Tab) || undefined;
  const [tab, setTab] = useState<Tab>(asked ?? (canLow ? 'low' : 'all'));
  const [badges, setBadges] = useState<{ low: number; due: number }>({ low: 0, due: 0 });

  useEffect(() => { if (asked) setTab(asked); }, [asked, params.item, params.when]);
  useEffect(() => {
    if (!currentBusiness) return;
    const load = () => stockApi.notifications(currentBusiness.id, true).then((n) => {
      setBadges({ low: n.out + n.low, due: n.due_today + n.overdue });
    }).catch(() => undefined);
    void load();
    return onDataChanged(() => { void load(); });
  }, [currentBusiness]);

  if (!currentBusiness) return null;
  const org = currentBusiness.id;
  const currency = currentBusiness.currency ?? '';
  const exponent = currentBusiness.currency_exponent ?? 2;

  const go = (t: Tab) => { setTab(t); router.setParams({ tab: t, item: '', when: '' } as never); };
  const tabs: { key: Tab; label: string; badge?: number; locked: boolean }[] = [
    { key: 'low', label: 'Running low', badge: badges.low, locked: !canLow },
    { key: 'buy', label: 'Buy more', badge: badges.due, locked: !canBuy },
    { key: 'all', label: 'All stock', locked: false },
  ];
  const current = tabs.find((t) => t.key === tab)!;

  return (
    <ScrollView style={styles.page} contentContainerStyle={[styles.content, isPhone && { padding: spacing.md }]}>
      <Text style={styles.title}>Stock</Text>
      <Text style={styles.sub}>What you have, what is on the way, and what to buy.</Text>

      <View style={styles.tabs} accessibilityRole="tablist">
        {tabs.map((t) => (
          <Pressable key={t.key} onPress={() => go(t.key)} accessibilityRole="tab" accessibilityState={{ selected: tab === t.key }}
            style={[styles.tab, tab === t.key && styles.tabOn]}>
            {t.locked ? <Lock size={13} color={tab === t.key ? colors.text : colors.textSecondary} /> : null}
            <Text style={[styles.tabText, tab === t.key && styles.tabTextOn]}>{t.label}</Text>
            {t.badge ? (
              <View style={[styles.count, t.key === 'buy' && { backgroundColor: '#F97316' }]}>
                <Text style={styles.countText}>{t.badge > 99 ? '99+' : t.badge}</Text>
              </View>
            ) : null}
          </Pressable>
        ))}
      </View>

      {current.locked ? (
        <View style={styles.locked}>
          <Text style={styles.lockedTitle}>{tab === 'low' ? 'Running low and email alerts' : 'Ordering and pending arrivals'} are not in your plan</Text>
          <Text style={styles.sub}>All stock is in your plan.</Text>
          <Pressable onPress={() => router.push('/(app)/billing' as never)}><Text style={styles.link}>See plans</Text></Pressable>
        </View>
      ) : tab === 'low' ? <RunningLow org={org} canOrder={canBuy} />
        : tab === 'buy' ? <BuyMore org={org} currency={currency} exponent={exponent}
            initialWhen={(params.when as never) || (params.item ? 'all' : undefined)} highlight={params.item || undefined} />
        : <AllStock org={org} currency={currency} exponent={exponent} isPhone={isPhone} />}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: colors.background },
  content: { padding: spacing.xl, gap: spacing.md, maxWidth: 1100, width: '100%', alignSelf: 'center', paddingBottom: 80 } as object,
  title: { fontSize: fontSizes.xxl, fontWeight: fontWeights.bold, color: colors.text },
  sub: { fontWeight: fontWeights.semibold, fontSize: fontSizes.md, color: colors.text },
  tabs: { flexDirection: 'row', gap: 4, backgroundColor: colors.surfaceAlt, padding: 4, borderRadius: 12, alignSelf: 'flex-start', flexWrap: 'wrap' },
  tab: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 16, paddingVertical: 9, borderRadius: 9 },
  tabOn: { backgroundColor: colors.surface, boxShadow: '0 1px 3px rgba(16,24,40,.12)' } as object,
  tabText: { fontSize: 15, color: colors.textSecondary, fontWeight: fontWeights.medium },
  tabTextOn: { color: colors.text, fontWeight: fontWeights.semibold },
  count: { minWidth: 20, height: 20, borderRadius: 10, backgroundColor: '#DC2626', alignItems: 'center', justifyContent: 'center', paddingHorizontal: 5 },
  countText: { color: '#fff', fontSize: 11.5, fontWeight: fontWeights.bold },
  locked: { backgroundColor: colors.surface, borderRadius: 12, padding: spacing.xl, gap: 6, borderWidth: 1, borderColor: colors.border },
  lockedTitle: { fontSize: fontSizes.lg, fontWeight: fontWeights.semibold, color: colors.text },
  link: { color: colors.primary, fontWeight: fontWeights.semibold, textDecorationLine: 'underline', marginTop: 4 },
});
