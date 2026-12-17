/**
 * The check every product list goes through before anything is saved (typed, uploaded or AI).
 * Made for lists of any size: when everything is fine the owner sees one line and one button.
 * Only the products that need help are shown, one small card each, asking for exactly what is
 * missing. The full list is there behind "See the whole list" for anyone who wants it.
 * Saving sends the ready rows in batches through the same import as everything else, and is
 * safe to retry.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Platform, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { AlertCircle, CheckCircle2, ChevronDown, ChevronUp, Search, Sparkles, TriangleAlert } from 'lucide-react-native';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import {
  backendProductApi, createIdempotencyKey, downloadFromApi, type PreviewField, type PreviewRow, type ProductPreview,
} from '@/lib/backend';
import { colors, fontSizes, fontWeights, spacing } from '@/theme';

type Row = PreviewRow & { key: string };
const BATCH = 2000;
const PAGE = 20;

const LABEL: Record<PreviewField, string> = {
  name: 'Product name', selling_price: 'Selling price', cost_price: 'Buying price', opening_stock: 'How many you have',
  unit: 'Unit', category: 'Category', barcode: 'Barcode', sku: 'SKU', reorder_level: 'Alert when below', description: 'Description',
};
const NUMERIC: PreviewField[] = ['selling_price', 'cost_price', 'opening_stock', 'reorder_level'];
// Notes worth a look even though they don't stop saving. The rest are summed up in one line.
const LOOK = /less than it costs|Read by AI/i;

export interface SaveResult { created: number; updated: number; failed: number; rows: PreviewRow['values'][]; batches: string[] }

export function ProductPreviewEditor({
  orgId, initial, source, onSaved, onCancel, cancelLabel = 'Back', fileName,
}: {
  orgId: string;
  initial: ProductPreview;
  source: 'file' | 'typed' | 'chat';
  onSaved: (r: SaveResult) => void;
  onCancel: () => void;
  /** The uploaded file's name, for the "to fix" copy. */
  fileName?: string;
  cancelLabel?: string;
}) {
  const [rows, setRows] = useState<Row[]>(() => initial.rows.map((r, i) => ({ ...r, key: `r${i}` })));
  const [shown, setShown] = useState(PAGE);
  const [fixed, setFixed] = useState<Set<string>>(new Set()); // were wrong, now fine: shown in green until saved
  const [okd, setOkd] = useState<Set<string>>(new Set());     // "It's right" pressed on a note
  const [all, setAll] = useState(false);
  const [checking, setChecking] = useState(false);
  const [saving, setSaving] = useState(false);
  const [progress, setProgress] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const batchKeys = useRef<string[]>([]);
  const uploadId = useRef<string>(createIdempotencyKey());   // all batches of this list undo together

  const recheck = useCallback(async (current: Row[]) => {
    if (!current.length) return;
    setChecking(true);
    try {
      const res = await backendProductApi.checkRows(orgId, current.map((r) => ({ ...r.values, source: r.source })));
      if (res.rows.length === current.length) {
        const nowFine = current.filter((r, i) => r.status === 'error' && res.rows[i].status !== 'error').map((r) => r.key);
        if (nowFine.length) setFixed((f) => new Set([...f, ...nowFine]));
      }
      setRows((now) => {
        if (now.length !== res.rows.length) return now; // a row was removed meanwhile: the next check catches up
        return now.map((r, i) => ({ ...r, issues: res.rows[i].issues, status: res.rows[i].status, match: res.rows[i].match, product_id: res.rows[i].product_id }));
      });
      batchKeys.current = [];
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not check the list.');
    } finally {
      setChecking(false);
    }
  }, [orgId]);

  const schedule = (next: Row[]) => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => { void recheck(next); }, 700);
  };
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);

  const edit = (key: string, f: PreviewField, v: string) => {
    setRows((now) => {
      const next = now.map((r) => (r.key === key ? { ...r, values: { ...r.values, [f]: v } } : r));
      schedule(next);
      return next;
    });
  };
  const remove = (key: string) => {
    setRows((now) => {
      const next = now.filter((r) => r.key !== key);
      schedule(next);
      return next;
    });
  };

  const ready = useMemo(() => rows.filter((r) => r.status !== 'error'), [rows]);
  const help = useMemo(() => rows.filter((r) => r.status === 'error' || fixed.has(r.key)), [rows, fixed]);
  const needHelp = rows.length - ready.length;
  const look = useMemo(() => rows.filter((r) => r.status !== 'error' && !okd.has(r.key) && r.issues.some((i) => LOOK.test(i.message))), [rows, okd]);
  const updates = ready.filter((r) => r.status === 'update').length;
  const noCost = ready.filter((r) => r.issues.some((i) => /No purchase price/.test(i.message))).length;

  const save = async () => {
    if (!ready.length) return;
    setSaving(true);
    setError(null);
    let created = 0, updated = 0, failed = 0;
    try {
      for (let i = 0; i < ready.length; i += BATCH) {
        const part = ready.slice(i, i + BATCH);
        const n = i / BATCH;
        // Same key for the same batch if the owner retries after a dropped connection: no duplicates.
        batchKeys.current[n] = batchKeys.current[n] ?? createIdempotencyKey();
        setProgress(ready.length > BATCH ? `Adding ${Math.min(i + BATCH, ready.length).toLocaleString()} of ${ready.length.toLocaleString()}…` : 'Adding…');
        const res = await backendProductApi.importBatch(
          orgId,
          part.map((r, j) => ({ row_number: j + 1, product_id: r.product_id, ...r.values })),
          'create_or_update',
          batchKeys.current[n],
          null,
          source,
          { id: uploadId.current, fileName: fileName ?? null },
        );
        created += res.created;
        updated += res.updated;
        failed += res.errors.length;
      }
      onSaved({ created, updated, failed, rows: ready.map((r) => r.values), batches: batchKeys.current.filter(Boolean) });
    } catch (e) {
      setError(`${e instanceof Error ? e.message : 'Adding stopped.'} Nothing is added twice: tap the button again to finish.`);
    } finally {
      setSaving(false);
      setProgress(null);
    }
  };

  const n = (x: number, one: string, many = `${one}s`) => `${x.toLocaleString()} ${x === 1 ? one : many}`;
  const allGood = needHelp === 0;

  return (
    <View style={{ gap: spacing.md }}>
      {/* The answer first, in one line. */}
      <Card padding="lg" style={[styles.headline, allGood ? styles.good : styles.attention]}>
        {allGood
          ? <CheckCircle2 size={34} color={colors.success} />
          : <AlertCircle size={34} color={colors.warning} />}
        <View style={{ flex: 1, gap: 4 }}>
          <Text style={styles.big}>
            {allGood
              ? `${n(ready.length, 'product')} ${ready.length === 1 ? 'is' : 'are'} ready to add`
              : `${n(needHelp, 'product')} ${needHelp === 1 ? 'needs' : 'need'} your help`}
          </Text>
          <Text style={styles.sub}>
            {allGood
              ? 'Everything looks right.'
              : `${n(ready.length, 'other product')} ${ready.length === 1 ? 'is' : 'are'} ready. Fix the ones below, or leave them out.`}
            {updates ? ` ${n(updates, 'product')} you already have: their details are updated; their stock only changes if they have none yet.` : ''}
          </Text>
          {checking ? <Text style={styles.small}>Checking…</Text> : null}
        </View>
      </Card>

      {initial.file_check && initial.file_check.length ? (
        <Card style={{ gap: 8 }}>
          <Text style={styles.checkTitle}>Check your file</Text>
          {initial.file_check.map((m, i) => (
            <View key={i} style={[styles.checkRow, { backgroundColor: m.level === 'error' ? '#FEF3F2' : m.level === 'warning' ? colors.warningBg : colors.surfaceAlt }]}>
              <Text style={[styles.checkLevel, { color: m.level === 'error' ? '#B42318' : m.level === 'warning' ? '#B54708' : colors.textSecondary }]}>
                {m.level === 'error' ? 'Must fix' : m.level === 'warning' ? 'Please check' : 'Good to know'}
              </Text>
              <Text style={[styles.small, { color: colors.text, flex: 1 }]}>{m.message}</Text>
            </View>
          ))}
          {initial.fixes && initial.fixes.length ? <FixList fixes={initial.fixes} orgId={orgId} rows={initial.rows} fileName={fileName} /> : null}
          {initial.columns && initial.columns.understood.length ? (
            <Text style={styles.small}>
              {`Columns read: ${initial.columns.understood.map((c) => (c.heading.toLowerCase() === c.as.toLowerCase() ? c.heading : `${c.heading} (as ${c.as})`)).join(', ')}.`}
            </Text>
          ) : null}
        </Card>
      ) : null}
      {fileName ? (
        <View style={styles.wrongFile}>
          <Text style={[styles.small, { color: colors.text, flex: 1 }]}>
            {`Wrong file? Nothing has been added yet. Tap “${cancelLabel}” below to drop this whole file and pick another. `
              + 'If you already added a wrong file, open Products and tap “Undo this whole file”: every product from that file is removed in one go.'}
          </Text>
        </View>
      ) : null}
      {initial.used_ai ? (
        <View style={styles.note}><Sparkles size={14} color={colors.primary} /><Text style={styles.small}>Some lines were hard to read, so AI read them. Please look at those below.</Text></View>
      ) : null}
      {(initial.notes ?? []).map((t) => <Text key={t} style={styles.small}>{t}</Text>)}
      {initial.unreadable && initial.unreadable.length ? (
        <View style={styles.unreadable}>
          <Text style={styles.unreadTitle}>{`${n(initial.unreadable.length, 'line')} could not be read and ${initial.unreadable.length === 1 ? 'is' : 'are'} not added:`}</Text>
          {initial.unreadable.slice(0, 5).map((u, i) => <Text key={i} style={styles.small} numberOfLines={1}>{`• ${u}`}</Text>)}
          {initial.unreadable.length > 5 ? <Text style={styles.small}>{`and ${initial.unreadable.length - 5} more.`}</Text> : null}
        </View>
      ) : null}

      {/* Only the products that need something, asking for exactly that. */}
      {help.slice(0, shown).map((r) => <HelpCard key={r.key} row={r} fixed={fixed.has(r.key) && r.status !== 'error'} onEdit={edit} onRemove={remove} />)}
      {help.length > shown ? (
        <Button label={`Show ${Math.min(PAGE, help.length - shown)} more to fix`} variant="outline" onPress={() => setShown((s) => s + PAGE)} />
      ) : null}

      {look.length ? (
        <View style={{ gap: spacing.sm }}>
          <Text style={styles.section}>{`Please look at ${look.length === 1 ? 'this one' : `these ${look.length}`}`}</Text>
          {look.slice(0, 10).map((r) => (
            <LookCard key={r.key} row={r} onEdit={edit} onOk={() => setOkd((s) => new Set(s).add(r.key))} />
          ))}
          {look.length > 10 ? <Text style={styles.small}>{`and ${look.length - 10} more in the whole list.`}</Text> : null}
        </View>
      ) : null}

      {noCost ? (
        <Text style={styles.small}>{`${n(noCost, 'product')} ${noCost === 1 ? 'has' : 'have'} no buying price, so BusinessIQ can't show the profit on ${noCost === 1 ? 'it' : 'them'} yet. You can add it later.`}</Text>
      ) : null}

      <Pressable onPress={() => setAll((v) => !v)} style={styles.toggle} accessibilityRole="button">
        {all ? <ChevronUp size={16} color={colors.primary} /> : <ChevronDown size={16} color={colors.primary} />}
        <Text style={styles.toggleText}>{all ? 'Hide the whole list' : `See the whole list (${rows.length.toLocaleString()})`}</Text>
      </Pressable>
      {all ? <FullList rows={rows} onEdit={edit} onRemove={remove} /> : null}

      <Card padding="md" style={styles.footer}>
        {error ? <Text style={styles.err}>{error}</Text> : null}
        <View style={styles.buttons}>
          <Button
            label={progress ?? (allGood ? `Add ${n(ready.length, 'product')}` : `Add the ${n(ready.length, 'ready product')}`)}
            onPress={save}
            loading={saving}
            disabled={!ready.length || checking || saving}
            size="lg"
          />
          <Button label={cancelLabel} variant="outline" onPress={onCancel} disabled={saving} />
        </View>
        {!allGood && ready.length ? <Text style={styles.small}>{`The ${n(needHelp, 'product')} that need help ${needHelp === 1 ? 'is' : 'are'} left out until fixed.`}</Text> : null}
      </Card>
    </View>
  );
}

function Field({ row, f, onEdit, bad, flex }: { row: Row; f: PreviewField; onEdit: (k: string, f: PreviewField, v: string) => void; bad?: boolean; flex?: boolean }) {
  return (
    <View style={flex ? { flex: 1, minWidth: 140 } : { width: 150 }}>
      <Text style={styles.fieldLabel}>{LABEL[f]}</Text>
      <TextInput
        value={row.values[f] ?? ''}
        onChangeText={(v) => onEdit(row.key, f, v)}
        keyboardType={NUMERIC.includes(f) ? 'decimal-pad' : 'default'}
        style={[styles.input, bad && styles.inputBad]}
        placeholderTextColor={colors.textSecondary}
        accessibilityLabel={`${LABEL[f]} for ${row.values.name || 'this product'}`}
      />
    </View>
  );
}

function summary(r: Row) {
  const v = r.values;
  return [v.selling_price && `Sells at ${v.selling_price}`, v.opening_stock && `${v.opening_stock} ${v.unit || 'in stock'}`, v.cost_price && `bought at ${v.cost_price}`]
    .filter(Boolean).join(' · ');
}

function HelpCard({ row, fixed, onEdit, onRemove }: { row: Row; fixed: boolean; onEdit: (k: string, f: PreviewField, v: string) => void; onRemove: (k: string) => void }) {
  const errs = row.issues.filter((i) => i.level === 'error');
  // The fields to ask for: the ones with a problem; a duplicate is solved by leaving one out.
  const ask = Array.from(new Set(errs.map((i) => i.field).filter((f): f is PreviewField => !!f && f !== 'name')));
  return (
    <View style={[styles.card, fixed ? styles.cardFixed : styles.cardBad]}>
      <View style={styles.cardHead}>
        {fixed ? <CheckCircle2 size={18} color={colors.success} /> : <AlertCircle size={18} color={colors.danger} />}
        <TextInput
          value={row.values.name}
          onChangeText={(v) => onEdit(row.key, 'name', v)}
          placeholder="Product name"
          style={styles.nameInput}
          placeholderTextColor={colors.textSecondary}
          accessibilityLabel="Product name"
        />
      </View>
      {fixed ? <Text style={styles.fixedText}>Fixed. It will be added.</Text> : (
        errs.map((i, k) => <Text key={k} style={styles.problem}>{i.message}</Text>)
      )}
      {summary(row) ? <Text style={styles.small}>{summary(row)}</Text> : null}
      {!fixed && ask.length ? (
        <View style={styles.fields}>{ask.map((f) => <Field key={f} row={row} f={f} onEdit={onEdit} bad />)}</View>
      ) : null}
      {!fixed ? (
        <Pressable onPress={() => onRemove(row.key)} style={styles.leave} accessibilityRole="button">
          <Text style={styles.leaveText}>Leave it out</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

function LookCard({ row, onEdit, onOk }: { row: Row; onEdit: (k: string, f: PreviewField, v: string) => void; onOk: () => void }) {
  const notes = row.issues.filter((i) => LOOK.test(i.message));
  const below = notes.some((i) => /less than it costs/.test(i.message));
  return (
    <View style={[styles.card, styles.cardLook]}>
      <View style={styles.cardHead}>
        <TriangleAlert size={18} color={colors.warning} />
        <Text style={styles.name}>{row.values.name}</Text>
      </View>
      {notes.map((i, k) => <Text key={k} style={styles.lookText}>{i.message}</Text>)}
      <View style={styles.fields}>
        {(below ? ['selling_price', 'cost_price'] as PreviewField[] : ['selling_price', 'opening_stock', 'cost_price'] as PreviewField[])
          .map((f) => <Field key={f} row={row} f={f} onEdit={onEdit} />)}
      </View>
      <Pressable onPress={onOk} style={styles.leave} accessibilityRole="button">
        <Text style={styles.okText}>It's right</Text>
      </Pressable>
    </View>
  );
}

function FullList({ rows, onEdit, onRemove }: { rows: Row[]; onEdit: (k: string, f: PreviewField, v: string) => void; onRemove: (k: string) => void }) {
  const [q, setQ] = useState('');
  const [shown, setShown] = useState(50);
  const list = q.trim() ? rows.filter((r) => (r.values.name || '').toLowerCase().includes(q.trim().toLowerCase())) : rows;
  return (
    <View style={{ gap: 6 }}>
      {rows.length > 10 ? (
        <View style={styles.search}>
          <Search size={16} color={colors.textSecondary} />
          <TextInput value={q} onChangeText={(v) => { setQ(v); setShown(50); }} placeholder="Find a product" style={styles.searchInput} placeholderTextColor={colors.textSecondary} />
        </View>
      ) : null}
      {list.slice(0, shown).map((r) => (
        <View key={r.key} style={[styles.line, r.status === 'error' && styles.lineBad]}>
          <TextInput value={r.values.name} onChangeText={(v) => onEdit(r.key, 'name', v)} style={[styles.lineName, styles.input]} accessibilityLabel="Product name" />
          {(['selling_price', 'opening_stock', 'cost_price'] as PreviewField[]).map((f) => (
            <View key={f} style={{ width: 110 }}>
              <TextInput
                value={r.values[f] ?? ''}
                onChangeText={(v) => onEdit(r.key, f, v)}
                placeholder={LABEL[f]}
                keyboardType="decimal-pad"
                style={[styles.input, r.issues.some((i) => i.level === 'error' && i.field === f) && styles.inputBad]}
                placeholderTextColor={colors.textSecondary}
                accessibilityLabel={LABEL[f]}
              />
            </View>
          ))}
          <Pressable onPress={() => onRemove(r.key)} hitSlop={8} accessibilityRole="button" accessibilityLabel={`Leave out ${r.values.name}`}>
            <Text style={styles.leaveText}>Leave out</Text>
          </Pressable>
        </View>
      ))}
      {list.length > shown ? <Button label="Show more" variant="outline" onPress={() => setShown((s) => s + 50)} /> : null}
      {!list.length ? <Text style={styles.small}>No product with that name.</Text> : null}
    </View>
  );
}

function FixList({ fixes, orgId, rows, fileName }: { fixes: NonNullable<ProductPreview['fixes']>; orgId: string; rows: ProductPreview['rows']; fileName?: string }) {
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const shown = all ? fixes : fixes.slice(0, 15);
  const download = async () => {
    setBusy(true); setErr(null);
    try {
      const base = (fileName || 'products').replace(/\.[^.]+$/, '');
      await downloadFromApi('/products/import/fix-file', orgId, { rows, file_name: fileName }, `${base} - to fix.xlsx`);
    } catch (e) { setErr(e instanceof Error ? e.message : 'Could not make the file.'); }
    finally { setBusy(false); }
  };
  return (
    <View style={{ gap: 6 }}>
      <Text style={styles.fixTitle}>{`What to change in your file (${fixes.length.toLocaleString()})`}</Text>
      {shown.map((f, i) => (
        <View key={i} style={styles.fixRow}>
          <Text style={[styles.fixWhere, { color: f.level === 'error' ? '#B42318' : '#B54708' }]}>
            {[f.row ? `Row ${f.row}` : null, f.column ? `column ${f.column}` : null].filter(Boolean).join(', ') || 'In the list'}
          </Text>
          <View style={{ flex: 1, minWidth: 220, gap: 2 }}>
            <Text style={[styles.small, { color: colors.text, fontWeight: fontWeights.semibold }]}>
              {[f.product, f.heading ? `“${f.heading}”` : null, f.found ? `has “${f.found}”` : null].filter(Boolean).join(' · ')}
            </Text>
            <Text style={[styles.small, { color: colors.text }]}>{f.fix}</Text>
          </View>
        </View>
      ))}
      {fixes.length > 15 ? <Button label={all ? 'Show fewer' : `Show all ${fixes.length.toLocaleString()}`} variant="ghost" size="sm" onPress={() => setAll((v) => !v)} /> : null}
      {Platform.OS === 'web' ? (
        <View style={{ gap: 4 }}>
          <Button label="Download your list with the problems marked in red (Excel)" variant="outline" size="sm" loading={busy} onPress={() => { void download(); }} />
          <Text style={styles.small}>Fix the red cells in Excel, save, and upload that file again. Or fix the products right here below.</Text>
          {err ? <Text style={[styles.small, { color: colors.danger }]}>{err}</Text> : null}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  fixTitle: { fontSize: 14.5, fontWeight: fontWeights.semibold, color: colors.text, marginTop: 4 },
  fixRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, paddingVertical: 6, borderTopWidth: 1, borderColor: colors.border },
  fixWhere: { width: 120, fontSize: 13, fontWeight: fontWeights.bold },
  wrongFile: { flexDirection: 'row', backgroundColor: colors.surfaceAlt, borderRadius: 8, padding: spacing.sm },
  headline: { flexDirection: 'row', gap: spacing.md, alignItems: 'center', borderWidth: 1 } as object,
  good: { backgroundColor: colors.successBg, borderColor: '#A7E3C0' },
  attention: { backgroundColor: colors.warningBg, borderColor: '#F5D08A' },
  big: { fontSize: 22, fontWeight: fontWeights.bold, color: colors.text },
  sub: { fontWeight: fontWeights.semibold, fontSize: fontSizes.md, color: colors.text, lineHeight: 22 },
  small: { fontSize: 13, color: colors.textSecondary, lineHeight: 18 },
  section: { fontSize: fontSizes.md, fontWeight: fontWeights.semibold, color: colors.text },
  note: { flexDirection: 'row', gap: 6, alignItems: 'center' },
  checkTitle: { fontSize: 16, fontWeight: fontWeights.semibold, color: colors.text },
  checkRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, padding: 10, borderRadius: 8, alignItems: 'flex-start' },
  checkLevel: { fontSize: 12.5, fontWeight: fontWeights.bold, width: 92 },
  unreadable: { backgroundColor: colors.warningBg, borderRadius: 8, padding: spacing.sm, gap: 2 },
  unreadTitle: { fontSize: fontSizes.sm, fontWeight: fontWeights.semibold, color: colors.text },
  card: { backgroundColor: colors.surface, borderWidth: 1, borderRadius: 12, padding: spacing.md, gap: 8 },
  cardBad: { borderColor: '#FCA5A5' },
  cardFixed: { borderColor: '#A7E3C0', backgroundColor: '#F6FDF9' },
  cardLook: { borderColor: '#F5D08A' },
  cardHead: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  name: { fontSize: fontSizes.md, fontWeight: fontWeights.semibold, color: colors.text, flex: 1 },
  nameInput: { flex: 1, minWidth: 120, fontSize: fontSizes.md, fontWeight: fontWeights.semibold, color: colors.text, borderBottomWidth: 1, borderColor: colors.border, paddingVertical: 4, outlineStyle: 'none' } as object,
  problem: { fontSize: fontSizes.md, color: colors.danger },
  fixedText: { fontSize: fontSizes.md, color: colors.success },
  lookText: { fontSize: fontSizes.md, color: '#92400E' },
  fields: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  fieldLabel: { fontSize: 12, color: colors.textSecondary, marginBottom: 3 },
  input: { borderWidth: 1, borderColor: colors.border, borderRadius: 8, paddingHorizontal: 10, paddingVertical: Platform.OS === 'web' ? 8 : 6, fontSize: 15, color: colors.text, backgroundColor: colors.surface, outlineStyle: 'none' } as object,
  inputBad: { borderColor: colors.danger, backgroundColor: '#FEF2F2' },
  leave: { alignSelf: 'flex-start', paddingVertical: 4 },
  leaveText: { fontSize: 13, color: colors.textSecondary, textDecorationLine: 'underline' },
  okText: { fontSize: 14, color: colors.primary, fontWeight: fontWeights.semibold },
  toggle: { flexDirection: 'row', alignItems: 'center', gap: 6, alignSelf: 'flex-start', paddingVertical: 4 },
  toggleText: { fontSize: fontSizes.sm, color: colors.primary, fontWeight: fontWeights.semibold },
  search: { flexDirection: 'row', alignItems: 'center', gap: 8, borderWidth: 1, borderColor: colors.border, borderRadius: 8, paddingHorizontal: 10, backgroundColor: colors.surface },
  searchInput: { flex: 1, paddingVertical: 8, fontSize: 15, color: colors.text, outlineStyle: 'none' } as object,
  line: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, alignItems: 'center', paddingVertical: 4, borderBottomWidth: 1, borderColor: colors.border },
  lineBad: { backgroundColor: '#FFFBFB' },
  lineName: { flexGrow: 1, flexBasis: 180, minWidth: 140 } as object,
  footer: { gap: spacing.sm, ...(Platform.OS === 'web' ? { position: 'sticky', bottom: 8 } : {}) } as object,
  buttons: { flexDirection: 'row', gap: spacing.sm, flexWrap: 'wrap' },
  err: { color: colors.danger, fontSize: fontSizes.sm },
});
