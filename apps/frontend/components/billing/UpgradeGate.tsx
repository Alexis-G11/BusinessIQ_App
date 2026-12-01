import React from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { CheckCircle2, Lock } from 'lucide-react-native';
import { Button } from '@/components/ui/Button';
import { usePlans } from '@/lib/plans';
import { colors, fontSizes, fontWeights, spacing } from '@/theme';

/** Shown in place of a page that isn't in the business's plan. */
export function UpgradeGate({ feature, businessId, currentPlan }: { feature: string; businessId: string; currentPlan: string }) {
  const router = useRouter();
  const data = usePlans(businessId);
  const plan = data?.plans.find((p) => p.features.includes(feature));
  const current = data?.plans.find((p) => p.key === currentPlan);
  const adds = plan && current ? plan.features.filter((f) => !current.features.includes(f)) : [];
  const name = data?.feature_names[feature]?.replace(/ \(coming soon\)$/, '') ?? 'This feature';

  return (
    <ScrollView style={styles.page} contentContainerStyle={styles.content}>
      <View style={styles.card}>
        <View style={styles.icon}><Lock size={26} color={colors.primary} /></View>
        <Text style={styles.title}>{name}</Text>
        <Text style={styles.body}>
          {plan ? `This is part of the ${plan.name} plan, $${plan.price_usd} a month.` : 'This is part of a higher plan.'}
          {current ? ` You're on ${current.name}.` : ''}
        </Text>
        {plan && adds.length > 0 && (
          <View style={styles.list}>
            <Text style={styles.listHead}>{plan.name} also gives you:</Text>
            {adds.map((f) => (
              <View key={f} style={styles.item}>
                <CheckCircle2 size={16} color={colors.primary} />
                <Text style={styles.itemText}>{data?.feature_names[f]}</Text>
              </View>
            ))}
          </View>
        )}
        <View style={styles.actions}>
          <Button label="See plans" size="lg" onPress={() => router.push('/(app)/billing' as never)} />
          <Button label="Back to Today" variant="outline" size="lg" onPress={() => router.push('/(app)/today' as never)} />
        </View>
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: colors.background },
  content: { padding: spacing.lg, alignItems: 'center' } as any,
  card: { width: '100%', maxWidth: 560, backgroundColor: colors.surface, borderRadius: 16, borderWidth: 1, borderColor: colors.border, padding: spacing.xl, marginTop: spacing.xl } as any,
  icon: { width: 52, height: 52, borderRadius: 14, backgroundColor: colors.successBg, alignItems: 'center', justifyContent: 'center', marginBottom: spacing.md },
  title: { fontSize: fontSizes.xl, fontWeight: fontWeights.bold, color: colors.text },
  body: { fontSize: fontSizes.md, color: colors.textSecondary, marginTop: spacing.sm, lineHeight: 22 },
  list: { marginTop: spacing.lg, gap: 6 },
  listHead: { fontSize: fontSizes.sm, fontWeight: fontWeights.semibold, color: colors.text, marginBottom: 4 },
  item: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  itemText: { fontSize: fontSizes.sm, color: colors.text, flexShrink: 1 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm, marginTop: spacing.xl } as any,
});
