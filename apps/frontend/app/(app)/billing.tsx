import React, { useCallback, useEffect, useState } from 'react';
import { Linking, Platform, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { CheckCircle2, Gift } from 'lucide-react-native';
import { useBusiness } from '@/context/BusinessContext';
import { backendBillingApi, type BillingStatus } from '@/lib/backend';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { ErrorState, LoadingState } from '@/components/ui/States';
import { colors, fontSizes, fontWeights, spacing } from '@/theme';

const INCLUDED = [
  'Unlimited sales, expenses, purchases and payments',
  'Live dashboard, profit and loss and balance sheet',
  'Product import from Excel, CSV, paste and barcode scanners',
  'Low-stock alerts and sales forecasts',
  'AI assistant that answers from your own records',
  'Team members with roles, audit history and two-step sign-in',
];

const STATUS_TEXT: Record<string, string> = {
  active: 'Your subscription is active.',
  trialing: 'You are on the free trial.',
  past_due: 'Your last payment failed. Update your card to keep access.',
  canceled: 'Your subscription has ended.',
  pending_payment: 'Waiting for your first payment to complete.',
  pending_verification: 'Verify your phone number to start your trial.',
};

function go(url: string) {
  if (Platform.OS === 'web' && typeof window !== 'undefined') window.location.assign(url);
  else void Linking.openURL(url);
}

export default function BillingScreen() {
  const { currentBusiness } = useBusiness();
  const params = useLocalSearchParams<{ checkout?: string }>();
  const [status, setStatus] = useState<BillingStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<'checkout' | 'portal' | null>(null);

  const load = useCallback(async () => {
    if (!currentBusiness) return;
    try {
      setStatus(await backendBillingApi.status(currentBusiness.id));
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load your plan.');
    }
  }, [currentBusiness]);
  useEffect(() => { void load(); }, [load]);

  const open = async (kind: 'checkout' | 'portal') => {
    if (!currentBusiness) return;
    setBusy(kind);
    setError(null);
    try {
      const { url } = kind === 'checkout'
        ? await backendBillingApi.checkout(currentBusiness.id)
        : await backendBillingApi.portal(currentBusiness.id);
      go(url);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not open billing. Try again.');
      setBusy(null);
    }
  };

  if (!status && error) return <ErrorState message={error} onRetry={load} />;
  if (!status) return <LoadingState message="Loading your plan..." />;

  return (
    <ScrollView style={styles.page} contentContainerStyle={styles.content}>
      <Text style={styles.title}>Plan</Text>

      {params.checkout === 'success' && (
        <View style={[styles.banner, { backgroundColor: colors.mint }]}>
          <Text style={[styles.bannerText, { color: colors.primaryDark }]}>Payment received. Your subscription will show as active within a minute.</Text>
        </View>
      )}
      {error && (
        <View style={[styles.banner, { backgroundColor: colors.dangerBg }]}>
          <Text style={[styles.bannerText, { color: colors.danger }]}>{error}</Text>
        </View>
      )}

      {status.free_access ? (
        <Card>
          <View style={styles.headRow}>
            <Gift size={22} color={colors.primary} />
            <Text style={styles.planName}>Free early access</Text>
          </View>
          <Text style={styles.body}>
            Every feature is free while BusinessIQ is in early access. You don’t need a card. We’ll give you plenty of notice before paid plans start, and your data stays yours either way.
          </Text>
        </Card>
      ) : (
        <Card>
          <Text style={styles.planName}>BusinessIQ</Text>
          <Text style={styles.body}>{STATUS_TEXT[status.subscription_status] ?? `Status: ${status.subscription_status}`}</Text>
          {status.subscription_status === 'trialing' && status.trial_days_remaining !== null && (
            <Text style={styles.trial}>
              {status.trial_days_remaining > 0
                ? `${status.trial_days_remaining} ${status.trial_days_remaining === 1 ? 'day' : 'days'} left in your trial`
                : 'Your trial has ended'}
            </Text>
          )}
          {status.can_manage_billing ? (
            <View style={styles.actions}>
              {status.subscription_status !== 'active' && (
                <Button label="Subscribe" size="lg" loading={busy === 'checkout'} onPress={() => void open('checkout')} />
              )}
              {status.has_stripe_customer && (
                <Button label="Manage payment and invoices" variant="outline" size="lg" loading={busy === 'portal'} onPress={() => void open('portal')} />
              )}
            </View>
          ) : (
            <Text style={styles.note}>Only the business owner can change the plan.</Text>
          )}
          <Text style={styles.note}>Payments are handled securely by Stripe. BusinessIQ never sees your card number.</Text>
        </Card>
      )}

      <Card>
        <Text style={styles.cardTitle}>Everything included</Text>
        {INCLUDED.map((item) => (
          <View key={item} style={styles.item}>
            <CheckCircle2 size={16} color={colors.primary} />
            <Text style={styles.itemText}>{item}</Text>
          </View>
        ))}
      </Card>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: colors.background } as any,
  content: { padding: spacing.xl, gap: spacing.lg, maxWidth: 760, width: '100%', alignSelf: 'center' } as any,
  title: { fontSize: fontSizes.xxl, fontWeight: fontWeights.bold, color: colors.text, letterSpacing: -0.5 } as any,
  banner: { padding: spacing.md, borderRadius: 8 } as any,
  bannerText: { fontSize: fontSizes.sm, lineHeight: 20 } as any,
  headRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, marginBottom: spacing.sm } as any,
  planName: { fontSize: fontSizes.xl, fontWeight: fontWeights.bold, color: colors.text } as any,
  body: { fontSize: fontSizes.md, color: colors.textSecondary, lineHeight: 23, marginTop: spacing.xs } as any,
  trial: { fontSize: fontSizes.md, fontWeight: fontWeights.semibold, color: colors.text, marginTop: spacing.md } as any,
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm, marginTop: spacing.lg } as any,
  note: { fontSize: fontSizes.xs, color: colors.textSecondary, marginTop: spacing.md } as any,
  cardTitle: { fontSize: fontSizes.md, fontWeight: fontWeights.semibold, color: colors.text, marginBottom: spacing.md } as any,
  item: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingVertical: 6 } as any,
  itemText: { fontSize: fontSizes.sm, color: colors.text } as any,
});
