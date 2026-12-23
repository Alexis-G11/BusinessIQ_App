/**
 * The add-customer form, shared by Contacts → Add customer and the till's "New customer" shortcut,
 * so both save exactly the same details the same way.
 */
import React, { useState } from 'react';
import { Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import { X } from 'lucide-react-native';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { contactApi } from '@/lib/api';
import type { Contact } from '@/types';
import { colors, fontSizes, fontWeights, spacing } from '@/theme';

export function CustomerForm({ org, onSaved, onCancel, initialName = '', saveLabel = 'Save' }: {
  org: string; onSaved: (c: Contact) => void; onCancel: () => void; initialName?: string; saveLabel?: string;
}) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState({ name: initialName, email: '', phone: '', address: '', notes: '' });
  const update = (key: keyof typeof form, value: string) => setForm((f) => ({ ...f, [key]: value }));

  const save = async () => {
    if (!form.name.trim()) { setError('Type the customer\'s name.'); return; }
    setLoading(true); setError(null);
    try {
      const c = await contactApi.create(org, {
        type: 'customer', name: form.name.trim(), email: form.email.trim() || null, phone: form.phone.trim() || null,
        address: form.address.trim() || null, notes: form.notes.trim() || null,
      });
      onSaved(c);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save the customer.');
      setLoading(false);
    }
  };

  return (
    <View>
      {error ? <View style={styles.errorBox}><Text style={styles.errorText}>{error}</Text></View> : null}
      <Input label="Name *" value={form.name} onChangeText={(v) => update('name', v)} placeholder="Business or person name" autoFocus />
      <View style={styles.row}>
        <View style={styles.half}>
          <Input label="Phone" value={form.phone} onChangeText={(v) => update('phone', v)} placeholder="+231 77 000 0000" keyboardType="phone-pad" />
        </View>
        <View style={styles.half}>
          <Input label="Email" value={form.email} onChangeText={(v) => update('email', v)} placeholder="name@email.com" keyboardType="email-address" />
        </View>
      </View>
      <Input label="Address" value={form.address} onChangeText={(v) => update('address', v)} placeholder="Street, City, Country" />
      <Input label="Notes" value={form.notes} onChangeText={(v) => update('notes', v)} placeholder="Anything to remember about them" multiline numberOfLines={3} />
      <View style={styles.buttons}>
        <Button label="Cancel" variant="outline" onPress={onCancel} />
        <Button label={saveLabel} onPress={() => { void save(); }} loading={loading} style={{ flex: 1 }} />
      </View>
    </View>
  );
}

/** The same form in a window, for the till: add a customer without leaving the sale. */
export function NewCustomerModal({ org, initialName, onSaved, onClose }: {
  org: string; initialName?: string; onSaved: (c: Contact) => void; onClose: () => void;
}) {
  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose}>
      <Pressable style={styles.overlay} onPress={onClose}>
        <Pressable style={styles.sheet} onPress={() => undefined}>
          <View style={styles.head}>
            <View style={{ flex: 1 }}>
              <Text style={styles.title}>New customer</Text>
              <Text style={styles.subtitle}>Saved to Contacts and chosen for this sale. Your cart stays as it is.</Text>
            </View>
            <Pressable onPress={onClose} accessibilityLabel="Close" style={{ padding: 4 }}><X size={20} color={colors.textSecondary} /></Pressable>
          </View>
          <CustomerForm org={org} initialName={initialName} onSaved={onSaved} onCancel={onClose} saveLabel="Save and choose for this sale" />
        </Pressable>
      </Pressable>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.45)', alignItems: 'center', justifyContent: 'center', padding: spacing.md },
  sheet: { width: '100%', maxWidth: 560, backgroundColor: colors.surface, borderRadius: 14, padding: spacing.lg, maxHeight: '92%' as unknown as number },
  head: { flexDirection: 'row', alignItems: 'flex-start', gap: 8, marginBottom: spacing.md },
  title: { fontSize: fontSizes.xl, fontWeight: fontWeights.bold, color: colors.text },
  subtitle: { fontSize: fontSizes.sm, fontWeight: fontWeights.semibold, color: colors.text, marginTop: 2 },
  errorBox: { backgroundColor: colors.dangerBg, borderRadius: 8, padding: spacing.md, marginBottom: spacing.md },
  errorText: { color: colors.danger, fontSize: fontSizes.sm },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.md },
  half: { flex: 1, minWidth: 200 },
  buttons: { flexDirection: 'row', gap: spacing.md, marginTop: spacing.lg },
});
