import React, { useCallback, useEffect, useState } from 'react';
import { Linking, Platform, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { CheckCheck, Mic, MessageCircle, Smartphone } from 'lucide-react-native';
import { useBusiness } from '@/context/BusinessContext';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Badge } from '@/components/ui/Badge';
import { whatsappApi, type WhatsAppCode, type WhatsAppStatus } from '@/lib/backend';
import { colors, fontSizes, fontWeights, spacing } from '@/theme';

const WA_BG = '#EFEAE2';
const WA_OUT = '#D9FDD3';

/** A short example conversation, drawn like WhatsApp, so owners see what it does. */
function Example() {
  const Bubble = ({ out, children, time }: { out?: boolean; children: React.ReactNode; time: string }) => (
    <View style={[styles.bubble, out ? styles.bubbleOut : styles.bubbleIn]}>
      {children}
      <View style={styles.bubbleMeta}>
        <Text style={styles.bubbleTime}>{time}</Text>
        {out ? <CheckCheck size={13} color="#53BDEB" /> : null}
      </View>
    </View>
  );
  return (
    <View style={styles.chat} accessibilityLabel="Example WhatsApp conversation">
      <Bubble out time="10:42">
        <View style={styles.voice}><Mic size={14} color={colors.textSecondary} /><Text style={styles.voiceText}>Voice note · 0:04</Text></View>
        <Text style={styles.msg}>“Sold two cooking oil and one sugar, mobile money”</Text>
      </Bubble>
      <Bubble time="10:42">
        <Text style={styles.msgStrong}>Sale</Text>
        <Text style={styles.msg}>• 2 × Cooking Oil 5L @ RWF 3,500 = RWF 7,000</Text>
        <Text style={styles.msg}>• 1 × White sugar 1kg @ RWF 1,500 = RWF 1,500</Text>
        <Text style={styles.msgStrong}>Total: RWF 8,500</Text>
        <Text style={styles.msg}>Paid by: mobile money</Text>
        <Text style={[styles.msg, { marginTop: 4 }]}>Reply <Text style={styles.msgStrong}>YES</Text> to save or <Text style={styles.msgStrong}>NO</Text> to cancel.</Text>
      </Bubble>
      <Bubble out time="10:43"><Text style={styles.msg}>Yes</Text></Bubble>
      <Bubble time="10:43">
        <Text style={styles.msg}>✅ Saved sale <Text style={styles.msgStrong}>S-000245</Text> for RWF 8,500.</Text>
        <Text style={styles.msg}>Today so far: 31 sales, RWF 214,000.</Text>
      </Bubble>
    </View>
  );
}

export default function WhatsAppSettings() {
  const router = useRouter();
  const { currentBusiness } = useBusiness();
  const [status, setStatus] = useState<WhatsAppStatus | null>(null);
  const [code, setCode] = useState<WhatsAppCode | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!currentBusiness) return;
    try {
      const s = await whatsappApi.status(currentBusiness.id);
      setStatus(s);
      if (s.link) setCode(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load WhatsApp settings.');
    }
  }, [currentBusiness]);

  useEffect(() => { void load(); }, [load]);

  // While a code is showing, check every few seconds whether the phone has sent it.
  useEffect(() => {
    if (!code) return;
    const t = setInterval(() => void load(), 4000);
    return () => clearInterval(t);
  }, [code, load]);

  const connect = async () => {
    if (!currentBusiness) return;
    setBusy(true);
    setError(null);
    try {
      setCode(await whatsappApi.startLink(currentBusiness.id));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not start connecting.');
    } finally {
      setBusy(false);
    }
  };

  const disconnect = async () => {
    if (!currentBusiness) return;
    setBusy(true);
    try {
      await whatsappApi.unlink(currentBusiness.id);
      await load();
    } finally {
      setBusy(false);
    }
  };

  const live = !!status?.enabled;

  return (
    <ScrollView style={styles.page} contentContainerStyle={styles.content}>
      <View style={styles.header}>
        <View style={{ flex: 1 }}>
          <View style={styles.titleRow}>
            <Text style={styles.title}>WhatsApp bookkeeping</Text>
            {!live ? <Badge label="Coming soon" tone="warning" /> : <Badge label="Full Business" tone="success" />}
          </View>
          <Text style={styles.subtitle}>
            Record sales and expenses by sending a text or voice note on WhatsApp, and ask about your numbers, without opening BusinessIQ.
          </Text>
        </View>
      </View>

      <View style={styles.columns}>
        <Card padding="lg" style={styles.col}>
          <Text style={styles.cardTitle}>How it works</Text>
          {[
            ['Connect your number', 'Once, from this page. Each team member connects their own phone.'],
            ['Send what happened', 'For example “sold 3 bread, cash” or “paid transport 2000”, typed or spoken, in English, Kinyarwanda or French.'],
            ['Check and reply YES', 'BusinessIQ shows the products, prices and total from your price list. Nothing is saved until you reply YES.'],
            ['It appears everywhere', 'Stock, the dashboard and Analytics update within seconds, exactly like a sale typed in the app.'],
          ].map(([t, d], i) => (
            <View key={t} style={styles.step}>
              <View style={styles.stepNum}><Text style={styles.stepNumText}>{i + 1}</Text></View>
              <View style={{ flex: 1 }}>
                <Text style={styles.stepTitle}>{t}</Text>
                <Text style={styles.stepText}>{d}</Text>
              </View>
            </View>
          ))}
          <Text style={[styles.cardTitle, { marginTop: spacing.md }]}>You can also ask</Text>
          <Text style={styles.stepText}>“How much did I sell today?” · “What's running low?” · “Who owes me money?”</Text>
        </Card>

        <View style={[styles.col, { gap: spacing.md }]}>
          <Example />

          <Card padding="lg">
            <View style={styles.connectHead}>
              <Smartphone size={18} color={colors.text} />
              <Text style={styles.cardTitle}>Your number</Text>
            </View>

            {!status ? (
              <Text style={styles.stepText}>{error ?? 'Loading…'}</Text>
            ) : !live ? (
              <>
                <Text style={styles.stepText}>
                  Coming soon. We're finishing the connection with WhatsApp. When it's ready you'll connect your number here in under a minute.
                </Text>
                <View style={{ marginTop: spacing.md }}>
                  <Button label="Connect WhatsApp" onPress={() => undefined} disabled leftIcon={<MessageCircle size={16} color="#fff" />} />
                </View>
              </>
            ) : !status.included_in_plan ? (
              <>
                <Text style={styles.stepText}>WhatsApp bookkeeping is part of Full Business.</Text>
                <View style={{ marginTop: spacing.md }}><Button label="See plans" onPress={() => router.push('/(app)/billing' as never)} /></View>
              </>
            ) : status.link ? (
              <>
                <Text style={styles.connected}>{`Connected: ${status.link.phone ?? ''}`}</Text>
                <Text style={styles.stepText}>
                  {`Send sales to ${status.business_number ?? 'the BusinessIQ number'} on WhatsApp. Send "help" there to see examples.`}
                </Text>
                <View style={styles.btnRow}>
                  {status.business_number ? (
                    <Button label="Open WhatsApp" onPress={() => void Linking.openURL(`https://wa.me/${status.business_number!.replace(/\D/g, '')}?text=help`)} leftIcon={<MessageCircle size={16} color="#fff" />} />
                  ) : null}
                  <Button label="Disconnect" variant="outline" onPress={disconnect} loading={busy} />
                </View>
              </>
            ) : code ? (
              <>
                <Text style={styles.stepText}>
                  {`From the phone you want to use, send this message to ${code.business_number ?? 'the BusinessIQ number'} on WhatsApp:`}
                </Text>
                <Text style={styles.code} selectable>{`LINK ${code.code}`}</Text>
                <Text style={styles.hint}>The code works for 15 minutes. This page updates by itself once it arrives.</Text>
                <View style={styles.btnRow}>
                  {code.whatsapp_url ? (
                    <Button label={Platform.OS === 'web' ? 'Open WhatsApp with the code' : 'Send the code'} onPress={() => void Linking.openURL(code.whatsapp_url!)} leftIcon={<MessageCircle size={16} color="#fff" />} />
                  ) : null}
                  <Button label="New code" variant="outline" onPress={connect} loading={busy} />
                </View>
              </>
            ) : (
              <>
                <Text style={styles.stepText}>Connect the phone number you use for WhatsApp. Only connected numbers can record anything.</Text>
                <View style={{ marginTop: spacing.md }}>
                  <Button label="Connect WhatsApp" onPress={connect} loading={busy} leftIcon={<MessageCircle size={16} color="#fff" />} />
                </View>
              </>
            )}
            {error && status ? <Text style={styles.error}>{error}</Text> : null}
          </Card>
        </View>
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: colors.background },
  content: { padding: spacing.xl, gap: spacing.lg, maxWidth: 1100, width: '100%', alignSelf: 'center' } as object,
  header: { flexDirection: 'row', gap: spacing.md },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, flexWrap: 'wrap' },
  title: { fontSize: fontSizes.xxl, fontWeight: fontWeights.bold, color: colors.text },
  subtitle: { fontSize: fontSizes.md, color: colors.textSecondary, marginTop: 6, maxWidth: 640, lineHeight: 21 },
  columns: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.lg, alignItems: 'flex-start' },
  col: { flexGrow: 1, flexShrink: 1, flexBasis: 340, minWidth: 280 } as object,
  cardTitle: { fontSize: fontSizes.md, fontWeight: fontWeights.semibold, color: colors.text, marginBottom: spacing.sm },
  step: { flexDirection: 'row', gap: spacing.md, marginTop: spacing.sm },
  stepNum: { width: 24, height: 24, borderRadius: 12, backgroundColor: colors.mint, alignItems: 'center', justifyContent: 'center' },
  stepNumText: { fontSize: 12, fontWeight: fontWeights.bold, color: colors.primary },
  stepTitle: { fontSize: fontSizes.sm, fontWeight: fontWeights.semibold, color: colors.text },
  stepText: { fontSize: fontSizes.sm, color: colors.textSecondary, lineHeight: 20, marginTop: 2 },
  connectHead: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  connected: { fontSize: fontSizes.md, fontWeight: fontWeights.semibold, color: colors.primary, marginBottom: 4 },
  code: { fontSize: 28, fontWeight: fontWeights.bold, letterSpacing: 2, color: colors.text, marginVertical: spacing.md, textAlign: 'center', backgroundColor: colors.surfaceAlt, borderRadius: 8, paddingVertical: spacing.md } as object,
  hint: { fontSize: 12, color: colors.textSecondary },
  btnRow: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm, marginTop: spacing.md },
  error: { color: colors.danger, fontSize: fontSizes.sm, marginTop: spacing.sm },

  chat: { backgroundColor: WA_BG, borderRadius: 12, padding: 12, gap: 8, borderWidth: 1, borderColor: '#E0D9CE' },
  bubble: { maxWidth: '88%', borderRadius: 8, paddingHorizontal: 10, paddingTop: 7, paddingBottom: 5, gap: 2 } as object,
  bubbleOut: { alignSelf: 'flex-end', backgroundColor: WA_OUT, borderTopRightRadius: 2 },
  bubbleIn: { alignSelf: 'flex-start', backgroundColor: '#fff', borderTopLeftRadius: 2 },
  bubbleMeta: { flexDirection: 'row', alignItems: 'center', gap: 3, alignSelf: 'flex-end', marginTop: 2 },
  bubbleTime: { fontSize: 10, color: '#667781' },
  voice: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingVertical: 2 },
  voiceText: { fontSize: 12, color: colors.textSecondary },
  msg: { fontSize: 13, color: '#111B21', lineHeight: 18 },
  msgStrong: { fontSize: 13, color: '#111B21', fontWeight: fontWeights.bold, lineHeight: 18 },
});

