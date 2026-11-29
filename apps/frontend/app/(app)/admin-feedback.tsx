import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { ErrorState, LoadingState } from '@/components/ui/States';
import { Stars } from '@/components/feedback/Stars';
import { backendFeedbackApi, type AdminFeedbackItem, type FeedbackStatusValue } from '@/lib/backend';
import { colors, fontSizes, fontWeights, spacing } from '@/theme';

const FILTERS: { key: 'all' | FeedbackStatusValue; label: string }[] = [
  { key: 'all', label: 'All' },
  { key: 'new', label: 'New' },
  { key: 'published', label: 'On website' },
  { key: 'hidden', label: 'Hidden' },
];
const KIND_LABEL = { review: 'Review', problem: 'Problem', idea: 'Idea' } as const;

/** For the BusinessIQ owner only (PLATFORM_ADMIN_EMAILS on the server). */
export default function AdminFeedbackScreen() {
  const [items, setItems] = useState<AdminFeedbackItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<'all' | FeedbackStatusValue>('all');
  const [busy, setBusy] = useState<string | null>(null);
  const [downloading, setDownloading] = useState(false);

  const load = useCallback(() => {
    setError(null);
    backendFeedbackApi.adminList().then(setItems).catch((e) => setError(e instanceof Error ? e.message : 'Could not load feedback.'));
  }, []);
  useEffect(load, [load]);

  const summary = useMemo(() => {
    const reviews = (items ?? []).filter((i) => i.kind === 'review');
    const avg = reviews.length ? reviews.reduce((s, i) => s + i.rating, 0) / reviews.length : null;
    return { avg, reviews: reviews.length, problems: (items ?? []).filter((i) => i.kind === 'problem' && i.status === 'new').length };
  }, [items]);

  const setStatus = async (item: AdminFeedbackItem, status: FeedbackStatusValue) => {
    setBusy(item.id);
    try {
      const updated = await backendFeedbackApi.adminSetStatus(item.id, status);
      setItems((list) => (list ?? []).map((i) => (i.id === item.id ? updated : i)));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not update.');
    } finally {
      setBusy(null);
    }
  };

  const download = async () => {
    setDownloading(true);
    try {
      const data = await backendFeedbackApi.adminExport();
      if (Platform.OS === 'web') {
        const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `businessiq-feedback-${new Date().toISOString().slice(0, 10)}.json`;
        a.click();
        URL.revokeObjectURL(url);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not download.');
    } finally {
      setDownloading(false);
    }
  };

  if (error && !items) return <ErrorState message={error} onRetry={load} />;
  if (!items) return <LoadingState message="Loading feedback..." />;
  const shown = filter === 'all' ? items : items.filter((i) => i.status === filter);

  return (
    <ScrollView style={styles.page} contentContainerStyle={styles.content}>
      <View style={styles.header}>
        <View style={{ flexShrink: 1, gap: 4 }}>
          <Text style={styles.title}>Customer feedback</Text>
          <Text style={styles.lede}>
            {summary.avg === null ? 'No reviews yet.' : `${summary.avg.toFixed(1)} average from ${summary.reviews} review${summary.reviews === 1 ? '' : 's'}`}
            {summary.problems ? `  ·  ${summary.problems} new problem report${summary.problems === 1 ? '' : 's'}` : ''}
          </Text>
        </View>
        <Button label="Download JSON" variant="outline" onPress={download} loading={downloading} />
      </View>
      {error && <Text style={styles.error}>{error}</Text>}

      <View style={styles.filters}>
        {FILTERS.map((f) => (
          <Pressable key={f.key} onPress={() => setFilter(f.key)} style={[styles.chip, filter === f.key && styles.chipActive]} accessibilityRole="tab" accessibilityState={{ selected: filter === f.key }}>
            <Text style={[styles.chipText, filter === f.key && styles.chipTextActive]}>{f.label}</Text>
          </Pressable>
        ))}
      </View>

      {shown.length === 0 && <Text style={styles.lede}>Nothing here yet. Feedback appears as soon as a customer sends it.</Text>}
      {shown.map((item) => (
        <Card key={item.id} style={styles.card}>
          <View style={styles.row}>
            <Stars value={item.rating} size={16} />
            <Text style={styles.badge}>{KIND_LABEL[item.kind]}</Text>
            <Text style={[styles.badge, item.status === 'published' && styles.badgeLive]}>
              {item.status === 'published' ? 'On website' : item.status === 'hidden' ? 'Hidden' : 'New'}
            </Text>
            <Text style={styles.meta}>{new Date(item.created_at).toLocaleDateString()}</Text>
          </View>
          <Text style={styles.comment}>{item.comment || 'No comment, rating only.'}</Text>
          <Text style={styles.meta}>
            {[item.business_name, item.industry, item.country, item.user_email].filter(Boolean).join('  ·  ')}
          </Text>
          {item.allow_public ? (
            <Text style={styles.meta}>May be shown publicly as: {[item.public_name, item.public_business, item.public_location].filter(Boolean).join(', ')}</Text>
          ) : (
            <Text style={styles.meta}>Private: the customer did not agree to be shown publicly.</Text>
          )}
          <View style={styles.actions}>
            {item.allow_public && item.status !== 'published' && (
              <Button label="Show on website" size="sm" onPress={() => setStatus(item, 'published')} loading={busy === item.id} />
            )}
            {item.status !== 'hidden' && (
              <Button label={item.status === 'published' ? 'Remove from website' : 'Mark as handled'} size="sm" variant="outline" onPress={() => setStatus(item, 'hidden')} loading={busy === item.id} />
            )}
            {item.status === 'hidden' && (
              <Button label="Move back to new" size="sm" variant="ghost" onPress={() => setStatus(item, 'new')} loading={busy === item.id} />
            )}
          </View>
        </Card>
      ))}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: colors.background },
  content: { padding: spacing.lg, gap: spacing.md, maxWidth: 900, width: '100%', alignSelf: 'center' } as any,
  header: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: spacing.md } as any,
  title: { fontSize: fontSizes.xxl, fontWeight: fontWeights.bold, color: colors.text },
  lede: { fontSize: fontSizes.md, color: colors.textSecondary },
  error: { color: colors.danger, fontSize: fontSizes.sm },
  filters: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: { paddingHorizontal: 14, paddingVertical: 8, borderRadius: 999, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface, minHeight: 40, justifyContent: 'center' },
  chipActive: { backgroundColor: colors.mint, borderColor: colors.primary },
  chipText: { fontSize: fontSizes.sm, color: colors.textSecondary },
  chipTextActive: { color: colors.primaryDark, fontWeight: fontWeights.semibold },
  card: { gap: 8 } as any,
  row: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 10 } as any,
  badge: { fontSize: fontSizes.xs, color: colors.textSecondary, backgroundColor: colors.surfaceAlt, paddingHorizontal: 8, paddingVertical: 3, borderRadius: 6, overflow: 'hidden' },
  badgeLive: { color: colors.primaryDark, backgroundColor: colors.mint },
  comment: { fontSize: fontSizes.md, color: colors.text, lineHeight: 22 },
  meta: { fontSize: fontSizes.xs, color: colors.textSecondary },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 4 } as any,
});
