"""Books for businesses whose sales live in another system.

* Daily totals: the end-of-day figures from a till's Z-report (money received by
  payment method). Posted as Cash/Bank debit, Sales Revenue credit. One entry per
  day per till; a wrong entry is undone with an exact reversing entry.
* Stock count: the value of stock counted at cost. Cost of goods sold for the
  period is the difference between the books' inventory value and the count
  (opening stock + purchases − closing stock), so profit becomes accurate even
  without item-by-item sales.
"""
import uuid
from datetime import date, datetime
from decimal import Decimal
from typing import Literal
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.database import get_db
from app.models.accounting import Account, JournalEntry, JournalLine
from app.models.organization import Organization
from app.money import validate_currency_precision
from app.permissions import OrgContext, require_permission
from app.services.accounting.journal_service import JournalLineInput, create_and_post_journal_entry
from app.models.currency import CurrencyMovement
from app.services.audit import record_audit_event
from app.services.currency import Converter, record_movement
from app.services.sales_calc import ACCOUNT_CODE, METHOD_ACCOUNT, MAX_CENTS

router = APIRouter(prefix="/api/v1/bookkeeping", tags=["bookkeeping"])

DAILY = "daily_totals"
DAILY_REVERSAL = "daily_totals_reversal"
COUNT = "stock_count"
_NS = uuid.UUID("6f1d7a52-3c1e-4c55-9a77-0b1d4e2c9a10")

Method = Literal["cash", "mobile_money", "card", "bank", "other"]


async def _accounts(db: AsyncSession, org_id: uuid.UUID) -> dict[str, uuid.UUID]:
    rows = (await db.execute(select(Account.account_code, Account.id).where(Account.organization_id == org_id))).all()
    by_code = {code: account_id for code, account_id in rows}
    try:
        return {name: by_code[code] for name, code in ACCOUNT_CODE.items()}
    except KeyError:
        raise HTTPException(status_code=500, detail="Accounting is not set up for this business")


async def _today(db: AsyncSession, org_id: uuid.UUID) -> date:
    org = await db.get(Organization, org_id)
    return datetime.now(ZoneInfo(org.timezone or "UTC")).date()


def _cents(value: Decimal) -> int:
    return int((Decimal(value) * 100).to_integral_value())


# ------------------------------------------------------------- daily totals


class DailyAmount(BaseModel):
    method: Method
    amount_cents: int = Field(ge=0, le=MAX_CENTS)
    currency: str | None = Field(default=None, max_length=3)  # None = main currency


class DailyTotalsIn(BaseModel):
    day: date
    till: str = Field(default="", max_length=60)
    amounts: list[DailyAmount] = Field(min_length=1, max_length=10)
    note: str | None = Field(default=None, max_length=300)

    @field_validator("till")
    @classmethod
    def _clean(cls, v: str) -> str:
        return " ".join(v.split())


class DailyTotalsOut(BaseModel):
    id: uuid.UUID
    day: date
    till: str
    total_cents: int
    by_method: dict[str, int]
    note: str | None


def _daily_id(org_id: uuid.UUID, day: date, till: str) -> uuid.UUID:
    return uuid.uuid5(_NS, f"{org_id}|{day.isoformat()}|{till.lower()}")


async def _active_count(db: AsyncSession, org_id: uuid.UUID, source_id: uuid.UUID) -> int:
    rows = (
        await db.execute(
            select(JournalEntry.source_type, func.count())
            .where(JournalEntry.organization_id == org_id, JournalEntry.source_id == source_id,
                   JournalEntry.source_type.in_([DAILY, DAILY_REVERSAL]), JournalEntry.status == "posted")
            .group_by(JournalEntry.source_type)
        )
    ).all()
    counts = dict(rows)
    return counts.get(DAILY, 0) - counts.get(DAILY_REVERSAL, 0)


@router.post("/daily-totals", response_model=DailyTotalsOut, status_code=201)
async def record_daily_totals(
    body: DailyTotalsIn,
    ctx: OrgContext = Depends(require_permission("sales.create")),
    db: AsyncSession = Depends(get_db),
):
    if body.day > await _today(db, ctx.organization_id):
        raise HTTPException(status_code=422, detail="The day cannot be in the future")
    by_method: dict[str, int] = {}
    conv = await Converter.for_org(db, await db.get(Organization, ctx.organization_id))
    foreign = []
    for a in body.amounts:
        try:
            validate_currency_precision(a.amount_cents, conv.exponent(a.currency))
        except ValueError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc
        money = await conv.to_main(a.currency, a.amount_cents, body.day)
        if money.currency and money.foreign_cents:
            foreign.append((a.method, money))
        by_method[a.method] = by_method.get(a.method, 0) + money.main_cents
    total = sum(by_method.values())
    if total <= 0:
        raise HTTPException(status_code=422, detail="Enter at least one amount")

    source_id = _daily_id(ctx.organization_id, body.day, body.till)
    await db.execute(text("select pg_advisory_xact_lock(hashtextextended(:k, 0))"), {"k": f"daily:{source_id}"})
    if await _active_count(db, ctx.organization_id, source_id) > 0:
        label = f" for till '{body.till}'" if body.till else ""
        raise HTTPException(status_code=409, detail=f"Totals for {body.day:%d %b %Y}{label} are already recorded. Delete them first to enter new figures.")

    accounts = await _accounts(db, ctx.organization_id)
    debit_by_account: dict[str, int] = {}
    for method, cents in by_method.items():
        if cents:
            account = METHOD_ACCOUNT[method]
            debit_by_account[account] = debit_by_account.get(account, 0) + cents
    lines = [JournalLineInput(accounts[acc], debit=Decimal(c) / 100, credit=Decimal(0)) for acc, c in debit_by_account.items()]
    lines.append(JournalLineInput(accounts["revenue"], debit=Decimal(0), credit=Decimal(total) / 100))
    methods = ", ".join(f"{m}={c}" for m, c in sorted(by_method.items()) if c)
    description = f"Daily sales totals{' · ' + body.till if body.till else ''} [{methods}]" + (f" · {body.note}" if body.note else "")
    await create_and_post_journal_entry(db, ctx.organization_id, body.day, lines, description=description[:500],
                                        source_type=DAILY, source_id=source_id, posted_by=ctx.user.id, commit=False)
    for method, money in foreign:
        record_movement(db, ctx.organization_id, money, method=method, direction="in", day=body.day,
                        source_type="daily_totals", source_id=source_id)
    record_audit_event(db, organization_id=ctx.organization_id, actor_user_id=ctx.user.id, action="daily_totals.recorded",
                       target_type="journal_entry", target_id=source_id, details={"day": body.day.isoformat(), "total_cents": total})
    await db.commit()
    return DailyTotalsOut(id=source_id, day=body.day, till=body.till, total_cents=total, by_method=by_method, note=body.note)


def _parse_methods(description: str) -> dict[str, int]:
    if "[" not in description:
        return {}
    inner = description.split("[", 1)[1].split("]", 1)[0]
    out = {}
    for part in inner.split(","):
        if "=" in part:
            k, v = part.strip().split("=", 1)
            out[k] = int(v)
    return out


@router.get("/daily-totals", response_model=list[DailyTotalsOut])
async def list_daily_totals(
    limit: int = Query(default=60, ge=1, le=366),
    ctx: OrgContext = Depends(require_permission("sales.view")),
    db: AsyncSession = Depends(get_db),
):
    entries = (
        await db.execute(
            select(JournalEntry)
            .where(JournalEntry.organization_id == ctx.organization_id, JournalEntry.source_type.in_([DAILY, DAILY_REVERSAL]),
                   JournalEntry.status == "posted")
            .order_by(JournalEntry.entry_date.desc(), JournalEntry.created_at.desc())
        )
    ).scalars().all()
    balance: dict[uuid.UUID, int] = {}
    for e in entries:
        balance[e.source_id] = balance.get(e.source_id, 0) + (1 if e.source_type == DAILY else -1)
    out, seen = [], set()
    for e in entries:
        if e.source_type != DAILY or e.source_id in seen or balance.get(e.source_id, 0) <= 0:
            continue
        seen.add(e.source_id)
        methods = _parse_methods(e.description or "")
        head = (e.description or "").split(" [", 1)[0]
        till = head.split(" · ", 1)[1] if " · " in head else ""
        note = (e.description or "").split("] · ", 1)[1] if "] · " in (e.description or "") else None
        out.append(DailyTotalsOut(id=e.source_id, day=e.entry_date, till=till, total_cents=sum(methods.values()), by_method=methods, note=note))
        if len(out) >= limit:
            break
    return out


@router.delete("/daily-totals/{totals_id}", status_code=204)
async def delete_daily_totals(
    totals_id: uuid.UUID,
    ctx: OrgContext = Depends(require_permission("sales.create")),
    db: AsyncSession = Depends(get_db),
):
    """Undo a day's totals with an exact reversing entry (the books keep both)."""
    await db.execute(text("select pg_advisory_xact_lock(hashtextextended(:k, 0))"), {"k": f"daily:{totals_id}"})
    if await _active_count(db, ctx.organization_id, totals_id) <= 0:
        raise HTTPException(status_code=404, detail="These totals were not found or were already deleted")
    original = (
        await db.execute(
            select(JournalEntry).where(JournalEntry.organization_id == ctx.organization_id, JournalEntry.source_id == totals_id,
                                       JournalEntry.source_type == DAILY).order_by(JournalEntry.created_at.desc()).limit(1)
        )
    ).scalar_one()
    lines = (await db.execute(select(JournalLine).where(JournalLine.journal_entry_id == original.id))).scalars().all()
    reversed_lines = [JournalLineInput(l.account_id, debit=Decimal(l.credit or 0), credit=Decimal(l.debit or 0)) for l in lines]
    await create_and_post_journal_entry(db, ctx.organization_id, original.entry_date, reversed_lines,
                                        description=f"Reversal of: {original.description}"[:500],
                                        source_type=DAILY_REVERSAL, source_id=totals_id, posted_by=ctx.user.id, commit=False)
    # Money in other currencies recorded with these totals goes back out too.
    moved = (await db.execute(select(CurrencyMovement).where(
        CurrencyMovement.organization_id == ctx.organization_id, CurrencyMovement.source_id == totals_id,
        CurrencyMovement.source_type == "daily_totals"))).scalars().all()
    net: dict[tuple[str, str], list[int]] = {}
    for m in moved:
        f, mm = net.setdefault((m.currency, m.account), [0, 0]), None
        f[0] += m.amount_foreign_cents
        f[1] += m.amount_main_cents
    for (currency, account), (f, mm) in net.items():
        if f or mm:
            db.add(CurrencyMovement(organization_id=ctx.organization_id, currency=currency, account=account,
                                    amount_foreign_cents=-f, amount_main_cents=-mm, movement_date=original.entry_date,
                                    source_type="daily_totals", source_id=totals_id))
    record_audit_event(db, organization_id=ctx.organization_id, actor_user_id=ctx.user.id, action="daily_totals.deleted",
                       target_type="journal_entry", target_id=totals_id, details={"day": original.entry_date.isoformat()})
    await db.commit()


# -------------------------------------------------------------- stock count


async def _inventory_value(db: AsyncSession, org_id: uuid.UUID, as_of: date) -> int:
    value = await db.scalar(
        select(func.coalesce(func.sum(JournalLine.debit), 0) - func.coalesce(func.sum(JournalLine.credit), 0))
        .select_from(JournalLine)
        .join(JournalEntry, JournalEntry.id == JournalLine.journal_entry_id)
        .join(Account, Account.id == JournalLine.account_id)
        .where(JournalEntry.organization_id == org_id, Account.organization_id == org_id, JournalEntry.status == "posted",
               Account.account_code == ACCOUNT_CODE["inventory"], JournalEntry.entry_date <= as_of)
    )
    return _cents(value or 0)


class StockCountPreview(BaseModel):
    as_of: date
    book_value_cents: int
    last_count: date | None
    item_level_sales_since_last_count: int


class StockCountIn(BaseModel):
    as_of: date
    counted_value_cents: int = Field(ge=0, le=MAX_CENTS)
    note: str | None = Field(default=None, max_length=300)


class StockCountOut(BaseModel):
    as_of: date
    book_value_cents: int
    counted_value_cents: int
    cost_of_goods_sold_cents: int   # positive: stock used up / sold; negative: more stock than the books showed


@router.get("/stock-count", response_model=StockCountPreview)
async def stock_count_preview(
    as_of: date | None = None,
    ctx: OrgContext = Depends(require_permission("reports.view")),
    db: AsyncSession = Depends(get_db),
):
    day = as_of or await _today(db, ctx.organization_id)
    last = await db.scalar(select(func.max(JournalEntry.entry_date)).where(
        JournalEntry.organization_id == ctx.organization_id, JournalEntry.source_type == COUNT, JournalEntry.status == "posted"))
    from app.models.sales import Sale  # item-level sales already move cost of goods
    item_sales = await db.scalar(select(func.count(Sale.id)).where(
        Sale.organization_id == ctx.organization_id, Sale.status.in_(("completed", "refunded")), Sale.sale_date <= day,
        *( [Sale.sale_date > last] if last else [] )))
    return StockCountPreview(as_of=day, book_value_cents=await _inventory_value(db, ctx.organization_id, day),
                             last_count=last, item_level_sales_since_last_count=int(item_sales or 0))


@router.post("/stock-count", response_model=StockCountOut, status_code=201)
async def record_stock_count(
    body: StockCountIn,
    ctx: OrgContext = Depends(require_permission("inventory.adjust")),
    db: AsyncSession = Depends(get_db),
):
    if body.as_of > await _today(db, ctx.organization_id):
        raise HTTPException(status_code=422, detail="The count date cannot be in the future")
    try:
        validate_currency_precision(body.counted_value_cents, ctx.currency_exponent)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    await db.execute(text("select pg_advisory_xact_lock(hashtextextended(:k, 0))"), {"k": f"count:{ctx.organization_id}"})
    book = await _inventory_value(db, ctx.organization_id, body.as_of)
    used = book - body.counted_value_cents
    if used != 0:
        accounts = await _accounts(db, ctx.organization_id)
        amount = Decimal(abs(used)) / 100
        if used > 0:   # stock went down: it was sold (or lost) -> cost of goods sold
            lines = [JournalLineInput(accounts["cogs"], debit=amount, credit=Decimal(0)),
                     JournalLineInput(accounts["inventory"], debit=Decimal(0), credit=amount)]
        else:          # more stock than the books showed
            lines = [JournalLineInput(accounts["inventory"], debit=amount, credit=Decimal(0)),
                     JournalLineInput(accounts["cogs"], debit=Decimal(0), credit=amount)]
        await create_and_post_journal_entry(
            db, ctx.organization_id, body.as_of, lines,
            description=f"Stock count: counted {body.counted_value_cents / 100:,.2f} at cost, books showed {book / 100:,.2f}"
                        + (f" · {body.note}" if body.note else ""),
            source_type=COUNT, source_id=uuid.uuid4(), posted_by=ctx.user.id, commit=False)
    record_audit_event(db, organization_id=ctx.organization_id, actor_user_id=ctx.user.id, action="stock_count.recorded",
                       target_type="journal_entry", target_id=None,
                       details={"as_of": body.as_of.isoformat(), "counted_cents": body.counted_value_cents, "book_cents": book})
    await db.commit()
    return StockCountOut(as_of=body.as_of, book_value_cents=book, counted_value_cents=body.counted_value_cents, cost_of_goods_sold_cents=used)
