import React, { useCallback, useEffect, useState } from 'react';
import { Linking, Platform, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { CheckCircle2, Gift, MessageCircle } from 'lucide-react-native';
import { useBusiness } from '@/context/BusinessContext';
import { backendBillingApi, type BillingStatus, type PlanInfo, type PlanKey } from '@/lib/backend';
import { refreshPlan, usePlans } from '@/lib/plans';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { ErrorState, LoadingState } from '@/components/ui/States';
import { useLayout } from '@/hooks/useLayout';
import { colors, fontSizes, fontWeights, spacing } from '@/theme';

// WhatsApp number (digits only, with country code) owners message after paying by mobile money.
const SUPPORT_WHATSAPP = (process.env.EXPO_PUBLIC_SUPPORT_WHATSAPP ?? '').replace(/\D/g, '');

const STATUS_TEXT: Record<string, string> = {
  active: 'Your plan is active.',
  trialing: 'You are on the free trial.',
  past_due: 'Your payment is overdue. Pay to keep your plan.',
  canceled: 'Your plan has ended.',
  pending_payment: 'Waiting for your first payment.',
  pending_verification: 'Verify your phone number to start your trial.',
};

function open(url: string) {
  if (Platform.OS === 'web' && typeof window !== 'undefined') window.open(url, '_blank');
  else void Linking.openURL(url);
}

function PlanCard({ plan, prev, names, current, onChoose }: {
  plan: PlanInfo; prev?: PlanInfo; names: Record<string, string>; current: boolean; onChoose: () => void;
}) {
  const adds = prev ? plan.features.filter((f) => !prev.features.includes(f)) : plan.features;
  const popular = false;
  return (
    <View style={[styles.plan, current && styles.planCurrent, popular && !current && styles.planPopular]}>
      <View style={styles.planHead}>
        <Text style={styles.planName}>{plan.name}</Text>
        {current ? <Text style={styles.tagCurrent}>Your plan</Text> : popular ? <Text style={styles.tagPopular}>Most shops</Text> : null}
      </View>
      <Text style={styles.price}>${plan.price_usd}<Text style={styles.per}> / month</Text></Text>
      <Text style={styles.tagline}>{plan.tagline}</Text>
      <Text style={styles.limits}>
        Up to {plan.max_users} people · {plan.max_extra_currencies === 0 ? 'one currency' : `${plan.max_extra_currencies} extra currencies`}
      </Text>
      <Text style={styles.listHead}>{prev ? `Everything in ${prev.name}, plus:` : 'Includes:'}</Text>
      {adds.map((f) => (
        <View key={f} style={styles.item}>
          <CheckCircle2 size={16} color={colors.primary} />
          <Text style={styles.itemText}>{names[f] ?? f}</Text>
        </View>
      ))}
      <View style={{ flexGrow: 1 }} />
      {!current && <Button label={`Choose ${plan.name}`} variant={popular ? 'primary' : 'outline'} onPress={onChoose} style={{ marginTop: spacing.lg }} />}
    </View>
  );
}

export default function BillingScreen() {
  const router = useRouter();
  const { currentBusiness } = useBusiness();
  const { isPhone } = useLayout();
  const data = usePlans(currentBusiness?.id);
  const [status, setStatus] = useState<BillingStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [chosen, setChosen] = useState<PlanInfo | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!currentBusiness) return;
    try {
      setStatus(await backendBillingApi.status(currentBusiness.id));
      refreshPlan(currentBusiness.id);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load your plan.');
    }
  }, [currentBusiness]);
  useEffect(() => { void load(); }, [load]);

  if (!status && error) return <ErrorState message={error} onRetry={load} />;
  if (!status || !data?.plans) return <LoadingState message="Loading plans..." />;

  const plans = data.plans;
  const switchTo = async (plan: PlanInfo) => {
    if (!currentBusiness) return;
    try {
      await backendBillingApi.switchPlan(currentBusiness.id, plan.key as PlanKey);
      setMsg(`You are now on ${plan.name}.`);
      await load();
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not change the plan.'); }
  };
  const pay = (plan: PlanInfo) => {
    setChosen(plan);
    const text = encodeURIComponent(`Hello BusinessIQ, I'd like the ${plan.name} plan ($${plan.price_usd}/month) for "${currentBusiness?.name}".`);
    if (SUPPORT_WHATSAPP) open(`https://wa.me/${SUPPORT_WHATSAPP}?text=${text}`);
  };

  return (
    <ScrollView style={styles.page} contentContainerStyle={[styles.content, isPhone && { padding: spacing.md }]}>
      <Text style={styles.title}>Plan</Text>

      {status.free_access ? (
        <Card>
          <View style={styles.headRow}>
            <Gift size={22} color={colors.primary} />
            <Text style={styles.cardTitle}>Both plans are free during the pilot</Text>
          </View>
          <Text style={styles.body}>
            You are on {plans.find((p) => p.key === status.effective_plan)?.name ?? 'Simple Business'}. Switch between Simple Business
            and Full Business below whenever you like, free. Switching never deletes anything: on Simple, the Full Business
            pages are locked and their records wait for you.
          </Text>
          {msg ? <Text style={[styles.body, { color: colors.success }]}>{msg}</Text> : null}
        </Card>
      ) : (
        <Card>
          <Text style={styles.cardTitle}>
            {status.subscription_status === 'trialing' ? 'Free trial' : `${plans.find((p) => p.key === status.plan)?.name ?? 'Your'} plan`}
          </Text>
          <Text style={styles.body}>{STATUS_TEXT[status.subscription_status] ?? `Status: ${status.subscription_status}`}</Text>
          {status.subscription_status === 'trialing' && status.trial_days_remaining !== null && (
            <Text style={styles.trial}>
              {status.trial_days_remaining > 0
                ? `${status.trial_days_remaining} ${status.trial_days_remaining === 1 ? 'day' : 'days'} left. Choose a plan before it ends to keep your features.`
                : 'Your trial has ended. Choose a plan to keep using BusinessIQ.'}
            </Text>
          )}
          {!status.can_manage_billing && <Text style={styles.note}>Only the business owner can change the plan.</Text>}
        </Card>
      )}

      <View style={styles.plans}>
        {plans.map((p, i) => (
          <PlanCard key={p.key} plan={p} prev={plans[i - 1]} names={data.feature_names}
            current={status.effective_plan === p.key && (status.free_access || status.subscription_status === 'active')}
            onChoose={() => (status.free_access && status.can_manage_billing ? switchTo(p) : pay(p))} />
        ))}
      </View>

      {chosen && (
        <Card>
          <View style={styles.headRow}>
            <MessageCircle size={20} color={colors.primary} />
            <Text style={styles.cardTitle}>How to get {chosen.name}</Text>
          </View>
          <Text style={styles.body}>
            1. Pay ${chosen.price_usd} (or the same in your currency) by mobile money.{'\n'}
            2. Send us your business name and the payment reference{SUPPORT_WHATSAPP ? ' on WhatsApp' : ''}.{'\n'}
            3. We switch your plan the same day, and you'll see it here.
          </Text>
          <View style={styles.actions}>
            {SUPPORT_WHATSAPP
              ? <Button label="Message us on WhatsApp" onPress={() => pay(chosen)} />
              : <Button label="Send us a message" onPress={() => router.push('/(app)/feedback' as never)} />}
          </View>
        </Card>
      )}

      <Text style={styles.note}>Prices are in US dollars per business per month. You can change plan at any time.</Text>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: colors.background } as any,
  content: { padding: spacing.xl, gap: spacing.lg, maxWidth: 1120, width: '100%', alignSelf: 'center' } as any,
  title: { fontSize: fontSizes.xxl, fontWeight: fontWeights.bold, color: colors.text, letterSpacing: -0.5 } as any,
  headRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, marginBottom: spacing.xs } as any,
  cardTitle: { fontSize: fontSizes.lg, fontWeight: fontWeights.semibold, color: colors.text, flexShrink: 1 } as any,
  body: { fontSize: fontSizes.md, color: colors.textSecondary, lineHeight: 23, marginTop: spacing.xs } as any,
  trial: { fontSize: fontSizes.md, fontWeight: fontWeights.semibold, color: colors.text, marginTop: spacing.md } as any,
  note: { fontSize: fontSizes.sm, color: colors.textSecondary } as any,
  plans: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.md, alignItems: 'stretch' } as any,
  plan: { flexGrow: 1, flexShrink: 1, flexBasis: 300, minWidth: 0, backgroundColor: colors.surface, borderRadius: 16, borderWidth: 1,
          borderColor: colors.border, padding: spacing.lg } as any,
  planCurrent: { borderColor: colors.primary, borderWidth: 2 } as any,
  planPopular: { borderColor: colors.live } as any,
  planHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.sm } as any,
  planName: { fontSize: fontSizes.xl, fontWeight: fontWeights.bold, color: colors.text } as any,
  tagCurrent: { fontSize: fontSizes.xs, fontWeight: fontWeights.semibold, color: colors.primary, backgroundColor: colors.successBg, paddingHorizontal: 8, paddingVertical: 3, borderRadius: 999, overflow: 'hidden' } as any,
  tagPopular: { fontSize: fontSizes.xs, fontWeight: fontWeights.semibold, color: colors.primaryDark, backgroundColor: colors.mint, paddingHorizontal: 8, paddingVertical: 3, borderRadius: 999, overflow: 'hidden' } as any,
  price: { fontSize: 36, fontWeight: fontWeights.bold, color: colors.text, marginTop: spacing.sm } as any,
  per: { fontSize: fontSizes.md, fontWeight: fontWeights.medium, color: colors.textSecondary } as any,
  tagline: { fontSize: fontSizes.sm, color: colors.textSecondary, marginTop: 4, lineHeight: 20 } as any,
  limits: { fontSize: fontSizes.sm, color: colors.text, fontWeight: fontWeights.semibold, marginTop: spacing.md } as any,
  listHead: { fontSize: fontSizes.sm, color: colors.textSecondary, marginTop: spacing.md, marginBottom: 6 } as any,
  item: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.sm, paddingVertical: 4 } as any,
  itemText: { fontSize: fontSizes.sm, color: colors.text, flexShrink: 1, lineHeight: 20 } as any,
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm, marginTop: spacing.md } as any,
});
