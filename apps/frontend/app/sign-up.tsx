import React, { useState } from 'react';
import { StyleSheet, Text } from 'react-native';
import { useRouter } from 'expo-router';
import { useAuth } from '@/context/AuthContext';
import { AuthMessage, AuthShell, AuthTitle, GoogleMark, OrDivider } from '@/components/auth/AuthShell';
import { Checkbox, PasswordChecklist } from '@/components/auth/FormBits';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { PhoneInput } from '@/components/ui/PhoneInput';
import { isValidPhone, normalizePhone, passwordChecks } from '@/lib/locales';
import { colors, fontSizes, fontWeights, spacing } from '@/theme';

const GOOGLE_ENABLED = process.env.EXPO_PUBLIC_ENABLE_GOOGLE_AUTH !== 'false';

export default function SignUpScreen() {
  const router = useRouter();
  const { signUp, signInWithGoogle, resendConfirmation } = useAuth();
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [acceptedTerms, setAcceptedTerms] = useState(false);
  const [loading, setLoading] = useState<'form' | 'google' | 'resend' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [resendMessage, setResendMessage] = useState<string | null>(null);

  const handleSignUp = async () => {
    setError(null);
    if (fullName.trim().length < 2) return setError('Enter your full name.');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) return setError('Enter a valid email address.');
    if (!isValidPhone(phone)) return setError('Choose your country code and enter your phone number.');
    if (!passwordChecks(password).every((c) => c.ok)) return setError('Your password doesn’t meet all the rules yet.');
    if (password !== confirmPassword) return setError('The two passwords don’t match.');
    if (!acceptedTerms) return setError('Accept the Terms and Privacy Policy to continue.');

    setLoading('form');
    try {
      await signUp(email.trim().toLowerCase(), password, fullName.trim(), normalizePhone(phone));
      setDone(true);
    } catch (e) {
      const msg = e instanceof Error ? e.message : '';
      setError(/too common/i.test(msg) ? 'That password is too common. Choose another.' : msg || 'Sign-up failed. Try again.');
    } finally {
      setLoading(null);
    }
  };

  const handleGoogle = async () => {
    setLoading('google');
    setError(null);
    try {
      await signInWithGoogle();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Google sign-up failed.');
      setLoading(null);
    }
  };

  if (done) {
    return (
      <AuthShell>
        <AuthTitle
          title="Check your email"
          subtitle={`We sent a confirmation link to ${email.trim()}. Open it to activate your account, then sign in and set up your business. If you don’t see it within a minute, check your spam folder.`}
        />
        {resendMessage && <AuthMessage tone="info" text={resendMessage} />}
        <Button label="Go to sign in" size="lg" fullWidth onPress={() => router.replace('/sign-in')} />
        <Button
          label="Send the email again"
          variant="ghost"
          fullWidth
          style={{ marginTop: spacing.sm }}
          loading={loading === 'resend'}
          onPress={async () => {
            setLoading('resend');
            try {
              await resendConfirmation(email.trim().toLowerCase());
              setResendMessage('If your account is still waiting for confirmation, a new email is on its way.');
            } catch {
              setResendMessage('Couldn’t send another email right now. Wait a minute and try again.');
            } finally {
              setLoading(null);
            }
          }}
        />
      </AuthShell>
    );
  }

  return (
    <AuthShell>
      <AuthTitle title="Create your account" subtitle="It takes a minute. You’ll set up your business, currency and products right after." />
      {error && <AuthMessage tone="error" text={error} />}

      {GOOGLE_ENABLED && (
        <>
          <Button
            label="Sign up with Google"
            variant="neutral"
            size="lg"
            fullWidth
            leftIcon={<GoogleMark />}
            loading={loading === 'google'}
            disabled={loading !== null}
            onPress={handleGoogle}
          />
          <OrDivider label="or sign up with email" />
        </>
      )}

      <Input label="Full name" value={fullName} onChangeText={setFullName} placeholder="Your full name" autoCapitalize="words" />
      <Input label="Email address" value={email} onChangeText={setEmail} placeholder="you@company.com" keyboardType="email-address" />
      <PhoneInput value={phone} onChange={setPhone} hint="Used to protect your account. Choose your country code first." />
      <Input label="Password" value={password} onChangeText={setPassword} placeholder="Create a strong password" secureTextEntry />
      <PasswordChecklist password={password} />
      <Input label="Confirm password" value={confirmPassword} onChangeText={setConfirmPassword} placeholder="Type it again" secureTextEntry />

      <Checkbox checked={acceptedTerms} onToggle={() => setAcceptedTerms(!acceptedTerms)}>
        I agree to the Terms of Service and Privacy Policy.
      </Checkbox>

      <Button label="Create account" size="lg" fullWidth loading={loading === 'form'} disabled={loading !== null} onPress={handleSignUp} />

      <Text style={styles.footer}>
        Already have an account?{' '}
        <Text style={styles.link} onPress={() => router.push('/sign-in')} accessibilityRole="link">Sign in</Text>
      </Text>
    </AuthShell>
  );
}

const styles = StyleSheet.create({
  link: { color: colors.primary, fontWeight: fontWeights.semibold } as any,
  footer: { textAlign: 'center', marginTop: spacing.xl, color: colors.textSecondary, fontSize: fontSizes.sm } as any,
});
