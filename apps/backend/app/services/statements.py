"""Formal financial statements as structured documents, built from posted records.

Each statement is a list of sections with rows. A row has a label, the amount for the period, the
amount for the comparison period (when asked), a kind (item, subtotal, total, heading, note, pct)
and, for ledger lines, the account code so the owner can open the transactions behind it. The
web preview, the printed/PDF page and the Excel file are all drawn from the same document, so
they always agree.

Sources:
  Income statement, balance sheet, cash flow -> the double-entry ledger (posted entries only).
  Sales report -> sales and their payments.   Expenditure report -> expenses and their payments.
"""
from __future__ import annotations

import uuid
from collections import defaultdict
from datetime import date, datetime, timedelta
from decimal import Decimal

from sqlalchemy import and_, case, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.accounting import Account, JournalEntry, JournalLine
from app.models.customer import Customer
from app.models.expenses import Expense, ExpenseCategory
from app.models.organization import Organization
from app.models.payments import Payment, PaymentAllocation
from app.models.product import Product, ProductCategory
from app.models.sales import Sale, SaleItem
from app.models.supplier import Supplier
from app.models.user import User

PL = ("revenue", "cost_of_goods_sold", "expense", "other_income", "other_expense")
CASH = ("1000", "1010")
D0 = Decimal(0)

PLAIN = {
    "net_revenue": "Sales after returns and refunds.",
    "gross_profit": "What remains after subtracting the cost of the products sold.",
    "operating_profit": "Gross profit minus the costs of running the business.",
    "net_profit": "What remains after all recorded business costs.",
    "receivables": "Money customers still owe your business.",
    "payables": "Money your business still owes suppliers.",
    "inventory": "Stock on hand, at what it cost you.",
    "equity": "What the business is worth to its owner: what you put in plus profits kept.",
    "cash_flow": "Money actually moving into and out of your business.",
}


def f2(v) -> float:
    return float(round(Decimal(v or 0), 2))


def row(label, amount=None, prev=None, kind="item", indent=0, code=None, explain=None, note=None):
    return {"label": label, "amount": None if amount is None else f2(amount), "prev": None if prev is None else f2(prev),
            "kind": kind, "indent": indent, "code": code, "explain": explain, "note": note}


def business_header(org: Organization) -> dict:
    lines = []
    addr = (org.address or {}).get("formatted") if isinstance(org.address, dict) else None
    for v in (addr, org.phone, org.email, f"Tax ID: {org.tax_identifier}" if org.tax_identifier else None):
        if v:
            lines.append(str(v))
    return {"name": org.legal_name or org.name, "trading_name": org.name if org.legal_name and org.legal_name != org.name else None,
            "lines": lines}


# ---------------------------------------------------------------- ledger queries

async def period_totals(db, org_id, start: date, end: date) -> dict[str, tuple[str, str, Decimal]]:
    """Profit-and-loss accounts: code -> (name, type, debit minus credit) for the period."""
    rows = (await db.execute(
        select(Account.account_code, Account.name, Account.account_type,
               func.sum(func.coalesce(JournalLine.debit, 0) - func.coalesce(JournalLine.credit, 0)))
        .select_from(JournalLine).join(JournalEntry, JournalEntry.id == JournalLine.journal_entry_id)
        .join(Account, Account.id == JournalLine.account_id)
        .where(JournalEntry.organization_id == org_id, Account.organization_id == org_id, JournalEntry.status == "posted",
               JournalEntry.entry_date >= start, JournalEntry.entry_date <= end, Account.account_type.in_(PL))
        .group_by(Account.account_code, Account.name, Account.account_type))).all()
    return {c: (n, t, Decimal(v or 0)) for c, n, t, v in rows}


async def balances(db, org_id, as_of: date) -> dict[str, tuple[str, str, Decimal]]:
    """Every account: code -> (name, type, debit minus credit) for all posted entries up to the date."""
    rows = (await db.execute(
        select(Account.account_code, Account.name, Account.account_type,
               func.sum(func.coalesce(JournalLine.debit, 0) - func.coalesce(JournalLine.credit, 0)))
        .select_from(JournalLine).join(JournalEntry, JournalEntry.id == JournalLine.journal_entry_id)
        .join(Account, Account.id == JournalLine.account_id)
        .where(JournalEntry.organization_id == org_id, Account.organization_id == org_id, JournalEntry.status == "posted",
               JournalEntry.entry_date <= as_of)
        .group_by(Account.account_code, Account.name, Account.account_type))).all()
    return {c: (n, t, Decimal(v or 0)) for c, n, t, v in rows}


def _pl_summary(t: dict) -> dict[str, Decimal]:
    s = defaultdict(Decimal)
    for code, (_n, kind, v) in t.items():
        if kind == "revenue":
            s["revenue"] += -v
        elif kind == "cost_of_goods_sold":
            s["cogs"] += v
        elif kind == "expense":
            s["expenses"] += v
        elif kind == "other_income":
            s["other_income"] += -v
        elif kind == "other_expense":
            s["other_expense"] += v
    s["gross"] = s["revenue"] - s["cogs"]
    s["operating"] = s["gross"] - s["expenses"]
    s["net"] = s["operating"] + s["other_income"] - s["other_expense"]
    return s


def _pct(part, whole):
    return None if not whole else float(round(Decimal(part) / Decimal(whole) * 100, 1))


# ---------------------------------------------------------------- income statement

async def income_statement(db, org_id, start, end, cmp: tuple[date, date] | None) -> dict:
    cur = await period_totals(db, org_id, start, end)
    prev = await period_totals(db, org_id, *cmp) if cmp else {}
    sc, sp = _pl_summary(cur), _pl_summary(prev) if cmp else None
    P = (lambda k: sp[k]) if cmp else (lambda k: None)

    def acct_rows(kind, sign):
        codes = sorted({c for c, v in cur.items() if v[1] == kind} | {c for c, v in prev.items() if v[1] == kind})
        out = []
        for c in codes:
            name = (cur.get(c) or prev.get(c))[0]
            a = sign * cur[c][2] if c in cur else D0
            b = (sign * prev[c][2] if c in prev else D0) if cmp else None
            out.append(row(name.removesuffix(" Expense") if kind == "expense" else name, a, b, indent=1, code=c))
        return out

    revenue_rows = []
    for r in acct_rows("revenue", -1):
        if r["code"] == "4900":
            r["label"] = "Less: sales returns and refunds"
        elif r["code"] == "4000":
            r["label"] = "Sales"
        revenue_rows.append(r)
    sections = [
        {"title": "Revenue", "rows": revenue_rows + [row("Net revenue", sc["revenue"], P("revenue"), "subtotal", explain=PLAIN["net_revenue"])]},
        {"title": "Cost of sales", "rows": [r | {"label": "Cost of goods sold" if r["code"] == "5000" else r["label"]}
                                            for r in acct_rows("cost_of_goods_sold", 1)]
                                           + [row("Gross profit", sc["gross"], P("gross"), "subtotal", explain=PLAIN["gross_profit"])]},
        {"title": "Operating expenses", "rows": acct_rows("expense", 1)
                                                + [row("Total operating expenses", sc["expenses"], P("expenses"), "subtotal"),
                                                   row("Operating profit", sc["operating"], P("operating"), "subtotal", explain=PLAIN["operating_profit"])]},
    ]
    other = acct_rows("other_income", -1) + [r | {"amount": -r["amount"], "prev": None if r["prev"] is None else -r["prev"]}
                                             for r in acct_rows("other_expense", 1)]
    if other:
        sections.append({"title": "Other income and expenses", "rows": other})
    sections.append({"title": "Profit", "rows": [
        row("Profit before tax", sc["net"], P("net"), "subtotal"),
        row("Income tax expense", None, None, "note", note="No income tax has been recorded. Your accountant adds it if it applies."),
        row("Net profit for the period", sc["net"], P("net"), "total", explain=PLAIN["net_profit"]),
    ]})
    sections.append({"title": "Margins", "rows": [
        row("Gross profit margin", _pct(sc["gross"], sc["revenue"]), _pct(sp["gross"], sp["revenue"]) if cmp else None, "pct"),
        row("Operating profit margin", _pct(sc["operating"], sc["revenue"]), _pct(sp["operating"], sp["revenue"]) if cmp else None, "pct"),
        row("Net profit margin", _pct(sc["net"], sc["revenue"]), _pct(sp["net"], sp["revenue"]) if cmp else None, "pct"),
    ]})
    notes = ["Accrual basis: a sale counts when it is made, even if the customer pays later; an expense counts when it is "
             "incurred, even if it is paid later.",
             "Discounts are deducted from sales revenue when each sale is recorded."]
    if not cur:
        notes.insert(0, "No posted transactions in this period.")
    return {"key": "income", "title": "Statement of Profit or Loss", "subtitle": "Income statement",
            "sections": sections, "notes": notes, "headline": {"label": "Net profit", "amount": f2(sc["net"])}}


# ---------------------------------------------------------------- balance sheet

def _bs_lines(b: dict, prev: dict | None, start: date | None):
    """Split balances into the statement's groups. Liabilities and equity are shown as positive amounts."""
    def amount(src, code):
        if code not in src:
            return D0
        _n, kind, v = src[code]
        return v if kind == "asset" else -v

    def group(pred):
        codes = sorted({c for c, v in b.items() if pred(c, v[1])} | ({c for c, v in prev.items() if pred(c, v[1])} if prev else set()))
        return [(c, (b.get(c) or prev.get(c))[0], amount(b, c), amount(prev, c) if prev is not None else None) for c in codes]

    current_assets = group(lambda c, k: k == "asset" and c < "1500")
    fixed_assets = group(lambda c, k: k == "asset" and c >= "1500")
    current_liab = group(lambda c, k: k == "liability" and c < "2500")
    long_liab = group(lambda c, k: k == "liability" and c >= "2500")
    equity = group(lambda c, k: k == "equity")
    return current_assets, fixed_assets, current_liab, long_liab, equity


async def balance_sheet(db, org_id, start: date, end: date, cmp: tuple[date, date] | None) -> dict:
    b = await balances(db, org_id, end)
    pb = await balances(db, org_id, cmp[1]) if cmp else None
    ca, fa, cl, ll, eq = _bs_lines(b, pb, start)
    # Profit is not closed into equity by the books, so show it in two parts: this period, and earlier periods.
    period_p = _pl_summary(await period_totals(db, org_id, start, end))["net"]
    all_p = _pl_summary({c: v for c, v in b.items() if v[1] in PL})["net"]
    prev_period_p = prev_all = None
    if cmp:
        prev_period_p = _pl_summary(await period_totals(db, org_id, *cmp))["net"]
        prev_all = _pl_summary({c: v for c, v in pb.items() if v[1] in PL})["net"]

    def items(lst):
        names = {"1000": "Cash", "1010": "Bank and mobile money", "1100": "Accounts receivable", "1200": "Inventory",
                 "2000": "Accounts payable", "2100": "Tax payable"}
        expl = {"1100": PLAIN["receivables"], "2000": PLAIN["payables"], "1200": PLAIN["inventory"]}
        return [row(names.get(c, n), a, p, indent=1, code=c, explain=expl.get(c)) for c, n, a, p in lst]

    def total(lst, i):
        return sum((x[i] for x in lst if x[i] is not None), D0) if lst else D0

    t_ca, t_fa = total(ca, 2), total(fa, 2)
    t_cl, t_ll = total(cl, 2), total(ll, 2)
    t_eq_accts = total(eq, 2)
    earlier = all_p - period_p
    t_eq = t_eq_accts + all_p
    assets = t_ca + t_fa
    le = t_cl + t_ll + t_eq
    P = None
    if cmp:
        p_ca, p_fa, p_cl, p_ll, p_eq = total(ca, 3), total(fa, 3), total(cl, 3), total(ll, 3), total(eq, 3)
        P = {"ca": p_ca, "fa": p_fa, "a": p_ca + p_fa, "cl": p_cl, "ll": p_ll, "l": p_cl + p_ll,
             "eq": p_eq + prev_all, "earlier": prev_all - prev_period_p, "period": prev_period_p,
             "le": p_cl + p_ll + p_eq + prev_all}
    g = (lambda k: P[k]) if P else (lambda k: None)
    sections = [
        {"title": "Assets", "rows": [row("Current assets", kind="heading")] + items(ca)
            + [row("Total current assets", t_ca, g("ca"), "subtotal")]
            + ([row("Non-current assets", kind="heading")] + items(fa) + [row("Total non-current assets", t_fa, g("fa"), "subtotal")]
               if fa else [row("Non-current assets (equipment, property, furniture)", None, None, "note",
                               note="None recorded. Record equipment you own to show it here.")])
            + [row("Total assets", assets, g("a"), "total")]},
        {"title": "Liabilities", "rows": [row("Current liabilities", kind="heading")] + items(cl)
            + [row("Total current liabilities", t_cl, g("cl"), "subtotal")]
            + ([row("Non-current liabilities", kind="heading")] + items(ll) + [row("Total non-current liabilities", t_ll, g("ll"), "subtotal")]
               if ll else [row("Long-term loans", None, None, "note", note="None recorded.")])
            + [row("Total liabilities", t_cl + t_ll, g("l"), "total")]},
        {"title": "Equity", "explain": PLAIN["equity"], "rows": items(eq)
            + [row("Profit kept from earlier periods", earlier, g("earlier"), indent=1),
               row("Profit for this period", period_p, g("period"), indent=1),
               row("Total equity", t_eq, g("eq"), "subtotal"),
               row("Total liabilities and equity", le, g("le"), "total")]},
    ]
    diff = assets - le
    for s in sections:  # rename equity account lines in plain words
        for r in s["rows"]:
            if r["code"] == "3000":
                r["label"] = "Owner's capital"
            elif r["code"] == "3100":
                r["label"] = "Less: owner's drawings"
            elif r["code"] == "3200":
                r["label"] = "Retained earnings"
    notes = [f"As at the end of {end.isoformat()}. Includes every posted transaction up to that day."]
    check = {"balanced": diff == 0, "difference": f2(diff)}
    if diff != 0:
        notes.insert(0, f"Warning: assets and liabilities + equity differ by {f2(diff):,}. The books need checking before this "
                        "statement can be relied on.")
    return {"key": "balance", "title": "Statement of Financial Position", "subtitle": "Balance sheet",
            "as_at": end.isoformat(), "sections": sections, "notes": notes, "check": check,
            "headline": {"label": "Total assets", "amount": f2(assets)}}


# ---------------------------------------------------------------- cash flow (indirect)

async def _noncash(db, org_id, s: date, e: date) -> dict:
    """Entries with no cash and no profit-or-loss line that involve equity or long-term items."""
    ent = (select(JournalEntry.id).join(JournalLine, JournalLine.journal_entry_id == JournalEntry.id)
           .join(Account, Account.id == JournalLine.account_id)
           .where(JournalEntry.organization_id == org_id, JournalEntry.status == "posted",
                  JournalEntry.entry_date >= s, JournalEntry.entry_date <= e)
           .group_by(JournalEntry.id)
           .having(func.count().filter(Account.account_code.in_(CASH)) == 0)
           .having(func.count().filter(Account.account_type.in_(PL)) == 0)
           .having(func.count().filter((Account.account_type == "equity")
                                       | ((Account.account_type == "asset") & (Account.account_code >= "1500"))
                                       | ((Account.account_type == "liability") & (Account.account_code >= "2500"))) > 0))
    rows = (await db.execute(
        select(Account.account_code, Account.name, Account.account_type,
               func.sum(func.coalesce(JournalLine.debit, 0) - func.coalesce(JournalLine.credit, 0)))
        .join(Account, Account.id == JournalLine.account_id)
        .where(JournalLine.journal_entry_id.in_(ent))
        .group_by(Account.account_code, Account.name, Account.account_type))).all()
    by_code = {c: Decimal(v or 0) for c, _n, _k, v in rows}
    plain = {"1200": "Stock"}
    items = [(f"{plain.get(c, n)} put in by the owner" if v > 0 else f"{plain.get(c, n)} taken out by the owner", abs(Decimal(v or 0)))
             for c, n, k, v in rows if k != "equity" and v]
    return {"by_code": by_code, "items": items}


async def cash_flow(db, org_id, start: date, end: date, cmp: tuple[date, date] | None) -> dict:
    async def compute(s: date, e: date) -> dict:
        open_b = await balances(db, org_id, s - timedelta(days=1))
        close_b = await balances(db, org_id, e)
        net = _pl_summary(await period_totals(db, org_id, s, e))["net"]
        codes = set(open_b) | set(close_b)
        delta = {c: (close_b.get(c, (None, None, D0))[2] - open_b.get(c, (None, None, D0))[2]) for c in codes}
        # Non-cash investing/financing (e.g. stock or equipment the owner put in): no cash moved, so leave it out
        # of both sides and mention it in a note instead.
        noncash = await _noncash(db, org_id, s, e)
        for c, v in noncash["by_code"].items():
            delta[c] = delta.get(c, D0) - v
        kinds = {c: (close_b.get(c) or open_b.get(c))[1] for c in codes}
        names = {c: (close_b.get(c) or open_b.get(c))[0] for c in codes}
        out = {"net": net, "ar": -delta.get("1100", D0), "inv": -delta.get("1200", D0), "ap": -delta.get("2000", D0),
               "tax": -delta.get("2100", D0), "other_op": D0, "investing": {}, "financing": {}}
        for c in codes:
            if c in CASH or c in ("1100", "1200", "2000", "2100") or kinds[c] in PL:
                continue
            d = delta[c]
            if kinds[c] == "asset":
                if c < "1500":
                    out["other_op"] += -d
                else:
                    out["investing"][names[c]] = out["investing"].get(names[c], D0) - d
            elif kinds[c] == "liability":
                out["financing"][names[c]] = out["financing"].get(names[c], D0) - d
            elif kinds[c] == "equity":
                label = {"3000": "Money put in by the owner", "3100": "Money taken out by the owner"}.get(c, names[c])
                out["financing"][label] = out["financing"].get(label, D0) - d
        out["operating"] = net + out["ar"] + out["inv"] + out["ap"] + out["tax"] + out["other_op"]
        out["investing_total"] = sum(out["investing"].values(), D0)
        out["financing_total"] = sum(out["financing"].values(), D0)
        out["change"] = out["operating"] + out["investing_total"] + out["financing_total"]
        out["opening"] = sum((open_b[c][2] for c in CASH if c in open_b), D0)
        out["closing_books"] = sum((close_b[c][2] for c in CASH if c in close_b), D0)
        out["closing"] = out["opening"] + out["change"]
        out["noncash"] = noncash["items"]
        return out

    c = await compute(start, end)
    p = await compute(*cmp) if cmp else None
    g = (lambda k: p[k]) if p else (lambda k: None)
    nz = lambda d, l: bool(d.get(l))
    inv_labels = sorted(l for l in set(c["investing"]) | set(p["investing"] if p else {})
                        if nz(c["investing"], l) or (p and nz(p["investing"], l)))
    fin_labels = sorted(l for l in set(c["financing"]) | set(p["financing"] if p else {})
                        if nz(c["financing"], l) or (p and nz(p["financing"], l)))
    sections = [
        {"title": "A. Cash flows from operating activities", "rows": [
            row("Net profit for the period", c["net"], g("net")),
            row("Adjustments for money not yet received or paid:", kind="heading"),
            row("(Increase) / decrease in money customers owe", c["ar"], g("ar"), indent=1, code="1100",
                explain="When customers owe you more, profit is higher than the cash you actually received."),
            row("(Increase) / decrease in stock", c["inv"], g("inv"), indent=1, code="1200",
                explain="Money spent on stock that has not been sold yet."),
            row("Increase / (decrease) in money owed to suppliers", c["ap"], g("ap"), indent=1, code="2000",
                explain="Bills not yet paid keep cash in the business for now."),
            *([row("Increase / (decrease) in tax payable", c["tax"], g("tax"), indent=1, code="2100")] if c["tax"] or (p and p["tax"]) else []),
            *([row("Other operating items", c["other_op"], g("other_op"), indent=1)] if c["other_op"] or (p and p["other_op"]) else []),
            row("Net cash from operating activities", c["operating"], g("operating"), "subtotal"),
        ]},
        {"title": "B. Cash flows from investing activities", "rows": [
            *[row(l, -0 + c["investing"].get(l, D0), p["investing"].get(l, D0) if p else None, indent=1) for l in inv_labels],
            *([] if inv_labels else [row("Purchase or sale of equipment", None, None, "note", note="None recorded.")]),
            row("Net cash from investing activities", c["investing_total"], g("investing_total"), "subtotal"),
        ]},
        {"title": "C. Cash flows from financing activities", "rows": [
            *[row(l, c["financing"].get(l, D0), p["financing"].get(l, D0) if p else None, indent=1) for l in fin_labels],
            *([] if fin_labels else [row("Owner money and loans", None, None, "note", note="None recorded.")]),
            row("Net cash from financing activities", c["financing_total"], g("financing_total"), "subtotal"),
        ]},
        {"title": "Cash reconciliation", "rows": [
            row("Net increase / (decrease) in cash", c["change"], g("change"), "subtotal"),
            row("Cash and bank at the start", c["opening"], g("opening")),
            row("Cash and bank at the end", c["closing"], g("closing"), "total"),
        ]},
    ]
    ok = c["closing"] == c["closing_books"]
    if c["noncash"]:
        sections.append({"title": "Non-cash transactions (not included above)", "rows": [
            row(label, amount, indent=1) for label, amount in c["noncash"]]})
    notes = ["Indirect method: starts from profit and adjusts for money not yet received or paid, so you can see why "
             "profit and cash are different.",
             "Moving money between cash and the bank is not counted: it stays in the business."]
    notes.insert(0, "Reconciled: the closing figure agrees with the cash and bank accounts in the books." if ok
                 else f"Warning: the closing figure differs from the books by {f2(c['closing'] - c['closing_books']):,}.")
    return {"key": "cash", "title": "Statement of Cash Flows", "subtitle": "Cash flow statement", "sections": sections,
            "notes": notes, "check": {"balanced": ok, "difference": f2(c["closing"] - c["closing_books"])},
            "headline": {"label": "Net change in cash", "amount": f2(c["change"])}}


# ---------------------------------------------------------------- sales report

async def _sales_overview(db, org_id, s: date, e: date) -> dict:
    sign = case((Sale.status == "refunded", -1), else_=1)
    r = (await db.execute(select(
        func.count().filter(Sale.status == "completed"),
        func.coalesce(func.sum(case((Sale.status == "completed", Sale.subtotal_cents), else_=0)), 0),
        func.coalesce(func.sum(case((Sale.status == "completed", Sale.discount_cents), else_=0)), 0),
        func.coalesce(func.sum(case((Sale.status == "refunded", Sale.total_cents), else_=0)), 0),
        func.coalesce(func.sum(case((Sale.status == "completed", Sale.total_cents), else_=0)), 0),
        func.coalesce(func.sum(case((Sale.status == "completed", Sale.total_cents - Sale.amount_paid_cents), else_=0)), 0),
    ).where(Sale.organization_id == org_id, Sale.sale_date >= s, Sale.sale_date <= e,
            Sale.status.in_(("completed", "refunded"))))).one()
    units = await db.scalar(select(func.coalesce(func.sum(SaleItem.quantity * sign), 0)).join(Sale, Sale.id == SaleItem.sale_id)
                            .where(Sale.organization_id == org_id, Sale.sale_date >= s, Sale.sale_date <= e,
                                   Sale.status.in_(("completed", "refunded"))))
    n = int(r[0] or 0)
    total = Decimal(r[4] or 0) / 100
    return {"n": n, "gross": Decimal(r[1] or 0) / 100, "disc": Decimal(r[2] or 0) / 100, "returns": Decimal(r[3] or 0) / 100,
            "net": total - Decimal(r[3] or 0) / 100, "avg": (total / n) if n else D0, "units": int(units or 0),
            "credit": Decimal(r[5] or 0) / 100}


async def sales_report(db, org_id, start, end, cmp) -> dict:
    c = await _sales_overview(db, org_id, start, end)
    p = await _sales_overview(db, org_id, *cmp) if cmp else None
    g = (lambda k: p[k]) if p else (lambda k: None)
    sale_in = and_(Sale.organization_id == org_id, Sale.sale_date >= start, Sale.sale_date <= end, Sale.status == "completed")
    # How sales were paid: money received with the sale (payments on the sale day), and what was left owed.
    methods = (await db.execute(
        select(Payment.method, func.sum(PaymentAllocation.amount_cents))
        .join(Payment, Payment.id == PaymentAllocation.payment_id)
        .join(Sale, and_(PaymentAllocation.reference_type == "sale", PaymentAllocation.reference_id == Sale.id))
        .where(sale_in, Payment.payment_date == Sale.sale_date)
        .group_by(Payment.method))).all()
    names = {"cash": "Cash", "mobile_money": "Mobile money", "bank": "Bank transfer", "card": "Card", "other": "Other"}
    paid_at_sale = sum((Decimal(v or 0) / 100 for _m, v in methods), D0)
    pay_rows = [row(names.get(m, m.title()), Decimal(v or 0) / 100, indent=1) for m, v in sorted(methods, key=lambda x: -(x[1] or 0))]
    unpaid_at_sale = c["net"] + c["returns"] - paid_at_sale  # completed sales total minus what was paid on the day
    pay_rows.append(row("On credit (not paid when sold)", unpaid_at_sale, indent=1,
                        explain="Sold now, paid later. Counted as sales, but not as money received."))
    item_rev = SaleItem.quantity * SaleItem.unit_price_cents
    top = (await db.execute(
        select(SaleItem.product_name, func.sum(SaleItem.quantity), func.sum(item_rev))
        .join(Sale, Sale.id == SaleItem.sale_id).where(sale_in)
        .group_by(SaleItem.product_name).order_by(func.sum(item_rev).desc()).limit(15))).all()
    cats = (await db.execute(
        select(func.coalesce(ProductCategory.name, "No category"), func.sum(item_rev))
        .join(Sale, Sale.id == SaleItem.sale_id).join(Product, Product.id == SaleItem.product_id)
        .outerjoin(ProductCategory, ProductCategory.id == Product.category_id).where(sale_in)
        .group_by(ProductCategory.name).order_by(func.sum(item_rev).desc()).limit(15))).all()
    custs = (await db.execute(
        select(func.coalesce(Customer.name, "Walk-in customers"), func.count(), func.sum(Sale.total_cents))
        .select_from(Sale).outerjoin(Customer, Customer.id == Sale.customer_id).where(sale_in)
        .group_by(Customer.name).order_by(func.sum(Sale.total_cents).desc()).limit(10))).all()
    staff = (await db.execute(
        select(func.coalesce(User.full_name, "Unknown"), func.count(), func.sum(Sale.total_cents))
        .select_from(Sale).outerjoin(User, User.id == Sale.created_by).where(sale_in)
        .group_by(User.full_name).order_by(func.sum(Sale.total_cents).desc()).limit(10))).all()
    register = (await db.execute(
        select(Sale.id, Sale.sale_date, func.coalesce(Sale.invoice_number, Sale.receipt_number, Sale.reference),
               Customer.name, Sale.total_cents, Sale.amount_paid_cents, Sale.payment_status)
        .select_from(Sale).outerjoin(Customer, Customer.id == Sale.customer_id).where(sale_in)
        .order_by(Sale.sale_date.desc(), Sale.created_at.desc()).limit(200))).all()
    sections = [
        {"title": "Sales overview", "rows": [
            row("Gross sales (before discounts)", c["gross"], g("gross")),
            row("Less: discounts", -c["disc"], -p["disc"] if p else None, indent=1),
            row("Less: returns and refunds", -c["returns"], -p["returns"] if p else None, indent=1),
            row("Net sales", c["net"], g("net"), "subtotal"),
            row("Number of sales", c["n"], g("n"), "count"),
            row("Average sale", c["avg"], g("avg")),
            row("Units sold", c["units"], g("units"), "count"),
        ]},
        {"title": "How sales were paid", "rows": pay_rows + [
            row("Customer payments for earlier credit sales are in the cash flow statement, not here.", kind="note")]},
        {"title": "Top-selling products", "columns": ["Product", "Units", "Sales"], "table": [
            [n, int(q or 0), f2(Decimal(v or 0) / 100)] for n, q, v in top]},
        {"title": "Sales by category", "columns": ["Category", "Sales", "Share"], "table": [
            [n, f2(Decimal(v or 0) / 100), _pct(Decimal(v or 0) / 100, c["gross"]) or 0] for n, v in cats]},
        {"title": "Sales by customer", "columns": ["Customer", "Sales count", "Sales"], "table": [
            [n, int(k), f2(Decimal(v or 0) / 100)] for n, k, v in custs]},
        {"title": "Sales by staff member", "columns": ["Recorded by", "Sales count", "Sales"], "table": [
            [n, int(k), f2(Decimal(v or 0) / 100)] for n, k, v in staff]},
        {"title": "Sales register" + (" (latest 200)" if c["n"] > 200 else ""),
         "columns": ["Date", "Number", "Customer", "Amount", "Paid", "Status"], "table": [
            [d.isoformat(), ref or "", cn or "Walk-in", f2(Decimal(t) / 100), f2(Decimal(pa) / 100),
             {"paid": "Paid", "partial": "Part paid", "unpaid": "Unpaid"}.get(st, st)]
            for _id, d, ref, cn, t, pa, st in register],
         "links": [str(i) for i, *_ in register]},
    ]
    return {"key": "sales", "title": "Sales Performance Report", "subtitle": "Sales summary", "sections": sections,
            "notes": ["Sales are counted on the day they are made. Credit sales are shown separately from money received."],
            "headline": {"label": "Net sales", "amount": f2(c["net"])}}


# ---------------------------------------------------------------- expenditure report

async def _exp_overview(db, org_id, s, e) -> dict:
    r = (await db.execute(select(func.count(), func.coalesce(func.sum(Expense.amount_cents), 0),
                                 func.coalesce(func.sum(Expense.amount_paid_cents), 0))
                          .where(Expense.organization_id == org_id, Expense.incurred_at >= s, Expense.incurred_at <= e))).one()
    cash_paid = await db.scalar(
        select(func.coalesce(func.sum(PaymentAllocation.amount_cents), 0)).join(Payment, Payment.id == PaymentAllocation.payment_id)
        .where(Payment.organization_id == org_id, PaymentAllocation.reference_type == "expense",
               Payment.payment_date >= s, Payment.payment_date <= e))
    total, paid = Decimal(r[1] or 0) / 100, Decimal(r[2] or 0) / 100
    return {"n": int(r[0] or 0), "total": total, "paid": paid, "unpaid": total - paid, "cash": Decimal(cash_paid or 0) / 100}


async def expense_report(db, org_id, start, end, cmp) -> dict:
    c = await _exp_overview(db, org_id, start, end)
    p = await _exp_overview(db, org_id, *cmp) if cmp else None
    g = (lambda k: p[k]) if p else (lambda k: None)
    within = and_(Expense.organization_id == org_id, Expense.incurred_at >= start, Expense.incurred_at <= end)
    by_cat = (await db.execute(
        select(func.coalesce(ExpenseCategory.name, "Other"), func.count(), func.sum(Expense.amount_cents))
        .select_from(Expense).outerjoin(ExpenseCategory, ExpenseCategory.id == Expense.category_id).where(within)
        .group_by(ExpenseCategory.name).order_by(func.sum(Expense.amount_cents).desc()))).all()
    prev_cat = {}
    if cmp:
        prev_cat = dict((await db.execute(
            select(func.coalesce(ExpenseCategory.name, "Other"), func.sum(Expense.amount_cents))
            .select_from(Expense).outerjoin(ExpenseCategory, ExpenseCategory.id == Expense.category_id)
            .where(Expense.organization_id == org_id, Expense.incurred_at >= cmp[0], Expense.incurred_at <= cmp[1])
            .group_by(ExpenseCategory.name))).all())
    payees = (await db.execute(
        select(func.coalesce(Supplier.name, "No supplier named"), func.count(), func.sum(Expense.amount_cents))
        .select_from(Expense).outerjoin(Supplier, Supplier.id == Expense.supplier_id).where(within)
        .group_by(Supplier.name).order_by(func.sum(Expense.amount_cents).desc()).limit(15))).all()
    register = (await db.execute(
        select(Expense.id, Expense.incurred_at, Expense.reference, Expense.description, ExpenseCategory.name, Supplier.name,
               Expense.amount_cents, Expense.amount_paid_cents, Expense.due_date)
        .select_from(Expense).outerjoin(ExpenseCategory, ExpenseCategory.id == Expense.category_id)
        .outerjoin(Supplier, Supplier.id == Expense.supplier_id).where(within)
        .order_by(Expense.incurred_at.desc(), Expense.created_at.desc()).limit(300))).all()
    cat_rows = [row(n, Decimal(v or 0) / 100, (Decimal(prev_cat.get(n) or 0) / 100) if cmp else None, indent=1,
                    note=f"{_pct(Decimal(v or 0) / 100, c['total']) or 0:.1f}% of total") for n, _k, v in by_cat]
    sections = [
        {"title": "Overview", "rows": [
            row("Total expenses recognised", c["total"], g("total"), "subtotal"),
            row("Number of expenses", c["n"], g("n"), "count"),
            row("Already paid", c["paid"], g("paid"), indent=1),
            row("Not paid yet (owed)", c["unpaid"], g("unpaid"), indent=1,
                explain="Still counted as an expense of this period, and shown in Payables until paid."),
            row("Cash actually paid for expenses in this period", c["cash"], g("cash"),
                explain="Can differ from the total: it includes paying older bills and leaves out bills not yet paid."),
        ]},
        {"title": "Expenses by category", "rows": cat_rows + [row("Total", c["total"], g("total"), "total")]},
        {"title": "By supplier or payee", "columns": ["Paid to", "Count", "Amount"], "table": [
            [n, int(k), f2(Decimal(v or 0) / 100)] for n, k, v in payees]},
        {"title": "Expense register" + (" (latest 300)" if c["n"] > 300 else ""),
         "columns": ["Date", "Number", "Description", "Category", "Paid to", "Amount", "Paid", "Due"], "table": [
            [d.isoformat(), ref or "", desc or "", cat or "", sup or "", f2(Decimal(a) / 100), f2(Decimal(pa) / 100),
             due.isoformat() if due and pa < a else ""]
            for _id, d, ref, desc, cat, sup, a, pa, due in register]},
    ]
    return {"key": "expenses", "title": "Expenditure Report", "subtitle": "Expense summary", "sections": sections,
            "notes": ["Expenses count in the period they were incurred, paid or not. Budgets are not set up, so there is no "
                      "budget-versus-actual comparison yet."],
            "headline": {"label": "Total expenses", "amount": f2(c["total"])}}


# ---------------------------------------------------------------- drill-down

async def account_activity(db, org_id, code: str, start: date, end: date, limit: int = 500) -> dict:
    acct = await db.scalar(select(Account).where(Account.organization_id == org_id, Account.account_code == code))
    if acct is None:
        return {"code": code, "name": None, "lines": []}
    rows = (await db.execute(
        select(JournalEntry.entry_date, JournalEntry.entry_number, JournalEntry.description, JournalEntry.source_type,
               JournalEntry.source_id, JournalLine.debit, JournalLine.credit)
        .join(JournalEntry, JournalEntry.id == JournalLine.journal_entry_id)
        .where(JournalLine.account_id == acct.id, JournalEntry.organization_id == org_id, JournalEntry.status == "posted",
               JournalEntry.entry_date >= start, JournalEntry.entry_date <= end)
        .order_by(JournalEntry.entry_date.desc(), JournalEntry.entry_number.desc()).limit(limit))).all()
    total = await db.scalar(select(func.count()).select_from(JournalLine).join(JournalEntry, JournalEntry.id == JournalLine.journal_entry_id)
                            .where(JournalLine.account_id == acct.id, JournalEntry.status == "posted",
                                   JournalEntry.entry_date >= start, JournalEntry.entry_date <= end))
    return {"code": code, "name": acct.name, "total": int(total or 0), "lines": [
        {"date": d.isoformat(), "entry": n, "description": desc, "source_type": st, "source_id": str(sid) if sid else None,
         "debit": f2(dr), "credit": f2(cr)} for d, n, desc, st, sid, dr, cr in rows]}


BUILDERS = {"income": income_statement, "balance": balance_sheet, "cash": cash_flow, "sales": sales_report, "expenses": expense_report}


async def build(db: AsyncSession, org: Organization, kind: str, start: date, end: date,
                cmp: tuple[date, date] | None, today: date, period_label: str) -> dict:
    doc = await BUILDERS[kind](db, org.id, start, end, cmp)
    return {**doc, "business": business_header(org), "currency": (org.currency or "").upper(),
            "exponent": int(org.currency_exponent if org.currency_exponent is not None else 2),
            "period": {"from": start.isoformat(), "to": end.isoformat(), "label": period_label},
            "compare": {"from": cmp[0].isoformat(), "to": cmp[1].isoformat()} if cmp else None,
            "basis": "Accrual basis", "provisional": end >= today,
            "generated_at": datetime.utcnow().isoformat() + "Z"}
