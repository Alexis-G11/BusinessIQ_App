/**
 * One printable page for an invoice or receipt. The same HTML is shown on screen,
 * printed, and saved as PDF (the browser's "Save as PDF"), so they never differ.
 */
import type { DocumentDetail } from '@/lib/backend';

const ACCENT = '#1D4ED8';

const esc = (s: string | null | undefined) =>
  String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export function money(cents: number, currency: string, exponent: number): string {
  const value = cents / 100;
  try {
    return new Intl.NumberFormat('en-US', {
      style: 'currency', currency, minimumFractionDigits: exponent, maximumFractionDigits: exponent,
    }).format(value);
  } catch {
    return `${currency} ${value.toLocaleString('en-US', { minimumFractionDigits: exponent, maximumFractionDigits: exponent })}`;
  }
}

export const longDate = (iso: string | null) =>
  iso ? new Date(`${iso}T00:00:00`).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' }) : '';

const METHOD: Record<string, string> = { cash: 'Cash', mobile_money: 'Mobile money', card: 'Card', bank: 'Bank transfer', other: 'Other' };
export const methodLabel = (m: string) => METHOD[m] ?? m.replace(/_/g, ' ');

export const STATUS_LABEL: Record<string, string> = { paid: 'PAID', partial: 'PARTIALLY PAID', unpaid: 'UNPAID', overdue: 'OVERDUE' };
const STATUS_COLOR: Record<string, [string, string]> = {
  paid: ['#0E7A3E', '#E8F5EC'], partial: ['#B45309', '#FEF3C7'], unpaid: ['#475569', '#F1F5F9'], overdue: ['#B91C1C', '#FEE2E2'],
};

export function documentHtml(doc: DocumentDetail): string {
  const m = (c: number) => money(c, doc.currency, doc.currency_exponent);
  const isInvoice = doc.kind === 'invoice';
  const isPayment = !!doc.payment_id;
  const [fg, bg] = STATUS_COLOR[doc.status] ?? STATUS_COLOR.unpaid;

  const headRight = `
    <div class="title">${esc(doc.title)}</div>
    <div class="num">${esc(doc.number)}</div>
    <div class="muted">${isInvoice ? 'Issued' : 'Date'}: ${esc(longDate(doc.issue_date))}</div>
    ${isInvoice && doc.due_date ? `<div class="muted">Due: ${esc(longDate(doc.due_date))}</div>` : ''}
    <div class="stamp" style="color:${fg};background:${bg};border-color:${fg}">${STATUS_LABEL[doc.status] ?? ''}</div>`;

  const party = doc.customer
    ? `<div class="label">${isInvoice ? 'BILL TO' : 'RECEIVED FROM'}</div>
       <div class="party">${esc(doc.customer.name)}</div>
       ${doc.customer.lines.map((l) => `<div class="line">${esc(l)}</div>`).join('')}`
    : `<div class="label">CUSTOMER</div><div class="party">Walk-in customer</div>`;

  const itemRows = isPayment
    ? doc.lines.map((l) => `<tr><td>${esc(l.description)}</td><td class="r">${m(l.amount_cents)}</td></tr>`).join('')
    : doc.lines.map((l) => `<tr><td>${esc(l.description)}${l.quantity != null && l.unit_price_cents != null
          ? `<div class="sm-only">${l.quantity} × ${m(l.unit_price_cents)}</div>` : ''}</td>
        <td class="r wide">${l.quantity ?? ''}</td>
        <td class="r wide">${l.unit_price_cents == null ? '' : m(l.unit_price_cents)}</td><td class="r">${m(l.amount_cents)}</td></tr>`).join('');
  const itemHead = isPayment
    ? '<tr><th>Description</th><th class="r">Amount</th></tr>'
    : '<tr><th>Description</th><th class="r wide">Qty</th><th class="r wide">Unit price</th><th class="r">Amount</th></tr>';

  let totals = '';
  if (isPayment) {
    const inv = doc.related[0];
    totals = `
      <tr><td>Amount received</td><td class="r b">${m(doc.total_cents)}</td></tr>
      <tr><td>Payment method</td><td class="r">${esc(methodLabel(doc.payments[0]?.method ?? ''))}</td></tr>
      <tr class="grand"><td>${doc.balance_cents > 0 ? 'BALANCE STILL OWED' : 'BALANCE'}</td>
        <td class="r accent">${doc.balance_cents > 0 ? m(doc.balance_cents) : `${m(0)}`}</td></tr>
      ${inv ? `<tr><td colspan="2" class="note-cell">${doc.balance_cents > 0
        ? `Invoice ${esc(inv.number)} still has ${m(doc.balance_cents)} to pay.`
        : `Invoice ${esc(inv.number)} is now fully paid. Thank you.`}</td></tr>` : ''}`;
  } else {
    totals = `
      <tr><td>Subtotal</td><td class="r b">${m(doc.subtotal_cents)}</td></tr>
      <tr><td>Discount</td><td class="r b">${doc.discount_cents ? `(${m(doc.discount_cents)})` : m(0)}</td></tr>
      <tr><td>Tax</td><td class="r b">${m(doc.tax_cents)}</td></tr>
      <tr class="sep"><td>Total</td><td class="r b">${m(doc.total_cents)}</td></tr>
      <tr><td>Amount paid</td><td class="r b">${m(doc.paid_cents)}</td></tr>
      <tr class="grand"><td>${isInvoice ? 'BALANCE DUE' : 'PAID IN FULL'}</td>
        <td class="r accent">${isInvoice ? m(doc.balance_cents) : m(doc.paid_cents)}</td></tr>`;
  }

  const history = isInvoice && doc.payments.length
    ? `<div class="section">
        <div class="label">PAYMENTS RECEIVED</div>
        <table class="items small"><tr><th>Date</th><th>Receipt</th><th>Method</th><th class="r">Amount</th></tr>
        ${doc.payments.map((p) => `<tr><td>${esc(longDate(p.date))}</td><td>${esc(p.receipt_number ?? 'With the sale')}</td>
          <td>${esc(methodLabel(p.method))}</td><td class="r">${m(p.amount_cents)}</td></tr>`).join('')}
        </table></div>`
    : '';

  const note = doc.note ? `<div class="howto"><div class="label">HOW TO PAY</div>${esc(doc.note).replace(/\n/g, '<br>')}</div>` : '';

  return `<!DOCTYPE html><html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(doc.number)} · ${esc(doc.business.name)}</title>
<style>
  * { box-sizing: border-box; }
  body { margin: 0; font-family: -apple-system, "Segoe UI", Inter, Roboto, Helvetica, Arial, sans-serif; color: #111827; background: #fff; }
  .page { max-width: 820px; margin: 0 auto; padding: 36px 40px; }
  .head { display: flex; justify-content: space-between; gap: 24px; flex-wrap: wrap; padding-bottom: 22px; border-bottom: 1px solid #E5E7EB; }
  .biz { font-size: 26px; font-weight: 700; color: ${ACCENT}; letter-spacing: -0.3px; margin-bottom: 8px; }
  .line { font-size: 14px; color: #374151; line-height: 1.7; }
  .right { text-align: right; margin-left: auto; }
  .title { font-size: 30px; font-weight: 800; letter-spacing: 0.5px; }
  .num { font-size: 17px; font-weight: 600; margin: 6px 0 8px; }
  .muted { font-size: 14px; color: #6B7280; line-height: 1.7; }
  .stamp { display: inline-block; margin-top: 10px; padding: 4px 12px; border: 1.5px solid; border-radius: 6px; font-size: 12px; font-weight: 800; letter-spacing: 1px; }
  .section { padding: 22px 0; border-bottom: 1px solid #E5E7EB; }
  .label { font-size: 13px; font-weight: 700; letter-spacing: 0.8px; color: #111827; margin-bottom: 10px; }
  .party { font-size: 18px; font-weight: 700; margin-bottom: 6px; }
  table { width: 100%; border-collapse: collapse; }
  .items th { text-align: left; font-size: 14px; font-weight: 600; padding: 12px 0; border-bottom: 1px solid #E5E7EB; }
  .items td { font-size: 14px; padding: 12px 0; border-bottom: 1px solid #F3F4F6; vertical-align: top; }
  .items.small th, .items.small td { font-size: 13px; padding: 8px 0; }
  .r, .items th.r, .items td.r { text-align: right; }
  .items td.r, .items th.r { padding-left: 14px; white-space: nowrap; }
  .sm-only { display: none; font-size: 12px; color: #6B7280; margin-top: 3px; }
  .b { font-weight: 700; }
  .totals { width: 340px; max-width: 100%; margin: 16px 0 0 auto; }
  .totals td { font-size: 15px; padding: 7px 0; }
  .totals .sep td { border-top: 1px solid #E5E7EB; padding-top: 12px; }
  .totals .grand td { font-size: 18px; font-weight: 800; border-top: 2px solid #111827; padding-top: 14px; }
  .accent { color: ${ACCENT}; }
  .note-cell { font-size: 13px !important; color: #374151; padding-top: 10px !important; }
  .howto { margin-top: 24px; padding: 14px 16px; background: #F8FAFC; border: 1px solid #E5E7EB; border-radius: 8px; font-size: 14px; line-height: 1.6; }
  .foot { margin-top: 28px; display: flex; justify-content: space-between; font-size: 12px; color: #9CA3AF; flex-wrap: wrap; gap: 8px; }
  .thanks { font-size: 14px; color: #374151; }
  @media (max-width: 560px) { .wide { display: none; } .sm-only { display: block; } .page { padding: 20px 16px; } .right { text-align: left; margin-left: 0; } .title { font-size: 24px; } .biz { font-size: 21px; } }
  @media print { .page { padding: 0; max-width: none; } @page { margin: 16mm; } }
</style></head><body><div class="page">
  <div class="head">
    <div><div class="biz">${esc(doc.business.name)}</div>${doc.business.lines.map((l) => `<div class="line">${esc(l)}</div>`).join('')}</div>
    <div class="right">${headRight}</div>
  </div>
  <div class="section">${party}</div>
  <table class="items">${itemHead}${itemRows}</table>
  <table class="totals">${totals}</table>
  ${history}
  ${note}
  <div class="foot"><span class="thanks">Thank you for your business.</span><span>${doc.sale_reference ? `Sale ${esc(doc.sale_reference)} · ` : ''}Made with BusinessIQ</span></div>
</div></body></html>`;
}

/** Plain-text version for WhatsApp. */
export function documentText(doc: DocumentDetail): string {
  const m = (c: number) => money(c, doc.currency, doc.currency_exponent);
  const lines = [`*${doc.business.name}*`, `${doc.title} ${doc.number} · ${longDate(doc.issue_date)}`, ''];
  if (doc.payment_id) {
    lines.push(`Amount received: *${m(doc.total_cents)}* (${methodLabel(doc.payments[0]?.method ?? '')})`);
    const inv = doc.related[0];
    if (inv) lines.push(doc.balance_cents > 0 ? `Still owed on ${inv.number}: ${m(doc.balance_cents)}` : `${inv.number} is now fully paid. Thank you!`);
  } else {
    for (const l of doc.lines) lines.push(`• ${l.quantity ?? 1} × ${l.description}: ${m(l.amount_cents)}`);
    lines.push('', `Total: *${m(doc.total_cents)}*`, `Paid: ${m(doc.paid_cents)}`);
    if (doc.kind === 'invoice' && doc.balance_cents > 0) {
      lines.push(`*Balance due: ${m(doc.balance_cents)}*${doc.due_date ? ` by ${longDate(doc.due_date)}` : ''}`);
    }
  }
  if (doc.note) lines.push('', doc.note);
  lines.push('', 'Thank you for your business.');
  return lines.join('\n');
}
