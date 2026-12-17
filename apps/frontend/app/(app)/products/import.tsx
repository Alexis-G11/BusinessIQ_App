import React, { useState } from 'react';
import { Linking, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useRouter } from 'expo-router';
import * as DocumentPicker from 'expo-document-picker';
import { CheckCircle2, FileText, FileSpreadsheet, FileType, Upload } from 'lucide-react-native';
import { useBusiness } from '@/context/BusinessContext';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { ProductPreviewEditor, type SaveResult } from '@/components/products/ProductPreviewEditor';
import { UndoUpload, rememberUpload } from '@/components/products/UndoUpload';
import { backendProductApi, type ProductPreview } from '@/lib/backend';
import { colors, fontSizes, fontWeights, spacing } from '@/theme';

const TEMPLATES = [
  { file: 'businessiq-products-excel.xlsx', label: 'Excel template', Icon: FileSpreadsheet },
  { file: 'businessiq-products-word.docx', label: 'Word template', Icon: FileText },
  { file: 'businessiq-products-sample.pdf', label: 'PDF sample', Icon: FileType },
];

const DRAFT = 'biq.typedProducts';
// Example numbers that look like real prices in the shop's money.
const example = (currency?: string | null) => (['RWF', 'LRD', 'UGX', 'TZS', 'KES', 'NGN', 'XOF', 'XAF', 'GNF', 'SLE', 'BIF'].includes((currency ?? '').toUpperCase())
  ? { lines: ['Rice 25kg, 32000, 10', 'Cooking oil 5L, 9500, 12', 'Sugar 1kg, 1500, 50'], extra: 'Sugar 1kg, 1500, 50, 1200' }
  : { lines: ['Rice 25kg, 27, 10', 'Cooking oil 5L, 9.50, 12', 'Sugar 1kg, 1.50, 50'], extra: 'Sugar 1kg, 1.50, 50, 1.20' });

const loadDraft = () => { try { return (typeof localStorage !== 'undefined' && localStorage.getItem(DRAFT)) || ''; } catch { return ''; } };
const saveDraft = (t: string) => { try { if (typeof localStorage !== 'undefined') { if (t) localStorage.setItem(DRAFT, t); else localStorage.removeItem(DRAFT); } } catch { /* not available */ } };

export default function UploadProductsScreen() {
  const router = useRouter();
  const { currentBusiness } = useBusiness();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<ProductPreview | null>(null);
  const [fileName, setFileName] = useState('');
  const [done, setDone] = useState<SaveResult | null>(null);
  const [text, setText] = useState<string>(loadDraft);
  const [typing, setTyping] = useState(false);
  const [typedError, setTypedError] = useState<string | null>(null);
  const ex = example(currentBusiness?.currency);
  const lineCount = text.split('\n').filter((l) => l.trim() && !l.trim().startsWith('#')).length;

  const changeText = (t: string) => { setText(t); saveDraft(t); setTypedError(null); };

  const checkTyped = async () => {
    if (!currentBusiness || !text.trim()) return;
    setTyping(true);
    setTypedError(null);
    try {
      setPreview(await backendProductApi.readTyped(currentBusiness.id, text));
      setFileName('');
    } catch (e) {
      setTypedError(e instanceof Error ? e.message : 'Your list could not be read.');
    } finally {
      setTyping(false);
    }
  };

  const pick = async () => {
    if (!currentBusiness) return;
    setError(null);
    const res = await DocumentPicker.getDocumentAsync({
      type: Platform.OS === 'web'
        ? ['.xlsx', '.docx', '.pdf', 'application/pdf'] as unknown as string[]
        : ['*/*'],
      copyToCacheDirectory: true,
      multiple: false,
    });
    if (res.canceled || !res.assets?.[0]) return;
    const asset = res.assets[0];
    if ((asset.size ?? 0) > 10 * 1024 * 1024) {
      setError('This file is larger than 10 MB. Split the list into smaller files.');
      return;
    }
    const form = new FormData();
    const webFile = (asset as unknown as { file?: File }).file;
    if (webFile) form.append('file', webFile, asset.name);
    else form.append('file', { uri: asset.uri, name: asset.name, type: asset.mimeType ?? 'application/octet-stream' } as unknown as Blob);
    setBusy(true);
    try {
      setPreview(await backendProductApi.readFile(currentBusiness.id, form));
      setFileName(asset.name);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'This file could not be read.');
    } finally {
      setBusy(false);
    }
  };

  const download = (file: string) => {
    const url = `/templates/${file}`;
    if (Platform.OS === 'web') {
      const a = document.createElement('a');
      a.href = url;
      a.download = file;
      a.click();
    } else {
      void Linking.openURL(url);
    }
  };

  if (done) {
    return (
      <ScrollView style={styles.page} contentContainerStyle={styles.content}>
        <Card padding="lg" style={{ alignItems: 'center', gap: spacing.sm }}>
          <CheckCircle2 size={40} color={colors.success} />
          <Text style={styles.title}>Your products are in</Text>
          <Text style={styles.body}>
            {`${done.created.toLocaleString()} new product${done.created === 1 ? '' : 's'} added${done.updated ? `, ${done.updated.toLocaleString()} updated` : ''}.`}
            {done.failed ? ` ${done.failed} could not be saved: open Products to add them by hand.` : ''}
          </Text>
          {done.created && currentBusiness ? (
            <UndoUpload org={currentBusiness.id} upload={{ batches: done.batches, created: done.created, at: new Date().toISOString(), name: fileName || null }} />
          ) : null}
          <View style={styles.row}>
            <Button label="See my products" onPress={() => router.replace('/(app)/products' as never)} />
            <Button label="Add more products" variant="outline" onPress={() => { setDone(null); setPreview(null); }} />
          </View>
        </Card>
      </ScrollView>
    );
  }

  if (preview && currentBusiness) {
    return (
      <ScrollView style={styles.page} contentContainerStyle={styles.content}>
        <Text style={styles.title}>Is this right?</Text>
        <Text style={styles.body}>{fileName ? `From “${fileName}”. Nothing is added until you press Add.` : 'Nothing is added until you press Add.'}</Text>
        <ProductPreviewEditor
          orgId={currentBusiness.id}
          initial={preview}
          source={fileName ? 'file' : 'typed'}
          onSaved={(r) => {
            if (!fileName) changeText('');
            setDone(r);
            if (currentBusiness) rememberUpload(currentBusiness.id, { batches: r.batches, created: r.created, at: new Date().toISOString(), name: fileName || null });
          }}
          onCancel={() => setPreview(null)}
          cancelLabel={fileName ? 'Choose another file' : 'Back to my list'}
          fileName={fileName || undefined}
        />
      </ScrollView>
    );
  }

  return (
    <ScrollView style={styles.page} contentContainerStyle={styles.content}>
      <Text style={styles.title}>Add a list of products</Text>
      <Text style={styles.body}>Type your products here, one on each line. Or upload a list you already have.</Text>

      <Card padding="lg" style={{ gap: spacing.sm }}>
        <Text style={styles.cardTitle}>Type your products like this</Text>
        <View style={styles.example}>
          {ex.lines.map((l) => <Text key={l} style={styles.mono}>{l}</Text>)}
        </View>
        <Text style={styles.small}>
          <Text style={styles.strong}>Name, selling price, how many you have.</Text>
          {` Put a comma between them. If you know the buying price, add it at the end: “${ex.extra}”.`}
        </Text>
        <TextInput
          value={text}
          onChangeText={changeText}
          multiline
          placeholder={ex.lines.join('\n')}
          placeholderTextColor="#A8B0BC"
          style={styles.box}
          autoCapitalize="sentences"
          autoCorrect={false}
          accessibilityLabel="Type your products, one on each line"
          textAlignVertical="top"
        />
        <View style={styles.boxFoot}>
          <Text style={styles.small}>{lineCount ? `${lineCount.toLocaleString()} product${lineCount === 1 ? '' : 's'} typed. Your typing is kept on this device until you add them.` : 'On a phone, you can tap the microphone on your keyboard and say each product.'}</Text>
          {text ? <Button label="Clear" variant="ghost" size="sm" onPress={() => changeText('')} /> : null}
        </View>
        {typedError ? <Text style={styles.errLeft}>{typedError}</Text> : null}
        <Button label={typing ? 'Reading your list…' : 'Check my list'} size="lg" loading={typing} disabled={!text.trim() || typing} onPress={checkTyped} />
      </Card>

      <Card padding="lg" style={{ gap: spacing.sm }}>
        <Text style={styles.cardTitle}>Or upload a list you already have</Text>
        <Text style={styles.small}>From Excel, Word or PDF. BusinessIQ finds the names, prices and quantities.</Text>
        <View style={styles.uploadRow}>
          <Button label={busy ? 'Reading your file…' : 'Choose a file'} variant="outline" loading={busy} onPress={pick} leftIcon={<Upload size={16} color={colors.text} />} />
        </View>
        {error ? <Text style={styles.errLeft}>{error}</Text> : null}
        <Text style={[styles.small, { marginTop: spacing.sm }]}>Want a ready layout? Download one, fill it in, then upload it:</Text>
        <View style={styles.templates}>
          {TEMPLATES.map(({ file, label, Icon }) => (
            <Pressable key={file} onPress={() => download(file)} style={styles.tpl} accessibilityRole="link">
              <Icon size={15} color={colors.primary} />
              <Text style={styles.tplText}>{label}</Text>
            </Pressable>
          ))}
        </View>
      </Card>

      <Text style={styles.small}>
        Products you already have are recognised and their details updated. Their stock is never added twice: to add stock you bought, use Purchases.
      </Text>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: colors.background },
  content: { padding: spacing.xl, gap: spacing.md, maxWidth: 760, width: '100%', alignSelf: 'center' } as object,
  title: { fontSize: fontSizes.xxl, fontWeight: fontWeights.bold, color: colors.text },
  body: { fontSize: fontSizes.md, color: colors.textSecondary, lineHeight: 22, maxWidth: 680 },
  cardTitle: { fontSize: fontSizes.md, fontWeight: fontWeights.semibold, color: colors.text },
  small: { fontSize: 13, color: colors.textSecondary, lineHeight: 19 },
  example: { backgroundColor: colors.surfaceAlt, borderRadius: 8, padding: spacing.md, marginVertical: 6 },
  mono: { fontFamily: Platform.OS === 'web' ? 'ui-monospace, Menlo, Consolas, monospace' : undefined, fontSize: 13, color: colors.text, lineHeight: 19 } as object,
  row: { flexDirection: 'row', gap: spacing.sm, flexWrap: 'wrap', justifyContent: 'center', marginTop: spacing.sm },
  err: { color: colors.danger, fontSize: fontSizes.sm, textAlign: 'center' },
  errLeft: { color: colors.danger, fontSize: fontSizes.sm },
  strong: { fontWeight: fontWeights.semibold, color: colors.text },
  box: { minHeight: 200, borderWidth: 1, borderColor: colors.border, borderRadius: 10, padding: spacing.md, fontSize: 16, lineHeight: 24, color: colors.text, backgroundColor: colors.surface, outlineStyle: 'none' } as object,
  boxFoot: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.sm, flexWrap: 'wrap' },
  uploadRow: { flexDirection: 'row' },
  templates: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.md },
  tpl: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingVertical: 4 },
  tplText: { fontSize: fontSizes.sm, color: colors.primary, textDecorationLine: 'underline' },
});
