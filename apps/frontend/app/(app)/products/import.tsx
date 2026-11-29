import React, { useRef, useState } from 'react';
import { Linking, Platform, ScrollView, StyleSheet, Text, TextInput, TouchableOpacity, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import * as DocumentPicker from 'expo-document-picker';
import { FileSpreadsheet, ClipboardPaste, Download, CheckCircle2, AlertTriangle } from 'lucide-react-native';
import { useBusiness } from '@/context/BusinessContext';
import { useCurrencies } from '@/hooks/useCurrencies';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { formatCurrency } from '@/lib/format';
import { emitDataChanged } from '@/lib/events';
import {
  IMPORT_FIELDS,
  TEMPLATE_CSV,
  TEMPLATE_GUIDE,
  TEMPLATE_XLSX_PATH,
  downloadText,
  errorsToCsv,
  previewSource,
  runImport,
  type ColumnMapping,
  type ImportField,
  type ImportProgress,
  type ImportSource,
  type PreviewData,
} from '@/lib/productImport';
import { colors, fontSizes, fontWeights, spacing } from '@/theme';

type Stage = 'choose' | 'map' | 'running' | 'done';

const MB = 1024 * 1024;

function openTemplate() {
  if (Platform.OS === 'web') {
    const a = document.createElement('a');
    a.href = TEMPLATE_XLSX_PATH;
    a.download = 'businessiq-products-template.xlsx';
    document.body.appendChild(a);
    a.click();
    a.remove();
    return;
  }
  const base = process.env.EXPO_PUBLIC_APP_URL;
  if (base) Linking.openURL(`${base.replace(/\/$/, '')}${TEMPLATE_XLSX_PATH}`);
}

export default function ImportProductsScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ tab?: string }>();
  const { currentBusiness } = useBusiness();
  const cur = useCurrencies();
  const [priceCurrency, setPriceCurrency] = useState<string | null>(null);
  const priceIn = (priceCurrency ?? cur.main).toUpperCase();
  const [tab, setTab] = useState<'file' | 'paste'>(params.tab === 'paste' ? 'paste' : 'file');
  const [stage, setStage] = useState<Stage>('choose');
  const [source, setSource] = useState<ImportSource | null>(null);
  const [preview, setPreview] = useState<PreviewData | null>(null);
  const [mapping, setMapping] = useState<ColumnMapping>({});
  const [pasted, setPasted] = useState('');
  const [mode, setMode] = useState<'create_or_update' | 'create_only'>('create_or_update');
  const [progress, setProgress] = useState<ImportProgress | null>(null);
  const [error, setError] = useState<string | null>(null);
  const stopRef = useRef(false);

  const loadSource = async (next: ImportSource) => {
    setError(null);
    try {
      const p = await previewSource(next);
      if (!p.rows.length) throw new Error('We couldn’t find any product rows in that data.');
      setSource(next);
      setPreview(p);
      setMapping(p.mapping);
      setStage('map');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'We couldn’t read that file. Save it as .csv or .xlsx and try again.');
    }
  };

  const pickFile = async () => {
    const result = await DocumentPicker.getDocumentAsync({
      type: [
        'text/csv', 'text/comma-separated-values', 'text/plain',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'application/vnd.ms-excel',
      ],
      copyToCacheDirectory: true,
      multiple: false,
    });
    if (result.canceled || !result.assets?.length) return;
    const asset = result.assets[0];
    const name = asset.name ?? 'file';
    const isExcel = /\.xlsx$/i.test(name) || asset.mimeType?.includes('spreadsheetml');
    if (/\.xls$/i.test(name)) {
      setError('This is an old Excel file (.xls). In Excel choose File → Save As → .xlsx or .csv, then upload that.');
      return;
    }
    const size = asset.size ?? 0;
    if (isExcel && size > 60 * MB) {
      setError('Excel files over 60 MB are too big to open in the browser. Save the sheet as .csv instead; CSV files of any size work.');
      return;
    }
    const web = Platform.OS === 'web' ? (asset as unknown as { file?: File }).file : undefined;
    if (isExcel) {
      const data = web ?? (await (await fetch(asset.uri)).arrayBuffer());
      await loadSource({ kind: 'xlsx', data, name, size });
    } else {
      const file = web ?? (await (await fetch(asset.uri)).text());
      await loadSource({ kind: 'csv', file, name, size });
    }
  };

  const start = async () => {
    if (!currentBusiness || !source || !preview) return;
    if (mapping.name === undefined || mapping.selling_price === undefined) {
      setError('Choose which columns hold the product name and the selling price.');
      return;
    }
    setError(null);
    stopRef.current = false;
    setStage('running');
    setProgress({ rowsSent: 0, created: 0, updated: 0, skipped: 0, errors: [], errorCount: 0, warnings: [], openingStockValueCents: 0, done: false });
    try {
      const final = await runImport({
        organizationId: currentBusiness.id,
        source,
        mapping,
        hasHeader: preview.hasHeader,
        headerRow: preview.headerRow,
        mode,
        priceCurrency: priceIn === cur.main ? null : priceIn,
        onProgress: setProgress,
        shouldStop: () => stopRef.current,
      });
      setProgress(final);
      emitDataChanged('products');
      setStage('done');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'The import stopped. Rows already imported are saved; run the file again to continue — nothing will be duplicated.');
      setStage('done');
    }
  };

  const fileSize = source && 'size' in source ? source.size : 0;
  const nothingSaved = !!progress && progress.created + progress.updated === 0 && progress.errorCount > 0;
  const decimalsMismatch = !!progress && progress.errors.some((e) => e.message.includes('must have no decimals'));
  const pct = progress?.bytesRead && fileSize ? Math.min(100, Math.round((progress.bytesRead / fileSize) * 100)) : null;
  const currency = (currentBusiness?.currency ?? '').toUpperCase();
  const exponent = currentBusiness?.currency_exponent ?? 2;

  return (
    <ScrollView style={styles.page} contentContainerStyle={styles.content}>
      <Text style={styles.title}>Import products</Text>
      <Text style={styles.subtitle}>
        Bring in your whole product list at once — thousands or millions of rows. Existing products are matched by barcode or SKU and updated, never duplicated.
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
            <TabButton active={tab === 'file'} label="Upload a file" icon={<FileSpreadsheet size={16} color={tab === 'file' ? colors.textInverse : colors.text} />} onPress={() => setTab('file')} />
            <TabButton active={tab === 'paste'} label="Paste from a spreadsheet" icon={<ClipboardPaste size={16} color={tab === 'paste' ? colors.textInverse : colors.text} />} onPress={() => setTab('paste')} />
          </View>

          {tab === 'file' ? (
            <Card>
              <Text style={styles.cardTitle}>Excel (.xlsx) or CSV</Text>
              <Text style={styles.cardText}>
                Your first row should name the columns. We recognise common names like “Price”, “Qty”, “Item code” and “Barcode”, and you can fix any we miss on the next screen.
              </Text>
              <View style={styles.row}>
                <Button label="Choose file" onPress={pickFile} size="lg" leftIcon={<FileSpreadsheet size={18} color={colors.textInverse} />} />
              </View>
              <Text style={styles.note}>
                Very large lists? Save as CSV: it streams in pieces, so a file with a million rows works fine. Keep barcode columns formatted as text so Excel doesn’t shorten them.
              </Text>
            </Card>
          ) : (
            <Card>
              <Text style={styles.cardTitle}>Copy rows from Excel, Google Sheets or WhatsApp</Text>
              <Text style={styles.cardText}>
                Include the header row if you have one. Without headers, use this order: name, selling price, stock, cost price, SKU, unit.
              </Text>
              <TextInput
                style={styles.pasteBox}
                multiline
                value={pasted}
                onChangeText={setPasted}
                placeholder={'name\tprice\tqty\nSugar 1kg\t1800\t40\nBar soap\t600\t100'}
                placeholderTextColor={colors.textSecondary}
                accessibilityLabel="Pasted product rows"
              />
              <Button label="Continue" size="lg" disabled={!pasted.trim()} onPress={() => loadSource({ kind: 'paste', text: pasted })} />
            </Card>
          )}

          <Card>
            <View style={styles.guideHead}>
              <View style={{ flexShrink: 1, flexBasis: 320, flexGrow: 1 }}>
                <Text style={styles.cardTitle}>How to set up your spreadsheet</Text>
                <Text style={styles.cardText}>
                  One product per row, column names in the first row. Only the name and selling price are required; add cost and stock to get accurate profit and stock alerts.
                </Text>
              </View>
              <View style={styles.row}>
                {(Platform.OS === 'web' || !!process.env.EXPO_PUBLIC_APP_URL) && <Button
                  label="Excel template"
                  variant="outline"
                  leftIcon={<Download size={16} color={colors.primary} />}
                  onPress={() => openTemplate()}
                />}
                {Platform.OS === 'web' && (
                  <Button
                    label="CSV template"
                    variant="ghost"
                    leftIcon={<Download size={16} color={colors.primary} />}
                    onPress={() => downloadText('businessiq-products-template.csv', TEMPLATE_CSV)}
                  />
                )}
              </View>
            </View>
            <ScrollView horizontal>
              <View style={{ minWidth: 640, width: '100%' }}>
                <View style={[styles.gRow, styles.gHead]}>
                  <Text style={[styles.gCell, styles.gTh, { width: 130 }]}>Column</Text>
                  <Text style={[styles.gCell, styles.gTh, { width: 110 }]}>Needed?</Text>
                  <Text style={[styles.gCell, styles.gTh, { flex: 1, minWidth: 260 }]}>What to put</Text>
                  <Text style={[styles.gCell, styles.gTh, { width: 150 }]}>Example</Text>
                </View>
                {TEMPLATE_GUIDE.map((g) => (
                  <View key={g.column} style={styles.gRow}>
                    <Text style={[styles.gCell, { width: 130, fontWeight: fontWeights.semibold }]}>{g.column}</Text>
                    <View style={{ width: 110, paddingVertical: 7 }}>
                      <Text style={[styles.needPill, g.need === 'Required' ? styles.needReq : g.need === 'Recommended' ? styles.needRec : styles.needOpt]}>{g.need}</Text>
                    </View>
                    <Text style={[styles.gCell, { flex: 1, minWidth: 260, color: colors.textSecondary }]}>{g.what}</Text>
                    <Text style={[styles.gCell, { width: 150, fontVariant: ['tabular-nums'] }]} numberOfLines={1}>{g.example || '—'}</Text>
                  </View>
                ))}
              </View>
            </ScrollView>
            <Text style={styles.note}>
              Uploading the same file again won’t create duplicates: a matching barcode or SKU updates the existing product. Rows with problems are skipped and listed so you can fix just those.
            </Text>
          </Card>

          <Card>
            <Text style={styles.cardTitle}>Other ways to add products</Text>
            <View style={styles.row}>
              <Button label="Scan barcodes" variant="outline" onPress={() => router.push('/(app)/products/barcode' as never)} />
              <Button label="Add one by hand" variant="outline" onPress={() => router.push('/(app)/products/new' as never)} />
            </View>
          </Card>
        </>
      )}

      {stage === 'map' && preview && (
        <>
          <Card>
            <Text style={styles.cardTitle}>Match your columns</Text>
            <Text style={styles.cardText}>We matched what we could. Tap a field to change which column it comes from.</Text>
            {IMPORT_FIELDS.map((field) => (
              <FieldMapper
                key={field.key}
                field={field}
                headers={preview.headers}
                value={mapping[field.key]}
                onChange={(idx) => setMapping((m) => {
                  const next = { ...m };
                  if (idx === undefined) delete next[field.key];
                  else {
                    for (const k of Object.keys(next) as ImportField[]) if (next[k] === idx) delete next[k];
                    next[field.key] = idx;
                  }
                  return next;
                })}
              />
            ))}
          </Card>

          <Card>
            <Text style={styles.cardTitle}>Preview</Text>
            <ScrollView horizontal>
              <View>
                <View style={[styles.tr, styles.thRow]}>
                  {IMPORT_FIELDS.filter((f) => mapping[f.key] !== undefined).map((f) => (
                    <Text key={f.key} style={[styles.td, styles.th]}>{f.label}</Text>
                  ))}
                </View>
                {preview.rows.slice(0, 6).map((row, i) => (
                  <View key={i} style={styles.tr}>
                    {IMPORT_FIELDS.filter((f) => mapping[f.key] !== undefined).map((f) => (
                      <Text key={f.key} style={styles.td} numberOfLines={1}>{row[mapping[f.key] as number] ?? ''}</Text>
                    ))}
                  </View>
                ))}
              </View>
            </ScrollView>
          </Card>

          {cur.multi && (
            <Card>
              <Text style={styles.cardTitle}>Currency of the prices</Text>
              <View style={styles.row}>
                {cur.codes.map((c) => (
                  <TabButton key={c} active={priceIn === c} label={c === cur.main ? `${c} (main)` : c} onPress={() => setPriceCurrency(c)} />
                ))}
              </View>
              <Text style={styles.note}>
                Selling prices keep this currency. Cost prices are converted to {cur.main} at today's rate, so profit adds up in one currency.
              </Text>
            </Card>
          )}

          <Card>
            <Text style={styles.cardTitle}>If a product already exists</Text>
            <View style={styles.row}>
              <TabButton active={mode === 'create_or_update'} label="Update its details" onPress={() => setMode('create_or_update')} />
              <TabButton active={mode === 'create_only'} label="Leave it unchanged" onPress={() => setMode('create_only')} />
            </View>
            <Text style={styles.note}>
              Stock on hand is only set for new products and is recorded in your books as opening stock. To change stock of existing products, use a stock count or record a purchase.
            </Text>
          </Card>

          <View style={styles.row}>
            <Button label="Back" variant="outline" size="lg" onPress={() => { setStage('choose'); setSource(null); setPreview(null); }} />
            <Button label="Import products" size="lg" style={{ flex: 1 }} onPress={start} />
          </View>
        </>
      )}

      {(stage === 'running' || stage === 'done') && progress && (
        <Card>
          <View style={styles.progressHead}>
            {stage === 'done' && !error && !nothingSaved ? <CheckCircle2 size={22} color={colors.primary} /> : null}
            {stage === 'done' && !error && nothingSaved ? <AlertTriangle size={22} color={colors.warning} /> : null}
            <Text style={styles.cardTitle}>
              {stage === 'running'
                ? 'Importing…'
                : error
                  ? 'Import stopped'
                  : nothingSaved
                    ? 'No products were imported'
                    : progress.errorCount
                      ? `Import finished: ${progress.errorCount.toLocaleString()} row${progress.errorCount === 1 ? '' : 's'} need fixing`
                      : 'Import finished'}
            </Text>
          </View>
          {stage === 'done' && decimalsMismatch && (
            <View style={styles.hintBox}>
              <Text style={styles.hintTitle}>The prices don’t match your business currency</Text>
              <Text style={styles.cardText}>
                Your business uses {currency}, which has no cents, but the prices in this file have decimals (like 2.49). The file is probably priced in another currency. Use a file with whole-number prices in {currency}.
              </Text>
            </View>
          )}
          {stage === 'running' && (
            <View style={styles.bar}>
              <View style={[styles.barFill, { width: `${pct ?? Math.min(95, 5 + progress.rowsSent / 200)}%` }]} />
            </View>
          )}
          <View style={styles.stats}>
            <Stat label="Rows processed" value={progress.rowsSent.toLocaleString()} />
            <Stat label="New products" value={progress.created.toLocaleString()} />
            <Stat label="Updated" value={progress.updated.toLocaleString()} />
            <Stat label="Skipped" value={progress.skipped.toLocaleString()} />
            <Stat label="Rows with problems" value={progress.errorCount.toLocaleString()} tone={progress.errorCount ? 'warn' : undefined} />
          </View>
          {progress.openingStockValueCents > 0 && (
            <Text style={styles.cardText}>
              Opening stock worth {formatCurrency(progress.openingStockValueCents / 100, currency, exponent)} was added to your books as inventory.
            </Text>
          )}
          {stage === 'running' && (
            <Button label="Stop after this batch" variant="outline" onPress={() => { stopRef.current = true; }} />
          )}
          {progress.errors.length > 0 && (
            <View style={styles.issues}>
              <Text style={styles.issuesTitle}>Rows we couldn’t import</Text>
              {progress.errors.slice(0, 8).map((e) => (
                <Text key={`e-${e.row_number}`} style={styles.issue}>Row {e.row_number}: {e.message}</Text>
              ))}
              {Platform.OS === 'web' && (
                <Button
                  label="Download the full list"
                  variant="ghost"
                  onPress={() => downloadText('import-problems.csv', errorsToCsv(progress.errors))}
                />
              )}
            </View>
          )}
          {stage === 'done' && (
            <View style={styles.row}>
              <Button label="View products" size="lg" onPress={() => router.replace('/(app)/products' as never)} />
              <Button label="Import another file" variant="outline" size="lg" onPress={() => { setStage('choose'); setProgress(null); setSource(null); setPreview(null); setError(null); setPasted(''); }} />
            </View>
          )}
        </Card>
      )}
    </ScrollView>
  );
}

function TabButton({ active, label, icon, onPress }: { active: boolean; label: string; icon?: React.ReactNode; onPress: () => void }) {
  return (
    <TouchableOpacity
      onPress={onPress}
      style={[styles.tab, active && styles.tabActive]}
      accessibilityRole="tab"
      accessibilityState={{ selected: active }}
    >
      {icon}
      <Text style={[styles.tabText, active && styles.tabTextActive]}>{label}</Text>
    </TouchableOpacity>
  );
}

function FieldMapper({
  field, headers, value, onChange,
}: {
  field: (typeof IMPORT_FIELDS)[number];
  headers: string[];
  value: number | undefined;
  onChange: (idx: number | undefined) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <View style={styles.mapRow}>
      <View style={{ flex: 1 }}>
        <Text style={styles.mapLabel}>{field.label}{field.required ? ' *' : ''}</Text>
        {field.help ? <Text style={styles.mapHelp}>{field.help}</Text> : null}
      </View>
      <View style={{ flex: 1 }}>
        <TouchableOpacity
          style={[styles.select, field.required && value === undefined && styles.selectMissing]}
          onPress={() => setOpen(!open)}
          accessibilityRole="button"
          accessibilityLabel={`${field.label} column`}
        >
          <Text style={[styles.selectText, value === undefined && { color: colors.textSecondary }]} numberOfLines={1}>
            {value === undefined ? 'Not in my file' : headers[value]}
          </Text>
        </TouchableOpacity>
        {open && (
          <View style={styles.options}>
            {!field.required && (
              <TouchableOpacity style={styles.option} onPress={() => { onChange(undefined); setOpen(false); }}>
                <Text style={styles.optionText}>Not in my file</Text>
              </TouchableOpacity>
            )}
            {headers.map((h, i) => (
              <TouchableOpacity key={i} style={[styles.option, value === i && styles.optionActive]} onPress={() => { onChange(i); setOpen(false); }}>
                <Text style={styles.optionText} numberOfLines={1}>{h || `Column ${i + 1}`}</Text>
              </TouchableOpacity>
            ))}
          </View>
        )}
      </View>
    </View>
  );
}

function Stat({ label, value, tone }: { label: string; value: string; tone?: 'warn' }) {
  return (
    <View style={styles.stat}>
      <Text style={[styles.statValue, tone === 'warn' && { color: colors.warning }]}>{value}</Text>
      <Text style={styles.statLabel}>{label}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: colors.background } as any,
  content: { padding: spacing.xl, gap: spacing.lg, maxWidth: 900, width: '100%', alignSelf: 'center' } as any,
  title: { fontSize: fontSizes.xxl, fontWeight: fontWeights.bold, color: colors.text, letterSpacing: -0.5 } as any,
  subtitle: { fontSize: fontSizes.md, color: colors.textSecondary, lineHeight: 22, marginTop: -spacing.sm, maxWidth: 680 } as any,
  errorBox: { flexDirection: 'row', gap: spacing.sm, backgroundColor: colors.dangerBg, padding: spacing.md, borderRadius: 8 } as any,
  errorText: { flex: 1, color: colors.danger, fontSize: fontSizes.sm, lineHeight: 20 } as any,
  tabs: { flexDirection: 'row', gap: spacing.sm, flexWrap: 'wrap' } as any,
  tab: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingHorizontal: 14, paddingVertical: 10, borderRadius: 999, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface } as any,
  tabActive: { backgroundColor: colors.ink, borderColor: colors.ink } as any,
  tabText: { fontSize: fontSizes.sm, color: colors.text, fontWeight: fontWeights.medium } as any,
  tabTextActive: { color: colors.textInverse } as any,
  cardTitle: { fontSize: fontSizes.md, fontWeight: fontWeights.semibold, color: colors.text, marginBottom: spacing.xs } as any,
  cardText: { fontSize: fontSizes.sm, color: colors.textSecondary, lineHeight: 20, marginBottom: spacing.lg } as any,
  note: { fontSize: fontSizes.xs, color: colors.textSecondary, lineHeight: 18, marginTop: spacing.md } as any,
  row: { flexDirection: 'row', gap: spacing.sm, flexWrap: 'wrap', flexShrink: 1, maxWidth: '100%' } as any,
  pasteBox: {
    minHeight: 180, borderWidth: 1, borderColor: colors.border, borderRadius: 10, padding: spacing.md,
    fontSize: fontSizes.sm, color: colors.text, marginBottom: spacing.lg, textAlignVertical: 'top', fontVariant: ['tabular-nums'],
  } as any,
  mapRow: { flexDirection: 'row', gap: spacing.lg, alignItems: 'flex-start', paddingVertical: spacing.sm, borderTopWidth: 1, borderTopColor: colors.border, zIndex: 1 } as any,
  mapLabel: { fontSize: fontSizes.sm, fontWeight: fontWeights.medium, color: colors.text } as any,
  mapHelp: { fontSize: fontSizes.xs, color: colors.textSecondary, marginTop: 2 } as any,
  select: { borderWidth: 1, borderColor: colors.border, borderRadius: 8, paddingHorizontal: spacing.md, paddingVertical: 9, backgroundColor: colors.surface } as any,
  selectMissing: { borderColor: colors.danger } as any,
  selectText: { fontSize: fontSizes.sm, color: colors.text } as any,
  options: { marginTop: 4, borderWidth: 1, borderColor: colors.border, borderRadius: 8, backgroundColor: colors.surface, maxHeight: 240, overflow: 'scroll' } as any,
  option: { paddingHorizontal: spacing.md, paddingVertical: 9 } as any,
  optionActive: { backgroundColor: colors.mint } as any,
  optionText: { fontSize: fontSizes.sm, color: colors.text } as any,
  tr: { flexDirection: 'row', borderBottomWidth: 1, borderBottomColor: colors.border } as any,
  thRow: { backgroundColor: colors.surfaceAlt } as any,
  td: { width: 140, paddingHorizontal: spacing.sm, paddingVertical: 8, fontSize: fontSizes.sm, color: colors.text, fontVariant: ['tabular-nums'] } as any,
  th: { fontWeight: fontWeights.semibold } as any,
  progressHead: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, marginBottom: spacing.md } as any,
  bar: { height: 8, borderRadius: 4, backgroundColor: colors.surfaceAlt, overflow: 'hidden', marginBottom: spacing.lg } as any,
  barFill: { height: 8, backgroundColor: colors.primary } as any,
  stats: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.lg, marginBottom: spacing.lg } as any,
  stat: { minWidth: 110 } as any,
  statValue: { fontSize: fontSizes.xl, fontWeight: fontWeights.bold, color: colors.text, fontVariant: ['tabular-nums'] } as any,
  statLabel: { fontSize: fontSizes.xs, color: colors.textSecondary } as any,
  issues: { marginTop: spacing.md, padding: spacing.md, backgroundColor: colors.warningBg, borderRadius: 8, gap: 4, marginBottom: spacing.lg } as any,
  issuesTitle: { fontSize: fontSizes.sm, fontWeight: fontWeights.semibold, color: colors.text, marginBottom: 4 } as any,
  issue: { fontSize: fontSizes.xs, color: colors.text, lineHeight: 18 } as any,
  guideHead: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'flex-start', gap: spacing.md, marginBottom: spacing.md } as any,
  gRow: { flexDirection: 'row', alignItems: 'center', borderBottomWidth: 1, borderBottomColor: colors.border } as any,
  gHead: { borderBottomColor: colors.borderDark } as any,
  gCell: { fontSize: fontSizes.sm, color: colors.text, paddingVertical: 7, paddingRight: 12 } as any,
  gTh: { fontSize: 12, color: colors.textSecondary, fontWeight: fontWeights.semibold } as any,
  needPill: { alignSelf: 'flex-start', fontSize: 11, fontWeight: fontWeights.semibold, borderRadius: 6, paddingHorizontal: 7, paddingVertical: 2, overflow: 'hidden' } as any,
  needReq: { backgroundColor: colors.mint, color: colors.primary } as any,
  needRec: { backgroundColor: colors.surfaceAlt, color: colors.text } as any,
  needOpt: { color: colors.textSecondary } as any,
  hintBox: { backgroundColor: colors.warningBg, borderRadius: 8, padding: spacing.md, marginBottom: spacing.md, gap: 4 } as any,
  hintTitle: { fontSize: fontSizes.md, fontWeight: fontWeights.semibold, color: colors.text } as any,
});
