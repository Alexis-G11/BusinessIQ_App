import React, { useMemo, useState } from 'react';
import { Platform, ScrollView, StyleSheet, Text, TextInput, TouchableOpacity, View } from 'react-native';
import { useRouter } from 'expo-router';
import * as DocumentPicker from 'expo-document-picker';
import { AlertTriangle, CheckCircle2, ClipboardPaste, Download, FileSpreadsheet } from 'lucide-react-native';
import { useBusiness } from '@/context/BusinessContext';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { FilterSelect } from '@/components/ui/FilterSelect';
import { formatCurrency } from '@/lib/format';
import { useCurrencies } from '@/hooks/useCurrencies';
import { downloadText, errorsToCsv, type ImportSource } from '@/lib/productImport';
import {
  SALES_FIELDS,
  SALES_TEMPLATE_CSV,
  missingSalesFields,
  previewSales,
  summarizeSales,
  runSalesImport,
  type SalesField,
  type SalesMapping,
  type SalesPreview,
  type SalesProgress,
} from '@/lib/salesImport';
import { colors, fontSizes, fontWeights, spacing } from '@/theme';
import { PageTabs, SALES_TABS } from '@/components/nav/PageTabs';

type Stage = 'choose' | 'map' | 'running' | 'done';
const MB = 1024 * 1024;

const METHODS = [
  { key: 'cash', label: 'Cash' },
  { key: 'mobile_money', label: 'Mobile money' },
  { key: 'card', label: 'Card' },
  { key: 'bank', label: 'Bank transfer' },
  { key: 'other', label: 'Other' },
];

export default function SalesImportScreen() {
  const router = useRouter();
  const { currentBusiness } = useBusiness();
  const cur = useCurrencies();
  const [fileCurrencyPick, setFileCurrency] = useState<string | null>(null);
  const fileCurrency = (fileCurrencyPick ?? cur.main).toUpperCase();
  const [tab, setTab] = useState<'file' | 'paste'>('file');
  const [stage, setStage] = useState<Stage>('choose');
  const [source, setSource] = useState<ImportSource | null>(null);
  const [preview, setPreview] = useState<SalesPreview | null>(null);
  const [mapping, setMapping] = useState<SalesMapping>({});
  const [dateOrder, setDateOrder] = useState<'dmy' | 'mdy'>('dmy');
  const [method, setMethod] = useState('cash');
  const [pasted, setPasted] = useState('');
  const [progress, setProgress] = useState<SalesProgress | null>(null);
  const [error, setError] = useState<string | null>(null);

  const currency = (currentBusiness?.currency ?? '').toUpperCase();
  const exponent = currentBusiness?.currency_exponent ?? 2;

  const load = async (next: ImportSource) => {
    setError(null);
    try {
      const p = await previewSales(next);
      if (!p.rows.length) throw new Error('We couldn’t find any sales rows under the column names.');
      setSource(next);
      setPreview(p);
      setMapping(p.mapping);
      setDateOrder(p.dateOrder);
      setStage('map');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'We couldn’t read that file. Save it as .csv or .xlsx and try again.');
    }
  };

  const pickFile = async () => {
    const result = await DocumentPicker.getDocumentAsync({
      type: ['text/csv', 'text/comma-separated-values', 'text/plain', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'application/vnd.ms-excel'],
      copyToCacheDirectory: true,
      multiple: false,
    });
    if (result.canceled || !result.assets?.length) return;
    const asset = result.assets[0];
    const name = asset.name ?? 'file';
    if (/\.xls$/i.test(name)) {
      setError('This is an old Excel file (.xls). In Excel choose File → Save As → .xlsx or .csv, then upload that.');
      return;
    }
    const isExcel = /\.xlsx$/i.test(name) || asset.mimeType?.includes('spreadsheetml');
    const size = asset.size ?? 0;
    if (size > 80 * MB) {
      setError('That file is very large. Export one day or one week at a time and upload each file.');
      return;
    }
    const web = Platform.OS === 'web' ? (asset as unknown as { file?: File }).file : undefined;
    if (isExcel) await load({ kind: 'xlsx', data: web ?? (await (await fetch(asset.uri)).arrayBuffer()), name, size });
    else await load({ kind: 'csv', file: web ?? (await (await fetch(asset.uri)).text()), name, size });
  };

  const start = async () => {
    if (!currentBusiness || !source || !preview) return;
    const missing = missingSalesFields(mapping);
    if (missing.length) {
      setError(`Choose ${missing.join(' and ')}.`);
      return;
    }
    setError(null);
    setStage('running');
    setProgress({ linesSent: 0, receiptsCreated: 0, receiptsAlreadyImported: 0, revenueCents: 0, refundsCreated: 0, refundedCents: 0, errors: [], errorCount: 0, warnings: [], done: false });
    try {
      await runSalesImport({
        organizationId: currentBusiness.id, source, mapping, headerRow: preview.headerRow,
        dateOrder, defaultPaymentMethod: method, onProgress: setProgress,
        defaultCurrency: fileCurrency === cur.main ? null : fileCurrency,
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : 'The upload stopped. Upload the same file again: sales already recorded are skipped.');
    }
    setStage('done');
  };

  const columnOptions = (preview?.headers ?? []).map((h, i) => ({ key: String(i), label: h || `Column ${i + 1}` }));
  const nothingSaved = !!progress && progress.receiptsCreated === 0 && progress.refundsCreated === 0 && progress.errorCount > 0;
  const summary = useMemo(() => (preview ? summarizeSales(preview.allRows, mapping) : null), [preview, mapping]);

  return (
    <ScrollView style={styles.page} contentContainerStyle={styles.content}>
      <PageTabs tabs={SALES_TABS} />
      <Text style={styles.title}>Upload sales</Text>
      <Text style={styles.subtitle}>
        Use a sales report exported from your till or POS. BusinessIQ records each receipt once, takes the items out of stock and updates your books. Uploading the same report again never counts a sale twice.
      </Text>

      {error && (
        <View style={styles.errorBox}>
          <AlertTriangle size={16} color={colors.danger} />
          <Text style={styles.errorText}>{error}</Text>
        </View>
      )}

      {stage === 'choose' && (
        <>
          <View style={styles.tabs}>
            <Tab active={tab === 'file'} label="Upload a file" icon={<FileSpreadsheet size={16} color={tab === 'file' ? colors.textInverse : colors.text} />} onPress={() => setTab('file')} />
            <Tab active={tab === 'paste'} label="Paste rows" icon={<ClipboardPaste size={16} color={tab === 'paste' ? colors.textInverse : colors.text} />} onPress={() => setTab('paste')} />
          </View>
          {tab === 'file' ? (
            <Card>
              <Text style={styles.cardTitle}>Sales report: Excel (.xlsx) or CSV</Text>
              <Text style={styles.cardText}>
                One row per item sold. Any column names and order work: you’ll confirm the columns on the next screen.
              </Text>
              <View style={styles.row}>
                <Button label="Choose file" size="lg" onPress={pickFile} leftIcon={<FileSpreadsheet size={18} color={colors.textInverse} />} />
                {Platform.OS === 'web' && (
                  <Button label="Example file" variant="ghost" leftIcon={<Download size={16} color={colors.primary} />} onPress={() => downloadText('businessiq-sales-example.csv', SALES_TEMPLATE_CSV)} />
                )}
              </View>
            </Card>
          ) : (
            <Card>
              <Text style={styles.cardTitle}>Paste rows from Excel or Google Sheets</Text>
              <Text style={styles.cardText}>Include the row with the column names.</Text>
              <TextInput style={styles.pasteBox} multiline value={pasted} onChangeText={setPasted}
                placeholder={'Date\tReceipt\tProduct\tQty\tPrice\n28/11/2026\tR-1001\tGolden Rice 5kg\t1\t12600'}
                placeholderTextColor={colors.textSecondary} accessibilityLabel="Pasted sales rows" />
              <Button label="Continue" size="lg" disabled={!pasted.trim()} onPress={() => load({ kind: 'paste', text: pasted })} />
            </Card>
          )}
          <Card>
            <Text style={styles.cardTitle}>What the report needs</Text>
            {[
              ['Date', 'Required', 'When the sale happened, e.g. 28/11/2026 or 2026-11-28 (a time is fine too)'],
              ['Barcode, SKU or Product name', 'Required', 'At least one, to find the product. Barcode is the most reliable'],
              ['Unit price or Line total', 'Required', `In ${currency || 'your currency'}. Line total is the amount for that line, not the whole receipt`],
              ['Receipt number', 'Strongly recommended', 'Groups lines into one sale and stops double counting'],
              ['Quantity', 'Optional', '1 if missing. Weighed items (0.75 kg) are recorded at the amount charged'],
              ['Discount', 'Optional', 'Discount given on the line'],
              ['Payment method', 'Optional', 'Cash, MoMo, Airtel, card, bank… The choice on the next screen is used if missing'],
            ].map(([col, need, what]) => (
              <View key={col} style={styles.guideRow}>
                <Text style={[styles.guideCol, { fontWeight: fontWeights.semibold }]}>{col}</Text>
                <Text style={[styles.guideNeed, need === 'Required' && { color: colors.primary, fontWeight: fontWeights.semibold }]}>{need}</Text>
                <Text style={styles.guideWhat}>{what}</Text>
              </View>
            ))}
            <Text style={styles.note}>
              Products must already be in BusinessIQ (import your product list first). Receipts containing a product we can’t find are skipped whole and listed, so you can add the product and upload the same file again.
            </Text>
          </Card>
        </>
      )}

      {stage === 'map' && preview && (
        <>
          <Card>
            <Text style={styles.cardTitle}>Confirm the columns</Text>
            <Text style={styles.cardText}>We matched what we could. Change any that are wrong.</Text>
            <View style={styles.mapGrid}>
              {SALES_FIELDS.map((f) => (
                <View key={f.key} style={styles.mapCell}>
                  <FilterSelect
                    label={f.label}
                    value={mapping[f.key] === undefined ? 'none' : String(mapping[f.key])}
                    options={[{ key: 'none', label: 'Not in my file' }, ...columnOptions]}
                    onChange={(k) => setMapping((m) => {
                      const next = { ...m };
                      if (k === 'none') delete next[f.key as SalesField];
                      else {
                        const idx = Number(k);
                        for (const other of Object.keys(next) as SalesField[]) if (next[other] === idx) delete next[other];
                        next[f.key as SalesField] = idx;
                      }
                      return next;
                    })}
                    minWidth={0}
                  />
                  <Text style={styles.mapHelp}>{f.help}</Text>
                </View>
              ))}
            </View>
            <View style={styles.mapGrid}>
              <View style={styles.mapCell}>
                <FilterSelect label="Dates are written" value={dateOrder} minWidth={0}
                  options={[{ key: 'dmy', label: 'Day first (28/11/2026)' }, { key: 'mdy', label: 'Month first (11/28/2026)' }]}
                  onChange={(k) => setDateOrder(k as 'dmy' | 'mdy')} />
              </View>
              <View style={styles.mapCell}>
                <FilterSelect label={mapping.payment_method === undefined ? 'All sales were paid by' : 'If a row has no payment method'} value={method} minWidth={0}
                  options={METHODS} onChange={setMethod} />
              </View>
              {cur.multi && (
                <View style={styles.mapCell}>
                  <FilterSelect label={mapping.currency === undefined ? 'Amounts in this file are in' : 'If a row has no currency'} value={fileCurrency} minWidth={0}
                    options={cur.codes.map((c) => ({ key: c, label: c === cur.main ? `${c} (main)` : c }))} onChange={setFileCurrency} />
                </View>
              )}
            </View>
            {missingSalesFields(mapping).length > 0 && (
              <Text style={[styles.note, { color: colors.danger }]}>Still needed: {missingSalesFields(mapping).join(', ')}.</Text>
            )}
          </Card>
          {missingSalesFields(mapping).length === 0 && summary && (
            <Card>
              <Text style={styles.cardTitle}>In this file</Text>
              <View style={styles.stats}>
                <Stat label="Sales" value={summary.sales.toLocaleString()} />
                <Stat label="Refunds" value={summary.refunds.toLocaleString()} />
                <Stat label="Lines" value={summary.lines.toLocaleString()} />
              </View>
              <Text style={styles.cardText}>
                {summary.refunds > 0
                  ? 'Refunds put the goods back in stock and take the money back out of the till or MoMo. Sales already recorded before are skipped.'
                  : 'No refunds found. Lines with a minus quantity or amount, or marked as a refund or return, are recorded as refunds.'}
              </Text>
            </Card>
          )}
          <Card>
            <Text style={styles.cardTitle}>Preview</Text>
            <ScrollView horizontal>
              <View>
                <View style={[styles.tr, styles.thRow]}>
                  {SALES_FIELDS.filter((f) => mapping[f.key] !== undefined).map((f) => <Text key={f.key} style={[styles.td, styles.th]}>{f.label}</Text>)}
                </View>
                {preview.rows.slice(0, 6).map((r, i) => (
                  <View key={i} style={styles.tr}>
                    {SALES_FIELDS.filter((f) => mapping[f.key] !== undefined).map((f) => (
                      <Text key={f.key} style={styles.td} numberOfLines={1}>{r[mapping[f.key] as number] ?? ''}</Text>
                    ))}
                  </View>
                ))}
              </View>
            </ScrollView>
          </Card>
          <View style={styles.row}>
            <Button label="Record these sales" size="lg" onPress={start} disabled={missingSalesFields(mapping).length > 0} />
            <Button label="Choose another file" variant="outline" size="lg" onPress={() => { setStage('choose'); setPreview(null); }} />
          </View>
        </>
      )}

      {(stage === 'running' || stage === 'done') && progress && (
        <Card>
          <View style={styles.head}>
            {stage === 'done' && !error && !nothingSaved ? <CheckCircle2 size={22} color={colors.primary} /> : null}
            {stage === 'done' && (nothingSaved || error) ? <AlertTriangle size={22} color={colors.warning} /> : null}
            <Text style={styles.cardTitle}>
              {stage === 'running' ? 'Recording sales…'
                : error ? 'Upload stopped'
                : nothingSaved ? 'No sales were recorded'
                : progress.receiptsCreated === 0 && progress.receiptsAlreadyImported > 0 ? 'These sales were already recorded'
                : 'Sales recorded'}
            </Text>
          </View>
          <View style={styles.stats}>
            <Stat label="Lines read" value={progress.linesSent.toLocaleString()} />
            <Stat label="Receipts recorded" value={progress.receiptsCreated.toLocaleString()} />
            <Stat label="Already recorded before" value={progress.receiptsAlreadyImported.toLocaleString()} />
            <Stat label="Sales value" value={formatCurrency(progress.revenueCents / 100, currency || 'USD', exponent)} />
            {progress.refundsCreated > 0 && <Stat label="Refunds recorded" value={progress.refundsCreated.toLocaleString()} />}
            {progress.refundsCreated > 0 && <Stat label="Refunded" value={formatCurrency(progress.refundedCents / 100, currency || 'USD', exponent)} />}
            <Stat label="Lines with problems" value={progress.errorCount.toLocaleString()} warn={progress.errorCount > 0} />
          </View>
          {progress.errors.length > 0 && (
            <View style={styles.issueBox}>
              <Text style={styles.issueTitle}>Lines we couldn’t record</Text>
              {progress.errors.slice(0, 8).map((e) => <Text key={`${e.row_number}-${e.message}`} style={styles.issue}>Row {e.row_number}: {e.message}</Text>)}
              {Platform.OS === 'web' && (
                <TouchableOpacity onPress={() => downloadText('sales-upload-problems.csv', errorsToCsv(progress.errors))}>
                  <Text style={styles.link}>Download the full list</Text>
                </TouchableOpacity>
              )}
            </View>
          )}
          {progress.warnings.length > 0 && (
            <View style={[styles.issueBox, { backgroundColor: colors.surfaceAlt }]}>
              <Text style={styles.issueTitle}>Worth checking</Text>
              {progress.warnings.slice(0, 5).map((w, i) => <Text key={i} style={styles.issue}>Row {w.row_number}: {w.message}</Text>)}
            </View>
          )}
          {stage === 'done' && (
            <View style={styles.row}>
              <Button label="See dashboard" onPress={() => router.push('/(app)' as never)} />
              <Button label="Upload another report" variant="outline" onPress={() => { setStage('choose'); setProgress(null); setPreview(null); setError(null); }} />
            </View>
          )}
        </Card>
      )}
    </ScrollView>
  );
}

function Tab({ active, label, icon, onPress }: { active: boolean; label: string; icon: React.ReactNode; onPress: () => void }) {
  return (
    <TouchableOpacity onPress={onPress} style={[styles.tab, active && styles.tabActive]} accessibilityRole="tab" accessibilityState={{ selected: active }}>
      {icon}
      <Text style={[styles.tabText, active && styles.tabTextActive]}>{label}</Text>
    </TouchableOpacity>
  );
}

function Stat({ label, value, warn }: { label: string; value: string; warn?: boolean }) {
  return (
    <View style={styles.stat}>
      <Text style={[styles.statValue, warn && { color: colors.warning }]}>{value}</Text>
      <Text style={styles.statLabel}>{label}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: colors.background } as any,
  content: { padding: spacing.xl, gap: spacing.lg, maxWidth: 960, width: '100%', alignSelf: 'center' } as any,
  title: { fontSize: fontSizes.xxl, fontWeight: fontWeights.bold, color: colors.text, letterSpacing: -0.5 } as any,
  subtitle: { fontSize: fontSizes.md, color: colors.textSecondary, lineHeight: 22, marginTop: -spacing.sm, maxWidth: 700 } as any,
  errorBox: { flexDirection: 'row', gap: spacing.sm, backgroundColor: colors.dangerBg, padding: spacing.md, borderRadius: 8 } as any,
  errorText: { flex: 1, color: colors.danger, fontSize: fontSizes.sm, lineHeight: 20 } as any,
  tabs: { flexDirection: 'row', gap: spacing.sm, flexWrap: 'wrap' } as any,
  tab: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 14, paddingVertical: 9, borderRadius: 999, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface } as any,
  tabActive: { backgroundColor: colors.ink, borderColor: colors.ink } as any,
  tabText: { fontSize: fontSizes.sm, color: colors.text, fontWeight: fontWeights.medium } as any,
  tabTextActive: { color: colors.textInverse } as any,
  cardTitle: { fontSize: fontSizes.lg, fontWeight: fontWeights.semibold, color: colors.text } as any,
  cardText: { fontSize: fontSizes.sm, color: colors.textSecondary, lineHeight: 20, marginTop: 4, marginBottom: spacing.md } as any,
  row: { flexDirection: 'row', gap: spacing.sm, flexWrap: 'wrap', alignItems: 'center' } as any,
  note: { fontSize: fontSizes.sm, color: colors.textSecondary, lineHeight: 20, marginTop: spacing.md } as any,
  pasteBox: { minHeight: 160, borderWidth: 1, borderColor: colors.border, borderRadius: 8, padding: spacing.md, fontFamily: Platform.OS === 'web' ? 'ui-monospace, Menlo, monospace' : undefined, fontSize: 13, color: colors.text, marginBottom: spacing.md, textAlignVertical: 'top' } as any,
  guideRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: colors.border } as any,
  guideCol: { width: 210, fontSize: fontSizes.sm, color: colors.text } as any,
  guideNeed: { width: 160, fontSize: fontSizes.sm, color: colors.textSecondary } as any,
  guideWhat: { flex: 1, minWidth: 240, fontSize: fontSizes.sm, color: colors.textSecondary } as any,
  mapGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.md, marginBottom: spacing.md } as any,
  mapCell: { flexBasis: 260, flexGrow: 1, gap: 4 } as any,
  mapHelp: { fontSize: 12, color: colors.textSecondary } as any,
  tr: { flexDirection: 'row', borderBottomWidth: 1, borderBottomColor: colors.border } as any,
  thRow: { borderBottomColor: colors.borderDark } as any,
  td: { width: 140, paddingVertical: 7, paddingRight: 10, fontSize: fontSizes.sm, color: colors.text } as any,
  th: { fontSize: 12, color: colors.textSecondary, fontWeight: fontWeights.semibold } as any,
  head: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, marginBottom: spacing.md } as any,
  stats: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xl, marginBottom: spacing.md } as any,
  stat: { minWidth: 120 } as any,
  statValue: { fontSize: 26, fontWeight: fontWeights.bold, color: colors.text, fontVariant: ['tabular-nums'] } as any,
  statLabel: { fontSize: fontSizes.sm, color: colors.textSecondary } as any,
  issueBox: { backgroundColor: colors.warningBg, borderRadius: 8, padding: spacing.md, gap: 6, marginBottom: spacing.md } as any,
  issueTitle: { fontSize: fontSizes.md, fontWeight: fontWeights.semibold, color: colors.text } as any,
  issue: { fontSize: fontSizes.sm, color: colors.text } as any,
  link: { fontSize: fontSizes.sm, color: colors.primary, fontWeight: fontWeights.semibold, marginTop: 4 } as any,
});
