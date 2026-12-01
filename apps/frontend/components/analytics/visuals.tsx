/**
 * Report visuals for the Analytics page, drawn with react-native-svg so they
 * work the same on web and phone. Every visual:
 *  - measures its own width,
 *  - shows a tooltip on hover (web) or touch (phone),
 *  - keeps names and values as visible text, so colour is never the only cue.
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Animated, Easing, LayoutChangeEvent, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import Svg, { Circle, Defs, G, Line, LinearGradient, Path, Rect, Stop, Text as SvgText } from 'react-native-svg';
import { ArrowDownRight, ArrowUpRight, Maximize2, Minus, X } from 'lucide-react-native';
import { colors, fontWeights } from '@/theme';

/* ---------- palette ---------- */

/** Categorical order (validated for colour-blind separation). Slot 1 is the brand green. */
export const SERIES = ['#0E7A3E', '#257DE0', '#F47230', '#6C4FC9', '#F2A600', '#EE7FAC'] as const;
export const OTHER = '#A3ADB8';
/** One-hue green ramp for magnitude (heatmap), lightest = least. */
const RAMP = ['#EEF7F1', '#CDEBD8', '#9FD6B4', '#66BC88', '#2F9D5E', '#0E7A3E', '#0A5C2F'];
const EMPTY_CELL = '#F3F5F7';

export const viz = {
  canvas: '#EBEEF2',
  tile: '#FFFFFF',
  border: '#DDE3EA',
  ink: colors.ink,
  muted: '#5B6576',
  faint: '#8A94A3',
  grid: '#EDF1F5',
  up: '#0E7A3E',
  down: '#C2410C',
};

export function rampColor(t: number) {
  if (!(t > 0)) return EMPTY_CELL;
  const i = Math.min(RAMP.length - 1, Math.floor(t * RAMP.length));
  return RAMP[i];
}

const compactFmt = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 });
export const compactNumber = (n: number) => compactFmt.format(n);

function niceMax(v: number) {
  if (v <= 0) return 1;
  const p = Math.pow(10, Math.floor(Math.log10(v)));
  const m = v / p;
  const step = m <= 1 ? 1 : m <= 2 ? 2 : m <= 2.5 ? 2.5 : m <= 5 ? 5 : 10;
  return step * p;
}

/* ---------- pointer (hover on web, touch on phone) ---------- */

type Pt = { x: number; y: number };

function usePointer(onTap?: (p: Pt) => void) {
  const ref = useRef<View>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [pos, setPos] = useState<Pt | null>(null);
  const hideTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const fromClient = (cx: number, cy: number): Pt | null => {
    const r = (ref.current as unknown as { getBoundingClientRect?: () => DOMRect } | null)?.getBoundingClientRect?.();
    return r ? { x: cx - r.left, y: cy - r.top } : null;
  };
  type WebEvt = { nativeEvent: { clientX: number; clientY: number } };
  type NativeEvt = { nativeEvent: { locationX: number; locationY: number } };
  const events = Platform.OS === 'web'
    ? {
        onPointerMove: (e: WebEvt) => setPos(fromClient(e.nativeEvent.clientX, e.nativeEvent.clientY)),
        onPointerLeave: () => setPos(null),
        onClick: (e: WebEvt) => { const p = fromClient(e.nativeEvent.clientX, e.nativeEvent.clientY); if (p) onTap?.(p); },
      }
    : {
        onStartShouldSetResponder: () => true,
        onResponderGrant: (e: NativeEvt) => { if (hideTimer.current) clearTimeout(hideTimer.current); setPos({ x: e.nativeEvent.locationX, y: e.nativeEvent.locationY }); },
        onResponderMove: (e: NativeEvt) => setPos({ x: e.nativeEvent.locationX, y: e.nativeEvent.locationY }),
        onResponderRelease: (e: NativeEvt) => {
          onTap?.({ x: e.nativeEvent.locationX, y: e.nativeEvent.locationY });
          hideTimer.current = setTimeout(() => setPos(null), 2000);
        },
      };
  return {
    ref,
    size,
    pos,
    boxProps: {
      ref,
      onLayout: (e: LayoutChangeEvent) => setSize({ w: e.nativeEvent.layout.width, h: e.nativeEvent.layout.height }),
      ...(events as object),
    },
  };
}

/** Dark tooltip that stays inside the visual. */
function Tooltip({ at, box, lines }: { at: Pt; box: { w: number; h: number }; lines: { label: string; value?: string; color?: string; strong?: boolean }[] }) {
  const W = 200;
  const left = Math.max(4, Math.min(box.w - W - 4, at.x + 14 > box.w - W ? at.x - W - 14 : at.x + 14));
  const top = Math.max(4, Math.min(box.h - 22 * lines.length - 16, at.y - 12));
  return (
    <View pointerEvents="none" style={[s.tip, { left, top, width: W }]}>
      {lines.map((l, i) => (
        <View key={i} style={s.tipRow}>
          {l.color ? <View style={[s.tipSwatch, { backgroundColor: l.color }]} /> : null}
          <Text style={[s.tipLabel, l.strong && s.tipStrong]} numberOfLines={1}>{l.label}</Text>
          {l.value ? <Text style={[s.tipValue, l.strong && s.tipStrong]} numberOfLines={1}>{l.value}</Text> : null}
        </View>
      ))}
    </View>
  );
}

/* ---------- tile (a "visual" on the report canvas) ---------- */

export function Tile({
  title, subtitle, width, height, children, right, onFocus, flush,
}: {
  title: string; subtitle?: string; width: number; height?: number; children: React.ReactNode;
  right?: React.ReactNode; onFocus?: () => void; flush?: boolean;
}) {
  const [hover, setHover] = useState(false);
  return (
    <View
      style={[s.tile, { width }, height ? { height } : null]}
      {...(Platform.OS === 'web' ? { onPointerEnter: () => setHover(true), onPointerLeave: () => setHover(false) } as object : {})}
    >
      <View style={s.tileHead}>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={s.tileTitle} numberOfLines={1}>{title}</Text>
          {subtitle ? <Text style={s.tileSub} numberOfLines={1}>{subtitle}</Text> : null}
        </View>
        {right}
        {onFocus ? (
          <Pressable
            onPress={onFocus}
            accessibilityLabel={`Open ${title} full screen`}
            style={[s.focusBtn, { opacity: Platform.OS === 'web' && !hover ? 0 : 1 }]}
            hitSlop={8}
          >
            <Maximize2 size={14} color={viz.muted} />
          </Pressable>
        ) : null}
      </View>
      <View style={[{ flex: 1 }, flush ? null : { paddingTop: 4 }]}>{children}</View>
    </View>
  );
}

export function FocusOverlay({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  return (
    <View style={s.focusWrap}>
      <View style={s.focusCard}>
        <View style={s.tileHead}>
          <Text style={[s.tileTitle, { fontSize: 16, flex: 1 }]}>{title}</Text>
          <Pressable onPress={onClose} accessibilityLabel="Close full screen" hitSlop={10} style={s.closeBtn}>
            <X size={16} color={viz.ink} />
            <Text style={s.closeText}>Back to report</Text>
          </Pressable>
        </View>
        <View style={{ flex: 1 }}>{children}</View>
      </View>
    </View>
  );
}

/* ---------- KPI card ---------- */

export function Delta({ pct, invert = false, label }: { pct: number | null; invert?: boolean; label?: string }) {
  if (pct === null || !isFinite(pct)) return <Text style={s.deltaNone}>{label ? `No earlier figure ${label}` : 'No earlier figure'}</Text>;
  const flat = Math.abs(pct) < 0.05;
  const good = invert ? pct < 0 : pct > 0;
  const color = flat ? viz.muted : good ? viz.up : viz.down;
  const Icon = flat ? Minus : pct > 0 ? ArrowUpRight : ArrowDownRight;
  return (
    <View style={s.deltaRow}>
      <Icon size={13} color={color} />
      <Text style={[s.deltaText, { color }]}>{`${pct > 0 ? '+' : ''}${pct.toFixed(1)}%`}</Text>
      {label ? <Text style={s.deltaLabel} numberOfLines={1}>{label}</Text> : null}
    </View>
  );
}

export function KpiCard({
  label, value, pct, invert, vs, spark, color = SERIES[0], width, foot,
}: {
  label: string; value: string; pct?: number | null; invert?: boolean; vs: string;
  spark?: number[]; color?: string; width: number; foot?: string;
}) {
  return (
    <View style={[s.tile, s.kpi, { width }]}>
      <View style={[s.kpiAccent, { backgroundColor: color }]} />
      <Text style={s.kpiLabel} numberOfLines={1}>{label}</Text>
      <Text style={[s.kpiValue, value.length > 11 && { fontSize: 21 }]} numberOfLines={1} adjustsFontSizeToFit>{value}</Text>
      {pct !== undefined ? <Delta pct={pct} invert={invert} label={vs} /> : <Text style={s.deltaNone}>{foot ?? ' '}</Text>}
      {spark && spark.length > 1 ? <View style={{ marginTop: 6 }}><Spark values={spark} color={color} /></View> : null}
    </View>
  );
}

function Spark({ values, color }: { values: number[]; color: string }) {
  const [w, setW] = useState(0);
  const h = 30;
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  const x = (i: number) => 2 + (i / (values.length - 1)) * Math.max(1, w - 4);
  const y = (v: number) => 3 + (1 - (v - min) / span) * (h - 6);
  const line = values.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
  const id = `ks-${color.slice(1)}`;
  return (
    <View style={{ height: h }} onLayout={(e) => setW(e.nativeEvent.layout.width)} importantForAccessibility="no-hide-descendants">
      {w > 0 && (
        <Svg width={w} height={h}>
          <Defs>
            <LinearGradient id={id} x1="0" y1="0" x2="0" y2="1">
              <Stop offset="0" stopColor={color} stopOpacity={0.2} />
              <Stop offset="1" stopColor={color} stopOpacity={0} />
            </LinearGradient>
          </Defs>
          <Path d={`${line} L${x(values.length - 1)},${h} L${x(0)},${h} Z`} fill={`url(#${id})`} />
          <Path d={line} stroke={color} strokeWidth={2} fill="none" strokeLinejoin="round" strokeLinecap="round" />
          <Circle cx={x(values.length - 1)} cy={y(values[values.length - 1])} r={3} fill={color} stroke="#fff" strokeWidth={1.5} />
        </Svg>
      )}
    </View>
  );
}

/* ---------- legend ---------- */

export function Legend({ items }: { items: { label: string; color: string; dashed?: boolean }[] }) {
  return (
    <View style={s.legend}>
      {items.map((it) => (
        <View key={it.label} style={s.legendItem}>
          {it.dashed
            ? <View style={[s.legendDash, { borderColor: it.color }]} />
            : <View style={[s.legendSwatch, { backgroundColor: it.color }]} />}
          <Text style={s.legendText}>{it.label}</Text>
        </View>
      ))}
    </View>
  );
}

/* ---------- combo: columns + line ---------- */

export function ComboChart({
  labels, tipLabels, bars, line, barLabel, lineLabel, extra, formatValue, height,
}: {
  labels: string[]; tipLabels?: string[]; bars: number[]; line: number[]; barLabel: string; lineLabel: string;
  extra?: { label: string; values: number[]; format: (n: number) => string };
  formatValue: (n: number) => string; height: number;
}) {
  const { size, pos, boxProps } = usePointer();
  const PAD = { l: 44, r: 10, t: 10, b: 24 };
  const n = labels.length;
  const iw = Math.max(0, size.w - PAD.l - PAD.r);
  const ih = Math.max(0, height - PAD.t - PAD.b);
  const lo = Math.min(0, ...line, ...bars);
  const hi = niceMax(Math.max(...bars, ...line, 0));
  const span = hi - lo || 1;
  const band = n ? iw / n : 0;
  const bw = Math.max(2, Math.min(36, band * 0.62));
  const cx = (i: number) => PAD.l + band * i + band / 2;
  const y = (v: number) => PAD.t + ih - ((v - lo) / span) * ih;
  const idx = pos && band ? Math.max(0, Math.min(n - 1, Math.floor((pos.x - PAD.l) / band))) : null;
  const every = Math.max(1, Math.ceil(n / Math.max(2, Math.floor(iw / 58))));
  const linePath = line.map((v, i) => `${i ? 'L' : 'M'}${cx(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((t) => lo + t * span);

  return (
    <View style={{ height }} {...boxProps} accessibilityRole="image" accessibilityLabel={`${barLabel} and ${lineLabel} over time`}>
      {size.w > 0 && (
        <Svg width={size.w} height={height}>
          {ticks.map((t) => (
            <G key={t}>
              <Line x1={PAD.l} x2={size.w - PAD.r} y1={y(t)} y2={y(t)} stroke={t === 0 ? '#CBD3DC' : viz.grid} strokeWidth={1} />
              <SvgText fontFamily="Inter-Regular" x={PAD.l - 6} y={y(t) + 4} fontSize={10} fill={viz.faint} textAnchor="end">{compactNumber(t)}</SvgText>
            </G>
          ))}
          {idx !== null && <Rect x={PAD.l + band * idx} y={PAD.t} width={band} height={ih} fill="#0C110D" opacity={0.04} />}
          {bars.map((v, i) => {
            const top = y(Math.max(0, v));
            const h = Math.abs(y(v) - y(0));
            return (
              <Path
                key={i}
                d={roundedTop(cx(i) - bw / 2, top, bw, Math.max(v ? 1 : 0, h), Math.min(3, bw / 2))}
                fill={SERIES[0]}
                opacity={idx === null || idx === i ? 1 : 0.55}
              />
            );
          })}
          <Path d={linePath} stroke={SERIES[1]} strokeWidth={2} fill="none" strokeLinejoin="round" />
          {line.map((v, i) => (n <= 40 || idx === i) && (
            <Circle key={i} cx={cx(i)} cy={y(v)} r={idx === i ? 4.5 : 3} fill={SERIES[1]} stroke="#fff" strokeWidth={1.5} />
          ))}
          {labels.map((l, i) => (i % every === 0 || i === n - 1) && (i === n - 1 || n - 1 - i >= every / 2 || i === 0) ? (
            <SvgText fontFamily="Inter-Regular" key={i} x={cx(i)} y={height - 6} fontSize={10} fill={viz.faint} textAnchor="middle">{l}</SvgText>
          ) : null)}
        </Svg>
      )}
      {idx !== null && pos && (
        <Tooltip at={pos} box={{ w: size.w, h: height }} lines={[
          { label: (tipLabels ?? labels)[idx], strong: true },
          { label: barLabel, value: formatValue(bars[idx]), color: SERIES[0] },
          { label: lineLabel, value: formatValue(line[idx]), color: SERIES[1] },
          ...(extra ? [{ label: extra.label, value: extra.format(extra.values[idx]) }] : []),
        ]} />
      )}
    </View>
  );
}

function roundedTop(x: number, y: number, w: number, h: number, r: number) {
  if (h <= 0) return '';
  const rr = Math.min(r, h);
  return `M${x},${y + h} L${x},${y + rr} Q${x},${y} ${x + rr},${y} L${x + w - rr},${y} Q${x + w},${y} ${x + w},${y + rr} L${x + w},${y + h} Z`;
}

/* ---------- today by hour vs same day last week ---------- */

export function hourWindow(...rows: number[][]) {
  let first = 7;
  let last = 20;
  rows.forEach((r) => r.forEach((v, h) => { if (v) { first = Math.min(first, h); last = Math.max(last, h); } }));
  return { first, last };
}

const hourLabel = (h: number) => `${String(h).padStart(2, '0')}:00`;

export function HourChart({
  today, compare, counts, currentHour, compareLabel, formatValue, height,
}: {
  today: number[]; compare: number[]; counts: number[]; currentHour: number; compareLabel: string;
  formatValue: (n: number) => string; height: number;
}) {
  const { size, pos, boxProps } = usePointer();
  const win = hourWindow(today, compare);
  const first = Math.min(win.first, currentHour);
  const hrs = Array.from({ length: Math.max(currentHour, win.last) - first + 1 }, (_, i) => first + i);
  const PAD = { l: 40, r: 8, t: 8, b: 22 };
  const iw = Math.max(0, size.w - PAD.l - PAD.r);
  const ih = Math.max(0, height - PAD.t - PAD.b);
  const hi = niceMax(Math.max(...hrs.map((h) => Math.max(today[h], compare[h])), 0));
  const band = hrs.length ? iw / hrs.length : 0;
  const bw = Math.max(2, Math.min(22, band * 0.6));
  const cx = (i: number) => PAD.l + band * i + band / 2;
  const y = (v: number) => PAD.t + ih - (v / hi) * ih;
  const idx = pos && band ? Math.max(0, Math.min(hrs.length - 1, Math.floor((pos.x - PAD.l) / band))) : null;
  const cmpPath = hrs.map((h, i) => `${i ? 'L' : 'M'}${cx(i).toFixed(1)},${y(compare[h]).toFixed(1)}`).join(' ');
  const every = Math.max(1, Math.ceil(hrs.length / Math.max(2, Math.floor(iw / 40))));

  return (
    <View style={{ height }} {...boxProps} accessibilityRole="image" accessibilityLabel="Sales by hour today compared with the same day last week">
      {size.w > 0 && (
        <Svg width={size.w} height={height}>
          {[0, 0.5, 1].map((t) => (
            <G key={t}>
              <Line x1={PAD.l} x2={size.w - PAD.r} y1={y(t * hi)} y2={y(t * hi)} stroke={t === 0 ? '#CBD3DC' : viz.grid} />
              <SvgText fontFamily="Inter-Regular" x={PAD.l - 6} y={y(t * hi) + 4} fontSize={10} fill={viz.faint} textAnchor="end">{compactNumber(t * hi)}</SvgText>
            </G>
          ))}
          {hrs.map((h, i) => {
            const v = today[h];
            const now = h === currentHour;
            return (
              <G key={h}>
                {now && <Rect x={PAD.l + band * i} y={PAD.t} width={band} height={ih} fill={colors.live} opacity={0.08} />}
                <Path d={roundedTop(cx(i) - bw / 2, y(v), bw, ih + PAD.t - y(v), 3)} fill={now ? colors.live : SERIES[0]} opacity={h > currentHour ? 0 : idx === null || idx === i ? 1 : 0.55} />
              </G>
            );
          })}
          <Path d={cmpPath} stroke={viz.muted} strokeWidth={1.75} strokeDasharray="4 3" fill="none" />
          {hrs.map((h, i) => (i % every === 0 ? (
            <SvgText key={h} x={cx(i)} y={height - 6} fontSize={10} fill={h === currentHour ? colors.primary : viz.faint} fontFamily={h === currentHour ? 'Inter-Bold' : 'Inter-Regular'} textAnchor="middle">{String(h).padStart(2, '0')}</SvgText>
          ) : null))}
        </Svg>
      )}
      {idx !== null && pos && (
        <Tooltip at={pos} box={{ w: size.w, h: height }} lines={[
          { label: `${hourLabel(hrs[idx])}–${hourLabel(hrs[idx] + 1)}`, strong: true },
          { label: 'Today', value: hrs[idx] > currentHour ? 'not yet' : formatValue(today[hrs[idx]]), color: SERIES[0] },
          { label: 'Sales today', value: String(counts[hrs[idx]] ?? 0) },
          { label: compareLabel, value: formatValue(compare[hrs[idx]]), color: viz.muted },
        ]} />
      )}
    </View>
  );
}

/* ---------- treemap ---------- */

type TreeItem = { key: string; label: string; value: number; color: string; sub?: string };
type Box = TreeItem & { x: number; y: number; w: number; h: number };

function squarify(items: TreeItem[], x: number, y: number, w: number, h: number): Box[] {
  const total = items.reduce((a, b) => a + b.value, 0);
  if (!items.length || total <= 0 || w <= 0 || h <= 0) return [];
  const scale = (w * h) / total;
  const out: Box[] = [];
  let rest = items.map((it) => ({ it, area: it.value * scale }));
  let rx = x, ry = y, rw = w, rh = h;
  const worst = (row: { area: number }[], side: number) => {
    const sum = row.reduce((a, b) => a + b.area, 0);
    const mx = Math.max(...row.map((r) => r.area));
    const mn = Math.min(...row.map((r) => r.area));
    return Math.max((side * side * mx) / (sum * sum), (sum * sum) / (side * side * mn));
  };
  while (rest.length) {
    const side = Math.min(rw, rh);
    const row = [rest[0]];
    let i = 1;
    while (i < rest.length && worst([...row, rest[i]], side) <= worst(row, side)) { row.push(rest[i]); i++; }
    const sum = row.reduce((a, b) => a + b.area, 0);
    if (rw >= rh) {
      const cw = sum / rh;
      let cy = ry;
      row.forEach((r) => { const ch = r.area / cw; out.push({ ...r.it, x: rx, y: cy, w: cw, h: ch }); cy += ch; });
      rx += cw; rw -= cw;
    } else {
      const ch = sum / rw;
      let cx = rx;
      row.forEach((r) => { const cw = r.area / ch; out.push({ ...r.it, x: cx, y: ry, w: cw, h: ch }); cx += cw; });
      ry += ch; rh -= ch;
    }
    rest = rest.slice(i);
  }
  return out;
}

export function Treemap({
  items, height, formatValue, selected, onSelect,
}: {
  items: TreeItem[]; height: number; formatValue: (n: number) => string;
  selected?: string | null; onSelect?: (key: string) => void;
}) {
  const total = items.reduce((a, b) => a + Math.max(0, b.value), 0);
  const { size, pos, boxProps } = usePointer((p) => {
    const hit = boxes.find((b) => p.x >= b.x && p.x <= b.x + b.w && p.y >= b.y && p.y <= b.y + b.h);
    if (hit && onSelect) onSelect(hit.key);
  });
  const boxes = useMemo(
    () => squarify(items.filter((i) => i.value > 0).sort((a, b) => b.value - a.value), 0, 0, size.w, height),
    [items, size.w, height],
  );
  const hover = pos ? boxes.find((b) => pos.x >= b.x && pos.x <= b.x + b.w && pos.y >= b.y && pos.y <= b.y + b.h) : undefined;

  return (
    <View style={{ height, cursor: onSelect ? 'pointer' : undefined } as object} {...boxProps} accessibilityRole="image" accessibilityLabel="Revenue share by category">
      {size.w > 0 && (
        <Svg width={size.w} height={height}>
          {boxes.map((b) => {
            const dim = (selected && selected !== b.key) || (hover && hover.key !== b.key && !selected);
            const showName = b.w > 54 && b.h > 26;
            const showValue = b.w > 64 && b.h > 44;
            const fs = b.w > 160 && b.h > 70 ? 13 : 11;
            const name = b.label.length * fs * 0.56 > b.w - 12 ? `${b.label.slice(0, Math.max(3, Math.floor((b.w - 16) / (fs * 0.56))))}…` : b.label;
            return (
              <G key={b.key}>
                <Rect x={b.x + 1} y={b.y + 1} width={Math.max(0, b.w - 2)} height={Math.max(0, b.h - 2)} rx={3} fill={b.color} opacity={dim ? 0.4 : 1} />
                {showName && <SvgText x={b.x + 8} y={b.y + 8 + fs} fontSize={fs} fontFamily="Inter-SemiBold" fill="#fff">{name}</SvgText>}
                {showValue && (
                  <SvgText fontFamily="Inter-Regular" x={b.x + 8} y={b.y + 12 + fs * 2} fontSize={fs - 1} fill="#fff" opacity={0.92}>
                    {`${compactNumber(b.value)} · ${total ? ((b.value / total) * 100).toFixed(0) : 0}%`}
                  </SvgText>
                )}
              </G>
            );
          })}
        </Svg>
      )}
      {hover && pos && (
        <Tooltip at={pos} box={{ w: size.w, h: height }} lines={[
          { label: hover.label, strong: true, color: hover.color },
          { label: 'Revenue', value: formatValue(hover.value) },
          { label: 'Share', value: `${total ? ((hover.value / total) * 100).toFixed(1) : 0}%` },
          ...(hover.sub ? [{ label: hover.sub }] : []),
          ...(onSelect ? [{ label: selected === hover.key ? 'Click to clear filter' : 'Click to filter the report' }] : []),
        ]} />
      )}
    </View>
  );
}

/* ---------- weekday × hour heatmap ---------- */

const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

export function Heatmap({
  revenue, sales, formatValue, height,
}: { revenue: number[][]; sales: number[][]; formatValue: (n: number) => string; height: number }) {
  const { size, pos, boxProps } = usePointer();
  const { first, last } = hourWindow(...revenue);
  const hrs = Array.from({ length: last - first + 1 }, (_, i) => first + i);
  const PAD = { l: 36, r: 4, t: 4, b: 20 };
  const cw = hrs.length ? Math.max(0, size.w - PAD.l - PAD.r) / hrs.length : 0;
  const ch = (height - PAD.t - PAD.b) / 7;
  const max = Math.max(0, ...revenue.flat());
  const col = pos && cw ? Math.floor((pos.x - PAD.l) / cw) : -1;
  const row = pos ? Math.floor((pos.y - PAD.t) / ch) : -1;
  const hot = col >= 0 && col < hrs.length && row >= 0 && row < 7 ? { d: row, h: hrs[col] } : null;
  const every = Math.max(1, Math.ceil(hrs.length / Math.max(2, Math.floor((size.w - PAD.l) / 34))));

  return (
    <View style={{ height }} {...boxProps} accessibilityRole="image" accessibilityLabel="Revenue by weekday and hour">
      {size.w > 0 && (
        <Svg width={size.w} height={height}>
          {DAYS.map((d, r) => (
            <SvgText fontFamily="Inter-Regular" key={d} x={PAD.l - 8} y={PAD.t + ch * r + ch / 2 + 4} fontSize={10} fill={viz.muted} textAnchor="end">{d}</SvgText>
          ))}
          {DAYS.map((_, r) => hrs.map((h, c) => {
            const v = revenue[r][h];
            const isHot = hot && hot.d === r && hot.h === h;
            return (
              <Rect
                key={`${r}-${h}`}
                x={PAD.l + cw * c + 1}
                y={PAD.t + ch * r + 1}
                width={Math.max(0, cw - 2)}
                height={Math.max(0, ch - 2)}
                rx={2}
                fill={rampColor(max ? v / max : 0)}
                stroke={isHot ? colors.ink : 'none'}
                strokeWidth={isHot ? 1.5 : 0}
              />
            );
          }))}
          {hrs.map((h, c) => (c % every === 0 ? (
            <SvgText fontFamily="Inter-Regular" key={h} x={PAD.l + cw * c + cw / 2} y={height - 5} fontSize={10} fill={viz.faint} textAnchor="middle">{String(h).padStart(2, '0')}</SvgText>
          ) : null))}
        </Svg>
      )}
      {hot && pos && (
        <Tooltip at={pos} box={{ w: size.w, h: height }} lines={[
          { label: `${DAYS[hot.d]} ${hourLabel(hot.h)}–${hourLabel(hot.h + 1)}`, strong: true },
          { label: 'Revenue', value: formatValue(revenue[hot.d][hot.h]) },
          { label: 'Sales', value: String(sales[hot.d][hot.h]) },
        ]} />
      )}
    </View>
  );
}

export function HeatScale() {
  return (
    <View style={s.scaleRow}>
      <Text style={s.legendText}>Less</Text>
      {RAMP.map((c) => <View key={c} style={[s.scaleCell, { backgroundColor: c }]} />)}
      <Text style={s.legendText}>More</Text>
    </View>
  );
}

/* ---------- donut ---------- */

export function Donut({
  items, size: diameter, centerLabel, centerValue, formatValue,
}: {
  items: { key: string; label: string; value: number; color: string; sub?: string }[];
  size: number; centerLabel: string; centerValue: string; formatValue: (n: number) => string;
}) {
  const { pos, boxProps } = usePointer();
  const total = items.reduce((a, b) => a + Math.max(0, b.value), 0);
  const R = diameter / 2;
  const r = R * 0.62;
  const cx = R, cy = R;
  let a0 = -Math.PI / 2;
  const arcs = items.filter((i) => i.value > 0).map((it) => {
    const a1 = a0 + (it.value / (total || 1)) * Math.PI * 2;
    const arc = { ...it, a0, a1 };
    a0 = a1;
    return arc;
  });
  let hover: (typeof arcs)[number] | undefined;
  if (pos) {
    const dx = pos.x - cx, dy = pos.y - cy;
    const dist = Math.hypot(dx, dy);
    if (dist >= r && dist <= R) {
      let ang = Math.atan2(dy, dx);
      if (ang < -Math.PI / 2) ang += Math.PI * 2;
      hover = arcs.find((a) => ang >= a.a0 && ang < a.a1);
    }
  }
  const seg = (a: { a0: number; a1: number }, grow = 0) => {
    const RR = R - 2 + grow;
    const big = a.a1 - a.a0 > Math.PI ? 1 : 0;
    const gap = arcs.length > 1 ? 0.012 : 0;
    const s0 = a.a0 + gap, s1 = Math.max(s0, a.a1 - gap);
    const p = (ang: number, rad: number) => `${cx + rad * Math.cos(ang)},${cy + rad * Math.sin(ang)}`;
    if (arcs.length === 1) {
      return `M${cx - RR},${cy} A${RR},${RR} 0 1 1 ${cx + RR},${cy} A${RR},${RR} 0 1 1 ${cx - RR},${cy} M${cx - r},${cy} A${r},${r} 0 1 0 ${cx + r},${cy} A${r},${r} 0 1 0 ${cx - r},${cy} Z`;
    }
    return `M${p(s0, RR)} A${RR},${RR} 0 ${big} 1 ${p(s1, RR)} L${p(s1, r)} A${r},${r} 0 ${big} 0 ${p(s0, r)} Z`;
  };
  return (
    <View style={{ width: diameter, height: diameter }} {...boxProps} accessibilityRole="image" accessibilityLabel={`${centerLabel}: ${centerValue}`}>
      <Svg width={diameter} height={diameter}>
        {arcs.map((a) => (
          <Path key={a.key} d={seg(a, hover?.key === a.key ? 2 : 0)} fill={a.color} fillRule="evenodd" opacity={hover && hover.key !== a.key ? 0.45 : 1} />
        ))}
      </Svg>
      <View pointerEvents="none" style={[StyleSheet.absoluteFill, { alignItems: 'center', justifyContent: 'center' }]}>
        <Text style={s.donutLabel}>{hover ? hover.label : centerLabel}</Text>
        <Text style={s.donutValue} numberOfLines={1} adjustsFontSizeToFit>{hover ? formatValue(hover.value) : centerValue}</Text>
        {hover ? <Text style={s.donutLabel}>{`${((hover.value / (total || 1)) * 100).toFixed(1)}%`}</Text> : null}
      </View>
    </View>
  );
}

/* ---------- ranked horizontal bars ---------- */

export function RankBars({
  items, color = SERIES[0], formatValue, max: maxRows = 8, onSelect, selected,
}: {
  items: { key: string; label: string; value: number; note?: string; noteTone?: 'warn' | 'good' }[];
  color?: string; formatValue: (n: number) => string; max?: number;
  onSelect?: (key: string) => void; selected?: string | null;
}) {
  const rows = items.slice(0, maxRows);
  const top = Math.max(...rows.map((r) => r.value), 0) || 1;
  return (
    <View style={{ gap: 9 }}>
      {rows.map((r, i) => {
        const dim = selected && selected !== r.key;
        const body = (
          <View style={{ opacity: dim ? 0.45 : 1 }}>
            <View style={s.rankHead}>
              <Text style={s.rankIdx}>{i + 1}</Text>
              <Text style={s.rankLabel} numberOfLines={1}>{r.label}</Text>
              <Text style={s.rankValue}>{formatValue(r.value)}</Text>
            </View>
            <View style={s.rankTrack}>
              <View style={[s.rankBar, { width: `${Math.max(1.5, (r.value / top) * 100)}%`, backgroundColor: color }]} />
            </View>
            {r.note ? <Text style={[s.rankNote, r.noteTone === 'warn' && { color: viz.down }]} numberOfLines={1}>{r.note}</Text> : null}
          </View>
        );
        return onSelect ? (
          <Pressable key={r.key} onPress={() => onSelect(r.key)} accessibilityRole="button" accessibilityLabel={`Filter by ${r.label}`}>{body}</Pressable>
        ) : <View key={r.key}>{body}</View>;
      })}
    </View>
  );
}

/* ---------- gauge ---------- */

export function Gauge({ value, max, target, label, size = 200 }: { value: number | null; max: number; target?: number; label: string; size?: number }) {
  const w = size, h = size * 0.62;
  const cx = w / 2, cy = h - 8, R = w / 2 - 10, thick = 18;
  const v = value === null ? 0 : Math.max(0, Math.min(max, value));
  const ang = (t: number) => Math.PI + t * Math.PI;
  const p = (a: number, r: number) => `${(cx + r * Math.cos(a)).toFixed(2)},${(cy + r * Math.sin(a)).toFixed(2)}`;
  const band = (t0: number, t1: number) => {
    const a0 = ang(t0), a1 = ang(t1), ro = R, ri = R - thick;
    return `M${p(a0, ro)} A${ro},${ro} 0 0 1 ${p(a1, ro)} L${p(a1, ri)} A${ri},${ri} 0 0 0 ${p(a0, ri)} Z`;
  };
  const tone = value === null ? viz.faint : value < 10 ? viz.down : value < 20 ? '#B7791F' : SERIES[0];
  const tt = target !== undefined ? Math.min(1, target / max) : null;
  return (
    <View style={{ width: w, height: h + 44, alignItems: 'center' }} accessibilityRole="image" accessibilityLabel={`${label}: ${value === null ? 'no data' : value.toFixed(1) + '%'}`}>
      <Svg width={w} height={h + 16}>
        <Path d={band(0, 1)} fill="#EDF1F5" />
        {v > 0 && <Path d={band(0, v / max)} fill={tone} />}
        {tt !== null && <Line x1={cx + (R + 4) * Math.cos(ang(tt))} y1={cy + (R + 4) * Math.sin(ang(tt))} x2={cx + (R - thick - 4) * Math.cos(ang(tt))} y2={cy + (R - thick - 4) * Math.sin(ang(tt))} stroke={viz.ink} strokeWidth={2} />}
        <SvgText fontFamily="Inter-Regular" x={cx - R + thick / 2} y={cy + 14} fontSize={10} fill={viz.faint} textAnchor="middle">0%</SvgText>
        <SvgText fontFamily="Inter-Regular" x={cx + R - thick / 2} y={cy + 14} fontSize={10} fill={viz.faint} textAnchor="middle">{`${max}%`}</SvgText>
      </Svg>
      <View style={{ position: 'absolute', top: h - 46, alignItems: 'center' }}>
        <Text style={[s.gaugeValue, { color: tone }]}>{value === null ? '—' : `${value.toFixed(1)}%`}</Text>
      </View>
      <Text style={s.gaugeLabel}>{label}</Text>
    </View>
  );
}

/* ---------- 100% stacked bar (receivables age) ---------- */

export function StackBar({ parts, formatValue }: { parts: { label: string; value: number; color: string }[]; formatValue: (n: number) => string }) {
  const total = parts.reduce((a, b) => a + b.value, 0);
  return (
    <View style={{ gap: 10 }}>
      <View style={s.stack}>
        {total > 0
          ? parts.filter((p) => p.value > 0).map((p) => <View key={p.label} style={{ flex: p.value, backgroundColor: p.color }} />)
          : <View style={{ flex: 1, backgroundColor: EMPTY_CELL }} />}
      </View>
      <View style={s.stackLegend}>
        {parts.map((p) => (
          <View key={p.label} style={s.stackItem}>
            <View style={[s.legendSwatch, { backgroundColor: p.color }]} />
            <Text style={s.legendText}>{p.label}</Text>
            <Text style={s.stackVal}>{formatValue(p.value)}</Text>
          </View>
        ))}
      </View>
    </View>
  );
}

/* ---------- live dot ---------- */

export function LiveDot({ color = colors.live }: { color?: string }) {
  const pulse = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    const loop = Animated.loop(Animated.timing(pulse, { toValue: 1, duration: 1600, easing: Easing.out(Easing.quad), useNativeDriver: Platform.OS !== 'web' }));
    loop.start();
    return () => loop.stop();
  }, [pulse]);
  return (
    <View style={{ width: 10, height: 10, alignItems: 'center', justifyContent: 'center' }}>
      <Animated.View style={{
        position: 'absolute', width: 10, height: 10, borderRadius: 5, backgroundColor: color,
        opacity: pulse.interpolate({ inputRange: [0, 1], outputRange: [0.55, 0] }),
        transform: [{ scale: pulse.interpolate({ inputRange: [0, 1], outputRange: [1, 2.6] }) }],
      }} />
      <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: color }} />
    </View>
  );
}

/** Background that flashes green, then fades, when a row first appears. */
export function FlashRow({ active, children, style }: { active: boolean; children: React.ReactNode; style?: object }) {
  const v = useRef(new Animated.Value(active ? 1 : 0)).current;
  useEffect(() => {
    if (!active) return;
    v.setValue(1);
    Animated.timing(v, { toValue: 0, duration: 5000, useNativeDriver: false }).start();
  }, [active, v]);
  const bg = v.interpolate({ inputRange: [0, 1], outputRange: ['rgba(47,191,113,0)', 'rgba(47,191,113,0.22)'] });
  return <Animated.View style={[style, { backgroundColor: bg }]}>{children}</Animated.View>;
}

/* ---------- styles ---------- */

const s = StyleSheet.create({
  tile: {
    backgroundColor: viz.tile,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: viz.border,
    padding: 14,
    ...(Platform.OS === 'web' ? { boxShadow: '0 1px 2px rgba(12,17,13,0.05)' } : {}),
  } as object,
  tileHead: { flexDirection: 'row', alignItems: 'flex-start', gap: 8, minHeight: 20 },
  tileTitle: { fontSize: 13, fontWeight: fontWeights.semibold, color: viz.ink },
  tileSub: { fontSize: 11, color: viz.muted, marginTop: 2 },
  focusBtn: { padding: 4, borderRadius: 4 },
  focusWrap: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: 'rgba(12,17,13,0.45)', padding: 20, zIndex: 50 } as object,
  focusCard: { flex: 1, backgroundColor: viz.tile, borderRadius: 8, padding: 18 },
  closeBtn: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 10, paddingVertical: 6, borderRadius: 6, backgroundColor: '#EEF1F4' },
  closeText: { fontSize: 12, fontWeight: fontWeights.semibold, color: viz.ink },

  kpi: { paddingTop: 12, paddingBottom: 10, overflow: 'hidden' } as object,
  kpiAccent: { position: 'absolute', left: 0, top: 0, bottom: 0, width: 3 },
  kpiLabel: { fontSize: 12, color: viz.muted, fontWeight: fontWeights.medium },
  kpiValue: { fontSize: 25, fontWeight: fontWeights.bold, color: viz.ink, marginTop: 4, marginBottom: 4, letterSpacing: -0.4 } as object,
  deltaRow: { flexDirection: 'row', alignItems: 'center', gap: 3 },
  deltaText: { fontSize: 12, fontWeight: fontWeights.semibold },
  deltaLabel: { fontSize: 11, color: viz.faint, marginLeft: 3, flexShrink: 1 },
  deltaNone: { fontSize: 11, color: viz.faint },

  tip: {
    position: 'absolute', backgroundColor: '#0C110D', borderRadius: 6, paddingVertical: 8, paddingHorizontal: 10, gap: 3, zIndex: 20,
    ...(Platform.OS === 'web' ? { boxShadow: '0 6px 18px rgba(0,0,0,0.22)' } : { elevation: 6 }),
  } as object,
  tipRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  tipSwatch: { width: 8, height: 8, borderRadius: 2 },
  tipLabel: { color: '#C9D2CC', fontSize: 11, flex: 1 },
  tipValue: { color: '#fff', fontSize: 11, fontWeight: fontWeights.semibold },
  tipStrong: { color: '#fff', fontWeight: fontWeights.bold, fontSize: 12 },

  legend: { flexDirection: 'row', flexWrap: 'wrap', gap: 14 },
  legendItem: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  legendSwatch: { width: 10, height: 10, borderRadius: 2 },
  legendDash: { width: 14, height: 0, borderTopWidth: 2, borderStyle: 'dashed' },
  legendText: { fontSize: 11, color: viz.muted },

  scaleRow: { flexDirection: 'row', alignItems: 'center', gap: 3 },
  scaleCell: { width: 14, height: 10, borderRadius: 2 },

  donutLabel: { fontSize: 11, color: viz.muted, maxWidth: 110, textAlign: 'center' } as object,
  donutValue: { fontSize: 17, fontWeight: fontWeights.bold, color: viz.ink, maxWidth: 110 } as object,

  rankHead: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 4 },
  rankIdx: { width: 16, fontSize: 11, color: viz.faint, fontWeight: fontWeights.semibold },
  rankLabel: { flex: 1, fontSize: 12, color: viz.ink },
  rankValue: { fontSize: 12, fontWeight: fontWeights.semibold, color: viz.ink },
  rankTrack: { height: 8, borderRadius: 4, backgroundColor: '#F0F3F6', marginLeft: 24, overflow: 'hidden' },
  rankBar: { height: 8, borderRadius: 4 },
  rankNote: { fontSize: 10, color: viz.faint, marginLeft: 24, marginTop: 3 },

  gaugeValue: { fontSize: 26, fontWeight: fontWeights.bold, letterSpacing: -0.5 } as object,
  gaugeLabel: { fontSize: 12, color: viz.muted, marginTop: 4 },

  stack: { flexDirection: 'row', height: 16, borderRadius: 4, overflow: 'hidden', gap: 2 },
  stackLegend: { gap: 6 },
  stackItem: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  stackVal: { marginLeft: 'auto', fontSize: 12, fontWeight: fontWeights.semibold, color: viz.ink } as object,
});
