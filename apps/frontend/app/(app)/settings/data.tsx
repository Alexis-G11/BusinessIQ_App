import React, { useCallback, useEffect, useState } from 'react';
import { Platform, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Download, Trash2 } from 'lucide-react-native';
import { useAuth } from '@/context/AuthContext';
import { useBusiness } from '@/context/BusinessContext';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { authApi } from '@/lib/api';
import { backendBusinessDataApi, type DeletionState } from '@/lib/backend';
import { colors, fontSizes, fontWeights, spacing } from '@/theme';

function longDate(iso: string) {
  return new Date(iso.endsWith('Z') ? iso : `${iso}Z`).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
}

export default function YourDataScreen() {
  const { session } = useAuth();
  const { currentBusiness, currentRole, refreshBusinesses } = useBusiness();
  const isOwner = currentRole === 'owner';
  const [state, setState] = useState<DeletionState | null>(null);
  const [downloading, setDownloading] = useState(false);
  const [downloadMsg, setDownloadMsg] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [resetName, setResetName] = useState('');
  const [resetPassword, setResetPassword] = useState('');
  const [resetMsg, setResetMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    if (!currentBusiness) return;
    backendBusinessDataApi.deletion(currentBusiness.id).then(setState).catch(() => undefined);
  }, [currentBusiness]);
  useEffect(load, [load]);

  const download = async () => {
    if (!currentBusiness) return;
    setDownloading(true);
    setDownloadMsg(null);
    try {
      const { blob, filename } = await backendBusinessDataApi.download(currentBusiness.id);
      if (Platform.OS === 'web') {
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 10_000);
        setDownloadMsg(`Downloaded ${filename}.`);
      } else {
        setDownloadMsg('Open BusinessIQ in a web browser to download your data.');
      }
    } catch (e) {
      setDownloadMsg(e instanceof Error ? e.message : 'Could not prepare your download.');
    } finally {
      setDownloading(false);
    }
  };

  const requestDeletion = async () => {
    if (!currentBusiness || !session?.user.email) return;
    setError(null);
    if (name.trim().toLowerCase() !== currentBusiness.name.trim().toLowerCase()) return setError('Type the business name exactly as shown.');
    if (!password) return setError('Enter your password.');
    setBusy(true);
    try {
      try {
        await authApi.signIn(session.user.email, password); // proves it's really you, right now
      } catch {
        throw new Error('That password is not right.');
      }
      setState(await backendBusinessDataApi.requestDeletion(currentBusiness.id, name.trim()));
      setName('');
      setPassword('');
      await refreshBusinesses();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not schedule the deletion.');
    } finally {
      setBusy(false);
    }
  };

  const cancel = async () => {
    if (!currentBusiness) return;
    setBusy(true);
    try {
      setState(await backendBusinessDataApi.cancelDeletion(currentBusiness.id));
      await refreshBusinesses();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not cancel. Try again.');
    } finally {
      setBusy(false);
    }
  };

  const startFresh = async () => {
    if (!currentBusiness || !session?.user.email) return;
    setResetMsg(null);
    setBusy(true);
    try {
      try {
        await authApi.signIn(session.user.email, resetPassword);
      } catch {
        throw new Error('That password is not right.');
      }
      await backendBusinessDataApi.startFresh(currentBusiness.id, resetName.trim());
      if (Platform.OS === 'web') window.location.assign('/'); // reload so no old figures stay on screen
      else setResetMsg('Done. Your records are now empty.');
    } catch (e) {
      setResetMsg(e instanceof Error ? e.message : 'Could not clear your records.');
    } finally {
      setBusy(false);
    }
  };

  if (!currentBusiness) return null;

  return (
    <ScrollView style={styles.page} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
      <View style={{ gap: 4 }}>
        <Text style={styles.title}>Your data</Text>
        <Text style={styles.lede}>Everything you record in BusinessIQ belongs to your business. Take a copy any time, or delete it.</Text>
      </View>

      <Card style={styles.card}>
        <View style={styles.head}>
          <Download size={20} color={colors.primary} />
          <Text style={styles.cardTitle}>Download all your data</Text>
        </View>
        <Text style={styles.text}>
          One zip file with a spreadsheet (CSV) for each kind of record: products, sales and refunds, customers, suppliers,
          purchases, expenses, payments, stock movements and your full accounting books. It opens in Excel or Google Sheets.
        </Text>
        {isOwner ? (
          <View style={styles.row}>
            <Button label="Download all my data" onPress={download} loading={downloading} leftIcon={<Download size={16} color={colors.textInverse} />} />
          </View>
        ) : (
          <Text style={styles.muted}>Only the business owner can download everything.</Text>
        )}
        {downloadMsg && <Text style={styles.muted}>{downloadMsg}</Text>}
      </Card>

      {isOwner && (
        <Card style={[styles.card, styles.danger]}>
          <Text style={styles.cardTitle}>Start fresh</Text>
          <Text style={styles.text}>
            Removes all sales, purchases, expenses, payments and stock history, and sets every stock count to zero.
            Your products, customers, suppliers and account stay. This cannot be undone, so download your data first.
          </Text>
          <Input label={`Type the business name: ${currentBusiness.name}`} value={resetName} onChangeText={setResetName} autoCapitalize="none" />
          <Input label="Your password" value={resetPassword} onChangeText={setResetPassword} secureTextEntry />
          {resetMsg && <Text style={styles.error}>{resetMsg}</Text>}
          <View style={styles.row}>
            <Button label="Clear my records" variant="danger" onPress={startFresh} loading={busy}
              disabled={resetName.trim().toLowerCase() !== currentBusiness.name.trim().toLowerCase() || !resetPassword} />
          </View>
        </Card>
      )}

      <Card style={[styles.card, styles.danger]}>
        <View style={styles.head}>
          <Trash2 size={20} color={colors.danger} />
          <Text style={styles.cardTitle}>Delete this business</Text>
        </View>
        {state?.scheduled_for ? (
          <>
            <Text style={styles.text}>
              {currentBusiness.name} will be deleted on <Text style={styles.strong}>{longDate(state.scheduled_for)}</Text>.
              Until then everything works as normal. After that date its products, sales, customers, books and all other records
              are removed and cannot be brought back.
            </Text>
            {isOwner && <View style={styles.row}><Button label="Keep my business" onPress={cancel} loading={busy} /></View>}
          </>
        ) : !isOwner ? (
          <Text style={styles.muted}>Only the business owner can delete the business.</Text>
        ) : (
          <>
            <Text style={styles.text}>
              Deleting removes every record of {currentBusiness.name}: products, sales, customers, suppliers, expenses and your books.
              You have {state?.grace_days ?? 7} days to change your mind; after that it cannot be undone. Download your data first if you may need it.
            </Text>
            <Input label={`Type the business name: ${currentBusiness.name}`} value={name} onChangeText={setName} autoCapitalize="none" placeholder={currentBusiness.name} />
            <Input label="Your password" value={password} onChangeText={setPassword} secureTextEntry placeholder="Your BusinessIQ password" />
            {error && <Text style={styles.error}>{error}</Text>}
            <View style={styles.row}>
              <Button label="Delete this business" variant="danger" onPress={requestDeletion} loading={busy}
                disabled={!name.trim() || !password} />
            </View>
            <Text style={styles.muted}>Your sign-in and any other businesses you belong to are not affected.</Text>
          </>
        )}
      </Card>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: colors.background },
  content: { padding: spacing.lg, gap: spacing.lg, maxWidth: 760, width: '100%', alignSelf: 'center' } as any,
  title: { fontSize: fontSizes.xxl, fontWeight: fontWeights.bold, color: colors.text },
  lede: { fontSize: fontSizes.md, color: colors.textSecondary, lineHeight: 22 },
  card: { gap: spacing.md } as any,
  danger: { borderWidth: 1, borderColor: colors.dangerBg } as any,
  head: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  cardTitle: { fontSize: fontSizes.lg, fontWeight: fontWeights.semibold, color: colors.text },
  text: { fontSize: fontSizes.md, color: colors.text, lineHeight: 22 },
  strong: { fontWeight: fontWeights.semibold },
  muted: { fontSize: fontSizes.sm, color: colors.textSecondary },
  error: { fontSize: fontSizes.sm, color: colors.danger },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm } as any,
});
