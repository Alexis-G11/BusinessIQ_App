import React, { useEffect, useMemo, useState } from 'react';
import { View, Text, StyleSheet, Platform } from 'react-native';
import { useRouter } from 'expo-router';
import { nextRoute, useAuth } from '@/context/AuthContext';
import { Button } from '@/components/ui/Button';
import { colors, spacing, fontSizes, fontWeights } from '@/theme';

export default function AuthCallbackScreen() {
  const router = useRouter();
  const { session, loading, step, authError } = useAuth();
  const [linkError, setLinkError] = useState<string | null>(null);
  const callbackError = useMemo(() => {
    if (Platform.OS !== 'web') return null;
    const hash = new URLSearchParams(window.location.hash.replace(/^#/, ''));
    const query = new URLSearchParams(window.location.search);
    const errorCode = hash.get('error_code') ?? query.get('error_code');
    if (!errorCode) return null;
    // Email apps and spam filters often open links before you do, so a link can be
    // "used up" even though your email was confirmed. Signing in tells you for sure.
    return errorCode === 'otp_expired'
      ? 'This link has already been used or has expired. If you already confirmed your email, just sign in. If sign-in says your email isn’t confirmed, sign up again with the same email and we’ll send a fresh link.'
      : 'This link is invalid or was already used. Try signing in. If your email isn’t confirmed yet, sign up again with the same email and we’ll send a fresh link.';
  }, []);
  const visibleError = linkError ?? callbackError;

  useEffect(() => {
    if (!loading && session && !visibleError && !authError) {
      router.replace(nextRoute(step));
    }
  }, [loading, session, step, visibleError, authError, router]);

  useEffect(() => {
    if (loading || session || visibleError || authError) return;
    const timer = setTimeout(() => {
      setLinkError('The confirmation could not be completed. Request a fresh email and try again.');
    }, 4000);
    return () => clearTimeout(timer);
  }, [loading, session, visibleError, authError]);

  const message = visibleError ?? authError;
  // Signed in but the account setup step failed: the link worked, so say so.
  const setupFailed = !visibleError && !!authError && !!session;
  const title = !message
    ? 'Confirming your account...'
    : setupFailed
      ? 'Your email is confirmed'
      : 'This link can’t be used again';
  return (
    <View style={styles.container}>
      <Text style={styles.brand}>BusinessIQ</Text>
      <Text style={styles.title}>{title}</Text>
      <Text style={styles.subtitle}>
        {!message
          ? 'Please wait while we finish verifying your email.'
          : setupFailed
            ? `We couldn’t finish setting up your account just now. ${message}`
            : message}
      </Text>
      {message && (
        <View style={styles.actions}>
          {setupFailed && Platform.OS === 'web' && (
            <Button label="Try again" onPress={() => window.location.reload()} fullWidth size="lg" />
          )}
          <Button label="Go to sign in" variant={setupFailed ? 'outline' : 'primary'} onPress={() => router.replace('/sign-in')} fullWidth size="lg" />
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.background, padding: spacing.xl } as any,
  brand: { color: colors.navy, fontSize: fontSizes.lg, fontWeight: fontWeights.bold, marginBottom: spacing.xl } as any,
  title: { color: colors.text, fontSize: fontSizes.xxl, fontWeight: fontWeights.bold, marginBottom: spacing.xs, textAlign: 'center' } as any,
  actions: { width: '100%', maxWidth: 420, gap: spacing.sm } as any,
  subtitle: { color: colors.textSecondary, fontSize: fontSizes.md, lineHeight: 22, marginBottom: spacing.lg, textAlign: 'center', maxWidth: 480 } as any,
});
