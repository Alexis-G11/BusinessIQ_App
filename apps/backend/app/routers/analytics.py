import asyncio
import logging
"""Live business dashboard and alerts.

Every financial figure comes from posted journal entries (the books) or from
the operational records that created them, never from client-side sums. The app
re-requests the dashboard after each sale, payment, expense or purchase and
polls it in the background, so the numbers stay current.
"""
import uuid
from collections import defaultdict
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import Date, Numeric, and_, case, cast, func, or_, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.database import POOL_CAPACITY, AsyncSessionLocal, engine, get_db
from app.models.accounting import Account, JournalEntry, JournalLine
from app.models.customer import Customer
from app.models.organization import Organization
from app.models.payments import Payment
from app.models.product import Product, ProductCategory
from app.models.sales import Sale, SaleItem
from app.permissions import OrgContext, require_permission
from app.services.analytics import (
    build_insights,
    days_of_cover,
    pct_change,
    safe_ratio,
    suggested_reorder_quantity,
)

from app.services.forecasting import detect_anomalies, forecast_daily

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/api/v1/analytics", tags=["analytics"])

PL_TYPES = ("revenue", "other_income", "cost_of_goods_sold", "expense", "other_expense")
BALANCE_CODES = {"1000": "cash", "1010": "bank", "1100": "receivables", "1200": "inventory", "2000": "payables"}


def _money(value) -> float:
    return float(round(Decimal(value or 0), 2))


def _cents(value) -> float:
    return float(round(Decimal(int(value or 0)) / 100, 2))


async def business_today(db: AsyncSession, organization_id: uuid.UUID) -> date:
    org = await db.get(Organization, organization_id)
    tz = ZoneInfo((org.timezone if org else None) or "UTC")
    return datetime.now(tz).date()


async def _daily_pl(db: AsyncSession, org_id: uuid.UUID, start: date, end: date) -> dict[date, dict[str, Decimal]]:
    """Per-day revenue / cogs / expenses from posted journal lines."""
    rows = (
        await db.execute(
            select(
                JournalEntry.entry_date,
                Account.account_type,
                func.coalesce(func.sum(JournalLine.debit), 0),
                func.coalesce(func.sum(JournalLine.credit), 0),
            )
            .select_from(JournalLine)
            .join(JournalEntry, JournalEntry.id == JournalLine.journal_entry_id)
            .join(Account, Account.id == JournalLine.account_id)
            .where(
                JournalEntry.organization_id == org_id,
                Account.organization_id == org_id,
                JournalEntry.status == "posted",
                JournalEntry.entry_date >= start,
                JournalEntry.entry_date <= end,
                Account.account_type.in_(PL_TYPES),
            )
            .group_by(JournalEntry.entry_date, Account.account_type)
        )
    ).all()
    days: dict[date, dict[str, Decimal]] = defaultdict(lambda: defaultdict(Decimal))
    for day, account_type, debit, credit in rows:
        debit, credit = Decimal(debit), Decimal(credit)
        bucket = days[day]
        if account_type in ("revenue", "other_income"):
            bucket["revenue" if account_type == "revenue" else "other_income"] += credit - debit
        elif account_type == "cost_of_goods_sold":
            bucket["cogs"] += debit - credit
        else:
            bucket["expenses"] += debit - credit
    return days


def _totals(days: dict[date, dict[str, Decimal]], start: date, end: date) -> dict[str, Decimal]:
    total: dict[str, Decimal] = defaultdict(Decimal)
    for day, values in days.items():
        if start <= day <= end:
            for key, value in values.items():
                total[key] += value
    revenue = total["revenue"]
    gross = revenue - total["cogs"]
    net = gross - total["expenses"] + total["other_income"]
    return {
        "revenue": revenue,
        "cogs": total["cogs"],
        "gross_profit": gross,
        "expenses": total["expenses"],
        "other_income": total["other_income"],
        "net_profit": net,
    }


async def _balances(db: AsyncSession, org_id: uuid.UUID, as_of: date) -> dict[str, float]:
    rows = (
        await db.execute(
            select(
                Account.account_code,
                func.coalesce(func.sum(JournalLine.debit), 0) - func.coalesce(func.sum(JournalLine.credit), 0),
            )
            .select_from(JournalLine)
            .join(JournalEntry, JournalEntry.id == JournalLine.journal_entry_id)
            .join(Account, Account.id == JournalLine.account_id)
            .where(
                JournalEntry.organization_id == org_id,
                Account.organization_id == org_id,
                JournalEntry.status == "posted",
                JournalEntry.entry_date <= as_of,
                Account.account_code.in_(list(BALANCE_CODES)),
            )
            .group_by(Account.account_code)
        )
    ).all()
    out = {name: 0.0 for name in BALANCE_CODES.values()}
    for code, net_debit in rows:
        value = Decimal(net_debit or 0)
        if code == "2000":
            value = -value  # liability: credit balance shown as a positive amount owed
        out[BALANCE_CODES[code]] = _money(value)
    return out


async def _velocity(db: AsyncSession, org_id: uuid.UUID, since: date, product_ids: list[uuid.UUID] | None = None):
    """Units sold per product per day since `since` (completed sales only)."""
    stmt = (
        select(SaleItem.product_id, func.coalesce(func.sum(_signed_qty()), 0))
        .join(Sale, Sale.id == SaleItem.sale_id)
        .where(Sale.organization_id == org_id, _COUNTED, Sale.sale_date >= since)
        .group_by(SaleItem.product_id)
    )
    if product_ids is not None:
        if not product_ids:
            return {}
        stmt = stmt.where(SaleItem.product_id.in_(product_ids))
    return {pid: int(qty) for pid, qty in (await db.execute(stmt)).all()}


async def stock_alerts(db: AsyncSession, org_id: uuid.UUID, today: date, limit: int = 100) -> dict:
    """Low / out-of-stock products and fast sellers about to run out.

    All filtering happens in the database (3 small queries), so this stays fast
    for catalogues of any size and over slow links to the database.
    """
    window = 30
    since = today - timedelta(days=window - 1)
    week_since = today - timedelta(days=6)
    # Sales pace = the faster of the 30-day and the 7-day average, so a product
    # whose sales are speeding up is warned about in time (stress test:
    # recall 88% -> 97% at the same precision; docs/ENGINE_AUDIT.md).
    sold = (
        select(
            SaleItem.product_id.label("product_id"),
            func.sum(_signed_qty()).label("units"),
            func.sum(case((Sale.sale_date >= week_since, _signed_qty()), else_=0)).label("units7"),
        )
        .join(Sale, Sale.id == SaleItem.sale_id)
        .where(Sale.organization_id == org_id, _COUNTED, Sale.sale_date >= since)
        .group_by(SaleItem.product_id)
        .subquery()
    )
    units = func.coalesce(sold.c.units, 0)
    units7 = func.coalesce(sold.c.units7, 0)

    low = (
        await db.execute(
            select(Product, units, units7)
            .outerjoin(sold, sold.c.product_id == Product.id)
            .where(
                Product.organization_id == org_id,
                Product.is_active.is_(True),
                Product.stock_quantity <= Product.reorder_level,
            )
            .order_by(Product.stock_quantity, Product.name)
            .limit(limit)
        )
    ).all()
    low_rows = [p for p, _, _ in low]
    low_velocity = {p.id: (int(u or 0), int(u7 or 0)) for p, u, u7 in low}

    # Above the reorder level but fewer than 7 days of stock at the current pace:
    # stock / max(units/30, units7/7) < 7  <=>  stock*30 < 7*units  OR  stock < units7
    pace = func.greatest(sold.c.units * 1.0 / window, units7 * 1.0 / 7)
    risk_q = (
        await db.execute(
            select(Product, sold.c.units, units7, func.count().over())
            .join(sold, sold.c.product_id == Product.id)
            .where(
                Product.organization_id == org_id,
                Product.is_active.is_(True),
                Product.stock_quantity > Product.reorder_level,
                sold.c.units > 0,
                or_(Product.stock_quantity * window < 7 * sold.c.units, Product.stock_quantity < units7),
            )
            .order_by(Product.stock_quantity * 1.0 / pace)
            .limit(limit)
        )
    ).all()
    risk_rows = [p for p, _, _, _ in risk_q]
    moving = {p.id: (int(u or 0), int(u7 or 0)) for p, u, u7, _ in risk_q}
    risk_total = int(risk_q[0][3]) if risk_q else 0

    def item(product: Product, units: tuple[int, int], severity: str) -> dict:
        units_30d, units_7d = units
        avg = max(units_30d / window, units_7d / 7)
        return {
            "product_id": str(product.id),
            "name": product.name,
            "sku": product.sku,
            "barcode": product.barcode,
            "unit": product.unit,
            "stock": int(product.stock_quantity or 0),
            "reorder_level": int(product.reorder_level or 0),
            "units_sold_30d": units_30d,
            "units_sold_7d": units_7d,
            "avg_daily_units": round(avg, 2),
            "days_of_cover": days_of_cover(int(product.stock_quantity or 0), avg),
            "suggested_reorder": suggested_reorder_quantity(
                int(product.stock_quantity or 0), int(product.reorder_level or 0), avg
            ),
            "cost_price": _cents(product.cost_price_cents),
            "severity": severity,
        }

    items = []
    for p in low_rows:
        severity = "out_of_stock" if (p.stock_quantity or 0) <= 0 else "low_stock"
        items.append(item(p, low_velocity.get(p.id, (0, 0)), severity))
    risk = []
    for p in risk_rows:
        entry = item(p, moving.get(p.id, (0, 0)), "stockout_risk")
        if entry["days_of_cover"] is not None and entry["days_of_cover"] < 7:
            risk.append(entry)
    risk.sort(key=lambda e: e["days_of_cover"] or 0)
    risk_count = max(risk_total, len(risk))

    counts = (
        await db.execute(
            select(
                func.count().filter(Product.stock_quantity <= 0),
                func.count().filter(Product.stock_quantity <= Product.reorder_level),
            ).where(Product.organization_id == org_id, Product.is_active.is_(True))
        )
    ).one()
    return {
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "window_days": window,
        "out_of_stock_count": int(counts[0] or 0),
        "low_stock_count": int(counts[1] or 0),
        "stockout_risk_count": risk_count,
        "items": items + risk[: max(0, limit - len(items))],
    }


@router.get("/alerts")
async def alerts(
    limit: int = Query(default=100, ge=1, le=500),
    ctx: OrgContext = Depends(require_permission("inventory.view")),
    db: AsyncSession = Depends(get_db),
):
    """Products that are out of stock, below their reorder level, or about to run out."""
    today = await business_today(db, ctx.organization_id)
    return await stock_alerts(db, ctx.organization_id, today, limit)


@router.get("/dashboard")
async def dashboard(
    days: int = Query(default=30, ge=7, le=365),
    from_date: date | None = Query(default=None, alias="from"),
    to_date: date | None = Query(default=None, alias="to"),
    category_id: uuid.UUID | None = None,
    granularity: str = Query(default="auto", pattern="^(auto|day|week|month)$"),
    ctx: OrgContext = Depends(require_permission("reports.view")),
    db: AsyncSession = Depends(get_db),
):
    """Dashboard for a period: `days` back from today, or an explicit from/to range.

    `category_id` narrows the sales visuals (revenue, gross profit, trend, rankings)
    to one product category; cash, expenses and balances stay business-wide.
    """
    return await build_dashboard(
        db, ctx, days, start=from_date, end=to_date, category_id=category_id, granularity=granularity,
        release_connection=True,
    )


MAX_RANGE_DAYS = 731
FANOUT_CONCURRENCY = 6     # connections one dashboard may use at once
QUERY_TIMEOUT_SECONDS = 45
# Connections all dashboards in this worker may use at once. The rest of the pool stays
# free for everything else (sales, lists, sign-in), so a rush of people opening the
# dashboard queues for a moment instead of starving the app and timing out.
_FANOUT_SHARED = asyncio.Semaphore(max(2, POOL_CAPACITY - 5))


_READ_ENGINE = engine.execution_options(isolation_level="AUTOCOMMIT")


class _Fanout:
    """Run independent read-only queries concurrently, each in its own session.

    When the database is far away (e.g. a laptop talking to a cloud region), each
    query costs a network round trip; overlapping them turns ~25 sequential trips
    into a handful. Started tasks are always awaited or cancelled with the request.
    """

    def __init__(self) -> None:
        self._limit = asyncio.Semaphore(FANOUT_CONCURRENCY)
        self._tasks: list[asyncio.Future] = []

    def cancel_pending(self) -> None:
        for task in self._tasks:
            if not task.done():
                task.cancel()
            elif not task.cancelled():
                task.exception()  # mark any error as seen

    def __call__(self, work):
        async def run():
            async with self._limit, _FANOUT_SHARED:
                # Read-only: autocommit skips the BEGIN/ROLLBACK round trips.
                async with AsyncSessionLocal(bind=_READ_ENGINE) as session:
                    return await asyncio.wait_for(work(session), QUERY_TIMEOUT_SECONDS)

        task = asyncio.ensure_future(run())
        self._tasks.append(task)
        return task


SPARK_POINTS = 30


def _bucket_start(day: date, granularity: str) -> date:
    if granularity == "week":
        return day - timedelta(days=day.weekday())
    if granularity == "month":
        return day.replace(day=1)
    return day


def _choose_granularity(requested: str, days: int) -> str:
    if requested != "auto":
        return requested
    if days <= 62:
        return "day"
    if days <= 370:
        return "week"
    return "month"


def _compress(values: list[float], points: int = SPARK_POINTS) -> list[float]:
    """Down-sample a daily series for a sparkline (sums per chunk, keeps the shape)."""
    if len(values) <= points:
        return [round(v, 2) for v in values]
    size = len(values) / points
    out = []
    for i in range(points):
        chunk = values[int(i * size):int((i + 1) * size)] or [0.0]
        out.append(round(sum(chunk), 2))
    return out


# Refunds (imported returns) are stored as sales with status "refunded": they count
# with a minus sign everywhere sale lines are summed, exactly as the ledger does.
_SIGN = case((Sale.status == "refunded", -1), else_=1)
_COUNTED = Sale.status.in_(("completed", "refunded"))


def _signed_qty():
    return SaleItem.quantity * _SIGN


def _net_line_revenue():
    """Line revenue after the sale's discount is spread across its lines (cents, numeric).

    Equals the revenue posted to the ledger for the sale (subtotal - discount);
    negative for a refund.
    """
    return cast(SaleItem.quantity * SaleItem.unit_price_cents * _SIGN, Numeric) * (
        cast(Sale.subtotal_cents - Sale.discount_cents, Numeric)
        / func.nullif(cast(Sale.subtotal_cents, Numeric), 0)
    )


async def _line_daily(
    db: AsyncSession, org_id: uuid.UUID, start: date, end: date, category_id: uuid.UUID | None,
) -> dict[date, dict[str, Decimal]]:
    """Per-day sales from sale lines: net revenue, cost of goods, quantity (cents)."""
    stmt = (
        select(
            Sale.sale_date,
            func.coalesce(func.sum(_net_line_revenue()), 0),
            func.coalesce(func.sum(cast(SaleItem.quantity * SaleItem.unit_cost_cents * _SIGN, Numeric)), 0),
            func.coalesce(func.sum(_signed_qty()), 0),
            func.count(func.distinct(case((Sale.status == "completed", Sale.id)))),
        )
        .select_from(SaleItem)
        .join(Sale, Sale.id == SaleItem.sale_id)
        .where(
            Sale.organization_id == org_id,
            _COUNTED,
            Sale.sale_date >= start,
            Sale.sale_date <= end,
        )
        .group_by(Sale.sale_date)
    )
    if category_id is not None:
        stmt = stmt.join(Product, Product.id == SaleItem.product_id).where(
            Product.organization_id == org_id, Product.category_id == category_id
        )
    out: dict[date, dict[str, Decimal]] = {}
    for day, revenue, cost, qty, sales in (await db.execute(stmt)).all():
        out[day] = {
            "revenue": Decimal(revenue or 0),
            "cost": Decimal(cost or 0),
            "qty": Decimal(qty or 0),
            "sales": Decimal(sales or 0),
        }
    return out


async def _cash_daily(db: AsyncSession, org_id: uuid.UUID, start: date, end: date) -> tuple[Decimal, dict[date, Decimal]]:
    """Cash + bank: balance before `start`, and net change per day inside the range."""
    base = (
        select(func.coalesce(func.sum(JournalLine.debit), 0) - func.coalesce(func.sum(JournalLine.credit), 0))
        .select_from(JournalLine)
        .join(JournalEntry, JournalEntry.id == JournalLine.journal_entry_id)
        .join(Account, Account.id == JournalLine.account_id)
        .where(
            JournalEntry.organization_id == org_id,
            Account.organization_id == org_id,
            JournalEntry.status == "posted",
            Account.account_code.in_(["1000", "1010"]),
        )
    )
    opening = Decimal(await db.scalar(base.where(JournalEntry.entry_date < start)) or 0)
    rows = (
        await db.execute(
            base.add_columns(JournalEntry.entry_date)
            .where(JournalEntry.entry_date >= start, JournalEntry.entry_date <= end)
            .group_by(JournalEntry.entry_date)
        )
    ).all()
    return opening, {day: Decimal(change or 0) for change, day in rows}


async def build_dashboard(*args, **kwargs) -> dict:
    fan = _Fanout()
    try:
        return await _build_dashboard(*args, fan=fan, **kwargs)
    finally:
        fan.cancel_pending()


async def _currency_holdings(db: AsyncSession, org_id: uuid.UUID, today: date) -> list[dict]:
    """Money held in each of the business's other currencies, with today's rate."""
    from app.models.currency import BusinessCurrency, ExchangeRate
    from app.services.currency import holdings

    extra = (await db.execute(select(BusinessCurrency.currency).where(BusinessCurrency.organization_id == org_id))).scalars().all()
    if not extra:
        return []
    held = await holdings(db, org_id)
    out = []
    for code in extra:
        rate = await db.scalar(
            select(ExchangeRate.rate).where(ExchangeRate.organization_id == org_id, ExchangeRate.currency == code,
                                            ExchangeRate.effective_on <= today)
            .order_by(ExchangeRate.effective_on.desc(), ExchangeRate.created_at.desc()).limit(1)
        )
        rows = [h for h in held if h["currency"] == code]
        out.append({
            "currency": code,
            "rate": float(rate) if rate is not None else None,
            "cash_cents": sum(h["foreign_cents"] for h in rows if h["account"] == "cash"),
            "bank_cents": sum(h["foreign_cents"] for h in rows if h["account"] == "bank"),
            "book_cash_cents": sum(h["book_main_cents"] for h in rows if h["account"] == "cash"),
            "book_bank_cents": sum(h["book_main_cents"] for h in rows if h["account"] == "bank"),
        })
    return out


async def _build_dashboard(
    db: AsyncSession,
    ctx: OrgContext,
    days: int = 30,
    *,
    start: date | None = None,
    end: date | None = None,
    category_id: uuid.UUID | None = None,
    granularity: str = "auto",
    period: str | None = None,
    fan: _Fanout,
    release_connection: bool = False,
) -> dict:
    org_id = ctx.organization_id
    # Analytics must never hang a request or hold the database: cap each statement.
    await db.execute(text("SET LOCAL statement_timeout = '20s'"))
    today = await business_today(db, org_id)
    if period == "this_month":
        start, end = today.replace(day=1), today
    elif period == "last_month":
        end = today.replace(day=1) - timedelta(days=1)
        start = end.replace(day=1)
    elif period == "this_year":
        start, end = today.replace(month=1, day=1), today

    if start is None and end is None:
        end = today
        start = today - timedelta(days=days - 1)
    elif start is None or end is None:
        raise HTTPException(status_code=422, detail="Give both a start and an end date")
    if start > end:
        raise HTTPException(status_code=422, detail="The start date must not be after the end date")
    end = min(end, today)
    start = min(start, end)
    days = (end - start).days + 1
    if days > MAX_RANGE_DAYS:
        raise HTTPException(status_code=422, detail="Choose a range of at most two years")
    gran = _choose_granularity(granularity, days)

    prev_end = start - timedelta(days=1)
    prev_start = prev_end - timedelta(days=days - 1)
    history_start = end - timedelta(days=89)
    fetch_from = min(prev_start, history_start)

    category_name = None
    if category_id is not None:
        category_name = await db.scalar(
            select(ProductCategory.name).where(
                ProductCategory.id == category_id, ProductCategory.organization_id == org_id
            )
        )
        if category_name is None:
            raise HTTPException(status_code=404, detail="Category not found")

    # Every query below is independent: start them all now, each on its own
    # connection (a few at a time), instead of waiting for one after another.
    filtered = category_id is not None
    net_rev = func.sum(_net_line_revenue())
    line_cost = func.sum(cast(SaleItem.quantity * SaleItem.unit_cost_cents * _SIGN, Numeric))
    outstanding = Sale.total_cents - Sale.amount_paid_cents
    prod_stmt = (
        select(
            Product.id,
            Product.name,
            ProductCategory.name,
            func.coalesce(net_rev, 0),
            func.coalesce(line_cost, 0),
            func.coalesce(func.sum(_signed_qty()), 0),
            Product.stock_quantity,
            Product.reorder_level,
        )
        .select_from(SaleItem)
        .join(Sale, Sale.id == SaleItem.sale_id)
        .join(Product, Product.id == SaleItem.product_id)
        .outerjoin(ProductCategory, ProductCategory.id == Product.category_id)
        .where(
            Sale.organization_id == org_id,
            Product.organization_id == org_id,
            _COUNTED,
            Sale.sale_date >= start,
            Sale.sale_date <= end,
        )
        .group_by(Product.id, Product.name, ProductCategory.name, Product.stock_quantity, Product.reorder_level)
        .order_by(func.coalesce(net_rev, 0).desc())
        .limit(10)
    )
    if filtered:
        prod_stmt = prod_stmt.where(Product.category_id == category_id)
    if release_connection:
        # The request's own connection is not needed past this point: hand it back to the
        # pool while the parallel queries run, so it is not held idle. (Read-only so far.)
        await db.commit()
    t_daily = fan(lambda s: _daily_pl(s, org_id, fetch_from, end))
    t_prod = fan(lambda s: s.execute(prod_stmt))
    t_lines = fan(lambda s: _line_daily(s, org_id, fetch_from, end, category_id))
    t_cash = fan(lambda s: _cash_daily(s, org_id, start, end))
    t_alerts = fan(lambda s: stock_alerts(s, org_id, today, limit=10))
    t_currencies = fan(lambda s: _currency_holdings(s, org_id, today))
    t_ctotal = fan(lambda s: s.scalar(select(func.count(Customer.id)).where(Customer.organization_id == org_id)))
    t_bal = fan(lambda s: _balances(s, org_id, today))
    t_customers_row = fan(lambda s: s.execute(
            select(func.count(func.distinct(Sale.customer_id))).where(
                Sale.organization_id == org_id,
                Sale.status == "completed",
                Sale.sale_date >= start,
                Sale.sale_date <= end,
            )
    ))
    t_cash_rows = fan(lambda s: s.execute(
            select(Payment.payment_date, Payment.direction, func.coalesce(func.sum(Payment.amount_cents), 0))
            .where(Payment.organization_id == org_id, Payment.payment_date >= start, Payment.payment_date <= end)
            .group_by(Payment.payment_date, Payment.direction)
    ))
    t_expense_rows = fan(lambda s: s.execute(
            select(
                Account.name,
                func.coalesce(func.sum(JournalLine.debit), 0) - func.coalesce(func.sum(JournalLine.credit), 0),
            )
            .select_from(JournalLine)
            .join(JournalEntry, JournalEntry.id == JournalLine.journal_entry_id)
            .join(Account, Account.id == JournalLine.account_id)
            .where(
                JournalEntry.organization_id == org_id,
                Account.organization_id == org_id,
                JournalEntry.status == "posted",
                JournalEntry.entry_date >= start,
                JournalEntry.entry_date <= end,
                Account.account_type.in_(("expense", "other_expense")),
            )
            .group_by(Account.name)
    ))
    t_cat_rows = fan(lambda s: s.execute(
            select(
                ProductCategory.id,
                ProductCategory.name,
                func.coalesce(net_rev, 0),
                func.coalesce(line_cost, 0),
                func.coalesce(func.sum(_signed_qty()), 0),
            )
            .select_from(SaleItem)
            .join(Sale, Sale.id == SaleItem.sale_id)
            .join(Product, Product.id == SaleItem.product_id)
            .outerjoin(ProductCategory, ProductCategory.id == Product.category_id)
            .where(
                Sale.organization_id == org_id,
                Product.organization_id == org_id,
                _COUNTED,
                Sale.sale_date >= start,
                Sale.sale_date <= end,
            )
            .group_by(ProductCategory.id, ProductCategory.name)
            .order_by(func.coalesce(net_rev, 0).desc())
    ))
    t_method_rows = fan(lambda s: s.execute(
            select(Payment.method, func.coalesce(func.sum(Payment.amount_cents), 0), func.count(Payment.id))
            .where(
                Payment.organization_id == org_id,
                Payment.direction == "in",
                Payment.payment_date >= start,
                Payment.payment_date <= end,
            )
            .group_by(Payment.method)
    ))
    t_aging_rows = fan(lambda s: s.execute(
            select(
                func.coalesce(func.sum(case((Sale.sale_date >= today - timedelta(days=30), outstanding), else_=0)), 0),
                func.coalesce(func.sum(case((and_(Sale.sale_date < today - timedelta(days=30), Sale.sale_date >= today - timedelta(days=60)), outstanding), else_=0)), 0),
                func.coalesce(func.sum(case((and_(Sale.sale_date < today - timedelta(days=60), Sale.sale_date >= today - timedelta(days=90)), outstanding), else_=0)), 0),
                func.coalesce(func.sum(case((Sale.sale_date < today - timedelta(days=90), outstanding), else_=0)), 0),
            ).where(
                Sale.organization_id == org_id,
                Sale.status == "completed",
                Sale.amount_paid_cents < Sale.total_cents,
            )
    ))
    t_debtor_rows = fan(lambda s: s.execute(
            select(Customer.id, Customer.name, func.sum(outstanding), func.min(Sale.sale_date))
            .join(Customer, Customer.id == Sale.customer_id)
            .where(
                Sale.organization_id == org_id,
                Customer.organization_id == org_id,
                Sale.status == "completed",
                Sale.amount_paid_cents < Sale.total_cents,
            )
            .group_by(Customer.id, Customer.name)
            .order_by(func.sum(outstanding).desc())
            .limit(5)
    ))
    t_inv_row = fan(lambda s: s.execute(
            select(
                func.count(Product.id),
                func.coalesce(func.sum(Product.stock_quantity * Product.cost_price_cents), 0),
                func.coalesce(func.sum(Product.stock_quantity * Product.selling_price_cents), 0),
                func.count().filter(Product.stock_quantity <= 0),
                func.count().filter(Product.stock_quantity <= Product.reorder_level),
                func.count().filter(Product.cost_price_cents <= 0),
                func.count().filter(and_(Product.cost_price_cents > 0, Product.selling_price_cents < Product.cost_price_cents)),
            ).where(Product.organization_id == org_id, Product.is_active.is_(True))
    ))
    t_no_cost = fan(lambda s: s.scalar(
        select(
            func.coalesce(func.sum(case((SaleItem.unit_cost_cents <= 0, _net_line_revenue()), else_=0)), 0)
            / func.nullif(func.coalesce(func.sum(_net_line_revenue()), 0), 0)
        )
        .select_from(SaleItem)
        .join(Sale, Sale.id == SaleItem.sale_id)
        .where(Sale.organization_id == org_id, _COUNTED, Sale.sale_date >= start, Sale.sale_date <= end)
    ))

    daily = await t_daily
    lines = await t_lines
    current = _totals(daily, start, end)
    previous = _totals(daily, prev_start, prev_end)

    def line_sum(a: date, b: date, key: str) -> Decimal:
        return sum((v[key] for d, v in lines.items() if a <= d <= b), Decimal(0))

    if filtered:
        rev = line_sum(start, end, "revenue") / 100
        cogs = line_sum(start, end, "cost") / 100
        rev_prev = line_sum(prev_start, prev_end, "revenue") / 100
        cogs_prev = line_sum(prev_start, prev_end, "cost") / 100
    else:
        rev, cogs = current["revenue"], current["cogs"]
        rev_prev, cogs_prev = previous["revenue"], previous["cogs"]
    gross, gross_prev = rev - cogs, rev_prev - cogs_prev

    # Sales activity
    sales_count = int(line_sum(start, end, "sales"))
    sales_count_prev = int(line_sum(prev_start, prev_end, "sales"))
    units_sold = int(line_sum(start, end, "qty"))
    today_row = lines.get(today, {})
    customers_row = (await t_customers_row).one()

    # Cash movements per day (payments in / out)
    cash_rows = (await t_cash_rows).all()
    cash_by_day: dict[date, dict[str, int]] = defaultdict(lambda: {"in": 0, "out": 0})
    for day, direction, cents in cash_rows:
        cash_by_day[day][direction if direction in ("in", "out") else "out"] += int(cents)

    opening_cash, cash_changes = await t_cash

    # Daily series (always daily; `trend` is grouped by the chosen granularity)
    series = []
    running_cash = opening_cash
    for i in range(days):
        day = start + timedelta(days=i)
        values = daily.get(day, {})
        line = lines.get(day, {})
        if filtered:
            d_rev = line.get("revenue", Decimal(0)) / 100
            d_cogs = line.get("cost", Decimal(0)) / 100
            d_costs = d_cogs
            d_net = d_rev - d_cogs
        else:
            d_rev = values.get("revenue", Decimal(0))
            d_cogs = values.get("cogs", Decimal(0))
            d_costs = values.get("expenses", Decimal(0)) + d_cogs
            d_net = d_rev + values.get("other_income", Decimal(0)) - d_costs
        running_cash += cash_changes.get(day, Decimal(0))
        series.append({
            "date": day.isoformat(),
            "revenue": _money(d_rev),
            "costs": _money(d_costs),
            "gross_profit": _money(d_rev - d_cogs),
            "profit": _money(d_net),
            "cash_in": _cents(cash_by_day[day]["in"]) if day in cash_by_day else 0.0,
            "cash_out": _cents(cash_by_day[day]["out"]) if day in cash_by_day else 0.0,
            "cash_balance": _money(running_cash),
            "sales": int(line.get("sales", 0)),
        })

    buckets: dict[date, dict] = {}
    for point in series:
        key = _bucket_start(date.fromisoformat(point["date"]), gran)
        b = buckets.setdefault(key, {"start": key.isoformat(), "revenue": 0.0, "costs": 0.0, "profit": 0.0, "gross_profit": 0.0, "sales": 0})
        for k in ("revenue", "costs", "profit", "gross_profit"):
            b[k] = round(b[k] + point[k], 2)
        b["sales"] += point["sales"]
    trend = list(buckets.values())

    sparklines = {
        "revenue": _compress([p["revenue"] for p in series]),
        "gross_profit": _compress([p["gross_profit"] for p in series]),
        "net_profit": _compress([p["profit"] for p in series]),
        "cash_balance": [series[min(len(series) - 1, int(i * len(series) / SPARK_POINTS))]["cash_balance"] for i in range(min(SPARK_POINTS, len(series)))],
    }

    # Expense breakdown by account (business-wide)
    expense_rows = (await t_expense_rows).all()
    expense_breakdown = sorted(
        ({"name": name.removesuffix(" Expense"), "amount": _money(amount)} for name, amount in expense_rows if Decimal(amount or 0) > 0),
        key=lambda e: e["amount"],
        reverse=True,
    )

    # Category ranking
    cat_rows = (await t_cat_rows).all()
    # Round each category to whole cents so the parts add up exactly to the
    # whole (largest-remainder method): discounts spread across lines create
    # fractions of a cent that would otherwise drift when rounded one by one.
    exact = [Decimal(r or 0) for _, _, r, _, _ in cat_rows]
    whole = [int(v) for v in exact]  # floor (values are non-negative)
    shortfall = int(sum(exact, Decimal(0)).to_integral_value(rounding="ROUND_HALF_UP")) - sum(whole)
    for i in sorted(range(len(exact)), key=lambda i: exact[i] - whole[i], reverse=True)[:max(0, shortfall)]:
        whole[i] += 1
    category_breakdown = [
        {
            "category_id": str(cid) if cid else None,
            "name": name or "Uncategorized",
            "revenue": _cents(whole[i]),
            "gross_profit": _cents(whole[i] - Decimal(c or 0)),
            "margin_pct": safe_ratio(float(Decimal(r or 0) - Decimal(c or 0)), float(r or 0)),
            "quantity": int(q or 0),
        }
        for i, (cid, name, r, c, q) in enumerate(cat_rows)
    ]

    # Product matrix (top sellers with stock position)
    top_products = []
    for pid, name, cat, r, c, q, stock, reorder in (await t_prod).all():
        qty = int(q or 0)
        avg = qty / days if days else 0
        top_products.append({
            "product_id": str(pid),
            "name": name,
            "category": cat or "Uncategorized",
            "quantity": qty,
            "revenue": _cents(r),
            "gross_profit": _cents(Decimal(r or 0) - Decimal(c or 0)),
            "margin_pct": safe_ratio(float(Decimal(r or 0) - Decimal(c or 0)), float(r or 0)),
            "stock": int(stock or 0),
            "low_stock": int(stock or 0) <= int(reorder or 0),
            "days_of_cover": days_of_cover(int(stock or 0), avg),
        })

    # Payment methods (money received)
    method_rows = (await t_method_rows).all()
    payment_methods = sorted(
        ({"method": m, "amount": _cents(a), "count": int(n)} for m, a, n in method_rows),
        key=lambda e: e["amount"],
        reverse=True,
    )

    # Receivables aging from unpaid / partly paid sales (as of today)
    aging_rows = (await t_aging_rows).one()
    receivables_aging = {
        "0_30": _cents(aging_rows[0]),
        "31_60": _cents(aging_rows[1]),
        "61_90": _cents(aging_rows[2]),
        "over_90": _cents(aging_rows[3]),
    }
    debtor_rows = (await t_debtor_rows).all()
    top_debtors = [
        {"customer_id": str(cid), "name": name, "amount": _cents(amount), "oldest_sale": oldest.isoformat() if oldest else None}
        for cid, name, amount, oldest in debtor_rows
    ]

    # Inventory snapshot + data quality
    inv_row = (await t_inv_row).one()
    no_cost_share = await t_no_cost
    data_quality = {
        "products_missing_cost": int(inv_row[5] or 0),
        "products_priced_below_cost": int(inv_row[6] or 0),
        "revenue_share_without_cost_pct": round(float(no_cost_share) * 100, 1) if no_cost_share is not None else 0.0,
    }

    try:
        alerts = await t_alerts
        alerts_note = None
    except Exception:  # never let one slow panel take the whole dashboard down
        logger.warning("Stock alerts were skipped for this dashboard load", exc_info=True)
        alerts = {"stockout_risk_count": 0, "items": []}
        alerts_note = "Stock alerts are taking longer than usual; they will appear on the next refresh."
    customers_total = await t_ctotal
    balances = await t_bal

    # Forecast & anomalies: only meaningful when the range ends today.
    forecast = None
    forecast_note = "Record at least two weeks of sales to unlock a revenue forecast."
    if end == today:
        if filtered:
            history = [float(lines.get(history_start + timedelta(days=i), {}).get("revenue", 0)) / 100 for i in range(90)]
        else:
            history = [float(daily.get(history_start + timedelta(days=i), {}).get("revenue", 0)) for i in range(90)]
        # Today is still being recorded, so the model sees complete days only
        # (up to yesterday) and the forecast shown starts tomorrow.
        history = history[:-1]
        first_activity = next((i for i, v in enumerate(history) if v > 0), None)
        if first_activity is not None:
            fc = forecast_daily(history[first_activity:], history_start + timedelta(days=first_activity), horizon=14, skip=1)
            if fc is not None:
                forecast = {
                    "label": "forecast",
                    "method": fc.method,
                    "horizon_days": fc.horizon_days,
                    "points": fc.points,
                    "total": fc.total,
                    "total_low": fc.total_low,
                    "total_high": fc.total_high,
                    "interval": "80%",
                    "backtest_mae": fc.backtest_mae,
                    "naive_mae": fc.naive_mae,
                    "history_days": fc.history_days,
                    "today_expected": fc.today_expected,
                    "missing_days": fc.missing_days[-10:],
                }
                forecast_note = None
    else:
        forecast_note = "Forecasts appear when the period ends today."
    # Unusual days: complete days only (today is still being recorded), judged
    # against what is normal for that weekday and time of month.
    check = [float(p["revenue"]) for p in series]
    if end == today:
        check = check[:-1]

    def _day_revenue(day: date) -> float:
        if filtered:
            return float(lines.get(day, {}).get("revenue", 0)) / 100
        return float(daily.get(day, {}).get("revenue", 0))

    pre_days = (start - history_start).days
    pre = [_day_revenue(history_start + timedelta(days=i)) for i in range(pre_days)] if pre_days > 0 else []
    anomalies = detect_anomalies(check, start, history=pre, history_start=history_start if pre else None) if check else []

    revenue_f = float(rev)
    cash_now = round(balances["cash"] + balances["bank"], 2)
    cash_start = _money(opening_cash)
    kpis = {
        "revenue": _money(rev),
        "revenue_previous": _money(rev_prev),
        "revenue_change_pct": pct_change(float(rev), float(rev_prev)),
        "cost_of_goods_sold": _money(cogs),
        "gross_profit": _money(gross),
        "gross_profit_previous": _money(gross_prev),
        "gross_profit_change_pct": pct_change(float(gross), float(gross_prev)),
        "gross_margin_pct": safe_ratio(float(gross), revenue_f),
        "expenses": _money(current["expenses"]),
        "expenses_previous": _money(previous["expenses"]),
        "expenses_change_pct": pct_change(float(current["expenses"]), float(previous["expenses"])),
        "net_profit": _money(current["net_profit"]),
        "net_profit_previous": _money(previous["net_profit"]),
        "net_profit_change_pct": pct_change(float(current["net_profit"]), float(previous["net_profit"])),
        "net_margin_pct": safe_ratio(float(current["net_profit"]), float(current["revenue"])),
        "cash_balance": cash_now,
        "cash_balance_start": cash_start,
        "cash_change_pct": pct_change(cash_now, cash_start),
        "cash_on_hand": balances["cash"],
        "bank_balance": balances["bank"],
        "receivables": balances["receivables"],
        "payables": balances["payables"],
        "inventory_value": _cents(inv_row[1]),
        "inventory_retail_value": _cents(inv_row[2]),
        "sales_count": sales_count,
        "sales_count_previous": sales_count_prev,
        "sales_count_change_pct": pct_change(sales_count, sales_count_prev),
        "units_sold": units_sold,
        "average_sale": _money(rev / sales_count) if sales_count and not filtered else 0.0,
        "customers_served": int(customers_row[0] or 0),
        "customers_total": int(customers_total or 0),
        "today_sales_count": int(today_row.get("sales", 0)),
        "today_revenue": _cents(today_row.get("revenue", 0)),
    }
    result = {
        "organization_id": str(org_id),
        "currency": ctx.currency.upper(),
        "currency_exponent": ctx.currency_exponent,
        "accounting_basis": "accrual",
        "source": "posted_journal_entries_and_operational_records",
        "period_days": days,
        "period_start": start.isoformat(),
        "period_end": end.isoformat(),
        "previous_period_start": prev_start.isoformat(),
        "previous_period_end": prev_end.isoformat(),
        "granularity": gran,
        "category": {"id": str(category_id), "name": category_name} if filtered else None,
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "has_activity": any(p["revenue"] or p["costs"] or p["cash_in"] for p in series) or bool(inv_row[0]),
        "kpis": kpis,
        "sparklines": sparklines,
        "series": series,
        "trend": trend,
        "expense_breakdown": expense_breakdown,
        "category_breakdown": category_breakdown,
        "top_products": top_products,
        "payment_methods": payment_methods,
        "receivables_aging": receivables_aging,
        "top_debtors": top_debtors,
        "inventory": {
            "active_products": int(inv_row[0] or 0),
            "out_of_stock": int(inv_row[3] or 0),
            "low_stock": int(inv_row[4] or 0),
            "stockout_risk": alerts["stockout_risk_count"],
            "value": _cents(inv_row[1]),
            "alerts": alerts["items"][:10],
        },
        "data_quality": data_quality,
        "notes": [n for n in (alerts_note,) if n],
        "forecast": forecast,
        "forecast_note": forecast_note,
        "anomalies": anomalies,
    }
    # Money by currency: the main currency's own cash is what's left after the
    # other currencies' book value is taken out of the cash and bank accounts.
    try:
        held = await t_currencies
    except Exception:
        logger.exception("Could not read money held in other currencies")
        held = []
    if held:
        rows = [{
            "currency": ctx.currency.upper(), "main": True, "rate": 1.0,
            "cash": round(balances["cash"] - sum(h["book_cash_cents"] for h in held) / 100, 2),
            "bank": round(balances["bank"] - sum(h["book_bank_cents"] for h in held) / 100, 2),
        }]
        for h in held:
            rows.append({"currency": h["currency"], "main": False, "rate": h["rate"],
                         "cash": h["cash_cents"] / 100, "bank": h["bank_cents"] / 100})
        for r in rows:
            r["total"] = round(r["cash"] + r["bank"], 2)
            r["value_in_main"] = round(r["total"] * (r["rate"] or 0), 2) if not r["main"] else r["total"]
        result["money_by_currency"] = rows
    else:
        result["money_by_currency"] = []
    result["insights"] = build_insights(result)
    return result


LIVE_RECENT_SALES = 8


def _sale_revenue_cents():
    """A sale's revenue (before tax, after discount); negative for a refund."""
    return (Sale.subtotal_cents - Sale.discount_cents) * _SIGN


@router.get("/live")
async def live(
    days: int = Query(default=30, ge=7, le=365),
    from_date: date | None = Query(default=None, alias="from"),
    to_date: date | None = Query(default=None, alias="to"),
    ctx: OrgContext = Depends(require_permission("reports.view")),
    db: AsyncSession = Depends(get_db),
):
    """The fast-moving part of the Analytics page.

    - `pulse` changes whenever anything is posted to the books, so the page can
      poll this small answer often and reload the full dashboard only on a change.
    - `today`: revenue per hour today, against the same weekday last week.
    - `heatmap`: revenue by weekday and hour over the period.
    - `recent_sales`: the latest sales, newest first.

    Hours come from when a sale was recorded. Sales recorded on a later day
    (a POS upload, a backdated entry) have no real time of day, so they count in
    the totals elsewhere but are left out of the hour views.
    """
    org_id = ctx.organization_id
    await db.execute(text("SET LOCAL statement_timeout = '15s'"))
    org = await db.get(Organization, org_id)
    tz_name = (org.timezone if org else None) or "UTC"
    try:
        tz = ZoneInfo(tz_name)
    except Exception:
        tz_name, tz = "UTC", ZoneInfo("UTC")
    today = datetime.now(tz).date()

    if from_date is None and to_date is None:
        end, start = today, today - timedelta(days=days - 1)
    elif from_date is None or to_date is None:
        raise HTTPException(status_code=422, detail="Give both a start and an end date")
    else:
        start, end = from_date, min(to_date, today)
        if start > end:
            raise HTTPException(status_code=422, detail="The start date must not be after the end date")
        if (end - start).days + 1 > MAX_RANGE_DAYS:
            raise HTTPException(status_code=422, detail="Choose a range of at most two years")

    local_ts = func.timezone(tz_name, func.timezone("UTC", Sale.created_at))
    hour = cast(func.extract("hour", local_ts), Numeric)
    recorded_same_day = cast(local_ts, Date) == Sale.sale_date
    revenue = _sale_revenue_cents()

    pulse_row = (await db.execute(
        select(func.count(JournalEntry.id), func.max(JournalEntry.created_at)).where(JournalEntry.organization_id == org_id)
    )).one()
    sale_pulse = (await db.execute(
        select(func.count(Sale.id), func.max(Sale.created_at)).where(Sale.organization_id == org_id)
    )).one()
    pulse = "|".join(str(v) for v in (*pulse_row, *sale_pulse))

    compare_day = today - timedelta(days=7)
    by_hour: dict[date, list[float]] = {today: [0.0] * 24, compare_day: [0.0] * 24}
    counts_today = [0] * 24
    rows = await db.execute(
        select(Sale.sale_date, hour, func.sum(revenue), func.count(Sale.id))
        .where(Sale.organization_id == org_id, _COUNTED, Sale.sale_date.in_((today, compare_day)), recorded_same_day)
        .group_by(Sale.sale_date, hour)
    )
    for day, h, rev, n in rows.all():
        h = int(h)
        by_hour[day][h] = float(rev or 0) / 100
        if day == today:
            counts_today[h] = int(n or 0)

    cells = [[0.0] * 24 for _ in range(7)]
    cell_counts = [[0] * 24 for _ in range(7)]
    rows = await db.execute(
        select(Sale.sale_date, hour, func.sum(revenue), func.count(Sale.id))
        .where(Sale.organization_id == org_id, _COUNTED, Sale.sale_date >= start, Sale.sale_date <= end, recorded_same_day)
        .group_by(Sale.sale_date, hour)
    )
    timed = 0
    for day, h, rev, n in rows.all():
        wd, h = day.weekday(), int(h)
        cells[wd][h] += float(rev or 0) / 100
        cell_counts[wd][h] += int(n or 0)
        timed += int(n or 0)
    total_sales = int(await db.scalar(
        select(func.count(Sale.id)).where(
            Sale.organization_id == org_id, Sale.status == "completed", Sale.sale_date >= start, Sale.sale_date <= end
        )
    ) or 0)

    item_count = (
        select(func.count(SaleItem.id)).where(SaleItem.sale_id == Sale.id).correlate(Sale).scalar_subquery()
    )
    first_item = (
        select(SaleItem.product_name).where(SaleItem.sale_id == Sale.id)
        .order_by(SaleItem.id).limit(1).correlate(Sale).scalar_subquery()
    )
    recent = await db.execute(
        select(
            Sale.id, Sale.reference, Sale.sale_date, Sale.created_at, Sale.status, Sale.payment_status,
            revenue, Sale.total_cents, Customer.name, item_count, first_item,
        )
        .outerjoin(Customer, and_(Customer.id == Sale.customer_id, Customer.organization_id == org_id))
        .where(Sale.organization_id == org_id, _COUNTED)
        .order_by(Sale.created_at.desc())
        .limit(LIVE_RECENT_SALES)
    )
    recent_sales = []
    for sid, ref, sdate, created, status, pay, rev, total, cust, items, first in recent.all():
        created_local = created.replace(tzinfo=timezone.utc).astimezone(tz) if created else None
        recent_sales.append({
            "id": str(sid),
            "reference": ref,
            "sale_date": sdate.isoformat() if sdate else None,
            "recorded_at": created_local.isoformat() if created_local else None,
            "status": status,
            "payment_status": pay,
            "revenue": float(rev or 0) / 100,
            "total": float(total or 0) / 100,
            "customer": cust,
            "items": int(items or 0),
            "first_item": first,
        })

    now_local = datetime.now(tz)
    return {
        "organization_id": str(org_id),
        "currency": ctx.currency.upper(),
        "timezone": tz_name,
        "pulse": pulse,
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "period_start": start.isoformat(),
        "period_end": end.isoformat(),
        "today": {
            "date": today.isoformat(),
            "current_hour": now_local.hour,
            "by_hour": by_hour[today],
            "sales_by_hour": counts_today,
            "compare_date": compare_day.isoformat(),
            "compare_by_hour": by_hour[compare_day],
        },
        "heatmap": {
            "revenue": cells,
            "sales": cell_counts,
            "timed_sales": timed,
            "total_sales": total_sales,
        },
        "recent_sales": recent_sales,
    }


@router.get("/data-check")
async def data_check(
    ctx: OrgContext = Depends(require_permission("reports.view")),
    db: AsyncSession = Depends(get_db),
):
    """Record-keeping mistakes that would make the numbers wrong, with where to fix them."""
    return await gather_data_check(db, ctx.organization_id)


async def gather_data_check(db: AsyncSession, org_id: uuid.UUID) -> dict:
    """The data check for one business (also used by the owner's pilot monitor)."""
    from app.models.inventory import InventoryTransaction
    from app.services.data_check import Facts, build_checks

    org = await db.get(Organization, org_id)
    main_ccy = (org.currency if org else None) or ""
    today = await business_today(db, org_id)
    start = today - timedelta(days=89)
    daily = await _daily_pl(db, org_id, start, today)
    revenue = {d: float(v.get("revenue", 0)) for d, v in daily.items()}

    active = and_(Product.organization_id == org_id, Product.is_active.is_(True))
    product_count = (await db.execute(select(func.count()).select_from(Product).where(active))).scalar() or 0

    async def names_and_count(cond):
        total = (await db.execute(select(func.count()).select_from(Product).where(active, cond))).scalar() or 0
        names = (await db.execute(select(Product.name).where(active, cond).order_by(Product.name).limit(3))).scalars().all() if total else []
        return list(names), int(total)

    no_cost, no_cost_n = await names_and_count(func.coalesce(Product.cost_price_cents, 0) <= 0)
    same_ccy = or_(Product.price_currency.is_(None), Product.price_currency == main_ccy)
    below, below_n = await names_and_count(and_(same_ccy, Product.cost_price_cents > 0,
                                                Product.selling_price_cents < Product.cost_price_cents))
    negative, negative_n = await names_and_count(Product.stock_quantity < 0)

    last_count_at = (await db.execute(
        select(func.max(InventoryTransaction.created_at)).where(
            InventoryTransaction.organization_id == org_id, InventoryTransaction.movement_type == "adjustment")
    )).scalar()
    sale_count = (await db.execute(
        select(func.count()).select_from(Sale).where(Sale.organization_id == org_id, Sale.status != "voided")
    )).scalar() or 0

    return build_checks(Facts(
        today=today, revenue_by_day=revenue, product_count=int(product_count),
        no_cost=no_cost, no_cost_count=no_cost_n, below_cost=below, below_cost_count=below_n,
        negative_stock=negative, negative_stock_count=negative_n,
        last_count=last_count_at.date() if last_count_at else None, sale_count=int(sale_count),
    ))
