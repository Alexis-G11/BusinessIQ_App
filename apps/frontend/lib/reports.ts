/** Reports: periods, the API, and the formal statement document (one HTML for preview, print and PDF). */
import { backendRequest, BackendError } from '@/lib/backend';
import { supabase } from '@/lib/supabase';

export type ReportKind = 'income' | 'balance' | 'cash' | 'sales' | 'expenses';
export type PeriodMode = 'day' | 'week' | 'month' | 'quarter' | 'year' | 'custom';

export interface DocRow {
  label: string; amount: number | null; prev: number | null;
  kind: 'item' | 'subtotal' | 'total' | 'heading' | 'note' | 'pct' | 'count';
  indent: number; code: string | null; explain: string | null; note: string | null;
}
export interface DocSection { title: string; explain?: string; rows?: DocRow[]; columns?: string[]; table?: (string | number)[][]; links?: string[] }
export interface ReportDoc {
  key: ReportKind; title: string; subtitle: string; sections: DocSection[]; notes: string[];
  headline: { label: string; amount: number }; check?: { balanced: boolean; difference: number };
  business: { name: string; trading_name: string | null; lines: string[] };
  currency: string; exponent: number; period: { from: string; to: string; label: string };
  compare: { from: string; to: string } | null; basis: string; provisional: boolean; generated_at: string; as_at?: string;
}
export interface Activity { code: string; name: string | null; total: number;
  lines: { date: string; entry: string; description: string | null; source_type: string | null; source_id: string | null; debit: number; credit: number }[] }

export interface Period { mode: PeriodMode; from: string; to: string; label: string; cmpFrom: string; cmpTo: string; cmpLabel: string }

const API_URL = process.env.EXPO_PUBLIC_API_URL ?? 'http://localhost:8000';
const pad = (n: number) => String(n).padStart(2, '0');
export const iso = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const parse = (s: string) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
const fmtDay = (d: Date, year = true) => d.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', ...(year ? { year: 'numeric' } : {}) });
const monthName = (d: Date) => d.toLocaleDateString('en-GB', { month: 'long', year: 'numeric' });

/** The period containing `anchor`, and the equivalent period just before it. */
export function makePeriod(mode: PeriodMode, anchor: Date, custom?: { from: string; to: string }): Period {
  let from: Date; let to: Date; let label: string; let pf: Date; let pt: Date; let pl: string;
  if (mode === 'day') {
    from = to = anchor; label = fmtDay(anchor);
    pf = pt = addDays(anchor, -1); pl = fmtDay(pf);
  } else if (mode === 'week') {
    const dow = (anchor.getDay() + 6) % 7; // Monday first
    from = addDays(anchor, -dow); to = addDays(from, 6);
    label = `Week of ${fmtDay(from, false)} to ${fmtDay(to)}`;
    pf = addDays(from, -7); pt = addDays(from, -1); pl = `week of ${fmtDay(pf, false)}`;
  } else if (mode === 'month') {
    from = new Date(anchor.getFullYear(), anchor.getMonth(), 1); to = new Date(anchor.getFullYear(), anchor.getMonth() + 1, 0);
    label = monthName(from);
    pf = new Date(from.getFullYear(), from.getMonth() - 1, 1); pt = addDays(from, -1); pl = monthName(pf);
  } else if (mode === 'quarter') {
    const q = Math.floor(anchor.getMonth() / 3);
    from = new Date(anchor.getFullYear(), q * 3, 1); to = new Date(anchor.getFullYear(), q * 3 + 3, 0);
    label = `Quarter ${q + 1}, ${from.getFullYear()} (${from.toLocaleDateString('en-GB', { month: 'short' })}–${to.toLocaleDateString('en-GB', { month: 'short' })})`;
    pf = new Date(from.getFullYear(), from.getMonth() - 3, 1); pt = addDays(from, -1);
    pl = `Quarter ${Math.floor(pf.getMonth() / 3) + 1}, ${pf.getFullYear()}`;
  } else if (mode === 'year') {
    from = new Date(anchor.getFullYear(), 0, 1); to = new Date(anchor.getFullYear(), 11, 31);
    label = `Year ${from.getFullYear()}`;
    pf = new Date(from.getFullYear() - 1, 0, 1); pt = new Date(from.getFullYear() - 1, 11, 31); pl = `${pf.getFullYear()}`;
  } else {
    from = parse(custom?.from ?? iso(anchor)); to = parse(custom?.to ?? iso(anchor));
    if (from > to) [from, to] = [to, from];
    const len = Math.round((to.getTime() - from.getTime()) / 86400000) + 1;
    label = `${fmtDay(from)} to ${fmtDay(to)}`;
    pt = addDays(from, -1); pf = addDays(pt, -(len - 1)); pl = `the ${len} days before`;
  }
  return { mode, from: iso(from), to: iso(to), label, cmpFrom: iso(pf), cmpTo: iso(pt), cmpLabel: pl };
}

export function shift(mode: PeriodMode, anchor: Date, dir: -1 | 1): Date {
  if (mode === 'day') return addDays(anchor, dir);
  if (mode === 'week') return addDays(anchor, 7 * dir);
  if (mode === 'month') return new Date(anchor.getFullYear(), anchor.getMonth() + dir, Math.min(anchor.getDate(), 28));
  if (mode === 'quarter') return new Date(anchor.getFullYear(), anchor.getMonth() + 3 * dir, 1);
  if (mode === 'year') return new Date(anchor.getFullYear() + dir, anchor.getMonth(), 1);
  return anchor;
}

function query(p: Period, compare: boolean) {
  const q = new URLSearchParams({ from: p.from, to: p.to, label: p.label });
  if (compare) { q.set('cmp_from', p.cmpFrom); q.set('cmp_to', p.cmpTo); }
  return q.toString();
}

export const reportsApi = {
  doc(org: string, kind: ReportKind, p: Period, compare: boolean, fresh = false): Promise<ReportDoc> {
    return backendRequest(`/reports/doc/${kind}?${query(p, compare)}`, { organizationId: org, fresh });
  },
  activity(org: string, code: string, p: Period): Promise<Activity> {
    return backendRequest(`/reports/activity?code=${encodeURIComponent(code)}&from=${p.from}&to=${p.to}`, { organizationId: org, fresh: true });
  },
  async excel(org: string, kind: ReportKind | 'all', p: Period, compare: boolean) {
    const { data: { session } } = await supabase.auth.getSession();
    const res = await fetch(`${API_URL}/api/v1/reports/xlsx/${kind}?${query(p, compare)}`, {
      headers: { 'X-Organization-Id': org, ...(session?.access_token ? { Authorization: `Bearer ${session.access_token}` } : {}) },
    });
    if (!res.ok) throw new BackendError(res.status === 402 ? 'This report is part of Full Business.' : 'Could not make the Excel file. Try again.', res.status);
    const blob = await res.blob();
    if (typeof document === 'undefined') return;
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `businessiq-${kind === 'all' ? 'reports' : kind}-${p.from}-to-${p.to}.xlsx`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  },
};

// ---------------------------------------------------------------- the document

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));

export function fmtAmount(v: number | null, exponent: number, kind: DocRow['kind'] = 'item'): string {
  if (v === null || v === undefined) return '';
  if (kind === 'pct') return `${v.toFixed(1)}%`;
  if (kind === 'count') return Math.round(v).toLocaleString('en-US');
  const s = Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: exponent, maximumFractionDigits: exponent });
  return v < 0 ? `(${s})` : s;
}

/** Change against the previous period. No percentage when the earlier figure is zero or negative. */
export function change(cur: number | null, prev: number | null, kind: DocRow['kind']) {
  if (cur === null || prev === null) return { diff: null as number | null, pct: '' };
  const diff = cur - prev;
  if (kind === 'pct') return { diff, pct: 'pts' };
  const pct = prev > 0 ? `${diff >= 0 ? '+' : ''}${((diff / prev) * 100).toFixed(1)}%` : '—';
  return { diff, pct };
}

export function statementHtml(doc: ReportDoc, opts: { interactive: boolean; cmpLabel?: string }): string {
  const cmp = !!doc.compare;
  const e = doc.exponent;
  const period = doc.key === 'balance'
    ? `As at ${fmtDay(parse(doc.period.to))}`
    : `For ${doc.period.from === doc.period.to ? fmtDay(parse(doc.period.from)) : `the period ${fmtDay(parse(doc.period.from))} to ${fmtDay(parse(doc.period.to))}`}`;
  const generated = new Date(doc.generated_at).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  const head = `<tr><th></th><th class="r">${doc.key === 'balance' ? esc(fmtDay(parse(doc.period.to))) : 'This period'}</th>${cmp
    ? `<th class="r">${doc.key === 'balance' ? esc(fmtDay(parse(doc.compare!.to))) : esc(opts.cmpLabel || 'Previous')}</th><th class="r">Change</th><th class="r">%</th>` : ''}</tr>`;
  const body = doc.sections.map((s) => {
    if (s.table) {
      if (!s.table.length) return `<h2>${esc(s.title)}</h2><p class="muted">Nothing in this period.</p>`;
      return `<h2>${esc(s.title)}</h2><table class="grid"><thead><tr>${s.columns!.map((c, i) => `<th class="${i ? 'r' : ''}">${esc(c)}</th>`).join('')}</tr></thead><tbody>${
        s.table.map((r) => `<tr>${r.map((v, i) => `<td class="${typeof v === 'number' ? 'r num' : ''}">${typeof v === 'number' ? (Number.isInteger(v) && !String(s.columns![i]).match(/Sales|Amount|Paid/) ? v.toLocaleString('en-US') : fmtAmount(v, e)) : esc(v)}</td>`).join('')}</tr>`).join('')
      }</tbody></table>`;
    }
    const rows = (s.rows ?? []).map((r) => {
      const ch = change(r.amount, r.prev, r.kind);
      const drill = opts.interactive && r.code ? ` data-code="${esc(r.code)}" title="See the transactions"` : '';
      const cls = `${r.kind}${opts.interactive && r.code ? ' drill' : ''}`;
      const label = `<span class="lbl" style="padding-left:${r.indent * 18}px">${esc(r.label)}</span>${r.explain && opts.interactive ? `<span class="explain">${esc(r.explain)}</span>` : ''}`;
      if (r.kind === 'heading') return `<tr class="heading"><td colspan="${cmp ? 5 : 2}">${label}</td></tr>`;
      if (r.kind === 'note') return `<tr class="note"><td>${label}</td><td colspan="${cmp ? 4 : 1}" class="r muted">${esc(r.note ?? '')}</td></tr>`;
      return `<tr class="${cls}"${drill}><td>${label}${r.note ? `<span class="explain">${esc(r.note)}</span>` : ''}</td><td class="r num">${fmtAmount(r.amount, e, r.kind)}</td>${cmp
        ? `<td class="r num muted">${fmtAmount(r.prev, e, r.kind)}</td><td class="r num">${ch.diff === null ? '' : r.kind === 'pct' ? `${ch.diff >= 0 ? '+' : ''}${ch.diff.toFixed(1)}` : fmtAmount(ch.diff, e, r.kind)}</td><td class="r num muted">${esc(ch.pct)}</td>` : ''}</tr>`;
    }).join('');
    const cols = cmp ? '<colgroup><col style="width:40%"><col style="width:17%"><col style="width:17%"><col style="width:15%"><col style="width:11%"></colgroup>'
      : '<colgroup><col style="width:68%"><col style="width:32%"></colgroup>';
    return `<h2>${esc(s.title)}</h2>${s.explain && opts.interactive ? `<p class="explain block">${esc(s.explain)}</p>` : ''}<table class="stmt">${cols}<thead>${head}</thead><tbody>${rows}</tbody></table>`;
  }).join('');
  const check = doc.check ? `<p class="check ${doc.check.balanced ? 'ok' : 'bad'}">${doc.check.balanced
    ? (doc.key === 'balance' ? '✓ Balanced: assets equal liabilities plus equity.' : '✓ Reconciled with the cash and bank accounts.')
    : `✗ Does not balance: difference ${fmtAmount(doc.check.difference, e)}. The books need checking.`}</p>` : '';
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${esc(doc.title)} · ${esc(doc.business.name)}</title><style>
  @page { size: A4; margin: 16mm 14mm 18mm; @bottom-left { content: "${esc(doc.business.name)} · ${esc(doc.title)}"; font: 8pt Arial; color: #667085; } @bottom-right { content: "Page " counter(page) " of " counter(pages); font: 8pt Arial; color: #667085; } }
  * { box-sizing: border-box; }
  body { font-family: Georgia, 'Times New Roman', serif; color: #101828; margin: 0; background: ${opts.interactive ? '#fff' : '#fff'}; }
  .paper { max-width: 860px; margin: 0 auto; padding: ${opts.interactive ? '36px 40px 48px' : '0'}; }
  header { border-bottom: 2px solid #15803D; padding-bottom: 14px; margin-bottom: 18px; display: flex; justify-content: space-between; gap: 20px; flex-wrap: wrap; }
  .biz { font: 700 18px Arial, sans-serif; color: #15803D; } .bizl { font: 12px Arial, sans-serif; color: #475467; margin-top: 2px; }
  h1 { font: 700 20px Arial, sans-serif; letter-spacing: .5px; margin: 0; text-transform: uppercase; text-align: right; }
  .sub { font: 12.5px Arial, sans-serif; color: #475467; text-align: right; margin-top: 4px; }
  .badge { display: inline-block; font: 600 11px Arial, sans-serif; padding: 2px 8px; border-radius: 99px; margin-top: 6px; }
  .prov { background: #FFF4D6; color: #8A5A00; } .final { background: #E3F5EA; color: #0E7A3E; }
  h2 { font: 700 12.5px Arial, sans-serif; text-transform: uppercase; letter-spacing: .6px; color: #15803D; margin: 22px 0 6px; border-bottom: 1px solid #E4E7EC; padding-bottom: 4px; }
  table { width: 100%; border-collapse: collapse; font-size: 13.5px; } table.stmt { table-layout: fixed; } thead { display: table-header-group; }
  th { font: 600 11px Arial, sans-serif; color: #667085; text-align: left; padding: 4px 6px; } .r { text-align: right; }
  td { padding: 5px 6px; vertical-align: top; } .num { font-family: Arial, sans-serif; font-variant-numeric: tabular-nums; white-space: nowrap; }
  tr.subtotal td { font-weight: 700; border-top: 1px solid #D0D5DD; } tr.total td { font-weight: 700; border-top: 1px solid #101828; border-bottom: 3px double #101828; }
  tr.heading td { font-weight: 700; padding-top: 10px; } tr.note td { color: #667085; font-style: italic; font-size: 12.5px; }
  .muted { color: #667085; } .explain { display: block; font: 11.5px Arial, sans-serif; color: #667085; margin-top: 1px; } .explain.block { margin: -2px 0 6px; }
  table.grid td, table.grid th { border-bottom: 1px solid #EEF0F3; font-family: Arial, sans-serif; font-size: 12.5px; } table.grid th { background: #F9FAFB; }
  tr.drill { cursor: pointer; } tr.drill:hover td { background: #F0FAF4; } tr.drill .lbl { text-decoration: underline dotted #98A2B3; text-underline-offset: 3px; }
  .check { font: 600 12.5px Arial, sans-serif; margin-top: 14px; } .check.ok { color: #0E7A3E; } .check.bad { color: #B42318; }
  .notes { margin-top: 22px; border-top: 1px solid #E4E7EC; padding-top: 10px; font: 11.5px Arial, sans-serif; color: #475467; } .notes p { margin: 3px 0; }
  footer { margin-top: 18px; font: 10.5px Arial, sans-serif; color: #98A2B3; }
  @media print { .explain { display: none; } tr.drill .lbl { text-decoration: none; } h2 { break-after: avoid; } tr { break-inside: avoid; } }
  @media (max-width: 600px) { .paper { padding: 18px 12px; } h1, .sub { text-align: left; } table { font-size: 12.5px; } }
  </style></head><body><div class="paper">
  <header><div><div class="biz">${esc(doc.business.name)}</div>${doc.business.trading_name ? `<div class="bizl">Trading as ${esc(doc.business.trading_name)}</div>` : ''}${doc.business.lines.map((l) => `<div class="bizl">${esc(l)}</div>`).join('')}</div>
  <div><h1>${esc(doc.title)}</h1><div class="sub">${esc(period)}</div><div class="sub">Amounts in ${esc(doc.currency)} · ${esc(doc.basis)}</div>
  <div class="sub"><span class="badge ${doc.provisional ? 'prov' : 'final'}">${doc.provisional ? 'Provisional: today’s figures may still change' : 'Final'}</span></div></div></header>
  ${body}${check}
  <div class="notes">${doc.notes.map((n) => `<p>${esc(n)}</p>`).join('')}</div>
  <footer>Prepared with BusinessIQ from the business’s recorded transactions · Generated ${esc(generated)}</footer>
  </div>${opts.interactive ? `<script>document.addEventListener('click',function(e){var t=e.target.closest('tr.drill');if(t){parent.postMessage({biqDrill:t.getAttribute('data-code')},'*');}});
  new ResizeObserver(function(){parent.postMessage({biqHeight:document.body.scrollHeight},'*');}).observe(document.body);</script>` : ''}</body></html>`;
}
