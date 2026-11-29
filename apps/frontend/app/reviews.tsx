import React, { useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { Logo } from '@/components/brand/Logo';
import { Stars } from '@/components/feedback/Stars';
import { backendFeedbackApi, type PublicReviewsData } from '@/lib/backend';
import { colors, fontSizes, fontWeights, spacing } from '@/theme';

/** Public page: what businesses using BusinessIQ say about it. No sign-in needed. */
export default function ReviewsPage() {
  const router = useRouter();
  const [data, setData] = useState<PublicReviewsData | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (typeof document !== 'undefined') document.title = 'BusinessIQ reviews: what business owners say';
    backendFeedbackApi.publicReviews().then(setData).catch(() => setFailed(true));
  }, []);

  const max = data ? Math.max(1, ...Object.values(data.distribution)) : 1;

  return (
    <ScrollView style={styles.page} contentContainerStyle={styles.content}>
      <View style={styles.top}>
        <Pressable onPress={() => router.push('/sign-in')} style={styles.brand} accessibilityRole="link" accessibilityLabel="BusinessIQ home">
          <Logo size={32} />
          <Text style={styles.brandName}>BusinessIQ</Text>
        </Pressable>
        <Pressable onPress={() => router.push('/sign-up')} style={styles.cta} accessibilityRole="link">
          <Text style={styles.ctaText}>Try BusinessIQ free</Text>
        </Pressable>
      </View>

      <Text style={styles.title}>What business owners say about BusinessIQ</Text>

      {failed && <Text style={styles.muted}>Reviews could not be loaded right now. Please try again in a minute.</Text>}
      {!data && !failed && <Text style={styles.muted}>Loading reviews...</Text>}

      {data && (
        <>
          <View style={styles.summary}>
            <View style={styles.score}>
              <Text style={styles.average}>{data.average !== null ? data.average.toFixed(1) : '–'}</Text>
              <Stars value={Math.round(data.average ?? 0)} size={20} />
              <Text style={styles.muted}>{data.count} rating{data.count === 1 ? '' : 's'} from businesses using BusinessIQ</Text>
            </View>
            <View style={styles.bars}>
              {[5, 4, 3, 2, 1].map((n) => (
                <View key={n} style={styles.barRow}>
                  <Text style={styles.barLabel}>{n} star</Text>
                  <View style={styles.barTrack}>
                    <View style={[styles.barFill, { width: `${(data.distribution[String(n)] / max) * 100}%` }]} />
                  </View>
                  <Text style={styles.barCount}>{data.distribution[String(n)]}</Text>
                </View>
              ))}
            </View>
          </View>
          <Text style={styles.note}>The average includes every rating we receive, not only the reviews shown below. Reviews appear here only with their author's permission.</Text>

          {data.reviews.length === 0 && <Text style={styles.muted}>No reviews to show yet.</Text>}
          {data.reviews.map((r, i) => (
            <View key={i} style={styles.review}>
              <Stars value={r.rating} size={16} />
              {r.comment ? <Text style={styles.quote}>{r.comment}</Text> : null}
              <Text style={styles.author}>
                {[r.name, r.business, r.location].filter(Boolean).join(', ')}
                {'  ·  '}
                {new Date(r.date).toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}
              </Text>
            </View>
          ))}
        </>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: colors.background },
  content: { padding: spacing.lg, gap: spacing.lg, maxWidth: 760, width: '100%', alignSelf: 'center', paddingBottom: 64 } as any,
  top: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: spacing.md } as any,
  brand: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 44 },
  brandName: { fontSize: fontSizes.lg, fontWeight: fontWeights.bold, color: colors.ink },
  cta: { backgroundColor: colors.primary, paddingHorizontal: 18, paddingVertical: 12, borderRadius: 10, minHeight: 44, justifyContent: 'center' },
  ctaText: { color: colors.textInverse, fontWeight: fontWeights.semibold, fontSize: fontSizes.sm },
  title: { fontSize: fontSizes.xxl, fontWeight: fontWeights.bold, color: colors.text, marginTop: spacing.md },
  muted: { fontSize: fontSizes.sm, color: colors.textSecondary },
  summary: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xl, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border, borderRadius: 14, padding: spacing.lg } as any,
  score: { gap: 6, minWidth: 180 } as any,
  average: { fontSize: 48, fontWeight: fontWeights.bold, color: colors.text },
  bars: { flex: 1, minWidth: 220, gap: 8, justifyContent: 'center' } as any,
  barRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  barLabel: { width: 48, fontSize: fontSizes.xs, color: colors.textSecondary },
  barTrack: { flex: 1, height: 8, backgroundColor: colors.gridline, borderRadius: 4, overflow: 'hidden' },
  barFill: { height: 8, backgroundColor: colors.primary, borderRadius: 4 },
  barCount: { width: 28, textAlign: 'right', fontSize: fontSizes.xs, color: colors.textSecondary },
  note: { fontSize: fontSizes.xs, color: colors.textSecondary, lineHeight: 18 },
  review: { gap: 8, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border, borderRadius: 14, padding: spacing.lg } as any,
  quote: { fontSize: fontSizes.md, color: colors.text, lineHeight: 24 },
  author: { fontSize: fontSizes.sm, color: colors.textSecondary },
});
