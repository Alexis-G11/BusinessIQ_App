import React from 'react';
import { View, Text, StyleSheet, ScrollView } from 'react-native';
import { useRouter } from 'expo-router';
import { useBusiness } from '@/context/BusinessContext';
import { Card } from '@/components/ui/Card';
import { CustomerForm } from '@/components/contacts/CustomerForm';
import { colors, spacing, fontSizes, fontWeights } from '@/theme';

export default function NewContactScreen() {
  const router = useRouter();
  const { currentBusiness } = useBusiness();
  return (
    <ScrollView style={styles.container} contentContainerStyle={styles.content}>
      <View style={styles.header}>
        <Text style={styles.pageTitle}>Add Customer</Text>
        <Text style={styles.pageSubtitle}>Create a new contact record</Text>
      </View>
      <Card>
        {currentBusiness ? (
          <CustomerForm org={currentBusiness.id} onSaved={() => router.replace('/(app)/customers')} onCancel={() => router.back()} />
        ) : null}
      </Card>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.background } as any,
  content: { padding: spacing.xl, gap: spacing.lg, maxWidth: 720 } as any,
  header: { marginBottom: spacing.sm } as any,
  pageTitle: { fontSize: fontSizes.xxl, fontWeight: fontWeights.bold, color: colors.text } as any,
  pageSubtitle: { fontWeight: fontWeights.semibold, fontSize: fontSizes.md, color: colors.text, marginTop: 4 } as any,
});
