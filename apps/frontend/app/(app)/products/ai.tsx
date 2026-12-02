import React, { useState } from 'react';
import { Platform, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useRouter } from 'expo-router';
import { CheckCircle2, Download, MessageCircleQuestion, Sparkles } from 'lucide-react-native';
import { useBusiness } from '@/context/BusinessContext';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { ProductPreviewEditor, type SaveResult } from '@/components/products/ProductPreviewEditor';
import { backendProductApi, downloadFromApi, type ProductPreview } from '@/lib/backend';
import { colors, fontSizes, fontWeights, spacing } from '@/theme';

const EXAMPLE = `100 bags of rice, bought at 20 each, sell at 27, groceries
50 cartons of cooking oil, bought at 15, sell at 20
200 tins of sardines, bought at 1, sell at 1.50, canned food`;

export default function AIProductsScreen() {
  const router = useRouter();
  const { currentBusiness } = useBusiness();
  const [messages, setMessages] = useState<string[]>([]);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<(ProductPreview & { reply: string; questions: string[] }) | null>(null);
  const [round, setRound] = useState(0);
  const [done, setDone] = useState<SaveResult | null>(null);

  const send = async () => {
    if (!currentBusiness || !draft.trim()) return;
    const next = [...messages, draft.trim()];
    setBusy(true);
    setError(null);
    try {
      const res = await backendProductApi.aiRead(currentBusiness.id, next);
      setMessages(next);
      setDraft('');
      setResult(res);
      setRound((n) => n + 1);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'The AI could not read that. Try again.');
    } finally {
      setBusy(false);
    }
  };

  const restart = () => { setMessages([]); setResult(null); setDraft(''); setDone(null); setError(null); };

  if (done && currentBusiness) {
    return (
      <ScrollView style={styles.page} contentContainerStyle={styles.content}>
        <Card padding="lg" style={{ alignItems: 'center', gap: spacing.sm }}>
          <CheckCircle2 size={40} color={colors.success} />
          <Text style={styles.title}>Your products are in</Text>
          <Text style={styles.body}>
            {`${done.created.toLocaleString()} new product${done.created === 1 ? '' : 's'} added${done.updated ? `, ${done.updated.toLocaleString()} updated` : ''}.`}
            {done.failed ? ` ${done.failed} could not be saved.` : ''}
          </Text>
          <View style={styles.row}>
            <Button label="See my products" onPress={() => router.replace('/(app)/products' as never)} />
            {Platform.OS === 'web' ? (
              <Button
                label="Download this list (Excel)"
                variant="outline"
                leftIcon={<Download size={16} color={colors.text} />}
                onPress={() => void downloadFromApi('/products/export-list', currentBusiness.id, { rows: done.rows }, 'businessiq-product-list.xlsx')}
              />
            ) : null}
            <Button label="Add more" variant="outline" onPress={restart} />
          </View>
        </Card>
      </ScrollView>
    );
  }

  return (
    <ScrollView style={styles.page} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
      <View style={styles.head}>
        <View style={styles.icon}><Sparkles size={22} color="#fff" /></View>
        <View style={{ flex: 1 }}>
          <Text style={styles.title}>Tell the AI your products</Text>
          <Text style={styles.body}>Write your products the way you would say them. The AI makes the list, asks if something is missing, and you check it before anything is saved.</Text>
        </View>
      </View>

      {messages.map((m, i) => (
        <View key={i} style={styles.you}><Text style={styles.youText}>{m}</Text></View>
      ))}
      {result ? (
        <View style={styles.ai}>
          <Text style={styles.aiText}>{result.reply}</Text>
          {result.questions.map((q) => (
            <View key={q} style={styles.question}><MessageCircleQuestion size={15} color={colors.primary} /><Text style={styles.aiText}>{q}</Text></View>
          ))}
          {result.questions.length ? <Text style={styles.small}>Answer below, or fix the list directly.</Text> : null}
        </View>
      ) : null}

      <Card padding="md" style={{ gap: spacing.sm }}>
        <TextInput
          value={draft}
          onChangeText={setDraft}
          multiline
          placeholder={messages.length ? 'Answer the AI, or add more products…' : `For example:\n${EXAMPLE}`}
          placeholderTextColor={colors.textSecondary}
          style={[styles.box, messages.length ? { minHeight: 70 } : null]}
          accessibilityLabel="Your products"
        />
        <Text style={styles.small}>Tip: on a phone, tap the microphone on your keyboard and speak your list.</Text>
        {error ? <Text style={styles.err}>{error}</Text> : null}
        <View style={styles.row}>
          <Button
            label={busy ? 'Reading…' : messages.length ? 'Send' : 'Make my list'}
            loading={busy}
            disabled={!draft.trim() || busy}
            onPress={send}
            leftIcon={<Sparkles size={16} color={colors.textInverse} />}
          />
          {messages.length ? <Button label="Start again" variant="outline" onPress={restart} /> : null}
        </View>
      </Card>

      {result && result.rows.length && currentBusiness ? (
        <>
          <Text style={styles.section}>Your list</Text>
          <ProductPreviewEditor
            key={round}
            orgId={currentBusiness.id}
            initial={result}
            source="chat"
            onSaved={setDone}
            onCancel={restart}
          />
        </>
      ) : null}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: colors.background },
  content: { padding: spacing.xl, gap: spacing.md, maxWidth: 1000, width: '100%', alignSelf: 'center' } as object,
  head: { flexDirection: 'row', gap: spacing.md, alignItems: 'flex-start' },
  icon: { width: 44, height: 44, borderRadius: 12, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center' },
  title: { fontSize: fontSizes.xxl, fontWeight: fontWeights.bold, color: colors.text },
  body: { fontSize: fontSizes.md, color: colors.textSecondary, lineHeight: 22, marginTop: 4, maxWidth: 680 },
  section: { fontSize: fontSizes.lg, fontWeight: fontWeights.semibold, color: colors.text, marginTop: spacing.sm },
  you: { alignSelf: 'flex-end', maxWidth: '85%', backgroundColor: colors.ink, borderRadius: 12, borderTopRightRadius: 2, padding: spacing.md } as object,
  youText: { color: '#fff', fontSize: fontSizes.sm, lineHeight: 20 },
  ai: { alignSelf: 'flex-start', maxWidth: '90%', backgroundColor: colors.mint, borderRadius: 12, borderTopLeftRadius: 2, padding: spacing.md, gap: 6 } as object,
  aiText: { color: colors.text, fontSize: fontSizes.sm, lineHeight: 20, flexShrink: 1 },
  question: { flexDirection: 'row', gap: 6, alignItems: 'flex-start' },
  box: { minHeight: 130, fontSize: fontSizes.md, color: colors.text, textAlignVertical: 'top', borderWidth: 1, borderColor: colors.border, borderRadius: 8, padding: spacing.md, backgroundColor: colors.surface, outlineStyle: 'none' } as object,
  small: { fontSize: 12, color: colors.textSecondary },
  err: { color: colors.danger, fontSize: fontSizes.sm },
  row: { flexDirection: 'row', gap: spacing.sm, flexWrap: 'wrap', justifyContent: 'center' },
});
