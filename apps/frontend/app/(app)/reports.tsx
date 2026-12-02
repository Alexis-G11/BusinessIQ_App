/**
 * Reports: one period picker (a day, week, month, quarter, year or any dates) for five formal
 * statements. The preview is the real document: what you see is what prints and what saves as PDF.
 * Click a line to see the transactions behind it. Updates by itself when new records are posted.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Modal, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { ChevronLeft, ChevronRight, Download, FileSpreadsheet, Lock, Printer, Sparkles, X } from 'lucide-react-native';
import { useBusiness } from '@/context/BusinessContext';
import { useLayout } from '@/hooks/useLayout';
import { usePlan } from '@/lib/plans';
import { onDataChanged } from '@/lib/events';
import { Button } from '@/components/ui/Button';
import {
  fmtAmount, iso, makePeriod, parse, reportsApi, shift, statementHtml,
  type Activity, type PeriodMode, type ReportDoc, type ReportKind,
} from '@/lib/reports';
import { colors, fontSizes, fontWeights, spacing } from '@/theme';

const REPORTS: { key: ReportKind; title: string; question: string; full?: boolean }[] = [
  { key: 'income', title: 'Income statement', question: 'Did I make a profit?' },
  { key: 'balance', title: 'Balance sheet', question: 'What do I own and owe?', full: true },
  { key: 'cash', title: 'Cash flow', question: 'Where did my cash go?', full: true },
  { key: 'sales', title: 'Sales report', question: 'What did I sell?' },
  { key: 'expenses', title: 'Expenditure report', question: 'What did I spend on?' },
];
const MODES: [PeriodMode, string][] = [['day', 'Day'], ['week', 'Week'], ['month', 'Month'], ['quarter', 'Quarter'], ['year', 'Year'], ['custom', 'Custom']];
const ASK: Record<ReportKind, string> = {
  income: 'Explain my income statement for this period: why did profit change and what should I watch?',
  balance: 'Explain my balance sheet in simple words: what do I own, what do I owe, and is it healthy?',
  cash: 'Explain my cash flow for this period: why is my cash different from my profit?',
  sales: 'Explain my sales for this period: what sold best and what changed?',
  expenses: 'Explain my expenses for this period: which costs grew and where can I save?',
};

function DateInput({ value, onChange, label }: { value: string; onChange: (v: string) => void; label: string }) {
  if (Platform.OS !== 'web') return <Text style={styles.small}>{value}</Text>;
  return React.createElement('input', {
    type: 'date', value, max: iso(new Date()), 'aria-label': label,
    onChange: (e: { target: { value: string } }) => e.target.value && onChange(e.target.value),
    style: { border: `1px solid ${colors.border}`, borderRadius: 8, padding: '8px 10px', fontSize: 15, fontFamily: 'inherit', color: colors.text, background: '#fff' },
  });
}

export default function ReportsScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ report?: string; mode?: string; date?: string }>();
  const { currentBusiness } = useBusiness();
  const { isPhone } = useLayout();
  const { has } = usePlan(currentBusiness?.id);
  const [kind, setKind] = useState<ReportKind>((REPORTS.find((r) => r.key === params.report)?.key) ?? 'income');
  const [mode, setMode] = useState<PeriodMode>((MODES.find(([m]) => m === params.mode)?.[0]) ?? 'month');
  const [anchor, setAnchor] = useState<Date>(params.date ? parse(params.date) : new Date());
  const [custom, setCustom] = useState({ from: iso(new Date(new Date().getFullYear(), new Date().getMonth(), 1)), to: iso(new Date()) });
  const [compare, setCompare] = useState(false);
  const [doc, setDoc] = useState<ReportDoc | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [height, setHeight] = useState(900);
  const [drill, setDrill] = useState<{ code: string; data: Activity | null } | null>(null);
  const [excelBusy, setExcelBusy] = useState<string | null>(null);
  const frame = useRef<HTMLIFrameElement | null>(null);
  const seq = useRef(0);
  const org = currentBusiness?.id;
  const period = useMemo(() => makePeriod(mode, anchor, custom), [mode, anchor, custom]);
  const locked = !!REPORTS.find((r) => r.key === kind)?.full && !has('full_reports');
  const isFuture = parse(period.from) > new Date();

  const load = useCallback(async (fresh = false) => {
    if (!org || locked) return;
    const n = ++seq.current;
    setLoading(true);
    try {
      const d = await reportsApi.doc(org, kind, period, compare, fresh);
      if (n === seq.current) { setDoc(d); setError(null); }
    } catch (e) {
      if (n === seq.current) setError(e instanceof Error ? e.message : 'Could not make the report.');
    } finally { if (n === seq.current) setLoading(false); }
  }, [org, kind, period, compare, locked]);
  useEffect(() => { void load(); }, [load]);
  // New sales, expenses and payments show up by themselves when the period includes today.
  useEffect(() => onDataChanged(() => { if (doc?.provisional) void load(true); }), [load, doc?.provisional]);
  useEffect(() => { const t = setInterval(() => { if (doc?.provisional) void load(true); }, 60000); return () => clearInterval(t); }, [load, doc?.provisional]);

  useEffect(() => {
    if (Platform.OS !== 'web') return;
    const onMsg = (e: MessageEvent) => {
      if (e.data?.biqHeight) setHeight(Math.max(400, Number(e.data.biqHeight) + 24));
      if (e.data?.biqDrill && org && has('full_reports')) {
        const code = String(e.data.biqDrill);
        setDrill({ code, data: null });
        reportsApi.activity(org, code, period).then((data) => setDrill({ code, data })).catch(() => setDrill(null));
      }
    };
    window.addEventListener('message', onMsg);
    return () => window.removeEventListener('message', onMsg);
  }, [org, period, has]);

  const html = useMemo(() => (doc ? statementHtml(doc, { interactive: true, cmpLabel: period.cmpLabel }) : ''), [doc, period.cmpLabel]);
  const print = () => {
    if (!doc || typeof document === 'undefined') return;
    // Print the clean document (no hints, no click targets) from a hidden frame.
    const f = document.createElement('iframe');
    f.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0';
    document.body.appendChild(f);
    f.srcdoc = statementHtml(doc, { interactive: false, cmpLabel: period.cmpLabel });
    f.onload = () => { f.contentWindow?.focus(); f.contentWindow?.print(); setTimeout(() => f.remove(), 60000); };
  };
  const excel = async (which: ReportKind | 'all') => {
    if (!org) return;
    setExcelBusy(which);
    try { await reportsApi.excel(org, which, period, compare); }
    catch (e) { setError(e instanceof Error ? e.message : 'Could not make the Excel file.'); }
    finally { setExcelBusy(null); }
  };
  const openSource = (type: string | null, id: string | null) => {
    if (!id) return;
    if (type === 'sale') { setDrill(null); router.push(`/(app)/invoices/view?sale=${id}` as never); }
    if (type === 'payment') { setDrill(null); router.push(`/(app)/invoices/view?payment=${id}` as never); }
  };

  return (
    <ScrollView style={styles.page} contentContainerStyle={[styles.content, isPhone && { padding: spacing.md }]}>
      <Text style={styles.title}>Reports</Text>
      <Text style={styles.sub}>Formal statements made from your recorded transactions. Pick a report and a period.</Text>

      <View style={styles.reports}>
        {REPORTS.map((r) => {
          const lock = r.full && !has('full_reports');
          return (
            <Pressable key={r.key} onPress={() => setKind(r.key)} style={[styles.rcard, kind === r.key && styles.rcardOn]} accessibilityRole="tab"
              accessibilityState={{ selected: kind === r.key }}>
              <View style={styles.inline}>
                <Text style={[styles.rtitle, kind === r.key && { color: colors.primary }]}>{r.title}</Text>
                {lock ? <Lock size={13} color={colors.textSecondary} /> : null}
              </View>
              <Text style={styles.rq}>{r.question}</Text>
            </Pressable>
          );
        })}
      </View>

      <View style={styles.bar}>
        <View style={styles.modes}>
          {MODES.map(([m, label]) => (
            <Pressable key={m} onPress={() => setMode(m)} style={[styles.mode, mode === m && styles.modeOn]} accessibilityRole="button">
              <Text style={[styles.modeText, mode === m && { color: '#fff' }]}>{label}</Text>
            </Pressable>
          ))}
        </View>
        {mode === 'custom' ? (
          <View style={styles.inline}>
            <DateInput label="From" value={custom.from} onChange={(v) => setCustom((c) => ({ ...c, from: v }))} />
            <Text style={styles.small}>to</Text>
            <DateInput label="To" value={custom.to} onChange={(v) => setCustom((c) => ({ ...c, to: v }))} />
          </View>
        ) : (
          <View style={styles.inline}>
            <Pressable onPress={() => setAnchor((a) => shift(mode, a, -1))} style={styles.arrow} accessibilityLabel="Previous period"><ChevronLeft size={18} color={colors.text} /></Pressable>
            <Text style={styles.periodLabel}>{period.label}</Text>
            <Pressable onPress={() => setAnchor((a) => shift(mode, a, 1))} style={styles.arrow} accessibilityLabel="Next period"><ChevronRight size={18} color={colors.text} /></Pressable>
            {mode === 'day' ? <DateInput label="Pick a day" value={iso(anchor)} onChange={(v) => setAnchor(parse(v))} /> : null}
            <Pressable onPress={() => setAnchor(new Date())}><Text style={styles.link}>{mode === 'day' ? 'Today' : `This ${mode}`}</Text></Pressable>
          </View>
        )}
        <Pressable onPress={() => setCompare((v) => !v)} style={styles.inline} accessibilityRole="checkbox" accessibilityState={{ checked: compare }}>
          <View style={[styles.box, compare && styles.boxOn]}>{compare ? <Text style={styles.tick}>✓</Text> : null}</View>
          <Text style={styles.compareText}>{`Compare with ${kind === 'balance' ? `the end of ${period.cmpLabel}` : period.cmpLabel}`}</Text>
        </Pressable>
      </View>

      {locked ? (
        <View style={styles.locked}>
          <Lock size={18} color={colors.textSecondary} />
          <Text style={styles.lockedText}>The balance sheet and cash flow statement are in the Growth plan.</Text>
          <Pressable onPress={() => router.push('/(app)/billing' as never)}><Text style={styles.link}>See plans</Text></Pressable>
        </View>
      ) : (
        <>
          <View style={styles.actions}>
            <Button label="Print" variant="outline" size="sm" onPress={print} disabled={!doc} leftIcon={<Printer size={15} color={colors.text} />} />
            <Button label="Save as PDF" variant="outline" size="sm" onPress={print} disabled={!doc} leftIcon={<Download size={15} color={colors.text} />} />
            <Button label="Excel" variant="outline" size="sm" loading={excelBusy === kind} onPress={() => excel(kind)} disabled={!doc} leftIcon={<FileSpreadsheet size={15} color={colors.text} />} />
            {has('full_reports') ? <Button label="All five in one Excel" variant="ghost" size="sm" loading={excelBusy === 'all'} onPress={() => excel('all')} /> : null}
            {has('ai_assistant') ? (
              <Pressable onPress={() => router.push(`/(app)/ai-assistant?q=${encodeURIComponent(`${ASK[kind]} (${period.label})`)}` as never)} style={styles.ask}>
                <Sparkles size={14} color={colors.primary} /><Text style={styles.askText}>Ask the assistant</Text>
              </Pressable>
            ) : null}
            {loading ? <Text style={styles.small}>Updating…</Text> : null}
          </View>
          {Platform.OS === 'web' ? <Text style={styles.small}>{`To save a PDF, choose "Save as PDF" as the printer.${has('full_reports') ? ' Click an underlined line to see the transactions behind it.' : ''}`}</Text> : null}
          {isFuture ? <Text style={styles.small}>This period has not started yet, so it has no transactions.</Text> : null}
          {error ? <Text style={styles.err}>{error}</Text> : null}
          {doc ? (
            <View style={styles.paperWrap}>
              {Platform.OS === 'web'
                ? React.createElement('iframe', { ref: frame, srcDoc: html, title: doc.title, style: { width: '100%', height, border: 0, background: '#fff', display: 'block' } })
                : <Text style={styles.small}>Open BusinessIQ in a browser to see the formal statement.</Text>}
            </View>
          ) : !error ? <Text style={styles.small}>Making the report…</Text> : null}
        </>
      )}

      <Modal visible={!!drill} transparent animationType="fade" onRequestClose={() => setDrill(null)}>
        <Pressable style={styles.overlay} onPress={() => setDrill(null)}>
          <Pressable style={styles.sheet} onPress={() => undefined}>
            <View style={styles.sheetHead}>
              <Text style={styles.sheetTitle}>{drill?.data?.name ?? 'Transactions'}</Text>
              <Pressable onPress={() => setDrill(null)} accessibilityLabel="Close"><X size={20} color={colors.text} /></Pressable>
            </View>
            <Text style={styles.small}>{`${period.label}${drill?.data ? ` · ${drill.data.total.toLocaleString()} transaction${drill.data.total === 1 ? '' : 's'}${drill.data.total > drill.data.lines.length ? ` (latest ${drill.data.lines.length})` : ''}` : ''}`}</Text>
            <ScrollView style={{ maxHeight: 460 }}>
              {!drill?.data ? <Text style={styles.small}>Loading…</Text> : drill.data.lines.length === 0 ? <Text style={styles.small}>No transactions in this period.</Text> : (
                drill.data.lines.map((l, i) => (
                  <Pressable key={i} onPress={() => openSource(l.source_type, l.source_id)} style={styles.drillRow}>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.drillDesc} numberOfLines={2}>{l.description || l.entry}</Text>
                      <Text style={styles.small}>{`${l.date} · ${l.entry}`}</Text>
                    </View>
                    <Text style={styles.drillAmt}>{l.debit ? fmtAmount(l.debit, doc?.exponent ?? 2) : ''}</Text>
                    <Text style={[styles.drillAmt, { color: colors.textSecondary }]}>{l.credit ? `(${fmtAmount(l.credit, doc?.exponent ?? 2)})` : ''}</Text>
                  </Pressable>
                ))
              )}
            </ScrollView>
            <Text style={styles.small}>Left column: amounts added to this account (debits). Right: amounts taken off (credits). Tap a sale to open its receipt or invoice.</Text>
          </Pressable>
        </Pressable>
      </Modal>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: colors.background },
  content: { padding: spacing.xl, gap: spacing.md, maxWidth: 1100, width: '100%', alignSelf: 'center', paddingBottom: 60 } as object,
  title: { fontSize: fontSizes.xxl, fontWeight: fontWeights.bold, color: colors.text },
  sub: { fontSize: fontSizes.md, color: colors.textSecondary },
  reports: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  rcard: { flexGrow: 1, flexBasis: 170, borderWidth: 1, borderColor: colors.border, borderRadius: 12, padding: 12, backgroundColor: colors.surface, gap: 2 },
  rcardOn: { borderColor: colors.primary, borderWidth: 2, backgroundColor: '#F3FBF6' },
  rtitle: { fontSize: 15, fontWeight: fontWeights.semibold, color: colors.text },
  rq: { fontSize: 13, color: colors.textSecondary },
  bar: { backgroundColor: colors.surface, borderRadius: 12, borderWidth: 1, borderColor: colors.border, padding: spacing.md, gap: spacing.sm },
  modes: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  mode: { paddingHorizontal: 13, paddingVertical: 7, borderRadius: 999, borderWidth: 1, borderColor: colors.border },
  modeOn: { backgroundColor: colors.text, borderColor: colors.text },
  modeText: { fontSize: 13.5, color: colors.text, fontWeight: fontWeights.medium },
  inline: { flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
  arrow: { width: 34, height: 34, borderRadius: 17, borderWidth: 1, borderColor: colors.border, alignItems: 'center', justifyContent: 'center' },
  periodLabel: { fontSize: 16, fontWeight: fontWeights.semibold, color: colors.text, minWidth: 120 },
  link: { color: colors.primary, fontSize: 14, fontWeight: fontWeights.semibold, textDecorationLine: 'underline' },
  box: { width: 20, height: 20, borderRadius: 5, borderWidth: 2, borderColor: colors.borderDark, alignItems: 'center', justifyContent: 'center' },
  boxOn: { backgroundColor: colors.primary, borderColor: colors.primary },
  tick: { color: '#fff', fontSize: 13, fontWeight: fontWeights.bold, lineHeight: 15 },
  compareText: { fontSize: 14, color: colors.text },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'center' },
  ask: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 10, paddingVertical: 6, borderRadius: 999, borderWidth: 1, borderColor: colors.border },
  askText: { fontSize: 13, color: colors.primary, fontWeight: fontWeights.semibold },
  small: { fontSize: 13, color: colors.textSecondary, lineHeight: 18 },
  err: { color: colors.danger, fontSize: fontSizes.sm },
  paperWrap: { backgroundColor: '#fff', borderRadius: 4, borderWidth: 1, borderColor: colors.border, overflow: 'hidden', boxShadow: '0 4px 24px rgba(16,24,40,.08)' } as object,
  locked: { backgroundColor: colors.surface, borderRadius: 12, padding: spacing.xl, gap: 8, borderWidth: 1, borderColor: colors.border, alignItems: 'flex-start' },
  lockedText: { fontSize: fontSizes.md, color: colors.text },
  overlay: { flex: 1, backgroundColor: 'rgba(16,24,40,.45)', alignItems: 'center', justifyContent: 'center', padding: spacing.md },
  sheet: { backgroundColor: colors.surface, borderRadius: 14, padding: spacing.lg, width: '100%', maxWidth: 640, gap: 8 },
  sheetHead: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  sheetTitle: { fontSize: fontSizes.lg, fontWeight: fontWeights.semibold, color: colors.text },
  drillRow: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 8, borderBottomWidth: 1, borderColor: colors.border },
  drillDesc: { fontSize: 14, color: colors.text },
  drillAmt: { width: 110, textAlign: 'right', fontSize: 14, fontWeight: fontWeights.semibold, color: colors.text },
});
