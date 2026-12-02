import React, { useEffect, useRef, useState } from 'react';
import {
  KeyboardAvoidingView, Platform, ScrollView, StyleSheet, Text, TextInput, TouchableOpacity, View,
} from 'react-native';
import { Send, Sparkles, User, Database } from 'lucide-react-native';
import { useLocalSearchParams } from 'expo-router';
import { useBusiness } from '@/context/BusinessContext';
import { backendAssistantApi } from '@/lib/backend';
import { colors, fontSizes, fontWeights, spacing } from '@/theme';

interface Message {
  role: 'user' | 'assistant';
  content: string;
  sources?: string[];
  error?: boolean;
}

const SUGGESTIONS = [
  'How is my business doing this month compared with last month?',
  'What was my profit last week, and what ate into it?',
  'Which products should I reorder this week?',
  'Who owes me money, and for how long?',
  'What will sales look like over the next two weeks?',
];

const TOOL_LABELS: Record<string, string> = {
  get_dashboard: 'dashboard figures',
  get_income_statement: 'profit and loss',
  get_balance_sheet: 'balance sheet',
  get_sales_summary: 'sales records',
  get_stock_alerts: 'stock levels',
  search_products: 'product list',
};

/** Renders **bold** and simple "- " bullets from the assistant's reply. */
function RichText({ text, inverse }: { text: string; inverse?: boolean }) {
  return (
    <View style={{ gap: 6 }}>
      {text.split('\n').filter((l, i, arr) => l.trim() || (i > 0 && arr[i - 1].trim())).map((line, i) => {
        const bullet = /^\s*([-*•]|\d+\.)\s+/.test(line);
        const content = line.replace(/^\s*([-*•])\s+/, '').replace(/^#+\s*/, '');
        const parts = content.split(/(\*\*[^*]+\*\*)/g);
        return (
          <View key={i} style={bullet ? styles.bulletRow : undefined}>
            {bullet && <Text style={[styles.bubbleText, inverse && styles.inverse]}>•</Text>}
            <Text style={[styles.bubbleText, inverse && styles.inverse, bullet && { flex: 1 }]}>
              {parts.map((p, j) => (p.startsWith('**') && p.endsWith('**')
                ? <Text key={j} style={{ fontWeight: fontWeights.semibold }}>{p.slice(2, -2)}</Text>
                : <Text key={j}>{p}</Text>))}
            </Text>
          </View>
        );
      })}
    </View>
  );
}

export default function AIAssistantScreen() {
  const { currentBusiness } = useBusiness();
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [status, setStatus] = useState<{ enabled: boolean; daily_limit: number } | null>(null);
  const [remaining, setRemaining] = useState<number | null>(null);
  const scrollRef = useRef<ScrollView>(null);
  // Opened from Business Health or a report with a question: ask it straight away, once.
  const { q } = useLocalSearchParams<{ q?: string }>();
  const asked = useRef<string | null>(null);

  useEffect(() => {
    if (!currentBusiness) return;
    backendAssistantApi.status(currentBusiness.id).then(setStatus).catch(() => setStatus({ enabled: false, daily_limit: 0 }));
  }, [currentBusiness]);

  useEffect(() => {
    setTimeout(() => scrollRef.current?.scrollToEnd({ animated: true }), 50);
  }, [messages, loading]);

  useEffect(() => {
    if (q && status?.enabled && asked.current !== q && currentBusiness) {
      asked.current = q;
      void send(q);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q, status, currentBusiness]);

  const send = async (text: string) => {
    const question = text.trim();
    if (!question || loading || !currentBusiness) return;
    const history: Message[] = [...messages.filter((m) => !m.error), { role: 'user', content: question }];
    setMessages((prev) => [...prev, { role: 'user', content: question }]);
    setInput('');
    setLoading(true);
    try {
      const reply = await backendAssistantApi.chat(
        currentBusiness.id,
        history.slice(-20).map(({ role, content }) => ({ role, content })),
      );
      setRemaining(reply.messages_remaining_today);
      const sources = Array.from(new Set(reply.tools_used.map((t) => TOOL_LABELS[t.name] ?? t.name)));
      setMessages((prev) => [...prev, { role: 'assistant', content: reply.reply, sources }]);
    } catch (e) {
      setMessages((prev) => [...prev, {
        role: 'assistant',
        content: e instanceof Error ? e.message : 'Something went wrong. Try again.',
        error: true,
      }]);
    } finally {
      setLoading(false);
    }
  };

  const disabled = status !== null && !status.enabled;

  return (
    <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === 'web' ? undefined : 'padding'}>
      <View style={styles.header}>
        <View style={styles.aiIcon}><Sparkles size={18} color={colors.textInverse} /></View>
        <View style={{ flex: 1 }}>
          <Text style={styles.title}>Ask about your business</Text>
          <Text style={styles.subtitle}>
            Answers come from {currentBusiness?.name ?? 'your'} records only. The assistant can read your numbers but never changes them.
          </Text>
        </View>
        {remaining !== null && <Text style={styles.quota}>{remaining} questions left today</Text>}
      </View>

      <ScrollView ref={scrollRef} style={styles.messages} contentContainerStyle={styles.messagesContent}>
        {disabled && (
          <View style={styles.notice}>
            <Text style={styles.noticeText}>
              The assistant isn’t switched on for this workspace yet. An administrator needs to add a Gemini API key (GEMINI_API_KEY) to the server settings.
            </Text>
          </View>
        )}

        {messages.length === 0 && !disabled && (
          <View style={styles.empty}>
            <Text style={styles.emptyTitle}>Try one of these, or ask in your own words, in your own language.</Text>
            {SUGGESTIONS.map((q) => (
              <TouchableOpacity key={q} style={styles.suggestion} onPress={() => void send(q)} accessibilityRole="button">
                <Text style={styles.suggestionText}>{q}</Text>
              </TouchableOpacity>
            ))}
          </View>
        )}

        {messages.map((m, i) => (
          <View key={i} style={[styles.message, m.role === 'user' && styles.userMessage]}>
            <View style={[styles.avatar, m.role === 'user' ? styles.userAvatar : styles.botAvatar]}>
              {m.role === 'user' ? <User size={15} color={colors.textInverse} /> : <Sparkles size={15} color={colors.textInverse} />}
            </View>
            <View style={{ flexShrink: 1, gap: 6 }}>
              <View style={[styles.bubble, m.role === 'user' ? styles.userBubble : styles.botBubble, m.error && styles.errorBubble]}>
                <RichText text={m.content} inverse={m.role === 'user'} />
              </View>
              {m.sources && m.sources.length > 0 && (
                <View style={styles.sources}>
                  <Database size={12} color={colors.textSecondary} />
                  <Text style={styles.sourcesText}>Checked your {m.sources.join(', ')}</Text>
                </View>
              )}
            </View>
          </View>
        ))}

        {loading && (
          <View style={styles.message}>
            <View style={[styles.avatar, styles.botAvatar]}><Sparkles size={15} color={colors.textInverse} /></View>
            <View style={[styles.bubble, styles.botBubble]}>
              <Text style={styles.thinking}>Looking through your records…</Text>
            </View>
          </View>
        )}
      </ScrollView>

      <View style={styles.inputRow}>
        <TextInput
          style={styles.input}
          placeholder={disabled ? 'Assistant not available' : 'Ask about sales, profit, stock, customers…'}
          value={input}
          onChangeText={setInput}
          placeholderTextColor={colors.textSecondary}
          multiline
          editable={!disabled}
          maxLength={2000}
          onKeyPress={(e) => {
            const ev = e.nativeEvent as unknown as { key: string; shiftKey?: boolean };
            if (Platform.OS === 'web' && ev.key === 'Enter' && !ev.shiftKey) {
              (e as unknown as { preventDefault: () => void }).preventDefault();
              void send(input);
            }
          }}
          accessibilityLabel="Your question"
        />
        <TouchableOpacity
          style={[styles.sendBtn, (!input.trim() || loading || disabled) && styles.sendDisabled]}
          onPress={() => void send(input)}
          disabled={!input.trim() || loading || disabled}
          accessibilityRole="button"
          accessibilityLabel="Send question"
        >
          <Send size={18} color={colors.textInverse} />
        </TouchableOpacity>
      </View>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, backgroundColor: colors.background } as any,
  header: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, padding: spacing.xl, borderBottomWidth: 1, borderBottomColor: colors.border, backgroundColor: colors.surface, flexWrap: 'wrap' } as any,
  aiIcon: { width: 38, height: 38, borderRadius: 10, backgroundColor: colors.ink, alignItems: 'center', justifyContent: 'center' } as any,
  title: { fontSize: fontSizes.xl, fontWeight: fontWeights.bold, color: colors.text, letterSpacing: -0.4 } as any,
  subtitle: { fontSize: fontSizes.sm, color: colors.textSecondary, marginTop: 2 } as any,
  quota: { fontSize: fontSizes.xs, color: colors.textSecondary } as any,
  messages: { flex: 1 } as any,
  messagesContent: { padding: spacing.xl, gap: spacing.lg, maxWidth: 860, width: '100%', alignSelf: 'center' } as any,
  notice: { backgroundColor: colors.warningBg, borderRadius: 10, padding: spacing.lg } as any,
  noticeText: { color: '#7A4E0B', fontSize: fontSizes.sm, lineHeight: 20 } as any,
  empty: { gap: spacing.sm } as any,
  emptyTitle: { fontSize: fontSizes.sm, color: colors.textSecondary, marginBottom: spacing.xs } as any,
  suggestion: { backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border, borderRadius: 10, padding: spacing.md } as any,
  suggestionText: { fontSize: fontSizes.md, color: colors.text } as any,
  message: { flexDirection: 'row', gap: spacing.sm, alignItems: 'flex-start', maxWidth: '88%' } as any,
  userMessage: { alignSelf: 'flex-end', flexDirection: 'row-reverse' } as any,
  avatar: { width: 30, height: 30, borderRadius: 15, alignItems: 'center', justifyContent: 'center' } as any,
  botAvatar: { backgroundColor: colors.ink } as any,
  userAvatar: { backgroundColor: colors.primary } as any,
  bubble: { borderRadius: 12, padding: spacing.md } as any,
  botBubble: { backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border } as any,
  userBubble: { backgroundColor: colors.primary } as any,
  errorBubble: { backgroundColor: colors.dangerBg, borderColor: colors.dangerBg } as any,
  bubbleText: { fontSize: fontSizes.sm, color: colors.text, lineHeight: 21 } as any,
  inverse: { color: colors.textInverse } as any,
  bulletRow: { flexDirection: 'row', gap: 6 } as any,
  thinking: { fontSize: fontSizes.sm, color: colors.textSecondary, fontStyle: 'italic' } as any,
  sources: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingLeft: 4 } as any,
  sourcesText: { fontSize: fontSizes.xs, color: colors.textSecondary } as any,
  inputRow: { flexDirection: 'row', alignItems: 'flex-end', gap: spacing.sm, padding: spacing.lg, backgroundColor: colors.surface, borderTopWidth: 1, borderTopColor: colors.border } as any,
  input: { flex: 1, fontSize: fontSizes.md, color: colors.text, borderWidth: 1, borderColor: colors.border, borderRadius: 10, paddingHorizontal: spacing.md, paddingVertical: spacing.md, maxHeight: 140, outlineStyle: 'none' } as any,
  sendBtn: { width: 44, height: 44, borderRadius: 22, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center' } as any,
  sendDisabled: { backgroundColor: colors.borderDark } as any,
});
