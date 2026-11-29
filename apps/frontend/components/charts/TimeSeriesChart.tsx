import React, { useMemo, useRef, useState } from 'react';
import { LayoutChangeEvent, Platform, StyleSheet, Text, View } from 'react-native';
import Svg, { Circle, Defs, G, Line, LinearGradient, Path, Rect, Stop, Text as SvgText, TSpan } from 'react-native-svg';
import { colors, fontSizes, fontWeights } from '@/theme';

export interface Series {
  key: string;
  label: string;
  color: string;
  values: number[];
  area?: boolean;
}

interface Props {
  labels: string[];             // ISO dates (bucket starts)
  series: Series[];             // first series is the primary one
  forecast?: { labels: string[]; values: number[]; low: number[]; high: number[] } | null;
  height?: number;               // omit to fill the parent
  granularity: 'day' | 'week' | 'month';
  formatValue: (n: number) => string;
  formatAxis: (n: number) => string;
}

const PAD_WIDE = { top: 10, right: 96, bottom: 22, left: 58 };
// On phones the series names go in a row above the plot so the plot keeps the width.
const PAD_NARROW = { top: 30, right: 12, bottom: 22, left: 46 };
const NARROW = 440;
const FONT = Platform.OS === 'web' ? 'Inter, system-ui, -apple-system, Segoe UI, sans-serif' : undefined;

function niceMax(value: number): number {
  if (value <= 0) return 1;
  const exp = Math.pow(10, Math.floor(Math.log10(value)));
  const f = value / exp;
  const step = [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].find((s) => f <= s) ?? 10;
  return step * exp;
}

function axisLabel(iso: string, granularity: Props['granularity']) {
  const d = new Date(`${iso}T00:00:00`);
  if (granularity === 'month') return d.toLocaleDateString('en-GB', { month: 'short', year: '2-digit' });
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
}

function tooltipLabel(iso: string, granularity: Props['granularity']) {
  const d = new Date(`${iso}T00:00:00`);
  if (granularity === 'month') return d.toLocaleDateString('en-GB', { month: 'long', year: 'numeric' });
  if (granularity === 'week') return `Week of ${d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}`;
  return d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
}

/**
 * Power BI-style trend chart: recessive gridlines, labels at the end of each
 * line (no legend box), optional dashed forecast with a shaded likely range,
 * crosshair tooltip on hover/drag.
 */
export function TimeSeriesChart({ labels, series, forecast, height: fixedHeight, granularity, formatValue, formatAxis }: Props) {
  const [width, setWidth] = useState(0);
  const narrow = width > 0 && width < NARROW;
  const PAD = narrow ? PAD_NARROW : PAD_WIDE;
  const [measuredHeight, setMeasuredHeight] = useState(0);
  const height = fixedHeight ?? measuredHeight;
  const [hover, setHover] = useState<number | null>(null);
  const boxRef = useRef<View>(null);

  const all = useMemo(() => [...labels, ...(forecast?.labels ?? [])], [labels, forecast]);
  const max = useMemo(
    () => niceMax(Math.max(0, ...series.flatMap((s) => s.values), ...(forecast?.high ?? []))),
    [series, forecast],
  );

  const innerW = Math.max(0, width - PAD.left - PAD.right);
  const innerH = Math.max(0, height - PAD.top - PAD.bottom);
  const n = all.length;
  const x = (i: number) => PAD.left + (n <= 1 ? innerW / 2 : (i / (n - 1)) * innerW);
  const y = (v: number) => PAD.top + innerH - (Math.max(0, v) / max) * innerH;
  const path = (vals: number[], offset = 0) => vals.map((v, i) => `${i ? 'L' : 'M'}${x(i + offset).toFixed(1)},${y(v).toFixed(1)}`).join(' ');

  const pick = (px: number) => {
    if (!innerW || !n) return;
    setHover(Math.max(0, Math.min(n - 1, Math.round(((px - PAD.left) / innerW) * (n - 1)))));
  };
  const fromClientX = (clientX: number) => {
    const el = boxRef.current as unknown as { getBoundingClientRect?: () => { left: number } } | null;
    pick(clientX - (el?.getBoundingClientRect?.().left ?? 0));
  };
  const web = Platform.OS === 'web'
    ? { onPointerMove: (e: { nativeEvent: { clientX: number } }) => fromClientX(e.nativeEvent.clientX), onPointerLeave: () => setHover(null) }
    : {};

  const ticks = [0, 0.5, 1].map((t) => t * max);
  const every = Math.max(1, Math.ceil(n / Math.max(2, Math.floor(innerW / 64))));
  const fOff = labels.length;
  const primary = series[0];
  const lastIdx = labels.length - 1;

  // End-of-line labels, nudged apart so they never overlap.
  const endLabels = series.map((s) => ({ s, y: y(s.values[lastIdx] ?? 0) })).sort((a, b) => a.y - b.y);
  for (let i = 1; i < endLabels.length; i++) {
    if (endLabels[i].y - endLabels[i - 1].y < 28) endLabels[i].y = endLabels[i - 1].y + 28;
  }
  // Keep the stack inside the plot: if it runs off the bottom, shift it up.
  const overflow = endLabels.length ? endLabels[endLabels.length - 1].y + 14 - (PAD.top + innerH) : 0;
  if (overflow > 0) endLabels.forEach((l) => { l.y = Math.max(PAD.top + 10, l.y - overflow); });

  const inForecast = hover !== null && hover >= fOff && forecast;

  return (
    <View
      ref={boxRef}
      style={fixedHeight ? { height: fixedHeight } : { flex: 1, minHeight: 200 }}
      onLayout={(e: LayoutChangeEvent) => {
        setWidth(e.nativeEvent.layout.width);
        setMeasuredHeight(e.nativeEvent.layout.height);
      }}
      onStartShouldSetResponder={() => true}
      onMoveShouldSetResponder={() => true}
      onResponderGrant={(e) => (Platform.OS === 'web' ? undefined : pick(e.nativeEvent.locationX))}
      onResponderMove={(e) => (Platform.OS === 'web' ? undefined : pick(e.nativeEvent.locationX))}
      onResponderRelease={() => setTimeout(() => setHover(null), 1800)}
      accessibilityRole="image"
      accessibilityLabel={`${series.map((s) => s.label).join(' and ')} over time`}
      {...(web as object)}
    >
      {width > 0 && innerH > 0 && (
        <Svg width={width} height={height}>
          <Defs>
            {series.filter((s) => s.area).map((s) => (
              <LinearGradient key={s.key} id={`area-${s.key}`} x1="0" y1="0" x2="0" y2="1">
                <Stop offset="0" stopColor={s.color} stopOpacity={0.18} />
                <Stop offset="1" stopColor={s.color} stopOpacity={0.01} />
              </LinearGradient>
            ))}
          </Defs>
          {ticks.map((t) => (
            <G key={t}>
              <Line x1={PAD.left} x2={PAD.left + innerW} y1={y(t)} y2={y(t)} stroke={colors.gridline} strokeWidth={1} />
              <SvgText x={PAD.left - 8} y={y(t) + 4} fontSize={11} fontFamily={FONT} fill={colors.textSecondary} textAnchor="end">
                {formatAxis(t)}
              </SvgText>
            </G>
          ))}
          {all.map((d, i) => (i % every === 0 ? (
            <SvgText key={d} x={x(i)} y={height - 5} fontSize={11} fontFamily={FONT} fill={colors.textSecondary} textAnchor="middle">
              {axisLabel(d, granularity)}
            </SvgText>
          ) : null))}

          {forecast && primary && (
            <>
              <Path
                d={[
                  `M${x(fOff - 1)},${y(primary.values[lastIdx] ?? 0)}`,
                  ...forecast.high.map((v, i) => `L${x(i + fOff)},${y(v)}`),
                  ...forecast.low.slice().reverse().map((v, i) => `L${x(fOff + forecast.low.length - 1 - i)},${y(v)}`),
                  'Z',
                ].join(' ')}
                fill={primary.color}
                opacity={0.08}
              />
              <Path
                d={`M${x(fOff - 1)},${y(primary.values[lastIdx] ?? 0)} ${forecast.values.map((v, i) => `L${x(i + fOff)},${y(v)}`).join(' ')}`}
                stroke={primary.color}
                strokeWidth={2}
                strokeDasharray="5,5"
                fill="none"
              />
            </>
          )}

          {series.map((s) => s.area && s.values.length > 1 ? (
            <Path
              key={`a-${s.key}`}
              d={`${path(s.values)} L${x(s.values.length - 1)},${y(0)} L${x(0)},${y(0)} Z`}
              fill={`url(#area-${s.key})`}
            />
          ) : null)}
          {series.slice().reverse().map((s) => (
            <Path key={s.key} d={path(s.values)} stroke={s.color} strokeWidth={2} fill="none" strokeLinejoin="round" strokeLinecap="round" />
          ))}

          {/* Direct labels instead of a legend */}
          {!narrow && endLabels.map(({ s, y: ly }) => (
            <G key={`l-${s.key}`}>
              <SvgText x={x(n - 1) + 8} y={ly - 2} fontSize={11} fontFamily={FONT} fontWeight="600" fill={colors.text}>
                {s.label}
              </SvgText>
              <SvgText x={x(n - 1) + 8} y={ly + 11} fontSize={11} fontFamily={FONT} fill={colors.textSecondary}>
                {formatAxis(s.values[lastIdx] ?? 0)}
              </SvgText>
            </G>
          ))}
          {narrow && series.map((s, i) => {
            const lx = PAD.left + i * Math.max(110, innerW / Math.max(2, series.length + (forecast ? 1 : 0)));
            return (
              <G key={`nl-${s.key}`}>
                <Rect x={lx} y={8} width={8} height={8} rx={2} fill={s.color} />
                <SvgText x={lx + 13} y={16} fontSize={11} fontFamily={FONT} fontWeight="600" fill={colors.text}>
                  {s.label} <TSpan fontWeight="400" fill={colors.textSecondary}>{formatAxis(s.values[lastIdx] ?? 0)}</TSpan>
                </SvgText>
              </G>
            );
          })}
          {forecast && (
            <SvgText x={x(n - 1)} y={PAD.top + 10} fontSize={11} fontFamily={FONT} fill={colors.textSecondary} textAnchor="end">
              Forecast
            </SvgText>
          )}

          {hover !== null && (
            <G>
              <Line x1={x(hover)} x2={x(hover)} y1={PAD.top} y2={PAD.top + innerH} stroke={colors.ink} strokeWidth={1} opacity={0.25} />
              {inForecast && primary ? (
                <Circle cx={x(hover)} cy={y(forecast!.values[hover - fOff])} r={4.5} fill={colors.surface} stroke={primary.color} strokeWidth={2} />
              ) : series.map((s) => (
                <Circle key={s.key} cx={x(hover)} cy={y(s.values[hover] ?? 0)} r={4.5} fill={s.color} stroke={colors.surface} strokeWidth={2} />
              ))}
            </G>
          )}
        </Svg>
      )}

      {hover !== null && width > 0 && (
        <View pointerEvents="none" style={[styles.tip, x(hover) > width / 2 ? { right: width - x(hover) + 12 } : { left: x(hover) + 12 }]}>
          <Text style={styles.tipTitle}>{tooltipLabel(all[hover], granularity)}{inForecast ? ' · forecast' : ''}</Text>
          {inForecast && primary ? (
            <>
              <Row color={primary.color} label={primary.label} value={formatValue(forecast!.values[hover - fOff])} />
              <Text style={styles.tipNote}>Likely {formatValue(forecast!.low[hover - fOff])} – {formatValue(forecast!.high[hover - fOff])}</Text>
            </>
          ) : series.map((s) => <Row key={s.key} color={s.color} label={s.label} value={formatValue(s.values[hover] ?? 0)} />)}
        </View>
      )}
    </View>
  );
}

function Row({ color, label, value }: { color: string; label: string; value: string }) {
  return (
    <View style={styles.tipRow}>
      <View style={[styles.swatch, { backgroundColor: color }]} />
      <Text style={styles.tipLabel}>{label}</Text>
      <Text style={styles.tipValue}>{value}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  tip: {
    position: 'absolute', top: 4, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border,
    borderRadius: 8, paddingHorizontal: 10, paddingVertical: 8, minWidth: 180,
    shadowColor: colors.ink, shadowOpacity: 0.08, shadowRadius: 8, shadowOffset: { width: 0, height: 2 },
  } as any,
  tipTitle: { fontSize: fontSizes.xs, fontWeight: fontWeights.semibold, color: colors.text, marginBottom: 4 } as any,
  tipRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 2 } as any,
  swatch: { width: 8, height: 8, borderRadius: 2 } as any,
  tipLabel: { flex: 1, fontSize: fontSizes.xs, color: colors.textSecondary } as any,
  tipValue: { fontSize: fontSizes.xs, fontWeight: fontWeights.semibold, color: colors.text, fontVariant: ['tabular-nums'] } as any,
  tipNote: { fontSize: fontSizes.xs, color: colors.textSecondary, marginTop: 2 } as any,
});
