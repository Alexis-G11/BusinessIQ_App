import React, { useState } from 'react';
import { RefreshControl, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { useRouter } from 'expo-router';
import { AlertTriangle, CheckCircle2, PackageX, Clock, Truck } from 'lucide-react-native';
import { useBusiness } from '@/context/BusinessContext';
import { useStockAlerts } from '@/hooks/useLiveDashboard';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { ErrorState, LoadingState } from '@/components/ui/States';
import { formatCurrency } from '@/lib/format';
import type { StockAlertItem } from '@/lib/backend';
import { colors, fontSizes, fontWeights, spacing } from '@/theme';
import { useLayout } from '@/hooks/useLayout';

type Filter = 'all' | StockAlertItem['severity'];

const SEVERITY = {
  out_of_stock: { label: 'Out of stock', Icon: PackageX, fg: colors.danger, bg: colors.dangerBg },
  low_stock: { label: 'At or below reorder level', Icon: AlertTriangle, fg: '#7A4E0B', bg: colors.warningBg },
  stockout_risk: { label: 'Will run out within 7 days', Icon: Clock, fg: colors.text, bg: colors.surfaceAlt },
} as const;

export default function StockAlertsScreen() {
  const router = useRouter();
  const { isPhone } = useLayout();
  const { currentBusiness } = useBusiness();
  const { data, loading, error, refresh } = useStockAlerts(300);
  const [filter, setFilter] = useState<Filter>('all');
  const [refreshing, setRefreshing] = useState(false);

  if (loading && !data) return <LoadingState message="Checking stock levels..." />;
  if (error && !data) return <ErrorState message={error} onRetry={refresh} />;
  if (!data) return null;

  const items = data.items.filter((i) => filter === 'all' || i.severity === filter);
  const currency = currentBusiness?.currency ?? '';
  const exponent = currentBusiness?.currency_exponent ?? 2;
  const reorderCost = items.reduce((sum, i) => sum + i.suggested_reorder * i.cost_price, 0);

  return (
    <ScrollView
      style={styles.page}
      contentContainerStyle={styles.content}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={async () => { setRefreshing(true); await refresh(); setRefreshing(false); }} />}
    >
      <Text style={styles.title}>Stock alerts</Text>
      <Text style={styles.subtitle}>
        Based on each product’s reorder level and how fast it sold over the last {data.window_days} days. Updates whenever you sell, buy or count stock.
      </Text>

      <View style={styles.filters}>
        <Chip active={filter === 'all'} label={`All (${data.items.length})`} onPress={() => setFilter('all')} />
        <Chip active={filter === 'out_of_stock'} label={`Out of stock (${data.out_of_stock_count})`} onPress={() => setFilter('out_of_stock')} />
        <Chip active={filter === 'low_stock'} label={`Low (${Math.max(0, data.low_stock_count - data.out_of_stock_count)})`} onPress={() => setFilter('low_stock')} />
        <Chip active={filter === 'stockout_risk'} label={`Running out soon (${data.stockout_risk_count})`} onPress={() => setFilter('stockout_risk')} />
      </View>

      {items.length === 0 ? (
        <Card>
          <View style={styles.empty}>
            <CheckCircle2 size={22} color={colors.primary} />
            <Text style={styles.emptyText}>Nothing needs reordering right now.</Text>
          </View>
        </Card>
      ) : (
        <>
          {reorderCost > 0 && (
            <Card>
              <Text style={styles.summary}>
                Restocking everything below at the suggested quantities would cost about {formatCurrency(reorderCost, currency, exponent)} at your current cost prices.
              </Text>
              <View style={{ alignSelf: 'flex-start', marginTop: spacing.md }}>
                <Button label="Record a purchase" onPress={() => router.push('/(app)/purchases/new' as never)} leftIcon={<Truck size={16} color={colors.textInverse} />} />
              </View>
            </Card>
          )}
          <Card padding="md">
            {items.map((item) => {
              const sev = SEVERITY[item.severity];
              return (
                <View key={item.product_id} style={[styles.row, isPhone && styles.rowPhone]}>
                  <View style={styles.rowHead}>
                    <View style={[styles.sevIcon, { backgroundColor: sev.bg }]}>
                      <sev.Icon size={16} color={sev.fg} />
                    </View>
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <Text style={styles.name} numberOfLines={isPhone ? 2 : 1}>{item.name}</Text>
                      <Text style={styles.meta}>
                        {sev.label}
                        {item.sku ? ` · SKU ${item.sku}` : ''}
                      </Text>
                    </View>
                  </View>
                  <View style={[styles.figures, isPhone && styles.figuresPhone]}>
                    <Figure phone={isPhone} label="In stock" value={`${item.stock.toLocaleString()}${item.unit ? ` ${item.unit}` : ''}`} />
                    <Figure phone={isPhone} label="Sells per day" value={item.avg_daily_units ? item.avg_daily_units.toLocaleString() : '—'} />
                    <Figure phone={isPhone} label="Lasts" value={item.days_of_cover === null ? '—' : `${item.days_of_cover} days`} />
                    <Figure phone={isPhone} label="Suggested order" value={item.suggested_reorder.toLocaleString()} strong />
                  </View>
                </View>
              );
            })}
          </Card>
        </>
      )}
    </ScrollView>
  );
}

function Chip({ active, label, onPress }: { active: boolean; label: string; onPress: () => void }) {
  return (
    <TouchableOpacity onPress={onPress} style={[styles.chip, active && styles.chipActive]} accessibilityRole="tab" accessibilityState={{ selected: active }}>
      <Text style={[styles.chipText, active && styles.chipTextActive]}>{label}</Text>
    </TouchableOpacity>
  );
}

function Figure({ label, value, strong, phone }: { label: string; value: string; strong?: boolean; phone?: boolean }) {
  return (
    <View style={[styles.figure, phone && styles.figurePhone]}>
      <Text style={[styles.figureValue, strong && { color: colors.primaryDark }]}>{value}</Text>
      <Text style={styles.figureLabel}>{label}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: colors.background } as any,
  content: { padding: spacing.xl, gap: spacing.lg, maxWidth: 1100, width: '100%', alignSelf: 'center' } as any,
  title: { fontSize: fontSizes.xxl, fontWeight: fontWeights.bold, color: colors.text, letterSpacing: -0.5 } as any,
  subtitle: { fontSize: fontSizes.md, color: colors.textSecondary, lineHeight: 22, marginTop: -spacing.sm, maxWidth: 680 } as any,
  filters: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm } as any,
  chip: { paddingHorizontal: 14, paddingVertical: 8, borderRadius: 999, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface } as any,
  chipActive: { backgroundColor: colors.ink, borderColor: colors.ink } as any,
  chipText: { fontSize: fontSizes.sm, color: colors.text } as any,
  chipTextActive: { color: colors.textInverse, fontWeight: fontWeights.semibold } as any,
  empty: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingVertical: spacing.md } as any,
  emptyText: { fontSize: fontSizes.md, color: colors.text } as any,
  summary: { fontSize: fontSizes.sm, color: colors.text, lineHeight: 20 } as any,
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, paddingVertical: spacing.md, borderBottomWidth: 1, borderBottomColor: colors.border, flexWrap: 'wrap' } as any,
  sevIcon: { width: 32, height: 32, borderRadius: 8, alignItems: 'center', justifyContent: 'center' } as any,
  name: { fontSize: fontSizes.md, fontWeight: fontWeights.semibold, color: colors.text } as any,
  meta: { fontSize: fontSizes.xs, color: colors.textSecondary, marginTop: 2 } as any,
  figure: { minWidth: 92, alignItems: 'flex-end' } as any,
  figurePhone: { minWidth: 0, flexBasis: '47%', flexGrow: 1, alignItems: 'flex-start', backgroundColor: colors.background, borderRadius: 8, padding: 8 } as any,
  rowPhone: { flexDirection: 'column', alignItems: 'stretch' } as any,
  rowHead: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, flex: 1, minWidth: 220 } as any,
  figures: { flexDirection: 'row', gap: spacing.md } as any,
  figuresPhone: { flexWrap: 'wrap', gap: spacing.sm } as any,
  figureValue: { fontSize: fontSizes.md, fontWeight: fontWeights.semibold, color: colors.text, fontVariant: ['tabular-nums'] } as any,
  figureLabel: { fontSize: fontSizes.xs, color: colors.textSecondary } as any,
});
