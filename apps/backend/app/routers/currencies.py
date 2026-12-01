"""Settings > Currencies: the currencies a business trades in and the rates the owner sets."""
from datetime import date, datetime
from decimal import Decimal
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.database import get_db
from app.models.currency import BusinessCurrency, CurrencyMovement, ExchangeRate
from app.models.expenses import Expense
from app.models.organization import Organization
from app.models.payments import Payment
from app.models.product import Product
from app.models.purchases import Purchase
from app.models.sales import Sale
from app.plans import limit_error, plan_limits
from app.permissions import OrgContext, get_org_context, require_permission
from app.services.audit import record_audit_event
from app.services.currency import holdings, revalue, round_to_exponent, validate_new_currency, validate_rate

router = APIRouter(prefix="/api/v1/currencies", tags=["currencies"])


class HoldingOut(BaseModel):
    cash_cents: int = 0          # in the currency itself
    bank_cents: int = 0          # bank, MoMo and card, in the currency itself
    value_main_cents: int = 0    # what it's worth today in the main currency


class CurrencyOut(BaseModel):
    currency: str
    currency_exponent: int
    rate: Decimal | None = None          # 1 unit = rate main units
    rate_effective_on: date | None = None
    held: HoldingOut


class CurrenciesOut(BaseModel):
    main: str
    main_exponent: int
    currencies: list[CurrencyOut]


class CurrencyAdd(BaseModel):
    currency: str = Field(min_length=3, max_length=3)
    rate: Decimal = Field(gt=0)


class RateIn(BaseModel):
    rate: Decimal = Field(gt=0)
    effective_on: date | None = None


class RateOut(BaseModel):
    rate: Decimal
    effective_on: date
    created_at: datetime | None


class RateSetOut(BaseModel):
    currency: str
    rate: Decimal
    effective_on: date
    revaluation_main_cents: int   # gain (+) or loss (-) booked on money held in this currency


async def _today(db: AsyncSession, org_id) -> date:
    tz = await db.scalar(select(Organization.timezone).where(Organization.id == org_id))
    return datetime.now(ZoneInfo(tz or "UTC")).date()


async def _latest_rate(db, org_id, currency):
    return (await db.execute(
        select(ExchangeRate.rate, ExchangeRate.effective_on)
        .where(ExchangeRate.organization_id == org_id, ExchangeRate.currency == currency)
        .order_by(ExchangeRate.effective_on.desc(), ExchangeRate.created_at.desc()).limit(1)
    )).first()


@router.get("", response_model=CurrenciesOut)
async def list_currencies(ctx: OrgContext = Depends(get_org_context), db: AsyncSession = Depends(get_db)):
    extra = (await db.execute(
        select(BusinessCurrency).where(BusinessCurrency.organization_id == ctx.organization_id).order_by(BusinessCurrency.created_at)
    )).scalars().all()
    held = await holdings(db, ctx.organization_id)
    out = []
    for c in extra:
        latest = await _latest_rate(db, ctx.organization_id, c.currency)
        h = HoldingOut()
        for row in held:
            if row["currency"] == c.currency:
                if row["account"] == "cash":
                    h.cash_cents = row["foreign_cents"]
                else:
                    h.bank_cents = row["foreign_cents"]
        if latest:
            h.value_main_cents = round_to_exponent(Decimal(h.cash_cents + h.bank_cents) * latest[0], ctx.currency_exponent)
        out.append(CurrencyOut(currency=c.currency, currency_exponent=c.currency_exponent,
                               rate=latest[0] if latest else None, rate_effective_on=latest[1] if latest else None, held=h))
    return CurrenciesOut(main=ctx.currency.upper(), main_exponent=ctx.currency_exponent, currencies=out)


@router.post("", response_model=CurrencyOut, status_code=201)
async def add_currency(body: CurrencyAdd, ctx: OrgContext = Depends(require_permission("settings.manage")),
                       db: AsyncSession = Depends(get_db)):
    code, exponent = validate_new_currency(ctx.currency, body.currency)
    rate = validate_rate(body.rate)
    if await db.scalar(select(BusinessCurrency.id).where(BusinessCurrency.organization_id == ctx.organization_id, BusinessCurrency.currency == code)):
        raise HTTPException(status_code=409, detail=f"{code} is already added.")
    held = await db.scalar(select(func.count()).select_from(BusinessCurrency).where(BusinessCurrency.organization_id == ctx.organization_id))
    plan = plan_limits(ctx)
    if held >= plan.max_extra_currencies and plan.max_extra_currencies < 5:
        raise limit_error("extra currencies" if plan.max_extra_currencies != 1 else "extra currency", plan.max_extra_currencies, plan)
    if held >= 5:
        raise HTTPException(status_code=422, detail="A business can use up to 5 other currencies.")
    today = await _today(db, ctx.organization_id)
    db.add(BusinessCurrency(organization_id=ctx.organization_id, currency=code, currency_exponent=exponent))
    db.add(ExchangeRate(organization_id=ctx.organization_id, currency=code, rate=rate, effective_on=today, created_by=ctx.user.id))
    record_audit_event(db, organization_id=ctx.organization_id, actor_user_id=ctx.user.id, action="currency.added",
                       target_type="organization", target_id=ctx.organization_id, details={"currency": code, "rate": str(rate)})
    await db.commit()
    return CurrencyOut(currency=code, currency_exponent=exponent, rate=rate, rate_effective_on=today, held=HoldingOut())


@router.post("/{currency}/rate", response_model=RateSetOut)
async def set_rate(currency: str, body: RateIn, ctx: OrgContext = Depends(require_permission("settings.manage")),
                   db: AsyncSession = Depends(get_db)):
    code = currency.upper()
    if not await db.scalar(select(BusinessCurrency.id).where(BusinessCurrency.organization_id == ctx.organization_id, BusinessCurrency.currency == code)):
        raise HTTPException(status_code=404, detail=f"{code} is not one of this business's currencies.")
    rate = validate_rate(body.rate)
    today = await _today(db, ctx.organization_id)
    day = body.effective_on or today
    if day > today:
        raise HTTPException(status_code=422, detail="A rate can start today or on an earlier date, not in the future.")
    org = await db.get(Organization, ctx.organization_id, with_for_update=True)
    latest = await _latest_rate(db, ctx.organization_id, code)
    db.add(ExchangeRate(organization_id=ctx.organization_id, currency=code, rate=rate, effective_on=day, created_by=ctx.user.id))
    gain = 0
    if latest is None or day >= latest[1]:
        # The newest rate: money held in this currency is now worth a different amount.
        gain = await revalue(db, org, code, rate, day, ctx.user.id)
    record_audit_event(db, organization_id=ctx.organization_id, actor_user_id=ctx.user.id, action="currency.rate_set",
                       target_type="organization", target_id=ctx.organization_id,
                       details={"currency": code, "rate": str(rate), "effective_on": day.isoformat(), "revaluation_cents": gain})
    await db.commit()
    return RateSetOut(currency=code, rate=rate, effective_on=day, revaluation_main_cents=gain)


@router.get("/{currency}/rates", response_model=list[RateOut])
async def rate_history(currency: str, ctx: OrgContext = Depends(get_org_context), db: AsyncSession = Depends(get_db)):
    rows = (await db.execute(
        select(ExchangeRate.rate, ExchangeRate.effective_on, ExchangeRate.created_at)
        .where(ExchangeRate.organization_id == ctx.organization_id, ExchangeRate.currency == currency.upper())
        .order_by(ExchangeRate.effective_on.desc(), ExchangeRate.created_at.desc()).limit(100)
    )).all()
    return [RateOut(rate=r, effective_on=d, created_at=c) for r, d, c in rows]


@router.delete("/{currency}", status_code=204)
async def remove_currency(currency: str, ctx: OrgContext = Depends(require_permission("settings.manage")),
                          db: AsyncSession = Depends(get_db)):
    code = currency.upper()
    org_id = ctx.organization_id
    row = await db.scalar(select(BusinessCurrency).where(BusinessCurrency.organization_id == org_id, BusinessCurrency.currency == code))
    if row is None:
        raise HTTPException(status_code=404, detail=f"{code} is not one of this business's currencies.")
    used = any([
        await db.scalar(select(func.count()).select_from(t).where(t.organization_id == org_id, getattr(t, col) == code))
        for t, col in ((Sale, "currency"), (Payment, "currency"), (Expense, "currency"), (Purchase, "currency"),
                       (Product, "price_currency"), (CurrencyMovement, "currency"))
    ])
    if used:
        raise HTTPException(status_code=409, detail=f"{code} is already used in your records, so it stays. You can simply stop using it.")
    await db.delete(row)
    await db.execute(ExchangeRate.__table__.delete().where(ExchangeRate.organization_id == org_id, ExchangeRate.currency == code))
    await db.commit()
