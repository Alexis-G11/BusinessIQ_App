import React, { useEffect, useState } from 'react';
import { StyleSheet, Text, TouchableOpacity } from 'react-native';
import { useRouter } from 'expo-router';
import { nextRoute, useAuth } from '@/context/AuthContext';
import { AuthMessage, AuthShell, AuthTitle } from '@/components/auth/AuthShell';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { colors, fontSizes, spacing } from '@/theme';

export default function MfaChallengeScreen() {
  const router = useRouter();
  const { session, loading: authLoading, step, completeMfa, signOut } = useAuth();
  const [code, setCode] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (authLoading) return;
    if (!session) router.replace('/sign-in');
    else if (step !== 'mfa') router.replace(nextRoute(step));
  }, [authLoading, session, step, router]);

  const verify = async (value = code) => {
    const digits = value.replace(/\D/g, '');
    if (digits.length !== 6) {
      setError('Enter the 6-digit code from your authenticator app.');
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const next = await completeMfa(digits);
      router.replace(nextRoute(next));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'That code didn’t work. Try the newest one.');
      setCode('');
    } finally {
      setLoading(false);
    }
  };

  return (
    <AuthShell>
      <AuthTitle
        title="Two-step verification"
        subtitle="Open your authenticator app (Google Authenticator, Microsoft Authenticator, 1Password…) and enter the 6-digit code for BusinessIQ."
      />
      {error && <AuthMessage tone="error" text={error} />}
      <Input
        label="Verification code"
        value={code}
        onChangeText={(v) => {
          const digits = v.replace(/\D/g, '').slice(0, 6);
          setCode(digits);
          if (digits.length === 6 && !loading) void verify(digits);
        }}
        placeholder="123456"
        keyboardType="numeric"
        autoFocus
        returnKeyType="done"
        onSubmitEditing={() => void verify()}
      />
      <Button label="Verify and continue" size="lg" fullWidth loading={loading} onPress={() => void verify()} />
      <Text style={styles.help}>
        Lost your phone? Ask the business owner to remove you and invite you again, or contact BusinessIQ support from your account email.
      </Text>
      <TouchableOpacity
        style={styles.signOut}
        onPress={async () => { await signOut(); router.replace('/sign-in'); }}
        accessibilityRole="button"
      >
        <Text style={styles.signOutText}>Use a different account</Text>
      </TouchableOpacity>
    </AuthShell>
  );
}

const styles = StyleSheet.create({
  help: { marginTop: spacing.xl, color: colors.textSecondary, fontSize: fontSizes.sm, lineHeight: 20 } as any,
  signOut: { alignSelf: 'center', marginTop: spacing.lg, padding: spacing.xs } as any,
  signOutText: { color: colors.textSecondary, fontSize: fontSizes.sm, textDecorationLine: 'underline' } as any,
});
