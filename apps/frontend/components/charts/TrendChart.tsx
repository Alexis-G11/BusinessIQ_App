import React, { useMemo, useRef, useState } from 'react';
import { LayoutChangeEvent, Platform, StyleSheet, Text, View } from 'react-native';
import Svg, { Circle, G, Line, Path, Rect, Text as SvgText } from 'react-native-svg';
import { colors, fontSizes, fontWeights, spacing } from '@/theme';

export interface TrendSeries {
  key: string;
  label: string;
  color: string;
  values: number[];
}

interface Props {
  dates: string[];
  series: TrendSeries[];
  forecast?: { dates: string[]; values: number[]; low: number[]; high: number[]; label: string } | null;
  height?: number;
  formatValue: (n: number) => string;
  formatAxis: (n: number) => string;
}

const PAD = { top: 12, right: 12, bottom: 26, left: 72 };
const FONT = Platform.OS === 'web' ? 'Inter, system-ui, -apple-system, Segoe UI, sans-serif' : undefined;

function niceMax(value: number): number {
  if (value <= 0) return 1;
  const exp = Math.pow(10, Math.floor(Math.log10(value)));
  const f = value / exp;
  const step = f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10;
  return step * exp;
}

const shortDate = (iso: string) =>
  new Date(`${iso}T00:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });

/**
 * Line chart for daily money series on one shared axis, with an optional
 * dashed forecast and its 80% range. Hover (web) or drag (touch) shows a
 * crosshair and the exact values for that day.
 */
export function TrendChart({ dates, series, forecast, height = 260, formatValue, formatAxis }: Props) {
  const [width, setWidth] = useState(0);
  const [hover, setHover] = useState<number | null>(null);

  const allDates = useMemo(() => [...dates, ...(forecast?.dates ?? [])], [dates, forecast]);
  const max = useMemo(() => {
    const values = [
      ...series.flatMap((s) => s.values),
      ...(forecast ? forecast.high : []),
    ];
    return niceMax(Math.max(0, ...values));
  }, [series, forecast]);

  const innerW = Math.max(0, width - PAD.left - PAD.right);
  const innerH = height - PAD.top - PAD.bottom;
  const n = allDates.length;
  const x = (i: number) => PAD.left + (n <= 1 ? innerW / 2 : (i / (n - 1)) * innerW);
  const y = (v: number) => PAD.top + innerH - (v / max) * innerH;

  const path = (values: number[], offset = 0) =>
    values.map((v, i) => `${i === 0 ? 'M' : 'L'}${x(i + offset).toFixed(1)},${y(v).toFixed(1)}`).join(' ');

  const forecastOffset = dates.length;
  const bandPath = forecast && forecast.values.length
    ? [
        // join the band to the last actual point so it doesn't float
        `M${x(forecastOffset - 1)},${y(series[0]?.values[dates.length - 1] ?? 0)}`,
        ...forecast.high.map((v, i) => `L${x(i + forecastOffset)},${y(v)}`),
        ...forecast.low.slice().reverse().map((v, i) => `L${x(forecastOffset + forecast.low.length - 1 - i)},${y(v)}`),
        'Z',
      ].join(' ')
    : null;

  const ticks = [0, 0.25, 0.5, 0.75, 1].map((t) => t * max);
  const labelEvery = Math.max(1, Math.ceil(n / Math.max(2, Math.floor(innerW / 70))));

  const pick = (locationX: number) => {
    if (!innerW || n === 0) return;
    const i = Math.round(((locationX - PAD.left) / innerW) * (n - 1));
    setHover(Math.max(0, Math.min(n - 1, i)));
  };

  const hoverIsForecast = hover !== null && hover >= dates.length;
  const tooltipRows = hover === null
    ? []
    : hoverIsForecast && forecast
      ? [{ label: forecast.label, color: series[0]?.color ?? colors.primary, value: `${formatValue(forecast.values[hover - forecastOffset])} (likely ${formatValue(forecast.low[hover - forecastOffset])}–${formatValue(forecast.high[hover - forecastOffset])})` }]
      : series.map((s) => ({ label: s.label, color: s.color, value: formatValue(s.values[hover] ?? 0) }));

  // Web: hover with the mouse. The plot's own box gives the x position.
  const boxRef = useRef<View>(null);
  const fromClientX = (clientX: number) => {
    const el = boxRef.current as unknown as { getBoundingClientRect?: () => { left: number } } | null;
    const left = el?.getBoundingClientRect?.().left ?? 0;
    pick(clientX - left);
  };
  const webHandlers = Platform.OS === 'web'
    ? {
        onPointerMove: (e: { nativeEvent: { clientX: number } }) => fromClientX(e.nativeEvent.clientX),
        onPointerLeave: () => setHover(null),
      }
    : {};

  return (
    <View>
      <View style={styles.legend}>
        {series.map((s) => (
          <View key={s.key} style={styles.legendItem}>
            <View style={[styles.legendLine, { backgroundColor: s.color }]} />
            <Text style={styles.legendText}>{s.label}</Text>
          </View>
        ))}
        {forecast && (
          <View style={styles.legendItem}>
            <View style={[styles.legendLine, styles.legendDashed, { borderColor: series[0]?.color }]} />
            <Text style={styles.legendText}>{forecast.label} (shaded: likely range)</Text>
          </View>
        )}
      </View>

      <View
        ref={boxRef}
        style={{ height }}
        onLayout={(e: LayoutChangeEvent) => setWidth(e.nativeEvent.layout.width)}
        onStartShouldSetResponder={() => true}
        onMoveShouldSetResponder={() => true}
        onResponderGrant={(e) => (Platform.OS === 'web' ? fromClientX((e.nativeEvent as unknown as { pageX: number }).pageX) : pick(e.nativeEvent.locationX))}
        onResponderMove={(e) => (Platform.OS === 'web' ? fromClientX((e.nativeEvent as unknown as { pageX: number }).pageX) : pick(e.nativeEvent.locationX))}
        onResponderRelease={() => setTimeout(() => setHover(null), 1800)}
        accessibilityRole="image"
        accessibilityLabel={`Chart of ${series.map((s) => s.label).join(' and ')} by day`}
        {...(webHandlers as object)}
      >
        {width > 0 && (
          <Svg width={width} height={height}>
            {ticks.map((t) => (
              <G key={t}>
                <Line x1={PAD.left} x2={width - PAD.right} y1={y(t)} y2={y(t)} stroke={colors.border} strokeWidth={1} />
                <SvgText x={PAD.left - 8} y={y(t) + 4} fontSize={11} fontFamily={FONT} fill={colors.textSecondary} textAnchor="end">
                  {formatAxis(t)}
                </SvgText>
              </G>
            ))}
            {allDates.map((d, i) => i % labelEvery === 0 ? (
              <SvgText key={d} x={x(i)} y={height - 6} fontSize={11} fontFamily={FONT} fill={colors.textSecondary} textAnchor="middle">
                {shortDate(d)}
              </SvgText>
            ) : null)}

            {forecast && (
              <Line
                x1={x(forecastOffset - 0.5)} x2={x(forecastOffset - 0.5)}
                y1={PAD.top} y2={PAD.top + innerH}
                stroke={colors.borderDark} strokeWidth={1} strokeDasharray="2,4"
              />
            )}
            {bandPath && <Path d={bandPath} fill={colors.mint} opacity={0.9} />}

            {series.slice().reverse().map((s) => (
              <Path key={s.key} d={path(s.values)} stroke={s.color} strokeWidth={2} fill="none" strokeLinejoin="round" strokeLinecap="round" />
            ))}
            {forecast && series[0] && (
              <Path
                d={`M${x(forecastOffset - 1)},${y(series[0].values[dates.length - 1] ?? 0)} ${forecast.values.map((v, i) => `L${x(i + forecastOffset)},${y(v)}`).join(' ')}`}
                stroke={series[0].color} strokeWidth={2} strokeDasharray="6,5" fill="none"
              />
            )}

            {hover !== null && (
              <G>
                <Line x1={x(hover)} x2={x(hover)} y1={PAD.top} y2={PAD.top + innerH} stroke={colors.ink} strokeWidth={1} opacity={0.35} />
                {hoverIsForecast && forecast && series[0] ? (
                  <Circle cx={x(hover)} cy={y(forecast.values[hover - forecastOffset])} r={5} fill={colors.surface} stroke={series[0].color} strokeWidth={2} />
                ) : (
                  series.map((s) => (
                    <Circle key={s.key} cx={x(hover)} cy={y(s.values[hover] ?? 0)} r={5} fill={s.color} stroke={colors.surface} strokeWidth={2} />
                  ))
                )}
              </G>
            )}
            <Rect x={0} y={0} width={width} height={height} fill="transparent" />
          </Svg>
        )}

        {hover !== null && width > 0 && (
          <View
            pointerEvents="none"
            style={[
              styles.tooltip,
              x(hover) > width / 2 ? { right: width - x(hover) + 12 } : { left: x(hover) + 12 },
            ]}
          >
            <Text style={styles.tooltipDate}>{shortDate(allDates[hover])}{hoverIsForecast ? ' · forecast' : ''}</Text>
            {tooltipRows.map((r) => (
              <View key={r.label} style={styles.tooltipRow}>
                <View style={[styles.tooltipSwatch, { backgroundColor: r.color }]} />
                <Text style={styles.tooltipLabel}>{r.label}</Text>
                <Text style={styles.tooltipValue}>{r.value}</Text>
              </View>
            ))}
          </View>
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  legend: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.lg, marginBottom: spacing.md } as any,
  legendItem: { flexDirection: 'row', alignItems: 'center', gap: 6 } as any,
  legendLine: { width: 16, height: 2, borderRadius: 1 } as any,
  legendDashed: { height: 0, borderTopWidth: 2, borderStyle: 'dashed', backgroundColor: 'transparent' } as any,
  legendText: { fontSize: fontSizes.xs, color: colors.textSecondary } as any,
  tooltip: {
    position: 'absolute',
    top: 8,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 8,
    minWidth: 160,
    shadowColor: colors.ink,
    shadowOpacity: 0.08,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 2 },
  } as any,
  tooltipDate: { fontSize: fontSizes.xs, fontWeight: fontWeights.semibold, color: colors.text, marginBottom: 4 } as any,
  tooltipRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 2 } as any,
  tooltipSwatch: { width: 8, height: 8, borderRadius: 2 } as any,
  tooltipLabel: { fontSize: fontSizes.xs, color: colors.textSecondary, flex: 1 } as any,
  tooltipValue: { fontSize: fontSizes.xs, color: colors.text, fontWeight: fontWeights.semibold, fontVariant: ['tabular-nums'] } as any,
});
