import React, { useState, useEffect, useRef } from 'react';
import { View, Text, StyleSheet, ScrollView, TextInput, TouchableOpacity, Platform } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useBusiness } from '@/context/BusinessContext';
import { useProducts, useContacts } from '@/hooks/useBusinessData';
import { usePlan } from '@/lib/plans';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { MoneyInput, formatAmount } from '@/components/ui/MoneyInput';
import { LoadingState, ErrorState } from '@/components/ui/States';
import { formatCurrency } from '@/lib/format';
import { colors, spacing, fontSizes, fontWeights } from '@/theme';
import { moneyToCents, productFromBackend, saleApi } from '@/lib/api';
import { backendProductApi, createIdempotencyKey } from '@/lib/backend';
import { QuickAddProductModal } from '@/components/products/ScanHelpers';
import { Search, Plus, Minus, Trash2, ShoppingCart, UserPlus } from 'lucide-react-native';
import { CurrencySelect } from '@/components/ui/CurrencySelect';
import { FilterSelect } from '@/components/ui/FilterSelect';
import { useCurrencies } from '@/hooks/useCurrencies';
import { PageTabs, SALES_TABS } from '@/components/nav/PageTabs';
import { PosPicker } from '@/components/pos/PosPicker';
import { NewCustomerModal } from '@/components/contacts/CustomerForm';

interface CartItem {
  productId: string;
  name: string;
  price: number;
  priceCurrency: string | null; // the product's own price currency (null = main)
  quantity: number;
}

type Method = 'cash' | 'card' | 'bank' | 'mobile_money';
interface PayLine { method: Method; currency: string; amount: string }
const METHOD_LABEL: Record<Method, string> = { cash: 'Cash', card: 'Card', bank: 'Bank', mobile_money: 'Mobile money' };

export default function NewSaleScreen() {
  const { invoice } = useLocalSearchParams<{ invoice?: string }>();
  const router = useRouter();
  const { currentBusiness } = useBusiness();
  const { data: products, loading: productsLoading, error: productsError } = useProducts();
  const { data: customers, loading: customersLoading, error: customersError, refetch: refetchCustomers } = useContacts('customer');
  const [addingCustomer, setAddingCustomer] = useState(false);
  // Show "Loading" only the first time: refreshing the customer list after adding one must not flash the till.
  const [ready, setReady] = useState(false);
  useEffect(() => { if (!productsLoading && !customersLoading) setReady(true); }, [productsLoading, customersLoading]);
  const [customerFind, setCustomerFind] = useState('');
  // Customers and credit sales are in every plan; the section hides only if the plan lacks them.
  const creditAllowed = usePlan(currentBusiness?.id).has('credit');
  const [search, setSearch] = useState('');
  const [quickAddCode, setQuickAddCode] = useState<string | null>(null);
  const [cart, setCart] = useState<CartItem[]>([]);
  const [customerId, setCustomerId] = useState<string>('');
  const [paymentMethod, setPaymentMethod] = useState<Method>('cash');
  const cur = useCurrencies();
  const [receiptCurrency, setReceiptCurrency] = useState<string | null>(null);
  const [payCurrency, setPayCurrency] = useState<string | null>(null);
  const [extraPays, setExtraPays] = useState<PayLine[]>([]);
  const [discount, setDiscount] = useState('');
  const [discountKind, setDiscountKind] = useState<'amount' | 'percent'>('amount');
  const pct = Math.min(100, Math.max(0, parseFloat(discount.replace(',', '.')) || 0));
  const [paidAmount, setPaidAmount] = useState('');
  const [dueChoice, setDueChoice] = useState<'terms' | '7' | '14' | '30' | 'date'>('terms');
  const [dueDate, setDueDate] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submittedRequest = useRef<{ fingerprint: string; key: string } | null>(null);
  const [quoteState, setQuoteState] = useState<{
    key: string;
    quote?: { subtotal_cents: number; discount_cents: number; tax_cents: number; total_cents: number };
    error?: string;
  } | null>(null);

  // Large catalogues: search on the server once the user types; small ones filter instantly.
  const [remote, setRemote] = useState<{ q: string; items: typeof products } | null>(null);
  useEffect(() => {
    const q = search.trim();
    if (!currentBusiness || q.length < 2) return;
    let active = true;
    const timer = setTimeout(() => {
      backendProductApi.search(currentBusiness.id, { q, limit: 40, activeOnly: true })
        .then((rows) => { if (active) setRemote({ q, items: rows.map((r) => productFromBackend(r, currentBusiness.id)) }); })
        .catch(() => undefined);
    }, 250);
    return () => { active = false; clearTimeout(timer); };
  }, [search, currentBusiness]);

  const localMatches = products.filter((p) =>
    p.is_active && (
      p.name.toLowerCase().includes(search.toLowerCase()) ||
      p.sku?.toLowerCase().includes(search.toLowerCase()) ||
      p.barcode?.includes(search)
    )
  );
  const filteredProducts = search.trim().length >= 2 && remote?.q === search.trim() ? remote.items : localMatches;

  const addToCart = (productId: string, name: string, price: number, priceCurrency: string | null = null) => {
    setCart((prev) => {
      const existing = prev.find((item) => item.productId === productId);
      if (existing) {
        return prev.map((item) =>
          item.productId === productId ? { ...item, quantity: item.quantity + 1 } : item
        );
      }
      return [...prev, { productId, name, price, priceCurrency, quantity: 1 }];
    });
  };

  const updateQuantity = (productId: string, delta: number) => {
    setCart((prev) =>
      prev
        .map((item) =>
          item.productId === productId ? { ...item, quantity: Math.max(0, item.quantity + delta) } : item
        )
        .filter((item) => item.quantity > 0)
    );
  };

  const removeFromCart = (productId: string) => {
    setCart((prev) => prev.filter((item) => item.productId !== productId));
  };

  const handleBarcodeSubmit = async (rawValue: string) => {
    const code = rawValue.trim();
    if (!code || !currentBusiness) return;
    let match = products.find((product) =>
      product.is_active && product.barcode?.trim().toLowerCase() === code.toLowerCase()
    );
    if (!match) {
      try {
        const found = productFromBackend(await backendProductApi.lookup(currentBusiness.id, code), currentBusiness.id);
        if (found.is_active) match = found;
      } catch { /* not found: fall through to the message below */ }
    }
    if (!match) {
      // Unknown barcode: add it on the spot instead of stopping the sale.
      setSearch('');
      setError(null);
      setQuickAddCode(code);
      return;
    }
    addToCart(match.id, match.name, Number(match.selling_price), match.price_currency ?? null);
    setSearch('');
    setError(null);
  };

  const currency = (receiptCurrency ?? cur.main).toUpperCase();      // the receipt's currency
  const currencyExponent = cur.exponentOf(currency);
  const payIn = (payCurrency ?? currency).toUpperCase();
  const inReceipt = (amount: number, from: string | null) => cur.convert(amount, (from ?? cur.main).toUpperCase(), currency);
  const subtotal = cart.reduce((sum, item) => sum + inReceipt(item.price, item.priceCurrency) * item.quantity, 0);
  const quoteKey = `${currentBusiness?.id ?? ''}:${currency}:${JSON.stringify(cart.map(({ productId, quantity }) => [productId, quantity]))}:${discountKind}:${discount}`;
  const quote = quoteState?.key === quoteKey ? quoteState.quote ?? null : null;
  const quoteError = quoteState?.key === quoteKey ? quoteState.error ?? null : null;
  const quoteLoading = Boolean(currentBusiness && cart.length > 0 && !quote && !quoteError);

  useEffect(() => {
    if (!currentBusiness || cart.length === 0) return;
    let active = true;
    const requestQuote = async () => {
      try {
        const result = await saleApi.quote(currentBusiness.id, {
          items: cart.map((item) => ({ product_id: item.productId, quantity: item.quantity })),
          discount_cents: discountKind === 'amount' ? moneyToCents(discount, currencyExponent) : 0,
          discount_percent: discountKind === 'percent' && pct > 0 ? Math.round(pct * 100) / 100 : null,
          currency: currency === cur.main ? null : currency,
        });
        if (active) setQuoteState({ key: quoteKey, quote: result });
      } catch (e) {
        if (active) {
          setQuoteState({
            key: quoteKey,
            error: e instanceof Error ? e.message : 'Could not calculate the sale total.',
          });
        }
      }
    };
    void requestQuote();
    return () => { active = false; };
  }, [currentBusiness, cart, discount, discountKind, quoteKey, currency]);

  // Payments may be in any of the business's currencies: what's still owed, in the receipt's currency.
  const paidInReceipt = (amountText: string, code: string) => inReceipt(Number(amountText.replace(/,/g, '')) || 0, code);
  const extraPaid = extraPays.reduce((sum, p) => sum + paidInReceipt(p.amount, p.currency), 0);
  const totalReceipt = quote ? quote.total_cents / 100 : 0;
  const owedAfterExtras = Math.max(0, totalReceipt - extraPaid);
  const suggested = cur.convert(owedAfterExtras, currency, payIn);

  const handleCompleteSale = async () => {
    if (!currentBusiness) return;
    if (cart.length === 0) {
      setError('Add at least one product to the cart.');
      return;
    }
    if (!quote) {
      setError(quoteError ?? 'Wait for the server to calculate the sale total.');
      return;
    }
    setSubmitting(true);
    setError(null);

    try {
      const payExp = cur.exponentOf(payIn);
      const round = (n: number, exp: number) => (exp === 0 ? Math.round(n) : Math.round(n * 100) / 100);
      const mainPayCents = paidAmount.trim()
        ? moneyToCents(paidAmount, payExp)
        : moneyToCents(String(round(suggested, payExp)), payExp);
      const payments = [
        ...(mainPayCents > 0 ? [{ method: paymentMethod, amount_cents: mainPayCents, currency: payIn === cur.main ? null : payIn }] : []),
        ...extraPays.filter((p) => Number(p.amount.replace(/,/g, '')) > 0).map((p) => ({
          method: p.method, amount_cents: moneyToCents(p.amount, cur.exponentOf(p.currency)), currency: p.currency === cur.main ? null : p.currency,
        })),
      ];
      const paidInTotal = payments.reduce((sum, p) => sum + inReceipt(p.amount_cents / 100, p.currency ?? null), 0);
      const slack = Math.max(0.02, payments.length * (currencyExponent === 0 ? 1 : 0.01) * 2);
      if (paidInTotal > totalReceipt + slack) throw new Error('The payments add up to more than the sale total. Give the change and enter only what was kept.');
      if (paidInTotal < totalReceipt - slack && !customerId) {
        throw new Error('Select a customer when the sale is not paid in full.');
      }
      const request = {
        customer_id: customerId || null,
        discount_cents: discountKind === 'amount' ? quote.discount_cents : 0,
        discount_percent: discountKind === 'percent' && pct > 0 ? Math.round(pct * 100) / 100 : null,
        items: cart.map((item) => ({ product_id: item.productId, quantity: item.quantity })),
        payments,
        currency: currency === cur.main ? null : currency,
        due_date: !customerId || dueChoice === 'terms' ? null
          : dueChoice === 'date' ? (dueDate.trim() || null)
          : new Date(Date.now() + Number(dueChoice) * 86400000).toISOString().slice(0, 10),
      };
      const fingerprint = JSON.stringify(request);
      if (submittedRequest.current?.fingerprint !== fingerprint) {
        submittedRequest.current = { fingerprint, key: createIdempotencyKey() };
      }
      const sale = await saleApi.create(currentBusiness.id, request, null, submittedRequest.current.key);

      // Straight to its receipt (paid in full) or invoice (money still owed), ready to print or send.
      router.replace(`/(app)/invoices/view?sale=${sale.id}&fresh=1` as never);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to complete sale.');
      setSubmitting(false);
    }
  };

  if (!ready) return <LoadingState message="Loading..." />;
  if (productsError || (customersError && creditAllowed)) return <ErrorState message={productsError ?? customersError ?? 'Could not load sales data.'} />;

  return (
    <ScrollView style={styles.container} contentContainerStyle={styles.content}>
      <PageTabs tabs={SALES_TABS} />
      {invoice === '1' && (
        <View style={{ backgroundColor: colors.mint, borderRadius: 8, padding: spacing.md, marginBottom: spacing.md }}>
          <Text style={{ fontSize: fontSizes.sm, color: colors.text, lineHeight: 20 }}>
            <Text style={{ fontWeight: fontWeights.semibold }}>New invoice: </Text>
            add the products, choose the customer, and enter 0 as the amount paid now (or what they paid). An invoice is created automatically for what is still owed, and each payment later gets its own receipt.
          </Text>
        </View>
      )}
      <View style={styles.header}>
        <Text style={styles.pageTitle}>New Sale</Text>
        <Text style={styles.pageSubtitle}>Find a product, tap it to add it, then choose how the customer pays.</Text>
      </View>

      {error && <View style={styles.errorBox}><Text style={styles.errorText}>{error}</Text></View>}
      {quoteError && <View style={styles.errorBox}><Text style={styles.errorText}>{quoteError}</Text></View>}

      <View style={styles.mainRow}>
        {/* Product search and list */}
        <View style={styles.productPanel}>
          {currentBusiness ? (
            <PosPicker org={currentBusiness.id}
              price={(p) => formatCurrency(p.selling_price_cents / 100, (p.price_currency ?? cur.main).toUpperCase(), cur.exponentOf(p.price_currency ?? cur.main))}
              onPick={(p) => addToCart(p.id, p.name, p.selling_price_cents / 100, p.price_currency ?? null)}
              onBarcode={(code) => void handleBarcodeSubmit(code)} />
          ) : null}
        </View>

        {/* Cart panel */}
        <View style={styles.cartPanel}>
          <View style={styles.cartHead}>
            <Text style={styles.cartTitle}>Cart</Text>
            <CurrencySelect label="Receipt in" value={currency} onChange={(c) => { setReceiptCurrency(c); setPayCurrency(null); setPaidAmount(''); }} info={cur} />
          </View>
          {cart.length === 0 ? (
            <View style={styles.emptyCart}>
              <ShoppingCart size={32} color={colors.textSecondary} />
              <Text style={styles.emptyCartText}>Tap a product to add it to the cart</Text>
            </View>
          ) : (
            <>
              {cart.map((item) => (
                <View key={item.productId} style={styles.cartItem}>
                  <View style={styles.cartItemInfo}>
                    <Text style={styles.cartItemName} numberOfLines={1}>{item.name}</Text>
                    <Text style={styles.cartItemPrice}>{formatCurrency(inReceipt(item.price, item.priceCurrency), currency, currencyExponent)}</Text>
                  </View>
                  <View style={styles.cartItemControls}>
                    <TouchableOpacity onPress={() => updateQuantity(item.productId, -1)} style={styles.qtyBtn}>
                      <Minus size={14} color={colors.text} />
                    </TouchableOpacity>
                    <Text style={styles.qtyValue}>{item.quantity}</Text>
                    <TouchableOpacity onPress={() => updateQuantity(item.productId, 1)} style={styles.qtyBtn}>
                      <Plus size={14} color={colors.text} />
                    </TouchableOpacity>
                    <TouchableOpacity onPress={() => removeFromCart(item.productId)} style={styles.removeBtn}>
                      <Trash2 size={14} color={colors.danger} />
                    </TouchableOpacity>
                  </View>
                </View>
              ))}
            </>
          )}

          {cart.length > 0 && (
            <View style={styles.cartSummary}>
              <View style={styles.summaryRow}>
                <Text style={styles.summaryLabel}>Subtotal</Text>
                <Text style={styles.summaryValue}>{formatCurrency(quote ? quote.subtotal_cents / 100 : subtotal, currency, currencyExponent)}</Text>
              </View>
              <View style={{ gap: 6 }}>
                <View style={[styles.summaryRow, { alignItems: 'center' }]}>
                  <Text style={styles.summaryLabel}>Discount</Text>
                  <View style={{ flexDirection: 'row', gap: 4 }}>
                    {([['amount', `Amount (${currency.toUpperCase()})`], ['percent', 'Percent (%)']] as const).map(([k, l]) => (
                      <TouchableOpacity key={k} onPress={() => { setDiscountKind(k); setDiscount(''); }} accessibilityRole="button"
                        accessibilityState={{ selected: discountKind === k }}
                        style={{ paddingHorizontal: 10, paddingVertical: 5, borderRadius: 999, borderWidth: 1,
                          borderColor: discountKind === k ? colors.text : colors.border, backgroundColor: discountKind === k ? colors.text : colors.surface }}>
                        <Text style={{ fontSize: 12.5, color: discountKind === k ? '#fff' : colors.text }}>{l}</Text>
                      </TouchableOpacity>
                    ))}
                  </View>
                </View>
                {discountKind === 'amount' ? (
                  <MoneyInput label="" value={discount} onChangeText={setDiscount} decimals={currencyExponent} currency={currency} />
                ) : (
                  <View style={{ flexDirection: 'row', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                    <TextInput value={discount} onChangeText={(v) => setDiscount(v.replace(/[^0-9.,]/g, ''))} keyboardType="decimal-pad"
                      placeholder="0" placeholderTextColor={colors.textSecondary} accessibilityLabel="Discount percent"
                      style={{ width: 80, borderWidth: 1, borderColor: colors.border, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 8, fontSize: 16, textAlign: 'right', color: colors.text, outlineStyle: 'none' } as object} />
                    <Text style={styles.summaryLabel}>%</Text>
                    {[5, 10, 15, 20].map((n) => (
                      <TouchableOpacity key={n} onPress={() => setDiscount(String(n))} style={{ paddingHorizontal: 9, paddingVertical: 5, borderRadius: 999, borderWidth: 1, borderColor: colors.border }}>
                        <Text style={{ fontSize: 12.5, color: colors.text }}>{`${n}%`}</Text>
                      </TouchableOpacity>
                    ))}
                  </View>
                )}
                {quote && quote.discount_cents > 0 ? (
                  <Text style={{ fontSize: 13, color: colors.textSecondary }}>
                    {`Price ${formatCurrency(quote.subtotal_cents / 100, currency, currencyExponent)} − discount ${formatCurrency(quote.discount_cents / 100, currency, currencyExponent)}${discountKind === 'percent' ? ` (${pct}%)` : ''}`}
                  </Text>
                ) : null}
              </View>
              <View style={styles.summaryRow}>
                <Text style={styles.summaryLabel}>Tax (business settings)</Text>
                <Text style={styles.summaryValue}>{quote ? formatCurrency(quote.tax_cents / 100, currency, currencyExponent) : '—'}</Text>
              </View>
              <View style={styles.totalRow}>
                <Text style={styles.totalLabel}>Total</Text>
                <Text style={styles.totalValue}>
                  {quoteLoading ? 'Calculating…' : quote ? formatCurrency(quote.total_cents / 100, currency, currencyExponent) : '—'}
                </Text>
              </View>

              {cur.multi && quote && (
                <Text style={styles.altTotal}>
                  {cur.codes.filter((c) => c !== currency).map((c) => `≈ ${formatCurrency(cur.convert(totalReceipt, currency, c), c, cur.exponentOf(c))}`).join('   ')}
                </Text>
              )}

              {creditAllowed && (
                <View style={styles.customerHead}>
                  <Text style={[styles.label, { marginBottom: 0, flex: 1 }]}>Customer (optional)</Text>
                  <Button label="New customer" size="sm" variant="outline" onPress={() => setAddingCustomer(true)}
                    leftIcon={<UserPlus size={15} color={colors.text} />} />
                </View>
              )}
              {creditAllowed && customers.length > 8 ? (
                <TextInput value={customerFind} onChangeText={setCustomerFind} placeholder="Find a customer by name or phone"
                  placeholderTextColor={colors.textSecondary} style={styles.customerFind} accessibilityLabel="Find a customer" />
              ) : null}
              {creditAllowed && <View style={styles.customerSelect}>
                {customers.length === 0 ? (
                  <Text style={styles.noCustomers}>No customers yet. Tap "New customer" to add one without leaving this sale.</Text>
                ) : (
                  customers.filter((c) => {
                    const f = customerFind.trim().toLowerCase();
                    return c.id === customerId || (!f ? true : `${c.name} ${c.phone ?? ''}`.toLowerCase().includes(f));
                  }).slice(0, customerFind.trim() ? 30 : 24).map((c) => (
                    <TouchableOpacity
                      key={c.id}
                      onPress={() => setCustomerId(customerId === c.id ? '' : c.id)}
                      style={[styles.customerChip, customerId === c.id && styles.customerChipSelected]}
                    >
                      <Text style={[styles.customerChipText, customerId === c.id && styles.customerChipTextSelected]}>{c.name}</Text>
                    </TouchableOpacity>
                  ))
                )}
              </View>}
              {creditAllowed && customerId ? (
                <>
                  <Text style={styles.label}>If not paid in full, the rest is due</Text>
                  <View style={styles.customerSelect}>
                    {([['terms', 'Usual terms'], ['7', 'In 7 days'], ['14', 'In 14 days'], ['30', 'In 30 days'], ['date', 'Pick a date']] as const).map(([k, label]) => (
                      <TouchableOpacity key={k} onPress={() => setDueChoice(k)} style={[styles.customerChip, dueChoice === k && styles.customerChipSelected]}>
                        <Text style={[styles.customerChipText, dueChoice === k && styles.customerChipTextSelected]}>{label}</Text>
                      </TouchableOpacity>
                    ))}
                  </View>
                  {dueChoice === 'date' ? (
                    <TextInput
                      value={dueDate}
                      onChangeText={setDueDate}
                      placeholder="YYYY-MM-DD"
                      style={styles.dueInput}
                      {...(Platform.OS === 'web' ? { type: 'date' } as object : {})}
                    />
                  ) : null}
                </>
              ) : null}

              <Text style={styles.label}>Payment Method</Text>
              <View style={styles.paymentRow}>
                {(['cash', 'card', 'bank', 'mobile_money'] as const).map((method) => (
                  <TouchableOpacity
                    key={method}
                    onPress={() => setPaymentMethod(method)}
                    style={[styles.paymentChip, paymentMethod === method && styles.paymentChipSelected]}
                  >
                    <Text style={[styles.paymentChipText, paymentMethod === method && styles.paymentChipTextSelected]}>
                      {method.replace('_', ' ')}
                    </Text>
                  </TouchableOpacity>
                ))}
              </View>

              <View style={styles.payRow}>
                <View style={{ flex: 1, minWidth: 160 }}>
                  <MoneyInput
                    label="Amount Paid"
                    value={paidAmount}
                    onChangeText={setPaidAmount}
                    decimals={cur.exponentOf(payIn)}
                    currency={payIn}
                    placeholder={quote ? formatAmount(String(suggested), cur.exponentOf(payIn)) : undefined}
                    hint={`Leave empty to pay the rest in ${payIn}`}
                  />
                </View>
                <CurrencySelect label="Paid in" value={payIn} onChange={(c) => { setPayCurrency(c); setPaidAmount(''); }} info={cur} minWidth={110} />
              </View>

              {extraPays.map((p, i) => (
                <View key={i} style={styles.payRow}>
                  <View style={{ flex: 1, minWidth: 120 }}>
                    <MoneyInput label={`Also paid (${i + 2})`} value={p.amount} decimals={cur.exponentOf(p.currency)} currency={p.currency}
                      onChangeText={(v) => setExtraPays((list) => list.map((x, j) => (j === i ? { ...x, amount: v } : x)))} />
                  </View>
                  <CurrencySelect label="In" value={p.currency} info={cur} minWidth={100}
                    onChange={(c) => setExtraPays((list) => list.map((x, j) => (j === i ? { ...x, currency: c } : x)))} />
                  <FilterSelect label="By" value={p.method} minWidth={130}
                    options={(Object.keys(METHOD_LABEL) as Method[]).map((m) => ({ key: m, label: METHOD_LABEL[m] }))}
                    onChange={(m) => setExtraPays((list) => list.map((x, j) => (j === i ? { ...x, method: m as Method } : x)))} />
                  <TouchableOpacity onPress={() => setExtraPays((list) => list.filter((_, j) => j !== i))} style={styles.removeBtn} accessibilityLabel="Remove this payment">
                    <Trash2 size={16} color={colors.danger} />
                  </TouchableOpacity>
                </View>
              ))}
              {extraPays.length < 2 && (
                <TouchableOpacity onPress={() => setExtraPays((list) => [...list, { method: 'cash', currency: cur.codes.find((c) => c !== payIn) ?? cur.main, amount: '' }])}
                  style={styles.splitBtn} accessibilityRole="button">
                  <Text style={styles.splitText}>+ Split the payment{cur.multi ? ' (another currency or method)' : ''}</Text>
                </TouchableOpacity>
              )}
              {extraPays.length > 0 && quote && (
                <Text style={styles.altTotal}>Rest to pay in {payIn}: {formatCurrency(suggested, payIn, cur.exponentOf(payIn))}</Text>
              )}

              <Button label="Complete Sale" onPress={handleCompleteSale} loading={submitting} disabled={quoteLoading || !quote} fullWidth size="lg" />
            </View>
          )}
        </View>
      </View>
      {currentBusiness && quickAddCode && (
        <QuickAddProductModal
          visible
          barcode={quickAddCode}
          business={currentBusiness}
          onClose={() => setQuickAddCode(null)}
          onCreated={(p) => {
            addToCart(p.id, p.name, Number(p.selling_price), p.price_currency ?? null);
            setQuickAddCode(null);
          }}
        />
      )}
      {currentBusiness && addingCustomer ? (
        <NewCustomerModal org={currentBusiness.id} initialName={customerFind.trim()} onClose={() => setAddingCustomer(false)}
          onSaved={(c) => {
            setAddingCustomer(false);
            setCustomerFind('');
            setCustomerId(c.id);          // chosen for this sale straight away
            void refetchCustomers();
          }} />
      ) : null}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  dueInput: { borderWidth: 1, borderColor: colors.border, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 8, fontSize: 14, color: colors.text, backgroundColor: colors.surface, marginTop: 6, alignSelf: 'flex-start', minWidth: 170 } as any,
  container: { flex: 1, backgroundColor: colors.background } as any,
  content: { padding: spacing.xl, gap: spacing.lg } as any,
  header: { marginBottom: spacing.sm } as any,
  pageTitle: { fontSize: fontSizes.xxl, fontWeight: fontWeights.bold, color: colors.text } as any,
  pageSubtitle: { fontWeight: fontWeights.semibold, fontSize: fontSizes.md, color: colors.text, marginTop: 4 } as any,
  errorBox: { backgroundColor: colors.dangerBg, borderRadius: 8, padding: spacing.md } as any,
  errorText: { color: colors.danger, fontSize: fontSizes.sm } as any,
  mainRow: { flexDirection: 'row', gap: spacing.lg, flexWrap: 'wrap', alignItems: 'flex-start' } as any,
  productPanel: { flexGrow: 1, flexShrink: 1, flexBasis: 300, minWidth: 260 } as any,
  cartPanel: { flexGrow: 1, flexShrink: 1, flexBasis: 320, minWidth: 260, maxWidth: 520 } as any,
  searchInputWrap: { flexDirection: 'row', alignItems: 'center', backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border, borderRadius: 10, paddingHorizontal: spacing.md, minHeight: 48, gap: spacing.sm, marginBottom: spacing.md } as any,
  searchInput: { flex: 1, fontSize: fontSizes.md, color: colors.text, outlineStyle: 'none' } as any,
  productList: { maxHeight: 400 } as any,
  productItem: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', padding: spacing.md, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border, borderRadius: 8 } as any,
  productItemInfo: { flex: 1 } as any,
  productItemName: { fontSize: fontSizes.sm, fontWeight: fontWeights.semibold, color: colors.text } as any,
  productItemStock: { fontSize: fontSizes.xs, color: colors.textSecondary, marginTop: 2 } as any,
  productItemPrice: { fontSize: fontSizes.md, fontWeight: fontWeights.semibold, color: colors.blue } as any,
  emptyText: { color: colors.textSecondary, fontSize: fontSizes.sm, padding: spacing.xl, textAlign: 'center' } as any,
  cartTitle: { fontSize: fontSizes.lg, fontWeight: fontWeights.semibold, color: colors.text, marginBottom: spacing.md } as any,
  cartHead: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', gap: spacing.md, flexWrap: 'wrap' } as any,
  altTotal: { fontSize: fontSizes.sm, color: colors.textSecondary, textAlign: 'right' } as any,
  payRow: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.sm, flexWrap: 'wrap' } as any,
  splitBtn: { paddingVertical: spacing.sm, minHeight: 44, justifyContent: 'center' } as any,
  splitText: { fontSize: fontSizes.sm, color: colors.primary, fontWeight: fontWeights.semibold } as any,
  emptyCart: { padding: spacing.xl, alignItems: 'center', gap: spacing.md, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border, borderRadius: 10 } as any,
  emptyCartText: { fontSize: fontSizes.sm, color: colors.textSecondary, textAlign: 'center' } as any,
  cartItem: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingVertical: spacing.md, borderBottomWidth: 1, borderBottomColor: colors.border } as any,
  cartItemInfo: { flex: 1 } as any,
  cartItemName: { fontSize: fontSizes.sm, fontWeight: fontWeights.semibold, color: colors.text } as any,
  cartItemPrice: { fontSize: fontSizes.xs, color: colors.textSecondary, marginTop: 2 } as any,
  cartItemControls: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm } as any,
  qtyBtn: { width: 28, height: 28, borderRadius: 6, backgroundColor: colors.surfaceAlt, alignItems: 'center', justifyContent: 'center' } as any,
  qtyValue: { fontSize: fontSizes.sm, fontWeight: fontWeights.semibold, color: colors.text, minWidth: 24, textAlign: 'center' } as any,
  removeBtn: { padding: spacing.xs } as any,
  cartSummary: { marginTop: spacing.lg, gap: spacing.sm } as any,
  summaryRow: { flexDirection: 'row', justifyContent: 'space-between' } as any,
  summaryLabel: { fontSize: fontSizes.sm, color: colors.textSecondary } as any,
  summaryValue: { fontSize: fontSizes.sm, fontWeight: fontWeights.semibold, color: colors.text } as any,
  totalRow: { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: spacing.md, borderTopWidth: 1, borderTopColor: colors.border, marginTop: spacing.sm } as any,
  totalLabel: { fontSize: fontSizes.lg, fontWeight: fontWeights.bold, color: colors.text } as any,
  totalValue: { fontSize: fontSizes.lg, fontWeight: fontWeights.bold, color: colors.blue } as any,
  label: { fontSize: fontSizes.sm, fontWeight: fontWeights.medium, color: colors.text, marginBottom: spacing.xs, marginTop: spacing.sm } as any,
  customerSelect: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm, marginBottom: spacing.md } as any,
  customerHead: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, marginBottom: spacing.sm } as any,
  customerFind: { borderWidth: 1, borderColor: colors.border, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 9, fontSize: 14, color: colors.text, backgroundColor: colors.surface, marginBottom: spacing.sm } as any,
  noCustomers: { fontSize: fontSizes.sm, color: colors.textSecondary } as any,
  customerChip: { paddingVertical: spacing.sm, paddingHorizontal: spacing.md, borderRadius: 999, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface } as any,
  customerChipSelected: { borderColor: colors.blue, backgroundColor: colors.mint } as any,
  customerChipText: { fontSize: fontSizes.sm, color: colors.text } as any,
  customerChipTextSelected: { color: colors.blue, fontWeight: fontWeights.semibold } as any,
  paymentRow: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm, marginBottom: spacing.md } as any,
  paymentChip: { paddingVertical: spacing.sm, paddingHorizontal: spacing.md, borderRadius: 8, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface } as any,
  paymentChipSelected: { borderColor: colors.blue, backgroundColor: colors.mint } as any,
  paymentChipText: { fontSize: fontSizes.sm, color: colors.text, textTransform: 'capitalize' } as any,
  paymentChipTextSelected: { color: colors.blue, fontWeight: fontWeights.semibold } as any,
});
