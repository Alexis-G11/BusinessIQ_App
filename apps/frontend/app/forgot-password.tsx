import React, { useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  KeyboardAvoidingView,
  Platform,
} from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { authApi } from '@/lib/api';
import { passwordChecks } from '@/lib/locales';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { colors, spacing, fontSizes, fontWeights } from '@/theme';

// Supabase's "Email OTP Length" setting decides the length (6 by default in older projects, 8 in newer ones).
const MIN_CODE = 6;
const MAX_CODE = 10;

export default function ForgotPasswordScreen() {
  const router = useRouter();
  // Opened from the reset email's button: go straight to the code step.
  const params = useLocalSearchParams<{ email?: string; step?: string }>();
  const [email, setEmail] = useState(typeof params.email === 'string' ? params.email : '');
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [codeSent, setCodeSent] = useState(params.step === 'code' && typeof params.email === 'string' && params.email.includes('@'));
  const [completed, setCompleted] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const sendCode = async () => {
    const normalizedEmail = email.trim();
    if (!normalizedEmail || !normalizedEmail.includes('@')) {
      setError('Enter a valid email address.');
      return;
    }

    setLoading(true);
    setError(null);
    try {
      await authApi.sendPasswordRecoveryCode(normalizedEmail);
      setEmail(normalizedEmail);
      setCodeSent(true);
    } catch {
      setError('We could not send recovery instructions. Check your email address and try again later.');
    } finally {
      setLoading(false);
    }
  };

  const updatePassword = async () => {
    if (!new RegExp(`^\\d{${MIN_CODE},${MAX_CODE}}$`).test(code)) {
      setError('Enter the code from your email (digits only).');
      return;
    }
    if (!passwordChecks(password).every((c) => c.ok)) {
      setError('Use at least 10 characters with upper-case and lower-case letters and a number.');
      return;
    }
    if (password !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }

    setLoading(true);
    setError(null);
    try {
      await authApi.updatePasswordWithRecoveryCode(email, code, password);
      // Changing the password is not signing in: sign in again with the new one.
      await authApi.signOut();
      setCompleted(true);
    } catch {
      setError('The code may be invalid or expired. Request a new code and try again.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === 'web' ? undefined : 'padding'}>
      <ScrollView contentContainerStyle={styles.scrollContent} keyboardShouldPersistTaps="handled">
        <View style={styles.leftPanel}>
          <View style={styles.brandWrap}>
            <Text style={styles.brandName}>BusinessIQ</Text>
            <Text style={styles.brandTagline}>
              Run your business.{'\n'}Understand your numbers.{'\n'}Make smarter decisions.
            </Text>
          </View>
        </View>

        <View style={styles.rightPanel}>
          <View style={styles.formWrap}>
            <Text style={styles.title}>
              {completed ? 'Password updated' : codeSent ? 'Enter your recovery code' : 'Reset your password'}
            </Text>
            <Text style={styles.subtitle}>
              {completed
                ? 'Your password has been changed. Sign in with your email and new password.'
                : codeSent
                  ? `If an account exists for ${email}, we sent it a code. Enter the code from the email and choose a new password. The code expires after one hour.`
                  : 'Enter the email address associated with your account. We will send recovery instructions if an account exists.'}
            </Text>

            {error && <View style={styles.errorBox}><Text style={styles.errorText}>{error}</Text></View>}

            {completed ? (
              <Button label="Go to sign in" onPress={() => router.replace(`/sign-in?notice=password-reset&email=${encodeURIComponent(email)}` as never)} fullWidth size="lg" />
            ) : codeSent ? (
              <>
                <Input
                  label="Recovery code"
                  value={code}
                  onChangeText={(value) => setCode(value.replace(/\D/g, '').slice(0, MAX_CODE))}
                  placeholder="Code from the email"
                  keyboardType="numeric"
                />
                <Input
                  label="New password"
                  value={password}
                  onChangeText={setPassword}
                  placeholder="At least 10 characters"
                  secureTextEntry
                  hint="At least 10 characters, with upper-case and lower-case letters and a number."
                />
                <Input
                  label="Confirm new password"
                  value={confirmPassword}
                  onChangeText={setConfirmPassword}
                  placeholder="Re-enter your new password"
                  secureTextEntry
                />
                <Button label="Update password" onPress={updatePassword} loading={loading} fullWidth size="lg" />
                <Text style={styles.secondaryAction} onPress={sendCode}>Resend recovery code</Text>
              </>
            ) : (
              <>
                <Input
                  label="Email"
                  value={email}
                  onChangeText={setEmail}
                  placeholder="you@business.com"
                  keyboardType="email-address"
                />
                <Button label="Send recovery code" onPress={sendCode} loading={loading} fullWidth size="lg" />
              </>
            )}

            {!completed && (
              <Text style={styles.linkText} onPress={() => router.replace('/sign-in')}>
                Back to sign in
              </Text>
            )}
          </View>
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, backgroundColor: colors.background },
  scrollContent: { flexGrow: 1, flexDirection: 'row' },
  leftPanel: {
    flex: 1,
    backgroundColor: colors.navy,
    alignItems: 'center',
    justifyContent: 'center',
    padding: spacing.xxxl,
  },
  brandWrap: { maxWidth: 360 },
  brandName: {
    fontSize: 36,
    fontWeight: fontWeights.bold,
    color: colors.textInverse,
    marginBottom: spacing.md,
  },
  brandTagline: {
    fontSize: fontSizes.lg,
    color: colors.textInverseSecondary,
    lineHeight: 28,
  },
  rightPanel: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: spacing.xl,
    backgroundColor: colors.background,
  },
  formWrap: { width: '100%', maxWidth: 400 },
  title: {
    fontSize: fontSizes.xxl,
    fontWeight: fontWeights.bold,
    color: colors.text,
    marginBottom: spacing.xs,
  },
  subtitle: {
    fontSize: fontSizes.md,
    color: colors.textSecondary,
    marginBottom: spacing.xl,
  },
  errorBox: {
    backgroundColor: colors.dangerBg,
    borderRadius: 8,
    padding: spacing.md,
    marginBottom: spacing.md,
  },
  errorText: {
    color: colors.danger,
    fontSize: fontSizes.sm,
  },
  secondaryAction: {
    fontSize: fontSizes.sm,
    color: colors.blue,
    textAlign: 'center',
    marginTop: spacing.md,
  },
  linkText: {
    fontSize: fontSizes.sm,
    color: colors.blue,
    textAlign: 'center',
    marginTop: spacing.lg,
  },
});
