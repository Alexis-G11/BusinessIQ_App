import React, { useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { X } from 'lucide-react-native';
import { Stars } from '@/components/feedback/Stars';
import { backendFeedbackApi } from '@/lib/backend';
import { colors, fontSizes, fontWeights, spacing } from '@/theme';

const DISMISS_KEY = 'biq.feedbackPromptDismissedAt';
const DAY = 86_400_000;

function dismissedRecently(): boolean {
  try {
    const at = Number(globalThis.localStorage?.getItem(DISMISS_KEY) ?? 0);
    return Date.now() - at < 30 * DAY;
  } catch {
    return false;
  }
}

/**
 * A quiet "How is BusinessIQ working for you?" card on the dashboard. Shown once
 * an account is a week old, at most every 90 days after feedback, and not again
 * for 30 days after "Not now".
 */
export function FeedbackPrompt() {
  const router = useRouter();
  const [show, setShow] = useState(false);

  useEffect(() => {
    if (dismissedRecently()) return;
    backendFeedbackApi.status().then((s) => {
      const age = s.account_created_at ? Date.now() - new Date(s.account_created_at + 'Z').getTime() : 0;
      const last = s.last_submitted_at ? Date.now() - new Date(s.last_submitted_at + 'Z').getTime() : Infinity;
      setShow(age >= 7 * DAY && last >= 90 * DAY);
    }).catch(() => undefined);
  }, []);

  if (!show) return null;
  const dismiss = () => {
    try { globalThis.localStorage?.setItem(DISMISS_KEY, String(Date.now())); } catch { /* private mode */ }
    setShow(false);
  };

  return (
    <View style={styles.card}>
      <Pressable style={styles.body} onPress={() => router.push('/(app)/feedback' as never)} accessibilityRole="button" accessibilityLabel="Rate BusinessIQ">
        <Text style={styles.title}>How is BusinessIQ working for your business?</Text>
        <View style={styles.row}>
          <Stars value={0} size={20} />
          <Text style={styles.link}>Rate BusinessIQ</Text>
        </View>
      </Pressable>
      <Pressable onPress={dismiss} style={styles.close} accessibilityRole="button" accessibilityLabel="Not now" hitSlop={8}>
        <X size={16} color={colors.textSecondary} />
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { flexDirection: 'row', alignItems: 'center', backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border, borderRadius: 12, paddingLeft: spacing.md },
  body: { flex: 1, gap: 6, paddingVertical: spacing.md },
  title: { fontSize: fontSizes.sm, fontWeight: fontWeights.semibold, color: colors.text },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  link: { fontSize: fontSizes.sm, color: colors.primary, fontWeight: fontWeights.semibold },
  close: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
});
