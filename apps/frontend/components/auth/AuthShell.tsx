import React, { useEffect, useRef, useState } from 'react';
import {
  AccessibilityInfo,
  Animated,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from 'react-native';
import Svg, { Line, Path, Rect } from 'react-native-svg';
import { colors, fontSizes, fontWeights, spacing } from '@/theme';

/**
 * Two-panel auth layout. Left: a working miniature of the product (a payment
 * lands on the receipt tape and the dashboard updates) with the platform
 * description beneath. Right: the form. Narrow screens stack form first.
 */
export function AuthShell({ children }: { children: React.ReactNode }) {
  const { width } = useWindowDimensions();
  const wide = width >= 960;

  return (
    <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === 'web' ? undefined : 'padding'}>
      <ScrollView
        contentContainerStyle={[styles.scroll, wide ? styles.row : styles.column]}
        keyboardShouldPersistTaps="handled"
      >
        {wide ? (
          <>
            <View style={styles.storyPanel}>
              <Brand inverse />
              <View style={styles.storyBody}>
                <LivePreview />
                <Description />
              </View>
            </View>
            <View style={styles.formPanel}>
              <View style={styles.formWrap}>{children}</View>
            </View>
          </>
        ) : (
          <>
            <View style={styles.formPanelNarrow}>
              <View style={styles.narrowBrand}><Brand /></View>
              <View style={styles.formWrap}>{children}</View>
            </View>
            <View style={styles.storyPanelNarrow}>
              <LivePreview compact />
              <Description />
            </View>
          </>
        )}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

function Brand({ inverse = false }: { inverse?: boolean }) {
  return (
    <View style={styles.brandRow} accessibilityRole="header">
      <View style={styles.brandMark}>
        <Svg width={18} height={18} viewBox="0 0 18 18">
          <Rect x={1} y={10} width={4} height={7} rx={1} fill={colors.textInverse} />
          <Rect x={7} y={6} width={4} height={11} rx={1} fill={colors.textInverse} />
          <Rect x={13} y={1} width={4} height={16} rx={1} fill={colors.live} />
        </Svg>
      </View>
      <Text style={[styles.brandName, inverse && { color: colors.textInverse }]}>BusinessIQ</Text>
    </View>
  );
}

function Description() {
  return (
    <View style={styles.description}>
      <Text style={styles.headline}>Your books keep themselves while you sell.</Text>
      <Text style={styles.lede}>
        BusinessIQ replaces the notebook, the spreadsheet and the end-of-month trip to the accountant.
      </Text>
      <View style={styles.points}>
        <Point text="Record a sale, expense or customer payment and your profit, cash and stock update on the spot." />
        <Point text="Bring in every product at once from a spreadsheet, with a barcode scanner, or one by one." />
        <Point text="Get warned before popular items run out, and see what next week's sales are likely to be." />
        <Point text="Ask questions in plain words and get answers from your own numbers." />
      </View>
      <Text style={styles.footnote}>Free during early access. No card needed.</Text>
    </View>
  );
}

function Point({ text }: { text: string }) {
  return (
    <View style={styles.point}>
      <View style={styles.pointTick} />
      <Text style={styles.pointText}>{text}</Text>
    </View>
  );
}

// ---------------------------------------------------------------------------
// Live preview
// ---------------------------------------------------------------------------

const PAYMENTS = [
  { who: 'Walk-in customer', how: 'Card', amount: 120 },
  { who: 'Walk-in customer', how: 'Cash', amount: 45 },
  { who: 'Wholesale order', how: 'Bank transfer', amount: 860 },
  { who: 'Repeat customer', how: 'Mobile wallet', amount: 78 },
  { who: 'Online order', how: 'Card', amount: 155 },
  { who: 'Walk-in customer', how: 'Cash', amount: 32 },
];
const START_BARS = [38, 52, 44, 61, 57, 70, 48];
const START_REVENUE = 48230;

const amount = (n: number) => Math.round(n).toLocaleString('en-US');

function LivePreview({ compact = false }: { compact?: boolean }) {
  const [tick, setTick] = useState(0);
  const [reduceMotion, setReduceMotion] = useState(false);
  const enter = useRef(new Animated.Value(1)).current;

  useEffect(() => {
    let mounted = true;
    AccessibilityInfo.isReduceMotionEnabled().then((v) => mounted && setReduceMotion(v)).catch(() => undefined);
    return () => { mounted = false; };
  }, []);

  useEffect(() => {
    if (reduceMotion) return;
    const timer = setInterval(() => setTick((t) => t + 1), 3200);
    return () => clearInterval(timer);
  }, [reduceMotion]);

  useEffect(() => {
    if (tick === 0 || reduceMotion) return;
    enter.setValue(0);
    Animated.timing(enter, { toValue: 1, duration: 450, useNativeDriver: Platform.OS !== 'web' }).start();
  }, [tick, reduceMotion, enter]);

  const recent = Array.from({ length: compact ? 2 : 3 }, (_, i) => PAYMENTS[(tick - i + PAYMENTS.length * 10) % PAYMENTS.length]);
  const added = Array.from({ length: tick }, (_, i) => PAYMENTS[(i + 1) % PAYMENTS.length].amount).reduce((a, b) => a + b, 0);
  const revenue = START_REVENUE + added;
  const bars = [...START_BARS.slice(0, 6), Math.min(100, START_BARS[6] + tick * 4)];

  const chartW = 260;
  const chartH = compact ? 56 : 84;
  const barW = chartW / bars.length - 8;

  return (
    <View style={[styles.preview, compact && styles.previewCompact]} accessibilityLabel="Example dashboard updating as payments arrive">
      <View style={styles.previewHeader}>
        <View>
          <Text style={styles.previewLabel}>Revenue this month</Text>
          <Text style={styles.previewFigure}>{amount(revenue)}</Text>
        </View>
        <View style={styles.liveBadge}>
          <View style={styles.liveDot} />
          <Text style={styles.liveText}>Live</Text>
        </View>
      </View>

      <Svg width="100%" height={chartH} viewBox={`0 0 ${chartW} ${chartH}`} preserveAspectRatio="none">
        <Line x1={0} y1={chartH - 0.5} x2={chartW} y2={chartH - 0.5} stroke={colors.inkBorder} strokeWidth={1} />
        {bars.map((value, i) => {
          const h = (value / 100) * (chartH - 6);
          return (
            <Rect
              key={i}
              x={i * (barW + 8) + 4}
              y={chartH - h}
              width={barW}
              height={h}
              rx={3}
              fill={i === bars.length - 1 ? colors.live : '#2A3A30'}
            />
          );
        })}
      </Svg>

      <View style={styles.tape}>
        {recent.map((p, i) => {
          const row = (
            <View style={styles.tapeRow}>
              <View style={{ flex: 1 }}>
                <Text style={styles.tapeWho} numberOfLines={1}>{p.who}</Text>
                <Text style={styles.tapeHow}>{p.how}</Text>
              </View>
              <Text style={[styles.tapeAmount, i === 0 && { color: colors.live }]}>+{amount(p.amount)}</Text>
            </View>
          );
          if (i !== 0) return <View key={`${tick}-${i}`} style={{ opacity: 0.55 }}>{row}</View>;
          return (
            <Animated.View
              key={`${tick}-${i}`}
              style={{
                opacity: enter,
                transform: [{ translateY: enter.interpolate({ inputRange: [0, 1], outputRange: [-10, 0] }) }],
              }}
            >
              {row}
            </Animated.View>
          );
        })}
      </View>
    </View>
  );
}

// ---------------------------------------------------------------------------
// Shared form pieces
// ---------------------------------------------------------------------------

export function AuthTitle({ title, subtitle }: { title: string; subtitle?: string }) {
  return (
    <View style={{ marginBottom: spacing.xl }}>
      <Text style={styles.title} accessibilityRole="header">{title}</Text>
      {subtitle ? <Text style={styles.subtitle}>{subtitle}</Text> : null}
    </View>
  );
}

export function AuthMessage({ tone, text }: { tone: 'error' | 'info' | 'success'; text: string }) {
  const palette = tone === 'error'
    ? { bg: colors.dangerBg, fg: colors.danger }
    : tone === 'success'
      ? { bg: colors.mint, fg: colors.primaryDark }
      : { bg: colors.surfaceAlt, fg: colors.text };
  return (
    <View style={[styles.message, { backgroundColor: palette.bg }]} accessibilityLiveRegion="polite">
      <Text style={[styles.messageText, { color: palette.fg }]}>{text}</Text>
    </View>
  );
}

export function OrDivider({ label = 'or' }: { label?: string }) {
  return (
    <View style={styles.dividerRow}>
      <View style={styles.dividerLine} />
      <Text style={styles.dividerText}>{label}</Text>
      <View style={styles.dividerLine} />
    </View>
  );
}

/** Google's "G", in its four brand colours as their sign-in guidelines require. */
export function GoogleMark() {
  return (
    <Svg width={18} height={18} viewBox="0 0 48 48">
      <Path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
      <Path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
      <Path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
      <Path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
    </Svg>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, backgroundColor: colors.surface } as any,
  scroll: { flexGrow: 1 } as any,
  row: { flexDirection: 'row' } as any,
  column: { flexDirection: 'column' } as any,

  storyPanel: {
    flex: 1.1,
    backgroundColor: colors.ink,
    paddingHorizontal: 56,
    paddingVertical: 40,
    minHeight: '100%',
  } as any,
  storyBody: { flex: 1, justifyContent: 'center', maxWidth: 480, width: '100%', alignSelf: 'center', paddingVertical: spacing.xxl } as any,
  storyPanelNarrow: { backgroundColor: colors.ink, padding: spacing.xl, paddingBottom: spacing.xxxl } as any,

  formPanel: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: spacing.xxl, backgroundColor: colors.surface } as any,
  formPanelNarrow: { alignItems: 'center', padding: spacing.xl, paddingTop: spacing.xxl, backgroundColor: colors.surface } as any,
  narrowBrand: { width: '100%', maxWidth: 420, marginBottom: spacing.xl } as any,
  formWrap: { width: '100%', maxWidth: 420 } as any,

  brandRow: { flexDirection: 'row', alignItems: 'center', gap: 10 } as any,
  brandMark: { width: 32, height: 32, borderRadius: 8, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center' } as any,
  brandName: { fontSize: fontSizes.lg, fontWeight: fontWeights.bold, color: colors.ink, letterSpacing: -0.3 } as any,

  preview: {
    backgroundColor: colors.inkSurface,
    borderWidth: 1,
    borderColor: colors.inkBorder,
    borderRadius: 16,
    padding: spacing.xl,
    gap: spacing.lg,
  } as any,
  previewCompact: { padding: spacing.lg, gap: spacing.md } as any,
  previewHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start' } as any,
  previewLabel: { color: colors.textInverseSecondary, fontSize: fontSizes.sm } as any,
  previewFigure: {
    color: colors.textInverse,
    fontSize: 30,
    fontWeight: fontWeights.bold,
    letterSpacing: -0.8,
    marginTop: 2,
    fontVariant: ['tabular-nums'],
  } as any,
  liveBadge: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 10, paddingVertical: 4, borderRadius: 999, backgroundColor: 'rgba(47,191,113,0.12)' } as any,
  liveDot: { width: 7, height: 7, borderRadius: 4, backgroundColor: colors.live } as any,
  liveText: { color: colors.live, fontSize: fontSizes.xs, fontWeight: fontWeights.semibold } as any,

  tape: { borderTopWidth: 1, borderTopColor: colors.inkBorder, borderStyle: 'dashed', paddingTop: spacing.md, gap: spacing.sm } as any,
  tapeRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.md } as any,
  tapeWho: { color: colors.textInverse, fontSize: fontSizes.sm, fontWeight: fontWeights.medium } as any,
  tapeHow: { color: colors.textInverseSecondary, fontSize: fontSizes.xs, marginTop: 1 } as any,
  tapeAmount: { color: colors.textInverse, fontSize: fontSizes.sm, fontWeight: fontWeights.semibold, fontVariant: ['tabular-nums'] } as any,

  description: { marginTop: spacing.xxl } as any,
  headline: { color: colors.textInverse, fontSize: 34, lineHeight: 40, fontWeight: fontWeights.bold, letterSpacing: -1 } as any,
  lede: { color: colors.textInverseSecondary, fontSize: fontSizes.md, lineHeight: 23, marginTop: spacing.md, maxWidth: 440 } as any,
  points: { marginTop: spacing.xl, gap: spacing.md } as any,
  point: { flexDirection: 'row', gap: spacing.md, alignItems: 'flex-start' } as any,
  pointTick: { width: 10, height: 2, backgroundColor: colors.live, marginTop: 10, borderRadius: 1 } as any,
  pointText: { flex: 1, color: '#DCE5DF', fontSize: fontSizes.md, lineHeight: 22 } as any,
  footnote: { color: colors.textInverseSecondary, fontSize: fontSizes.sm, marginTop: spacing.xl } as any,

  title: { fontSize: fontSizes.xxl, fontWeight: fontWeights.bold, color: colors.ink, letterSpacing: -0.6 } as any,
  subtitle: { fontSize: fontSizes.md, color: colors.textSecondary, marginTop: spacing.xs, lineHeight: 22 } as any,
  message: { borderRadius: 8, padding: spacing.md, marginBottom: spacing.md } as any,
  messageText: { fontSize: fontSizes.sm, lineHeight: 20 } as any,
  dividerRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, marginVertical: spacing.lg } as any,
  dividerLine: { flex: 1, height: 1, backgroundColor: colors.border } as any,
  dividerText: { color: colors.textSecondary, fontSize: fontSizes.sm } as any,
});
