/** The owner's manual: what each part of BusinessIQ is for, how to use it, and a button to open it. */
import React, { useMemo, useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { useRouter } from 'expo-router';
import { ChevronDown, ChevronUp, Lightbulb, Search } from 'lucide-react-native';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { colors, fontSizes, fontWeights, spacing } from '@/theme';

interface Module { name: string; route: string; forWhat: string; how: string[]; tip?: string }

const MODULES: Module[] = [
  { name: 'Today', route: '/(app)/today',
    forWhat: 'Everything that needs you today, in one place: money due, stock running low and deliveries expected.',
    how: ['Open it every morning before you start.', 'Tap any item to go straight to it and deal with it.'] },
  { name: 'Analytics', route: '/(app)/analytics',
    forWhat: 'See how the business is doing: sales, profit, cash, busiest hours, best products and how customers pay.',
    how: ['Choose a period at the top: 7 days, 30 days, This month…', 'Choose a category to see only that part of the shop.', 'Read "What the numbers say" for a short summary in plain words.', 'At the bottom, see which products sell well and earn well, and money in each currency.'],
    tip: 'Compare This month with Last month to see if you are growing.' },
  { name: 'Business Health', route: '/(app)/health',
    forWhat: 'A traffic-light check of five areas (profit, cash, sales, debts and stock) with the reason for each colour.',
    how: ['Open it once a week.', 'Set your own targets, such as the profit you want to keep and how many days of cash you want in hand.', 'For anything red, tap "Ask AI" for simple advice.'] },
  { name: 'Sales & POS', route: '/(app)/sales/new',
    forWhat: 'Record every sale, so your stock, cash and profit update by themselves.',
    how: ['Sell (POS): pick the products, choose how the customer paid (cash, mobile money, card, or credit if they pay later), then save.', 'Print the receipt or send it on WhatsApp.', 'Sales history: see and open past sales.', 'Upload sales: if you wrote sales on paper, type or upload the list.', 'Daily totals: if you only know the total for the day, enter it once each evening.'],
    tip: 'A sale on credit creates an invoice and shows in Receivables until the customer pays.' },
  { name: 'Invoices & receipts', route: '/(app)/invoices',
    forWhat: 'Every receipt and invoice, ready to print, save as PDF or send on WhatsApp.',
    how: ['Open one to print it or send it.', 'On an invoice, tap "Receive payment" when the customer pays, or change the due date.', 'If a customer brings goods back, even days later, open Sales, Returns: find the sale by receipt number, customer or product, then choose what came back, how they are paid back, and whether it goes back on the shelf.'] },
  { name: 'Products & Services', route: '/(app)/products',
    forWhat: 'Your price list and what each item costs you. BusinessIQ uses this to work out your profit.',
    how: ['Add products one by one, or type your whole list in the typing box: one product per line with name, selling price, quantity and buying price.', 'Look at any product BusinessIQ flags, then add them all.', 'Open a product to change its price or name.'],
    tip: 'Always enter the buying price. Without it, profit cannot be worked out.' },
  { name: 'Inventory', route: '/(app)/stock?tab=all',
    forWhat: 'Know what is on your shelves and what is on its way from suppliers.',
    how: ['All stock: see how many of each item you have.', 'After counting your shelves, open a product and correct the number.', 'Buy more: record what you ordered from a supplier.', 'When it arrives, tap ✓. You can receive part of it, change the expected date, or receive everything at once.'],
    tip: 'Correcting a count also corrects your profit and stock value in the reports.' },
  { name: 'Stock alerts', route: '/(app)/stock?tab=low',
    forWhat: 'See what is running low before it runs out, and get an email about it each morning.',
    how: ['Look at the list of items running low or out of stock.', 'Set the level at which each product should warn you.', 'Turn on the morning email and choose who receives it.'] },
  { name: 'Contacts', route: '/(app)/customers',
    forWhat: 'Names and phone numbers of customers and suppliers, so you can sell and buy on credit and send reminders.',
    how: ['Add each customer or supplier once.', 'Use the Customers and Suppliers tabs at the top to switch.', 'What they owe or what you owe them appears in Receivables and Payables.'] },
  { name: 'Payments', route: '/(app)/payments',
    forWhat: 'Record money a customer pays you later, or money you pay a supplier.',
    how: ['Tap "Record payment".', 'Choose the person, the amount and how it was paid.', 'For money you put in or take out, cash taken to the bank, or loans, tap "Owner money, transfers, loans".'] },
  { name: 'Cash, bank and owner money', route: '/(app)/money',
    forWhat: 'Keep your cash and bank right when money moves without a sale or an expense.',
    how: ['Choose what happened: you put money in, you took money out, you moved money between cash and the bank, or you received or repaid a loan.', 'Enter the amount and save.'],
    tip: 'Money you put in or borrow is not income. Recording it here keeps your profit correct.' },
  { name: 'Expenses', route: '/(app)/expenses',
    forWhat: 'See where your money goes, and keep receipts safe.',
    how: ['Tap "Add expense" and choose a category.', 'Say whether it is paid now or not yet. If not yet, choose who you owe and when it is due.', 'Open an expense to add a photo of the receipt or change the note.'],
    tip: 'Bills not paid yet also show in Payables until you pay them.' },
  { name: 'Receivables', route: '/(app)/receivables',
    forWhat: 'Money customers still owe you, and how late it is.',
    how: ['Look at the Overdue figure first.', 'Tap "Record payment" when a customer pays.', 'Tap "Remind" to send a polite WhatsApp message.', 'Tap "Statement" to print their account.', 'Tap "Receipts & invoices" to see every receipt and invoice for that customer, and to keep photos or PDFs of their papers.'] },
  { name: 'Payables', route: '/(app)/payables',
    forWhat: 'Money you owe suppliers and when it is due, so you are never late.',
    how: ['Pay the oldest bills first.', 'Tap "Pay" to record a payment.', 'Tap "Statement" to check your account with a supplier.', 'On a supplier\'s page, tap "Receipts & invoices" and "Add a photo or PDF" to keep every receipt or invoice they give you.'] },
  { name: 'Reports', route: '/(app)/reports',
    forWhat: 'The formal reports a bank, investor or tax office asks for: income statement, balance sheet, cash flow, sales and expenses.',
    how: ['Choose a report and a period.', 'Tick "Compare" to see the period before next to it.', 'Tap any line to see what makes it up.', 'Print, save as PDF or download Excel.'] },
  { name: 'AI Assistant', route: '/(app)/ai-assistant',
    forWhat: 'Ask questions about your business in your own words.',
    how: ['Type a question like "What sold most this week?" or "Who owes me money?".', 'It answers from your own records.'] },
  { name: 'Team', route: '/(app)/settings/team',
    forWhat: 'Let staff record sales without seeing everything.',
    how: ['Invite each person by email.', 'Choose their role. A cashier can sell but cannot see your profit.'] },
  { name: 'Plan and Settings', route: '/(app)/settings',
    forWhat: 'Your business details, currencies, tax and subscription.',
    how: ['Settings: business name, currency, tax and receipt details.', 'Plan: see what your plan includes and change it.'] },
];

export function ModuleManual() {
  const router = useRouter();
  const [q, setQ] = useState('');
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const shown = useMemo(() => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) return MODULES;
    return MODULES.filter((m) => {
      const text = [m.name, m.forWhat, ...m.how, m.tip ?? ''].join(' ').toLowerCase();
      return words.every((w) => text.includes(w));
    });
  }, [q]);
  const searching = q.trim().length > 0;

  return (
    <View style={{ gap: spacing.sm }}>
      <Text style={styles.heading}>How to use each part of BusinessIQ</Text>
      <Text style={styles.text}>Tap a part to see what it is for and how to use it.</Text>
      <View style={styles.search}>
        <Search size={16} color={colors.textSecondary} />
        <TextInput value={q} onChangeText={setQ} placeholder="Search the guide, e.g. receipt, loan, stock" placeholderTextColor={colors.textSecondary} style={styles.input} accessibilityLabel="Search the guide" />
      </View>
      {!shown.length ? <Text style={styles.text}>Nothing found. Try another word.</Text> : null}
      {shown.map((m) => {
        const isOpen = searching || !!open[m.name];
        return (
          <Card key={m.name} style={{ gap: spacing.sm }}>
            <Pressable onPress={() => setOpen((o) => ({ ...o, [m.name]: !o[m.name] }))} style={styles.head} accessibilityRole="button" accessibilityState={{ expanded: isOpen }}>
              <View style={{ flex: 1, gap: 2 }}>
                <Text style={styles.title}>{m.name}</Text>
                <Text style={styles.text}>{m.forWhat}</Text>
              </View>
              {isOpen ? <ChevronUp size={20} color={colors.textSecondary} /> : <ChevronDown size={20} color={colors.textSecondary} />}
            </Pressable>
            {isOpen ? (
              <View style={{ gap: 6 }}>
                <Text style={styles.label}>How to use it</Text>
                {m.how.map((h, i) => (
                  <View key={i} style={styles.step}>
                    <Text style={styles.num}>{i + 1}</Text>
                    <Text style={[styles.text, { flex: 1, color: colors.text }]}>{h}</Text>
                  </View>
                ))}
                {m.tip ? (
                  <View style={styles.tip}>
                    <Lightbulb size={16} color={colors.warning} />
                    <Text style={[styles.text, { flex: 1, color: colors.text }]}>{m.tip}</Text>
                  </View>
                ) : null}
                <View style={{ flexDirection: 'row', marginTop: 4 }}>
                  <Button label={`Open ${m.name}`} size="sm" onPress={() => router.push(m.route as never)} />
                </View>
              </View>
            ) : null}
          </Card>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  heading: { fontSize: fontSizes.xl, fontWeight: fontWeights.bold, color: colors.text, marginTop: spacing.md },
  title: { fontSize: fontSizes.lg, fontWeight: fontWeights.semibold, color: colors.text },
  text: { fontSize: fontSizes.md, color: colors.textSecondary, lineHeight: 22 },
  label: { fontSize: fontSizes.sm, fontWeight: fontWeights.semibold, color: colors.text },
  head: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  search: { flexDirection: 'row', alignItems: 'center', gap: 8, borderWidth: 1, borderColor: colors.border, borderRadius: 10, paddingHorizontal: 12, backgroundColor: colors.surface },
  input: { flex: 1, paddingVertical: 11, fontSize: 15, color: colors.text, outlineStyle: 'none' } as object,
  step: { flexDirection: 'row', gap: 10, alignItems: 'flex-start' },
  num: { width: 22, height: 22, borderRadius: 11, backgroundColor: colors.surfaceAlt, textAlign: 'center', lineHeight: 22, fontSize: 12, fontWeight: fontWeights.semibold, color: colors.text, overflow: 'hidden' } as object,
  tip: { flexDirection: 'row', gap: 8, alignItems: 'flex-start', backgroundColor: colors.warningBg, padding: 10, borderRadius: 8 },
});
