"""Business Health: gather the real figures (ledger, invoices, bills, stock) and judge them with health_rules.

Everything comes from posted records: the double-entry ledger for profit and cash, invoices and
bills (with their due dates) for what is owed, and product records for stock. Figures are "as of"
a date: today's assessment is provisional (more sales may come in today); a day's assessment is
saved and finalised the next day, so the owner can see how health changed over time.
"""
from __future__ import annotations

import uuid
from datetime import date, datetime, timedelta
from decimal import Decimal

from sqlalchemy import and_, case, func, literal, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.accounting import Account, JournalEntry, JournalLine
from app.models.expenses import Expense
from app.models.health import BusinessTargets, HealthSnapshot
from app.models.organization import Organization
from app.models.payments import Payment
from app.models.product import Product
from app.models.purchases import Purchase
from app.models.sales import Sale, SaleItem
from app.services import health_rules as R

CASH_CODES = ("1000", "1010")
PL_TYPES = ("revenue", "other_income", "cost_of_goods_sold", "expense", "other_expense")
D0 = Decimal(0)


def money_formatter(org: Organization):
    cur = (org.currency or "").upper()
    exp = int(org.currency_exponent if org.currency_exponent is not None else 2)

    def money(v: float) -> str:
        v = float(v or 0)
        sign = "−" if v < 0 else ""
        return f"{sign}{cur} {abs(v):,.{exp}f}".strip()
    return money


async def targets_for(db: AsyncSession, org_id: uuid.UUID) -> BusinessTargets:
    t = await db.get(BusinessTargets, org_id)
    return t or BusinessTargets(organization_id=org_id, net_margin_target=None, gross_margin_target=None,
                                cash_buffer_days=30, supplier_terms_days=30)


def _f(v) -> float:
    return float(round(Decimal(v or 0), 2))


async def _pl_by_account(db, org_id, as_of: date) -> list[tuple]:
    """(code, name, type, cur30, prev30, last90) as debit-minus-credit amounts."""
    d = JournalEntry.entry_date
    net = func.coalesce(JournalLine.debit, 0) - func.coalesce(JournalLine.credit, 0)
    cur_s, prev_s, long_s = as_of - timedelta(days=29), as_of - timedelta(days=59), as_of - timedelta(days=89)
    rows = (await db.execute(
        select(Account.account_code, Account.name, Account.account_type,
               func.sum(case((d >= cur_s, net), else_=0)),
               func.sum(case((and_(d >= prev_s, d < cur_s), net), else_=0)),
               func.sum(net))
        .select_from(JournalLine)
        .join(JournalEntry, JournalEntry.id == JournalLine.journal_entry_id)
        .join(Account, Account.id == JournalLine.account_id)
        .where(JournalEntry.organization_id == org_id, Account.organization_id == org_id,
               JournalEntry.status == "posted", d >= long_s, d <= as_of, Account.account_type.in_(PL_TYPES))
        .group_by(Account.account_code, Account.name, Account.account_type))).all()
    return rows


def _period(rows, idx: int, active_days: int) -> R.Period:
    rev = cogs = exp = other = D0
    for code, _name, kind, *vals in rows:
        v = Decimal(vals[idx] or 0)
        if kind == "revenue":
            rev += -v
        elif kind == "cost_of_goods_sold":
            cogs += v
        elif kind == "expense":
            exp += v
        elif kind == "other_income":
            other += -v
        elif kind == "other_expense":
            other -= v
    return R.Period(_f(rev), _f(cogs), _f(exp), _f(other), active_days)


async def _active_days(db, org_id, start: date, end: date) -> int:
    return int(await db.scalar(
        select(func.count(func.distinct(JournalEntry.entry_date)))
        .select_from(JournalEntry).join(JournalLine, JournalLine.journal_entry_id == JournalEntry.id)
        .join(Account, Account.id == JournalLine.account_id)
        .where(JournalEntry.organization_id == org_id, JournalEntry.status == "posted",
               JournalEntry.entry_date >= start, JournalEntry.entry_date <= end,
               Account.account_type.in_(PL_TYPES))) or 0)


async def _cash(db, org_id, as_of: date) -> dict:
    d = JournalEntry.entry_date
    cash_line = func.sum(func.coalesce(JournalLine.debit, 0) - func.coalesce(JournalLine.credit, 0))
    base = (select(cash_line).select_from(JournalLine)
            .join(JournalEntry, JournalEntry.id == JournalLine.journal_entry_id)
            .join(Account, Account.id == JournalLine.account_id)
            .where(JournalEntry.organization_id == org_id, Account.organization_id == org_id,
                   JournalEntry.status == "posted", Account.account_code.in_(CASH_CODES)))
    balance = await db.scalar(base.where(d <= as_of))
    any_cash = await db.scalar(select(func.count()).select_from(base.where(d <= as_of).subquery()))
    # Change in cash per entry (moves between cash and bank net to zero, so they are not counted as in or out).
    per_entry = (select(JournalEntry.id.label("eid"), d.label("day"), cash_line.label("chg"))
                 .select_from(JournalLine)
                 .join(JournalEntry, JournalEntry.id == JournalLine.journal_entry_id)
                 .join(Account, Account.id == JournalLine.account_id)
                 .where(JournalEntry.organization_id == org_id, Account.organization_id == org_id,
                        JournalEntry.status == "posted", Account.account_code.in_(CASH_CODES),
                        d >= as_of - timedelta(days=89), d <= as_of)
                 .group_by(JournalEntry.id, d).subquery())
    cur_s, prev_s = as_of - timedelta(days=29), as_of - timedelta(days=59)
    r = (await db.execute(select(
        func.sum(case((and_(per_entry.c.day >= cur_s, per_entry.c.chg > 0), per_entry.c.chg), else_=0)),
        func.sum(case((and_(per_entry.c.day >= cur_s, per_entry.c.chg < 0), -per_entry.c.chg), else_=0)),
        func.sum(case((and_(per_entry.c.day >= prev_s, per_entry.c.day < cur_s, per_entry.c.chg > 0), per_entry.c.chg), else_=0)),
        func.sum(case((and_(per_entry.c.day >= prev_s, per_entry.c.day < cur_s, per_entry.c.chg < 0), -per_entry.c.chg), else_=0)),
        func.sum(per_entry.c.chg),
        func.count(func.distinct(per_entry.c.day)),
    ))).one()
    return {"cash": _f(balance), "has": bool(any_cash), "in_30": _f(r[0]), "out_30": _f(r[1]),
            "in_prev": _f(r[2]), "out_prev": _f(r[3]), "net_90": _f(r[4]), "days": int(r[5] or 0)}


async def _receivables(db, org_id, as_of: date) -> dict:
    owed = Sale.total_cents - Sale.amount_paid_cents
    due = func.coalesce(Sale.due_date, Sale.sale_date)
    late = literal(as_of) - due
    r = (await db.execute(select(
        func.coalesce(func.sum(owed), 0),
        func.coalesce(func.sum(case((due < as_of, owed), else_=0)), 0),
        func.coalesce(func.sum(case((and_(due >= as_of, due <= as_of + timedelta(days=7)), owed), else_=0)), 0),
        func.coalesce(func.sum(case((and_(late >= 1, late <= 30), owed), else_=0)), 0),
        func.coalesce(func.sum(case((and_(late >= 31, late <= 60), owed), else_=0)), 0),
        func.coalesce(func.sum(case((and_(late >= 61, late <= 90), owed), else_=0)), 0),
        func.coalesce(func.sum(case((late > 90, owed), else_=0)), 0),
        func.max(case((due < as_of, late), else_=None)),
    ).where(Sale.organization_id == org_id, Sale.status == "completed", Sale.total_cents > Sale.amount_paid_cents,
            Sale.sale_date <= as_of))).one()
    c = lambda v: float(v or 0) / 100
    collected = await db.scalar(select(func.coalesce(func.sum(Payment.amount_cents), 0)).where(
        Payment.organization_id == org_id, Payment.direction == "in", Payment.customer_id.is_not(None),
        Payment.payment_date >= as_of - timedelta(days=29), Payment.payment_date <= as_of))
    invoiced = await db.scalar(select(func.coalesce(func.sum(Sale.total_cents), 0)).where(
        Sale.organization_id == org_id, Sale.status == "completed", Sale.invoice_number.is_not(None),
        Sale.sale_date >= as_of - timedelta(days=29), Sale.sale_date <= as_of))
    return {"total": c(r[0]), "overdue": c(r[1]), "due_7": c(r[2]),
            "aging": {"1–30 days": c(r[3]), "31–60 days": c(r[4]), "61–90 days": c(r[5]), "over 90 days": c(r[6])},
            "oldest": int(r[7] or 0), "collected_30": c(collected), "invoiced_30": c(invoiced)}


async def _payables(db, org_id, as_of: date, terms: int) -> dict:
    def sums(owed, due):
        return (func.coalesce(func.sum(owed), 0),
                func.coalesce(func.sum(case((due < as_of, owed), else_=0)), 0),
                func.coalesce(func.sum(case((due <= as_of + timedelta(days=7), owed), else_=0)), 0),
                func.coalesce(func.sum(case((due <= as_of + timedelta(days=30), owed), else_=0)), 0))
    p_owed = Purchase.total_cents - Purchase.amount_paid_cents
    p_due = func.coalesce(Purchase.due_date, Purchase.purchase_date + terms)
    e_owed = Expense.amount_cents - Expense.amount_paid_cents
    e_due = func.coalesce(Expense.due_date, Expense.incurred_at + terms)
    p = (await db.execute(select(*sums(p_owed, p_due)).where(
        Purchase.organization_id == org_id, Purchase.status == "received", Purchase.total_cents > Purchase.amount_paid_cents,
        Purchase.purchase_date <= as_of))).one()
    e = (await db.execute(select(*sums(e_owed, e_due)).where(
        Expense.organization_id == org_id, Expense.amount_cents > Expense.amount_paid_cents, Expense.incurred_at <= as_of))).one()
    v = [(float(p[i] or 0) + float(e[i] or 0)) / 100 for i in range(4)]
    return {"total": v[0], "overdue": v[1], "due_7": v[2], "due_30": v[3]}


async def _sales(db, org_id, as_of: date) -> dict:
    cur_s, prev_s = as_of - timedelta(days=29), as_of - timedelta(days=59)
    r = (await db.execute(select(
        func.count().filter(Sale.sale_date >= cur_s),
        func.count().filter(and_(Sale.sale_date >= prev_s, Sale.sale_date < cur_s)),
        func.coalesce(func.sum(case((Sale.sale_date >= cur_s, Sale.discount_cents), else_=0)), 0),
    ).where(Sale.organization_id == org_id, Sale.status == "completed", Sale.sale_date >= prev_s, Sale.sale_date <= as_of))).one()
    first = await db.scalar(select(func.min(Sale.sale_date)).where(Sale.organization_id == org_id, Sale.status == "completed"))
    # Weekly net sales from the ledger, last 8 full weeks ending today.
    wk = func.floor((literal(as_of) - JournalEntry.entry_date) / 7)
    weeks = dict((await db.execute(
        select(wk, func.sum(func.coalesce(JournalLine.credit, 0) - func.coalesce(JournalLine.debit, 0)))
        .select_from(JournalLine).join(JournalEntry, JournalEntry.id == JournalLine.journal_entry_id)
        .join(Account, Account.id == JournalLine.account_id)
        .where(JournalEntry.organization_id == org_id, JournalEntry.status == "posted", Account.account_type == "revenue",
               JournalEntry.entry_date > as_of - timedelta(days=56), JournalEntry.entry_date <= as_of)
        .group_by(wk))).all())
    history = (as_of - first).days + 1 if first else 0
    weekly = [_f(weeks.get(i, 0)) for i in range(min(8, history // 7))]
    return {"n": int(r[0] or 0), "n_prev": int(r[1] or 0), "discounts": float(r[2] or 0) / 100,
            "history": max(0, history), "weekly": weekly}


async def _stock(db, org_id, as_of: date) -> dict:
    active = Product.is_active.is_(True)
    c = (await db.execute(select(
        func.count(),
        func.count().filter(Product.stock_quantity <= 0),
        func.count().filter(and_(Product.stock_quantity > 0, Product.stock_quantity <= Product.reorder_level)),
        func.count().filter(Product.stock_quantity < 0),
    ).where(Product.organization_id == org_id, active))).one()
    sold30 = (select(SaleItem.product_id, func.sum(SaleItem.quantity).label("q"))
              .join(Sale, Sale.id == SaleItem.sale_id)
              .where(Sale.organization_id == org_id, Sale.status == "completed",
                     Sale.sale_date >= as_of - timedelta(days=29), Sale.sale_date <= as_of)
              .group_by(SaleItem.product_id).subquery())
    out_selling = [n for (n,) in (await db.execute(
        select(Product.name).join(sold30, sold30.c.product_id == Product.id)
        .where(Product.organization_id == org_id, active, Product.stock_quantity <= 0)
        .order_by(sold30.c.q.desc()).limit(50))).all()]
    sold60 = (select(SaleItem.product_id).join(Sale, Sale.id == SaleItem.sale_id)
              .where(Sale.organization_id == org_id, Sale.status == "completed",
                     Sale.sale_date >= as_of - timedelta(days=59), Sale.sale_date <= as_of).distinct())
    slow = (await db.execute(select(func.count(), func.coalesce(func.sum(Product.stock_quantity * Product.cost_price_cents), 0))
                             .where(Product.organization_id == org_id, active, Product.stock_quantity > 0,
                                    Product.created_at < datetime.combine(as_of - timedelta(days=60), datetime.min.time()),
                                    Product.id.not_in(sold60)))).one()
    # Stock value = what is on the shelf times its buying price (the same figure as the Stock page).
    inv = await db.scalar(select(func.coalesce(func.sum(Product.stock_quantity * Product.cost_price_cents), 0))
                          .where(Product.organization_id == org_id, active, Product.stock_quantity > 0))
    return {"active": int(c[0]), "out": int(c[1]), "low": int(c[2]), "negative": int(c[3]),
            "out_selling": out_selling, "slow_count": int(slow[0] or 0), "slow_value": float(slow[1] or 0) / 100,
            "value": float(inv or 0) / 100}


async def assess(db: AsyncSession, org: Organization, as_of: date, today: date) -> dict:
    money = money_formatter(org)
    t = await targets_for(db, org.id)
    tn = float(t.net_margin_target) if t.net_margin_target is not None else None
    tg = float(t.gross_margin_target) if t.gross_margin_target is not None else None

    pl = await _pl_by_account(db, org.id, as_of)
    act_cur = await _active_days(db, org.id, as_of - timedelta(days=29), as_of)
    act_prev = await _active_days(db, org.id, as_of - timedelta(days=59), as_of - timedelta(days=30))
    act_long = await _active_days(db, org.id, as_of - timedelta(days=89), as_of)
    cur, prev, longer = _period(pl, 0, act_cur), _period(pl, 1, act_prev), _period(pl, 2, act_long)
    # Last day money from sales reached the books: covers single sales and day totals alike.
    last_sale = await db.scalar(
        select(func.max(JournalEntry.entry_date))
        .select_from(JournalEntry).join(JournalLine, JournalLine.journal_entry_id == JournalEntry.id)
        .join(Account, Account.id == JournalLine.account_id)
        .where(JournalEntry.organization_id == org.id, JournalEntry.status == "posted", JournalEntry.entry_date <= as_of,
               Account.account_type == "revenue", JournalLine.credit > 0))
    cur.days_since_sale = (as_of - last_sale).days if last_sale else None
    start = as_of - timedelta(days=29)
    cur.window = f"{start.day} {start:%b} to {as_of.day} {as_of:%b %Y}"
    contributors = [(name.removesuffix(" Expense"), _f(c), _f(p)) for _code, name, kind, c, p, _l in pl
                    if kind in ("expense", "other_expense")]
    returns = sum(_f(c) for code, _n, kind, c, _p, _l in pl if kind == "revenue" and Decimal(c or 0) > 0)
    gross_sales = sum(-_f(c) for code, _n, kind, c, _p, _l in pl if kind == "revenue" and Decimal(c or 0) < 0)

    cash = await _cash(db, org.id, as_of)
    ar = await _receivables(db, org.id, as_of)
    ap = await _payables(db, org.id, as_of, int(t.supplier_terms_days))
    sales = await _sales(db, org.id, as_of)
    stock = await _stock(db, org.id, as_of)

    findings = [
        R.profitability(cur, prev, longer, contributors, tn, tg, money),
        R.cash_position(R.CashFacts(cash["cash"], cash["has"], ap["due_7"], ap["due_30"], ap["overdue"], ar["due_7"],
                                    cash["out_30"], cash["in_30"], cash["out_prev"], cash["in_prev"], cash["net_90"],
                                    cash["days"]), int(t.cash_buffer_days), money),
        R.sales_performance(cur.revenue, prev.revenue, sales["n"], sales["n_prev"], sales["weekly"], returns,
                            sales["discounts"], gross_sales, sales["history"], money,
                            cur.days_since_sale),
        R.debts(ar["total"], ar["overdue"], ar["aging"], ap["total"], ap["overdue"], ap["due_7"], cash["cash"],
                ar["collected_30"], ar["invoiced_30"], ar["oldest"], money),
        R.inventory(stock["active"], stock["out_selling"], stock["out"], stock["low"], stock["negative"],
                    stock["slow_value"], stock["slow_count"], stock["value"], cur.cogs, money),
    ]
    return {
        "as_of": as_of.isoformat(),
        "provisional": as_of >= today,
        "generated_at": datetime.utcnow().isoformat() + "Z",
        "overall": R.overall(findings),
        "dimensions": [f.out() for f in findings],
        "targets": {"net_margin": tn, "gross_margin": tg, "cash_buffer_days": int(t.cash_buffer_days),
                    "supplier_terms_days": int(t.supplier_terms_days)},
        "benchmarks": "No industry averages are built in, because reliable figures for each type of business in each "
                      "country are not available. BusinessIQ compares you with your own past and with your own targets.",
        "figures": {"revenue_30": cur.revenue, "net_profit_30": cur.net, "net_margin_30": cur.net_margin,
                    "cash": cash["cash"], "receivables": ar["total"], "payables": ap["total"]},
    }


async def save_snapshot(db: AsyncSession, org_id: uuid.UUID, report: dict, final: bool) -> None:
    statuses = {d["key"]: d["status"] for d in report["dimensions"]}
    stmt = insert(HealthSnapshot).values(
        id=uuid.uuid4(), organization_id=org_id, day=date.fromisoformat(report["as_of"]),
        overall=report["overall"]["status"], statuses=statuses, figures=report["figures"], final=final,
        updated_at=datetime.utcnow())
    stmt = stmt.on_conflict_do_update(
        index_elements=["organization_id", "day"],
        set_={"overall": stmt.excluded.overall, "statuses": stmt.excluded.statuses, "figures": stmt.excluded.figures,
              "final": stmt.excluded.final, "updated_at": stmt.excluded.updated_at},
        where=HealthSnapshot.final.is_(False))  # a finalised day is never rewritten
    await db.execute(stmt)
    await db.commit()


async def finalize_past(db: AsyncSession, org: Organization, today: date) -> int:
    """Finalise days before today that still only have a provisional assessment (at most the last 7)."""
    days = (await db.execute(select(HealthSnapshot.day).where(
        HealthSnapshot.organization_id == org.id, HealthSnapshot.final.is_(False), HealthSnapshot.day < today,
        HealthSnapshot.day >= today - timedelta(days=7)))).scalars().all()
    for d in days:
        await save_snapshot(db, org.id, await assess(db, org, d, today), final=True)
    return len(days)
