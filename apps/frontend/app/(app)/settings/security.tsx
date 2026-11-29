import React, { useCallback, useEffect, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { SvgXml } from 'react-native-svg';
import { ShieldCheck, Smartphone, KeyRound, LogOut } from 'lucide-react-native';
import { useAuth } from '@/context/AuthContext';
import { authApi } from '@/lib/api';
import { passwordChecks } from '@/lib/locales';
import { PasswordChecklist } from '@/components/auth/FormBits';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { colors, fontSizes, fontWeights, spacing } from '@/theme';

type Factor = { id: string; friendly_name?: string; status: string; created_at: string };

function qrSvg(qr: string): string {
  // Supabase returns "data:image/svg+xml;utf-8,<svg ...>"
  const raw = qr.replace(/^data:image\/svg\+xml;(utf-8|charset=utf-8)?,?/, '');
  try { return decodeURIComponent(raw); } catch { return raw; }
}

export default function SecurityScreen() {
  const router = useRouter();
  const { session, refreshProfile, signOut } = useAuth();
  const [factors, setFactors] = useState<Factor[]>([]);
  const [enrolment, setEnrolment] = useState<{ factorId: string; qrCode: string; secret: string } | null>(null);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');

  const load = useCallback(async () => {
    try {
      setFactors((await authApi.listTotpFactors()).filter((f) => f.status === 'verified'));
    } catch {
      setFactors([]);
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const run = async (key: string, fn: () => Promise<void>, ok: string) => {
    setBusy(key);
    setMessage(null);
    try {
      await fn();
      setMessage({ tone: 'ok', text: ok });
    } catch (e) {
      setMessage({ tone: 'error', text: e instanceof Error ? e.message : 'Something went wrong. Try again.' });
    } finally {
      setBusy(null);
    }
  };

  const enabled = factors.length > 0;

  return (
    <ScrollView style={styles.page} contentContainerStyle={styles.content}>
      <Text style={styles.title}>Security and sign-in</Text>
      <Text style={styles.subtitle}>Signed in as {session?.user.email}</Text>

      {message && (
        <View style={[styles.banner, message.tone === 'error' ? styles.bannerError : styles.bannerOk]}>
          <Text style={[styles.bannerText, { color: message.tone === 'error' ? colors.danger : colors.primaryDark }]}>{message.text}</Text>
        </View>
      )}

      <Card>
        <View style={styles.sectionHead}>
          <ShieldCheck size={20} color={enabled ? colors.primary : colors.textSecondary} />
          <View style={{ flex: 1 }}>
            <Text style={styles.sectionTitle}>Two-step verification</Text>
            <Text style={styles.sectionText}>
              {enabled
                ? 'On. Signing in needs your password and a code from your authenticator app.'
                : 'Off. Add an authenticator app so a stolen password alone can’t open your books.'}
            </Text>
          </View>
        </View>

        {enabled && factors.map((f) => (
          <View key={f.id} style={styles.factorRow}>
            <Smartphone size={16} color={colors.textSecondary} />
            <Text style={styles.factorText}>{f.friendly_name || 'Authenticator app'} added {f.created_at.slice(0, 10)}</Text>
            <Button
              label="Remove"
              variant="outline"
              size="sm"
              loading={busy === `remove-${f.id}`}
              onPress={() => run(`remove-${f.id}`, async () => { await authApi.unenrollTotp(f.id); await load(); }, 'Two-step verification is off.')}
            />
          </View>
        ))}

        {!enabled && !enrolment && (
          <Button
            label="Set up authenticator app"
            loading={busy === 'enroll'}
            onPress={() => run('enroll', async () => { setEnrolment(await authApi.enrollTotp()); }, 'Scan the code with your authenticator app.')}
          />
        )}

        {enrolment && (
          <View style={styles.enrol}>
            <Text style={styles.stepText}>1. In Google Authenticator, Microsoft Authenticator or 1Password, add an account and scan this code.</Text>
            <View style={styles.qr}>
              <SvgXml xml={qrSvg(enrolment.qrCode)} width={184} height={184} />
            </View>
            <Text style={styles.stepText}>Can’t scan? Enter this key instead:</Text>
            <Text selectable style={styles.secret}>{enrolment.secret.replace(/(.{4})/g, '$1 ').trim()}</Text>
            <Text style={styles.stepText}>2. Enter the 6-digit code the app shows.</Text>
            <Input label="Code" value={code} onChangeText={(v) => setCode(v.replace(/\D/g, '').slice(0, 6))} keyboardType="numeric" placeholder="123456" />
            <View style={styles.row}>
              <Button label="Cancel" variant="outline" onPress={() => { setEnrolment(null); setCode(''); }} />
              <Button
                label="Turn on"
                style={{ flex: 1 }}
                loading={busy === 'verify'}
                onPress={() => run('verify', async () => {
                  await authApi.verifyTotp(enrolment.factorId, code);
                  setEnrolment(null);
                  setCode('');
                  await load();
                  await refreshProfile();
                }, 'Two-step verification is on. You’ll need a code next time you sign in.')}
              />
            </View>
          </View>
        )}
      </Card>

      <Card>
        <View style={styles.sectionHead}>
          <KeyRound size={20} color={colors.textSecondary} />
          <View style={{ flex: 1 }}>
            <Text style={styles.sectionTitle}>Change password</Text>
            <Text style={styles.sectionText}>If you signed up with Google, this adds a password as a second way in.</Text>
          </View>
        </View>
        <Input label="New password" value={password} onChangeText={setPassword} secureTextEntry />
        <PasswordChecklist password={password} />
        <Input label="Confirm new password" value={confirm} onChangeText={setConfirm} secureTextEntry />
        <Button
          label="Update password"
          loading={busy === 'password'}
          onPress={() => run('password', async () => {
            if (!passwordChecks(password).every((c) => c.ok)) throw new Error('The new password doesn’t meet all the rules yet.');
            if (password !== confirm) throw new Error('The two passwords don’t match.');
            await authApi.changePassword(password);
            setPassword('');
            setConfirm('');
          }, 'Password updated.')}
        />
      </Card>

      <Card>
        <View style={styles.sectionHead}>
          <LogOut size={20} color={colors.textSecondary} />
          <View style={{ flex: 1 }}>
            <Text style={styles.sectionTitle}>Sign out everywhere</Text>
            <Text style={styles.sectionText}>Ends every session on every device, including this one. Use it if a phone or laptop is lost.</Text>
          </View>
        </View>
        <Button
          label="Sign out of all devices"
          variant="danger"
          loading={busy === 'global'}
          onPress={() => run('global', async () => {
            await authApi.signOutEverywhere();
            await signOut();
            router.replace('/sign-in');
          }, 'Signed out everywhere.')}
        />
      </Card>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: colors.background } as any,
  content: { padding: spacing.xl, gap: spacing.lg, maxWidth: 720, width: '100%', alignSelf: 'center' } as any,
  title: { fontSize: fontSizes.xxl, fontWeight: fontWeights.bold, color: colors.text, letterSpacing: -0.5 } as any,
  subtitle: { fontSize: fontSizes.md, color: colors.textSecondary, marginTop: -spacing.sm } as any,
  banner: { padding: spacing.md, borderRadius: 8 } as any,
  bannerOk: { backgroundColor: colors.mint } as any,
  bannerError: { backgroundColor: colors.dangerBg } as any,
  bannerText: { fontSize: fontSizes.sm } as any,
  sectionHead: { flexDirection: 'row', gap: spacing.md, marginBottom: spacing.lg } as any,
  sectionTitle: { fontSize: fontSizes.md, fontWeight: fontWeights.semibold, color: colors.text } as any,
  sectionText: { fontSize: fontSizes.sm, color: colors.textSecondary, marginTop: 2, lineHeight: 20 } as any,
  factorRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingVertical: spacing.sm } as any,
  factorText: { flex: 1, fontSize: fontSizes.sm, color: colors.text } as any,
  enrol: { gap: spacing.md } as any,
  stepText: { fontSize: fontSizes.sm, color: colors.text, lineHeight: 20 } as any,
  qr: { alignSelf: 'flex-start', padding: spacing.md, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border, borderRadius: 10 } as any,
  secret: { fontSize: fontSizes.md, fontWeight: fontWeights.semibold, color: colors.ink, letterSpacing: 1 } as any,
  row: { flexDirection: 'row', gap: spacing.sm } as any,
});
