import React, { useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useRouter } from 'expo-router';
import { CheckCircle2 } from 'lucide-react-native';
import { useAuth } from '@/context/AuthContext';
import { useBusiness } from '@/context/BusinessContext';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { Checkbox } from '@/components/auth/FormBits';
import { Stars, ratingLabel } from '@/components/feedback/Stars';
import { backendFeedbackApi, type FeedbackKind } from '@/lib/backend';
import { colors, fontSizes, fontWeights, spacing } from '@/theme';

const KINDS: { key: FeedbackKind; label: string }[] = [
  { key: 'review', label: 'Review' },
  { key: 'problem', label: 'Report a problem' },
  { key: 'idea', label: 'Suggest an idea' },
];

const PROMPTS: Record<FeedbackKind, string> = {
  review: 'What do you like about BusinessIQ, and what should we improve?',
  problem: 'What happened? Which page were you on, and what did you expect?',
  idea: 'What would make BusinessIQ more useful for your business?',
};

export default function FeedbackScreen() {
  const router = useRouter();
  const { profile } = useAuth();
  const { currentBusiness } = useBusiness();
  const [rating, setRating] = useState(0);
  const [kind, setKind] = useState<FeedbackKind>('review');
  const [comment, setComment] = useState('');
  const [allowPublic, setAllowPublic] = useState(false);
  const [name, setName] = useState('');
  const [business, setBusiness] = useState('');
  const [location, setLocation] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const [isAdmin, setIsAdmin] = useState(false);

  useEffect(() => {
    backendFeedbackApi.status().then((s) => setIsAdmin(s.is_platform_admin)).catch(() => undefined);
  }, []);
  useEffect(() => {
    setName((v) => v || (profile?.full_name?.split(' ')[0] ?? ''));
    setBusiness((v) => v || (currentBusiness?.name ?? ''));
  }, [profile?.full_name, currentBusiness?.name]);

  const submit = async () => {
    setError(null);
    if (!rating) return setError('Choose a star rating first.');
    if (allowPublic && name.trim().length < 2) return setError('Add the name to show with your review, or untick the box.');
    setSaving(true);
    try {
      await backendFeedbackApi.submit({
        rating,
        kind,
        comment: comment.trim() || null,
        allow_public: kind === 'review' && allowPublic,
        public_name: name.trim() || null,
        public_business: business.trim() || null,
        public_location: location.trim() || null,
        organization_id: currentBusiness?.id ?? null,
        page: 'feedback',
      });
      setSent(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not send your feedback. Try again.');
    } finally {
      setSaving(false);
    }
  };

  if (sent) {
    return (
      <ScrollView style={styles.page} contentContainerStyle={styles.content}>
        <Card style={styles.card}>
          <View style={styles.thanks}>
            <CheckCircle2 size={36} color={colors.primary} />
            <Text style={styles.title}>Thank you</Text>
            <Text style={styles.lede}>
              {kind === 'problem'
                ? 'We got your report and will look into it.'
                : 'Your feedback goes straight to the people building BusinessIQ.'}
            </Text>
            <Button label="Back to dashboard" onPress={() => router.replace('/(app)')} />
          </View>
        </Card>
      </ScrollView>
    );
  }

  return (
    <ScrollView style={styles.page} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
      <View style={styles.header}>
        <Text style={styles.title}>Rate BusinessIQ</Text>
        <Text style={styles.lede}>Tell us how BusinessIQ is working for your business. Every message is read.</Text>
      </View>

      <Card style={styles.card}>
        <View style={styles.kinds} accessibilityRole="tablist">
          {KINDS.map((k) => (
            <Pressable
              key={k.key}
              onPress={() => setKind(k.key)}
              style={[styles.kind, kind === k.key && styles.kindActive]}
              accessibilityRole="tab"
              accessibilityState={{ selected: kind === k.key }}
            >
              <Text style={[styles.kindText, kind === k.key && styles.kindTextActive]}>{k.label}</Text>
            </Pressable>
          ))}
        </View>

        <View style={styles.field}>
          <Text style={styles.label}>{kind === 'review' ? 'Your rating' : 'How much does this affect your work?'}</Text>
          <View style={styles.starRow}>
            <Stars value={rating} size={30} onChange={setRating} />
            <Text style={styles.ratingText}>{rating ? ratingLabel(rating) : ''}</Text>
          </View>
          {kind !== 'review' && <Text style={styles.hint}>1 star = small annoyance, 5 stars = it stops me working.</Text>}
        </View>

        <View style={styles.field}>
          <Text style={styles.label}>{PROMPTS[kind]}</Text>
          <TextInput
            value={comment}
            onChangeText={setComment}
            multiline
            maxLength={2000}
            placeholder="Write as much or as little as you like"
            placeholderTextColor={colors.textSecondary}
            style={styles.textarea}
            accessibilityLabel={PROMPTS[kind]}
          />
          <Text style={styles.hint}>{comment.length} / 2000</Text>
        </View>

        {kind === 'review' && (
          <View style={styles.field}>
            <Checkbox checked={allowPublic} onToggle={() => setAllowPublic(!allowPublic)}>
              BusinessIQ may show this review on its website, with the name below.
            </Checkbox>
            {allowPublic && (
              <View style={styles.publicFields}>
                <Input label="Name to show" value={name} onChangeText={setName} placeholder="e.g. Amina" />
                <Input label="Business (optional)" value={business} onChangeText={setBusiness} placeholder="e.g. Amina's Grocery" />
                <Input label="City and country (optional)" value={location} onChangeText={setLocation} placeholder="e.g. Kigali, Rwanda" />
              </View>
            )}
          </View>
        )}

        {error && <Text style={styles.error}>{error}</Text>}
        <Button label={kind === 'review' ? 'Send review' : 'Send'} onPress={submit} loading={saving} fullWidth size="lg" />
      </Card>

      {isAdmin && (
        <Pressable onPress={() => router.push('/(app)/admin-feedback' as never)} accessibilityRole="link" style={styles.adminLink}>
          <Text style={styles.adminText}>Owner: see all customer feedback</Text>
        </Pressable>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: colors.background },
  content: { padding: spacing.lg, gap: spacing.lg, maxWidth: 680, width: '100%', alignSelf: 'center' } as any,
  header: { gap: 4 },
  title: { fontSize: fontSizes.xxl, fontWeight: fontWeights.bold, color: colors.text },
  lede: { fontSize: fontSizes.md, color: colors.textSecondary, lineHeight: 22 },
  card: { gap: spacing.lg } as any,
  kinds: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  kind: { paddingHorizontal: 14, paddingVertical: 10, borderRadius: 999, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface, minHeight: 44, justifyContent: 'center' },
  kindActive: { backgroundColor: colors.mint, borderColor: colors.primary },
  kindText: { fontSize: fontSizes.sm, color: colors.textSecondary, fontWeight: fontWeights.medium },
  kindTextActive: { color: colors.primaryDark },
  field: { gap: 8 },
  label: { fontSize: fontSizes.sm, fontWeight: fontWeights.semibold, color: colors.text },
  starRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  ratingText: { fontSize: fontSizes.sm, color: colors.textSecondary },
  hint: { fontSize: fontSizes.xs, color: colors.textSecondary },
  textarea: { minHeight: 130, borderWidth: 1, borderColor: colors.border, borderRadius: 10, padding: 12, fontSize: fontSizes.md, color: colors.text, backgroundColor: colors.surface, textAlignVertical: 'top' } as any,
  publicFields: { gap: spacing.sm, marginTop: 4 } as any,
  error: { color: colors.danger, fontSize: fontSizes.sm },
  thanks: { alignItems: 'center', gap: spacing.md, paddingVertical: spacing.lg } as any,
  adminLink: { alignSelf: 'center', padding: spacing.sm, minHeight: 44, justifyContent: 'center' },
  adminText: { color: colors.primary, fontSize: fontSizes.sm, textDecorationLine: 'underline' },
});
