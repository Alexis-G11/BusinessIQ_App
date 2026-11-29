import React, { useState } from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { nextRoute, useAuth } from '@/context/AuthContext';
import { AuthMessage, AuthShell, AuthTitle, GoogleMark, OrDivider } from '@/components/auth/AuthShell';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { colors, fontSizes, fontWeights, spacing } from '@/theme';

const GOOGLE_ENABLED = process.env.EXPO_PUBLIC_ENABLE_GOOGLE_AUTH !== 'false';

export default function SignInScreen() {
  const router = useRouter();
  const { signIn, signInWithGoogle, sendMagicLink } = useAuth();
  const [mode, setMode] = useState<'password' | 'link'>('password');
  const params = useLocalSearchParams<{ notice?: string; email?: string }>();
  const [email, setEmail] = useState(typeof params.email === 'string' ? params.email : '');
  const notice = params.notice === 'confirmed'
    ? 'Your email is confirmed. Sign in with the email and password you chose when creating your account.'
    : params.notice === 'password-reset'
      ? 'Your password was changed. Sign in with your new password.'
      : params.notice === 'email-changed'
        ? 'Your new email address is confirmed. Sign in with it.'
        : null;
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState<'password' | 'google' | 'link' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [linkSent, setLinkSent] = useState(false);

  const validEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());

  const handlePassword = async () => {
    if (!validEmail || !password) {
      setError('Enter your email address and password.');
      return;
    }
    setLoading('password');
    setError(null);
    try {
      const step = await signIn(email.trim().toLowerCase(), password);
      router.replace(nextRoute(step));
    } catch (e) {
      const msg = e instanceof Error ? e.message : '';
      if (/invalid login credentials/i.test(msg)) setError('That email and password don’t match an account.');
      else if (/email not confirmed/i.test(msg)) setError('Confirm your email first. Check your inbox for the link we sent when you signed up.');
      else if (/rate|too many/i.test(msg)) setError('Too many attempts. Wait a minute, then try again.');
      else setError(msg || 'Sign-in failed. Try again.');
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
      setError(e instanceof Error ? e.message : 'Google sign-in failed.');
      setLoading(null);
    }
  };

  const handleLink = async () => {
    if (!validEmail) {
      setError('Enter the email address you signed up with.');
      return;
    }
    setLoading('link');
    setError(null);
    try {
      await sendMagicLink(email.trim().toLowerCase());
      setLinkSent(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not send the link. Try again.');
    } finally {
      setLoading(null);
    }
  };

  return (
    <AuthShell>
      <AuthTitle title="Sign in" subtitle="Welcome back. Pick up where your books left off." />

      {notice && !error && <AuthMessage tone="success" text={notice} />}
      {error && <AuthMessage tone="error" text={error} />}

      {GOOGLE_ENABLED && (
        <>
          <Button
            label="Continue with Google"
            variant="neutral"
            size="lg"
            fullWidth
            leftIcon={<GoogleMark />}
            loading={loading === 'google'}
            disabled={loading !== null}
            onPress={handleGoogle}
          />
          <OrDivider label="or use your email" />
        </>
      )}

      <Input
        label="Email address"
        value={email}
        onChangeText={(v) => { setEmail(v); setLinkSent(false); }}
        placeholder="you@yourbusiness.com"
        keyboardType="email-address"
        autoCapitalize="none"
        returnKeyType={mode === 'password' ? 'next' : 'send'}
        onSubmitEditing={mode === 'link' ? () => void handleLink() : undefined}
      />

      {mode === 'password' ? (
        <>
          <Input
            label="Password"
            value={password}
            onChangeText={setPassword}
            placeholder="Your password"
            secureTextEntry
            returnKeyType="go"
            onSubmitEditing={() => void handlePassword()}
          />
          <TouchableOpacity onPress={() => router.push('/forgot-password')} style={styles.forgot} accessibilityRole="link">
            <Text style={styles.link}>Forgot your password?</Text>
          </TouchableOpacity>
          <Button label="Sign in" size="lg" fullWidth loading={loading === 'password'} disabled={loading !== null} onPress={handlePassword} />
          <TouchableOpacity onPress={() => { setMode('link'); setError(null); }} style={styles.switch} accessibilityRole="button">
            <Text style={styles.switchText}>Email me a sign-in link instead</Text>
          </TouchableOpacity>
        </>
      ) : (
        <>
          {linkSent ? (
            <AuthMessage
              tone="success"
              text={`If ${email.trim()} has a BusinessIQ account, a sign-in link is on its way. It works once and expires in one hour.`}
            />
          ) : null}
          <Button
            label={linkSent ? 'Send another link' : 'Email me a sign-in link'}
            size="lg"
            fullWidth
            loading={loading === 'link'}
            disabled={loading !== null}
            onPress={handleLink}
          />
          <TouchableOpacity onPress={() => { setMode('password'); setError(null); }} style={styles.switch} accessibilityRole="button">
            <Text style={styles.switchText}>Sign in with a password instead</Text>
          </TouchableOpacity>
        </>
      )}

      <Text style={styles.footer}>
        New to BusinessIQ?{' '}
        <Text style={styles.link} onPress={() => router.push('/sign-up')} accessibilityRole="link">Create a free account</Text>
      </Text>
    </AuthShell>
  );
}

const styles = StyleSheet.create({
  forgot: { alignSelf: 'flex-end', marginTop: -spacing.xs, marginBottom: spacing.lg } as any,
  link: { color: colors.primary, fontWeight: fontWeights.semibold, fontSize: fontSizes.sm } as any,
  switch: { alignSelf: 'center', marginTop: spacing.lg, padding: spacing.xs } as any,
  switchText: { color: colors.textSecondary, fontSize: fontSizes.sm, textDecorationLine: 'underline' } as any,
  footer: { textAlign: 'center', marginTop: spacing.xxl, color: colors.textSecondary, fontSize: fontSizes.sm } as any,
});
