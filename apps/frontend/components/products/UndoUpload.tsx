/**
 * "Wrong file? Undo this whole file": removes every product a file (or typed list) added, in one tap.
 * The list of uploads comes from the server, so it works on any phone or computer, for any upload, however big.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { ChevronDown, ChevronUp, Undo2 } from 'lucide-react-native';
import { backendProductApi, type ProductUpload } from '@/lib/backend';
import { emitDataChanged } from '@/lib/events';
import { Button } from '@/components/ui/Button';
import { colors, fontWeights, spacing } from '@/theme';

const RECENT_DAYS = 7;   // the newest upload is shown open for a week; older ones sit under "Your uploads"

function what(u: ProductUpload): string {
  if (u.file_name) return `from “${u.file_name}”`;
  if (u.source === 'typed') return 'from a typed list';
  if (u.source === 'ai' || u.source === 'chat') return 'with the AI assistant';
  return 'from a file';
}

function when(at: string): string {
  const d = new Date(at);
  const today = new Date();
  const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  if (d.toDateString() === today.toDateString()) return `today at ${time}`;
  const y = new Date(today); y.setDate(today.getDate() - 1);
  if (d.toDateString() === y.toDateString()) return `yesterday at ${time}`;
  return `on ${d.toLocaleDateString()} at ${time}`;
}

/** One upload with its undo button. Removes the products batch by batch, showing progress. */
export function UndoUpload({ org, upload, compact, onDone }: { org: string; upload: ProductUpload; compact?: boolean; onDone?: () => void }) {
  const [step, setStep] = useState<'ask' | 'sure' | 'busy' | 'done'>('ask');
  const [msg, setMsg] = useState<string | null>(null);
  const [progress, setProgress] = useState<string | null>(null);
  useEffect(() => { setStep('ask'); setMsg(null); }, [upload.at]);
  const n = upload.products;
  const isFile = !!upload.file_name || upload.source === 'file';

  const undo = async () => {
    setStep('busy'); setMsg(null);
    try {
      let deleted = 0, archived = 0; const kept: string[] = [];
      // One saved batch per request (up to a few thousand products each), so a huge file can't time out.
      for (let i = 0; i < upload.batches.length; i++) {
        if (upload.batches.length > 1) setProgress(`Removing… ${Math.round((i / upload.batches.length) * 100)}%`);
        const r = await backendProductApi.remove(org, { batch_id: upload.batches[i] });
        deleted += r.deleted; archived += r.archived; kept.push(...r.kept_names);
      }
      emitDataChanged('products');
      setStep('done');
      setMsg(`Done. ${deleted.toLocaleString()} product${deleted === 1 ? '' : 's'} removed.` + (archived
        ? ` ${archived.toLocaleString()} already had sales or deliveries, so ${archived === 1 ? 'it was' : 'they were'} hidden instead, to keep your records right: ${kept.slice(0, 3).join(', ')}${kept.length > 3 ? '…' : ''}.`
        : ''));
      onDone?.();
    } catch (e) {
      setStep('sure');
      setMsg(`${e instanceof Error ? e.message : 'Could not undo it.'} Nothing is lost: tap the button again to finish.`);
    } finally { setProgress(null); }
  };

  const label = `${n.toLocaleString()} product${n === 1 ? '' : 's'} added ${what(upload)} ${when(upload.at)}.`;
  return (
    <View style={[styles.box, compact && { padding: spacing.sm }]}>
      {step === 'done' ? <Text style={styles.text}>{msg}</Text> : (
        <>
          <Text style={styles.text}>
            {step === 'ask' ? `${label} Wrong ${isFile ? 'file' : 'list'}?`
              : `Remove all ${n.toLocaleString()} products ${what(upload)}? Products already sold are hidden instead of removed, so your sales records stay right.`}
          </Text>
          {msg ? <Text style={[styles.text, { color: colors.danger }]}>{msg}</Text> : null}
          {progress ? <Text style={styles.small}>{progress}</Text> : null}
          <View style={styles.row}>
            {step === 'ask'
              ? <Button label={isFile ? 'Undo this whole file' : 'Undo this list'} variant="outline" size="sm" onPress={() => setStep('sure')} leftIcon={<Undo2 size={15} color={colors.text} />} />
              : <>
                  <Button label={`Yes, remove all ${n.toLocaleString()}`} size="sm" loading={step === 'busy'} onPress={() => { void undo(); }} />
                  {step !== 'busy' ? <Button label="Keep them" variant="ghost" size="sm" onPress={() => { setStep('ask'); setMsg(null); }} /> : null}
                </>}
          </View>
        </>
      )}
    </View>
  );
}

/** For the Products page: the newest upload (if recent) with its undo, and all earlier uploads one tap away. */
export function RecentUploads({ org, onDone }: { org: string; onDone?: () => void }) {
  const [uploads, setUploads] = useState<ProductUpload[] | null>(null);
  const [open, setOpen] = useState(false);
  const load = useCallback(async () => {
    try { setUploads((await backendProductApi.uploads(org)).uploads); } catch { setUploads([]); }
  }, [org]);
  useEffect(() => { void load(); }, [load]);
  if (!uploads || !uploads.length) return null;

  const newest = uploads[0];
  const recent = Date.now() - new Date(newest.at).getTime() < RECENT_DAYS * 24 * 3600 * 1000;
  const rest = recent ? uploads.slice(1) : uploads;
  const done = () => { onDone?.(); };
  return (
    <View style={{ gap: spacing.sm }}>
      {recent ? <UndoUpload key={newest.batches[0]} org={org} upload={newest} compact onDone={done} /> : null}
      {rest.length ? (
        <View style={{ gap: spacing.sm }}>
          <Pressable onPress={() => setOpen((v) => !v)} style={styles.toggle} accessibilityRole="button">
            <Text style={styles.toggleText}>{`${recent ? 'Earlier uploads' : 'Your uploads'} (${rest.length})`}</Text>
            {open ? <ChevronUp size={16} color={colors.textSecondary} /> : <ChevronDown size={16} color={colors.textSecondary} />}
          </Pressable>
          {open ? rest.map((u) => <UndoUpload key={u.batches[0]} org={org} upload={u} compact onDone={done} />) : null}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  box: { backgroundColor: colors.warningBg, borderRadius: 10, padding: spacing.md, gap: 8 },
  text: { fontSize: 14, color: colors.text, fontWeight: fontWeights.medium },
  small: { fontSize: 13, color: colors.textSecondary },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  toggle: { flexDirection: 'row', alignItems: 'center', gap: 6, alignSelf: 'flex-start', paddingVertical: 4 },
  toggleText: { fontSize: 14, color: colors.textSecondary, fontWeight: fontWeights.semibold },
});
