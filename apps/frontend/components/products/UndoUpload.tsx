/** "Wrong file? Undo this upload": removes the products an upload created. Remembered for two days. */
import React, { useEffect, useState } from 'react';
import { Platform, StyleSheet, Text, View } from 'react-native';
import { Undo2 } from 'lucide-react-native';
import { backendProductApi } from '@/lib/backend';
import { emitDataChanged } from '@/lib/events';
import { Button } from '@/components/ui/Button';
import { colors, fontWeights, spacing } from '@/theme';

export interface LastUpload { batches: string[]; created: number; at: string; name: string | null }
const KEY = (org: string) => `biq:lastUpload:${org}`;
const KEEP_MS = 2 * 24 * 3600 * 1000;

export function rememberUpload(org: string, u: LastUpload) {
  if (Platform.OS !== 'web' || !u.created) return;
  try { localStorage.setItem(KEY(org), JSON.stringify(u)); } catch { /* storage off */ }
}

export function readLastUpload(org: string): LastUpload | null {
  if (Platform.OS !== 'web') return null;
  try {
    const u = JSON.parse(localStorage.getItem(KEY(org)) ?? 'null') as LastUpload | null;
    return u && Date.now() - new Date(u.at).getTime() < KEEP_MS ? u : null;
  } catch { return null; }
}

function forget(org: string) { try { localStorage.removeItem(KEY(org)); } catch { /* storage off */ } }

export function UndoUpload({ org, upload, compact, onDone }: { org: string; upload: LastUpload; compact?: boolean; onDone?: () => void }) {
  const [step, setStep] = useState<'ask' | 'sure' | 'busy' | 'done'>('ask');
  const [msg, setMsg] = useState<string | null>(null);
  useEffect(() => { setStep('ask'); setMsg(null); }, [upload.at]);

  const undo = async () => {
    setStep('busy'); setMsg(null);
    try {
      let deleted = 0, archived = 0; const kept: string[] = [];
      for (const b of upload.batches) {
        const r = await backendProductApi.remove(org, { batch_id: b });
        deleted += r.deleted; archived += r.archived; kept.push(...r.kept_names);
      }
      forget(org);
      emitDataChanged('products');
      setStep('done');
      setMsg(`${deleted.toLocaleString()} product${deleted === 1 ? '' : 's'} removed.` + (archived
        ? ` ${archived} already had sales or deliveries, so ${archived === 1 ? 'it was' : 'they were'} hidden instead, to keep your records right: ${kept.slice(0, 3).join(', ')}${kept.length > 3 ? '…' : ''}.`
        : ''));
      onDone?.();
    } catch (e) {
      setStep('sure');
      setMsg(e instanceof Error ? e.message : 'Could not undo the upload. Try again.');
    }
  };

  const when = new Date(upload.at);
  const label = `${upload.created.toLocaleString()} product${upload.created === 1 ? '' : 's'} added${upload.name ? ` from “${upload.name}”` : ''}`
    + ` on ${when.toLocaleDateString()} at ${when.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
  return (
    <View style={[styles.box, compact && { padding: spacing.sm }]}>
      {step === 'done' ? <Text style={styles.text}>{msg}</Text> : (
        <>
          <Text style={styles.text}>
            {step === 'sure' ? `Remove the ${upload.created.toLocaleString()} products from this upload? Products already sold will be hidden instead of removed.` : `${label}. Wrong file?`}
          </Text>
          {msg ? <Text style={[styles.text, { color: colors.danger }]}>{msg}</Text> : null}
          <View style={styles.row}>
            {step === 'ask'
              ? <Button label="Undo this upload" variant="outline" size="sm" onPress={() => setStep('sure')} leftIcon={<Undo2 size={15} color={colors.text} />} />
              : <>
                  <Button label="Yes, remove them" size="sm" loading={step === 'busy'} onPress={() => { void undo(); }} />
                  <Button label="Keep them" variant="ghost" size="sm" onPress={() => { setStep('ask'); setMsg(null); }} />
                </>}
          </View>
        </>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  box: { backgroundColor: colors.warningBg, borderRadius: 10, padding: spacing.md, gap: 8 },
  text: { fontSize: 14, color: colors.text, fontWeight: fontWeights.medium },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
});
