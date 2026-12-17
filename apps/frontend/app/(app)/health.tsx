/**
 * Business Health: five areas judged from the real records, each with the evidence, the rule
 * used ("How we judge this") and what to do. The overall view is the most serious area, never an
 * average, so one serious problem can't hide behind good results elsewhere.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useRouter } from 'expo-router';
import { ChevronDown, ChevronUp, Sparkles, Target } from 'lucide-react-native';
import { useBusiness } from '@/context/BusinessContext';
import { useLayout } from '@/hooks/useLayout';
import { usePlan } from '@/lib/plans';
import { onDataChanged } from '@/lib/events';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { ErrorState, LoadingState } from '@/components/ui/States';
import { healthApi, tone, type HealthArea, type HealthDay, type HealthReport } from '@/lib/health';
import { colors, fontSizes, fontWeights, spacing } from '@/theme';

const LINKS: Record<HealthArea['key'], { label: string; href: string }> = {
  profitability: { label: 'Open the income statement', href: '/(app)/reports?report=income' },
  cash: { label: 'See what you owe (Payables)', href: '/(app)/payables' },
  sales: { label: 'Open Analytics', href: '/(app)/analytics' },
  debts: { label: 'See who owes you (Receivables)', href: '/(app)/receivables' },
  inventory: { label: 'Open Stock alerts', href: '/(app)/stock?tab=low' },
};
const PAST: [string, number][] = [['Today', 0], ['Yesterday', 1], ['7 days ago', 7], ['30 days ago', 30]];

function dayIso(back: number) {
  const d = new Date();
  d.setDate(d.getDate() - back);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export default function HealthScreen() {
  const router = useRouter();
  const { currentBusiness } = useBusiness();
  const { isPhone } = useLayout();
  const { has } = usePlan(currentBusiness?.id);
  const [back, setBack] = useState(0);
  const [report, setReport] = useState<HealthReport | null>(null);
  const [history, setHistory] = useState<HealthDay[]>([]);
  const [error, setError] = useState<string | null>(null);
  const org = currentBusiness?.id;

  const load = useCallback(async (fresh = false) => {
    if (!org) return;
    try {
      const [r, h] = await Promise.all([healthApi.get(org, back ? dayIso(back) : undefined, fresh), healthApi.history(org, 30)]);
      setReport(r); setHistory(h.days); setError(null);
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not check business health.'); }
  }, [org, back]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => onDataChanged(() => { if (!back) void load(true); }), [load, back]);
  useEffect(() => { const t = setInterval(() => { if (!back) void load(true); }, 60000); return () => clearInterval(t); }, [load, back]);

  if (error && !report) return <ErrorState message={error} onRetry={() => load(true)} />;
  if (!report || !currentBusiness) return <LoadingState message="Checking your business..." />;
  const o = tone(report.overall.status);
  const ask = (q: string) => router.push(`/(app)/ai-assistant?q=${encodeURIComponent(q)}` as never);
  const canAsk = has('ai_assistant');

  return (
    <ScrollView style={styles.page} contentContainerStyle={[styles.content, isPhone && { padding: spacing.md }]}>
      <View style={styles.titleRow}>
        <View style={{ flex: 1, minWidth: 220 }}>
          <Text style={styles.title}>Business Health</Text>
          <Text style={styles.sub}>
            {report.provisional
              ? `Today so far. It updates as you record sales, expenses and payments.`
              : `As it was at the end of ${new Date(`${report.as_of}T00:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })}.`}
          </Text>
        </View>
        <View style={styles.pills}>
          {PAST.map(([label, n]) => (
            <Pressable key={label} onPress={() => setBack(n)} style={[styles.pill, back === n && styles.pillOn]} accessibilityRole="button">
              <Text style={[styles.pillText, back === n && { color: '#fff' }]}>{label}</Text>
            </Pressable>
          ))}
        </View>
      </View>

      <View style={[styles.overall, { backgroundColor: o.bg, borderColor: o.dot }]}>
        <View style={styles.inline}>
          <View style={[styles.dot, { backgroundColor: o.dot }]} />
          <Text style={[styles.overallLabel, { color: o.fg }]}>{report.overall.label}</Text>
        </View>
        <Text style={styles.overallHead}>{report.overall.headline}</Text>
        {report.overall.why.map((w) => <Text key={w} style={styles.small}>{w}</Text>)}
      </View>

      {history.length > 1 ? <HistoryStrip days={history} /> : null}

      <View style={styles.grid}>
        {report.dimensions.map((d) => (
          <AreaCard key={d.key} area={d} link={LINKS[d.key]} onLink={(h) => router.push(h as never)}
            onAsk={canAsk ? () => ask(d.ask) : undefined} />
        ))}
      </View>

      <Targets org={currentBusiness.id} report={report} onSaved={() => load(true)} />
      <Text style={styles.note}>{report.benchmarks}</Text>
    </ScrollView>
  );
}

function AreaCard({ area, link, onLink, onAsk }: {
  area: HealthArea; link: { label: string; href: string }; onLink: (h: string) => void; onAsk?: () => void;
}) {
  const [rule, setRule] = useState(false);
  const t = tone(area.status);
  return (
    <Card padding="lg" style={[styles.card, { borderTopColor: t.dot }]}>
      <View style={styles.cardHead}>
        <Text style={styles.cardTitle}>{area.title}</Text>
        <View style={[styles.badge, { backgroundColor: t.bg }]}>
          <View style={[styles.badgeDot, { backgroundColor: t.dot }]} />
          <Text style={[styles.badgeText, { color: t.fg }]}>{area.label}</Text>
        </View>
      </View>
      <Text style={styles.headline}>{area.headline}</Text>

      {area.facts.length ? (
        <View style={styles.facts}>
          {area.facts.map((f) => (
            <View key={f.label} style={styles.fact}>
              <Text style={styles.factLabel}>{f.label}</Text>
              <Text style={styles.factValue}>{f.value}</Text>
              {f.note ? <Text style={styles.factNote}>{f.note}</Text> : null}
            </View>
          ))}
        </View>
      ) : null}

      {area.why.length ? (
        <View style={{ gap: 4 }}>
          <Text style={styles.section}>Why</Text>
          {area.why.map((w) => <Text key={w} style={styles.bullet}>{`• ${w}`}</Text>)}
        </View>
      ) : null}
      {area.actions.length ? (
        <View style={{ gap: 4 }}>
          <Text style={styles.section}>What to do</Text>
          {area.actions.map((w) => <Text key={w} style={styles.bullet}>{`• ${w}`}</Text>)}
        </View>
      ) : null}

      <Pressable onPress={() => setRule((v) => !v)} style={styles.inline} accessibilityRole="button">
        {rule ? <ChevronUp size={15} color={colors.textSecondary} /> : <ChevronDown size={15} color={colors.textSecondary} />}
        <Text style={styles.ruleToggle}>How we judge this</Text>
      </Pressable>
      {rule ? <Text style={styles.rule}>{area.rule}</Text> : null}

      <View style={[styles.inline, { marginTop: 'auto' as never }]}>
        <Pressable onPress={() => onLink(link.href)} accessibilityRole="link"><Text style={styles.link}>{link.label}</Text></Pressable>
        {onAsk ? (
          <Pressable onPress={onAsk} style={styles.askBtn} accessibilityRole="button">
            <Sparkles size={14} color={colors.primary} />
            <Text style={styles.askText}>Ask the assistant</Text>
          </Pressable>
        ) : null}
      </View>
    </Card>
  );
}

function HistoryStrip({ days }: { days: HealthDay[] }) {
  const [hover, setHover] = useState<HealthDay | null>(null);
  const label: Record<string, string> = { critical: 'Needs urgent attention', weak: 'Needs attention', moderate: 'Mostly fine', good: 'Healthy', insufficient: 'Not enough data' };
  return (
    <Card padding="md" style={{ gap: 8 }}>
      <Text style={styles.section}>The last {days.length} days</Text>
      <View style={styles.strip}>
        {days.map((d) => (
          <Pressable key={d.day} onHoverIn={() => setHover(d)} onHoverOut={() => setHover(null)} onPress={() => setHover(d)}
            style={[styles.cell, { backgroundColor: tone(d.overall).dot, opacity: d.final ? 1 : 0.55 }]}
            accessibilityLabel={`${d.day}: ${label[d.overall] ?? d.overall}`} />
        ))}
      </View>
      <Text style={styles.small}>
        {hover
          ? `${new Date(`${hover.day}T00:00:00`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })}: ${label[hover.overall] ?? hover.overall}${hover.final ? '' : ' (today so far)'}`
          : 'Each square is one day: red needs urgent attention, orange needs attention, yellow mostly fine, green healthy. The pale square is today, still changing.'}
      </Text>
    </Card>
  );
}

function Targets({ org, report, onSaved }: { org: string; report: HealthReport; onSaved: () => void }) {
  const t = report.targets;
  const [open, setOpen] = useState(false);
  const [net, setNet] = useState(t.net_margin == null ? '' : String(t.net_margin));
  const [gross, setGross] = useState(t.gross_margin == null ? '' : String(t.gross_margin));
  const [cushion, setCushion] = useState(String(t.cash_buffer_days));
  const [terms, setTerms] = useState(String(t.supplier_terms_days));
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const num = (v: string) => (v.trim() === '' ? null : Number(v.replace(',', '.')));
  const save = async () => {
    setBusy(true); setMsg(null);
    try {
      await healthApi.saveTargets(org, { net_margin: num(net), gross_margin: num(gross),
        cash_buffer_days: Math.round(num(cushion) ?? 30), supplier_terms_days: Math.round(num(terms) ?? 30) });
      setMsg({ ok: true, text: 'Saved. Business Health now uses your targets.' });
      onSaved();
    } catch (e) { setMsg({ ok: false, text: e instanceof Error ? e.message : 'Could not save.' }); }
    finally { setBusy(false); }
  };
  return (
    <Card padding="lg" style={{ gap: spacing.sm }}>
      <Pressable onPress={() => setOpen((v) => !v)} style={styles.inline} accessibilityRole="button">
        <Target size={18} color={colors.primary} />
        <Text style={[styles.cardTitle, { flex: 1 }]}>Your targets</Text>
        {open ? <ChevronUp size={16} color={colors.textSecondary} /> : <ChevronDown size={16} color={colors.textSecondary} />}
      </Pressable>
      <Text style={styles.small}>
        {t.net_margin == null ? 'No profit target set: profit is compared with your own past.' : `Profit target: keep ${t.net_margin}% of sales.`}
        {` Cash cushion: ${t.cash_buffer_days} days. Suppliers are usually paid after ${t.supplier_terms_days} days.`}
      </Text>
      {open ? (
        <View style={{ gap: spacing.md }}>
          <Field label="Profit you want to keep, as % of sales (net profit margin)" hint="e.g. 10. Leave empty for no target." value={net} onChange={setNet} />
          <Field label="What you want left after the cost of goods, as % of sales (gross margin)" hint="Optional" value={gross} onChange={setGross} />
          <Field label="Cash cushion: how many days of normal spending to keep in cash" hint="30 is common" value={cushion} onChange={setCushion} />
          <Field label="Usual days to pay a supplier bill" hint="Used as the due date when a bill has none" value={terms} onChange={setTerms} />
          {msg ? <Text style={[styles.small, { color: msg.ok ? colors.success : colors.danger }]}>{msg.text}</Text> : null}
          <Button label="Save targets" onPress={save} loading={busy} />
        </View>
      ) : null}
    </Card>
  );
}

function Field({ label, hint, value, onChange }: { label: string; hint: string; value: string; onChange: (v: string) => void }) {
  return (
    <View style={{ gap: 4 }}>
      <Text style={styles.fieldLabel}>{label}</Text>
      <TextInput value={value} onChangeText={onChange} keyboardType="decimal-pad" style={styles.input} accessibilityLabel={label} />
      <Text style={styles.factNote}>{hint}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: colors.background },
  content: { padding: spacing.xl, gap: spacing.md, maxWidth: 1180, width: '100%', alignSelf: 'center', paddingBottom: 60 } as object,
  titleRow: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.md, alignItems: 'flex-end' },
  title: { fontSize: fontSizes.xxl, fontWeight: fontWeights.bold, color: colors.text },
  sub: { fontWeight: fontWeights.semibold, fontSize: fontSizes.md, color: colors.text, marginTop: 2 },
  pills: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  pill: { paddingHorizontal: 12, paddingVertical: 7, borderRadius: 999, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface },
  pillOn: { backgroundColor: colors.text, borderColor: colors.text },
  pillText: { fontSize: 13, color: colors.text, fontWeight: fontWeights.medium },
  overall: { borderRadius: 14, borderLeftWidth: 6, padding: spacing.lg, gap: 6 },
  inline: { flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
  dot: { width: 12, height: 12, borderRadius: 6 },
  overallLabel: { fontSize: 15, fontWeight: fontWeights.bold, textTransform: 'uppercase', letterSpacing: 0.3 } as object,
  overallHead: { fontSize: 19, fontWeight: fontWeights.semibold, color: colors.text, lineHeight: 26 },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.md },
  card: { flexGrow: 1, flexBasis: 340, gap: spacing.sm, borderTopWidth: 4 } as object,
  cardHead: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 },
  cardTitle: { fontSize: fontSizes.lg, fontWeight: fontWeights.semibold, color: colors.text },
  badge: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 10, paddingVertical: 4, borderRadius: 999 },
  badgeDot: { width: 8, height: 8, borderRadius: 4 },
  badgeText: { fontSize: 13, fontWeight: fontWeights.semibold },
  headline: { fontSize: 16, color: colors.text, fontWeight: fontWeights.medium, lineHeight: 23 },
  facts: { flexDirection: 'row', flexWrap: 'wrap', gap: 1, backgroundColor: colors.border, borderRadius: 10, overflow: 'hidden' },
  fact: { flexGrow: 1, flexBasis: 140, backgroundColor: colors.surfaceAlt, padding: 10, gap: 2 },
  factLabel: { fontSize: 12, color: colors.textSecondary },
  factValue: { fontSize: 15, fontWeight: fontWeights.semibold, color: colors.text },
  factNote: { fontSize: 12, color: colors.textSecondary },
  section: { fontSize: 13, fontWeight: fontWeights.semibold, color: colors.text, marginTop: 4 },
  bullet: { fontSize: 14, color: colors.text, lineHeight: 20 },
  ruleToggle: { fontSize: 13, color: colors.textSecondary, textDecorationLine: 'underline' },
  rule: { fontSize: 13, color: colors.textSecondary, lineHeight: 19, backgroundColor: colors.surfaceAlt, borderRadius: 8, padding: 10 },
  link: { fontSize: 14, color: colors.primary, fontWeight: fontWeights.semibold, textDecorationLine: 'underline' },
  askBtn: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 10, paddingVertical: 6, borderRadius: 999, borderWidth: 1, borderColor: colors.border },
  askText: { fontSize: 13, color: colors.primary, fontWeight: fontWeights.semibold },
  small: { fontSize: 13, color: colors.textSecondary, lineHeight: 19 },
  note: { fontSize: 12.5, color: colors.textSecondary, lineHeight: 18 },
  strip: { flexDirection: 'row', flexWrap: 'wrap', gap: 4 },
  cell: { width: 22, height: 22, borderRadius: 5 },
  fieldLabel: { fontSize: 14, color: colors.text, fontWeight: fontWeights.medium },
  input: { borderWidth: 1, borderColor: colors.border, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 9, fontSize: 15, color: colors.text, backgroundColor: colors.surface, maxWidth: 200, outlineStyle: 'none' } as object,
});
