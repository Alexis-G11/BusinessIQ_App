import React, { useEffect, useState } from 'react';
import { StyleSheet, Text, TouchableOpacity } from 'react-native';
import { useRouter } from 'expo-router';
import { nextRoute, useAuth } from '@/context/AuthContext';
import { AuthMessage, AuthShell, AuthTitle } from '@/components/auth/AuthShell';
import { Checkbox } from '@/components/auth/FormBits';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { PhoneInput } from '@/components/ui/PhoneInput';
import { getPublicConfig } from '@/lib/backend';
import { isValidPhone, normalizePhone } from '@/lib/locales';
import { supabase } from '@/lib/supabase';
import { colors, fontSizes, spacing } from '@/theme';

/** First sign-in with Google: confirm name and phone. The business is set up next. */
export default function CompleteProfileScreen() {
  const router = useRouter();
  const { session, loading: authLoading, step, completeOnboarding, signOut } = useAuth();
  const [fullName, setFullName] = useState('');
  const [phone, setPhone] = useState('');
  const [phoneRequired, setPhoneRequired] = useState(true);
  const [acceptedTerms, setAcceptedTerms] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (authLoading) return;
    if (!session) router.replace('/sign-in');
    else if (step !== 'onboarding') router.replace(nextRoute(step));
  }, [authLoading, session, step, router]);

  useEffect(() => {
    getPublicConfig().then((c) => setPhoneRequired(c.require_phone_verification)).catch(() => undefined);
    supabase.auth.getUser().then(({ data }) => {
      const name = (data.user?.user_metadata?.full_name || data.user?.user_metadata?.name) as string | undefined;
      if (name) setFullName((current) => current || name);
    }).catch(() => undefined);
  }, []);

  const submit = async () => {
    setError(null);
    if (fullName.trim().length < 2) return setError('Enter your full name.');
    const hasPhone = normalizePhone(phone).length > 0;
    if ((phoneRequired || hasPhone) && !isValidPhone(phone)) {
      return setError('Choose your country code and enter your phone number.');
    }
    if (!acceptedTerms) return setError('Accept the Terms and Privacy Policy to continue.');
    setLoading(true);
    try {
      const next = await completeOnboarding({
        full_name: fullName.trim(),
        phone_number: hasPhone ? normalizePhone(phone) : null,
      });
      router.replace(nextRoute(next));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not finish setting up. Try again.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <AuthShell>
      <AuthTitle title="Almost there" subtitle={`Signed in as ${session?.user.email ?? ''}. Confirm your details, then set up your business.`} />
      {error && <AuthMessage tone="error" text={error} />}
      <Input label="Full name" value={fullName} onChangeText={setFullName} autoCapitalize="words" placeholder="Your full name" />
      <PhoneInput
        label={phoneRequired ? 'Mobile number' : 'Mobile number (optional)'}
        value={phone}
        onChange={setPhone}
        hint={phoneRequired ? 'Used to protect your account. Choose your country code first.' : undefined}
      />
      <Checkbox checked={acceptedTerms} onToggle={() => setAcceptedTerms(!acceptedTerms)}>
        I agree to the Terms of Service and Privacy Policy.
      </Checkbox>
      <Button label="Continue" size="lg" fullWidth loading={loading} onPress={submit} />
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
  signOut: { alignSelf: 'center', marginTop: spacing.lg, padding: spacing.xs } as any,
  signOutText: { color: colors.textSecondary, fontSize: fontSizes.sm, textDecorationLine: 'underline' } as any,
});
