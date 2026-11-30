"""Converting between a business's currencies, and keeping track of money held in each.

Rules:
* The books are kept in the main currency (organizations.currency).
* A rate means: 1 unit of the other currency = `rate` units of the main currency.
  The owner sets it; it applies from its date until the next rate.
* An amount in another currency is converted at the rate of its own day and
  rounded half-up to what the main currency allows (whole units for RWF, cents for USD).
* Money held in another currency (cash, or bank / MoMo / card) is tracked as
  currency movements. When the owner changes a rate, those holdings are revalued
  and the difference is booked as an exchange gain or loss.
"""
from __future__ import annotations

import uuid
from dataclasses import dataclass
from datetime import date
from decimal import ROUND_HALF_UP, Decimal

from fastapi import HTTPException
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.accounting import Account
from app.models.currency import BusinessCurrency, CurrencyMovement, ExchangeRate
from app.models.organization import Organization
from app.money import SUPPORTED_CURRENCIES, currency_exponent, currency_scale, validate_currency_precision

FX_ACCOUNT_CODE = "7100"
FX_ACCOUNT_NAME = "Exchange gains and losses"
MAX_RATE = Decimal("1000000000")


def method_account(method: str) -> str:
    """Where a payment method's money sits: the till (cash) or the bank side (bank, MoMo, card...)."""
    return "cash" if method == "cash" else "bank"


def round_to_exponent(value: Decimal, exponent: int) -> int:
    """Decimal hundredths -> integer hundredths rounded half-up to the currency's precision (signed)."""
    step = Decimal(currency_scale(exponent))
    sign = -1 if value < 0 else 1
    units = (abs(value) / step).quantize(Decimal(1), rounding=ROUND_HALF_UP)
    return sign * int(units * step)


def normalise_code(currency: str | None) -> str | None:
    if currency is None:
        return None
    code = currency.strip().upper()
    return code or None


@dataclass
class Money:
    """An amount as handed over, and what it is worth in the main currency."""
    currency: str | None          # None = main currency
    foreign_cents: int | None     # the amount in its own currency (None for main)
    main_cents: int
    rate: Decimal | None


class Converter:
    """Per-request helper: knows the business's currencies and caches rates by (currency, day)."""

    def __init__(self, db: AsyncSession, org: Organization, extra: dict[str, int]):
        self.db = db
        self.org = org
        self.main = org.currency.upper()
        self.main_exponent = org.currency_exponent
        self.extra = extra
        self._rates: dict[tuple[str, date], Decimal] = {}

    @classmethod
    async def for_org(cls, db: AsyncSession, org: Organization) -> "Converter":
        rows = (await db.execute(
            select(BusinessCurrency.currency, BusinessCurrency.currency_exponent).where(BusinessCurrency.organization_id == org.id)
        )).all()
        return cls(db, org, {c: e for c, e in rows})

    @property
    def main_unit(self) -> int:
        """The smallest main-currency amount, in hundredths (1 for USD cents, 100 for whole RWF)."""
        return currency_scale(self.main_exponent)

    def is_main(self, currency: str | None) -> bool:
        code = normalise_code(currency)
        return code is None or code == self.main

    def exponent(self, currency: str | None) -> int:
        code = normalise_code(currency)
        if code is None or code == self.main:
            return self.main_exponent
        if code not in self.extra:
            raise HTTPException(status_code=422, detail=f"{code} is not one of this business's currencies. Add it in Settings > Currencies.")
        return self.extra[code]

    def check(self, currency: str | None) -> str | None:
        """None for the main currency, else the upper-case code (422 if the business doesn't use it)."""
        code = normalise_code(currency)
        if code is None or code == self.main:
            return None
        self.exponent(code)
        return code

    async def rate(self, currency: str, day: date) -> Decimal:
        key = (currency, day)
        if key not in self._rates:
            rate = await self.db.scalar(
                select(ExchangeRate.rate)
                .where(ExchangeRate.organization_id == self.org.id, ExchangeRate.currency == currency, ExchangeRate.effective_on <= day)
                .order_by(ExchangeRate.effective_on.desc(), ExchangeRate.created_at.desc())
                .limit(1)
            )
            if rate is None:
                # Before the first rate was set: use the earliest rate there is.
                rate = await self.db.scalar(
                    select(ExchangeRate.rate)
                    .where(ExchangeRate.organization_id == self.org.id, ExchangeRate.currency == currency)
                    .order_by(ExchangeRate.effective_on, ExchangeRate.created_at)
                    .limit(1)
                )
            if rate is None:
                raise HTTPException(status_code=422, detail=f"Set the {currency} exchange rate in Settings > Currencies first.")
            self._rates[key] = Decimal(rate)
        return self._rates[key]

    async def to_main(self, currency: str | None, cents: int, day: date) -> Money:
        """An amount in `currency` (hundredths of it) -> Money with its main-currency value."""
        code = self.check(currency)
        if code is None:
            return Money(None, None, cents, None)
        try:
            validate_currency_precision(cents, self.extra[code])
        except ValueError as exc:
            raise HTTPException(status_code=422, detail=f"{code}: {exc}") from exc
        rate = await self.rate(code, day)
        return Money(code, cents, round_to_exponent(Decimal(cents) * rate, self.main_exponent), rate)

    async def from_main(self, currency: str | None, main_cents: int, day: date) -> int:
        """A main-currency amount shown in `currency` (rounded to that currency's precision)."""
        code = self.check(currency)
        if code is None:
            return main_cents
        rate = await self.rate(code, day)
        return round_to_exponent(Decimal(main_cents) / rate, self.extra[code])

    async def convert(self, from_currency: str | None, cents: int, to_currency: str | None, day: date) -> int:
        """Between any two of the business's currencies (via the main currency's rate)."""
        src, dst = self.check(from_currency), self.check(to_currency)
        if src == dst:
            return cents
        if src is None:
            return await self.from_main(dst, cents, day)
        rate_src = await self.rate(src, day)
        if dst is None:
            return round_to_exponent(Decimal(cents) * rate_src, self.main_exponent)
        rate_dst = await self.rate(dst, day)
        return round_to_exponent(Decimal(cents) * rate_src / rate_dst, self.extra[dst])


def record_movement(db: AsyncSession, org_id: uuid.UUID, money: Money, *, method: str, direction: str,
                    day: date, source_type: str, source_id: uuid.UUID | None) -> None:
    """Note money in another currency moving in (+) or out (-) of the till or bank side."""
    if money.currency is None or money.foreign_cents is None:
        return
    sign = 1 if direction == "in" else -1
    db.add(CurrencyMovement(
        id=uuid.uuid4(), organization_id=org_id, currency=money.currency, account=method_account(method),
        amount_foreign_cents=sign * money.foreign_cents, amount_main_cents=sign * money.main_cents,
        movement_date=day, source_type=source_type, source_id=source_id,
    ))


async def holdings(db: AsyncSession, org_id: uuid.UUID) -> list[dict]:
    """Per currency and account: how much is held (in that currency) and what the books value it at (main)."""
    rows = (await db.execute(
        select(CurrencyMovement.currency, CurrencyMovement.account,
               func.coalesce(func.sum(CurrencyMovement.amount_foreign_cents), 0),
               func.coalesce(func.sum(CurrencyMovement.amount_main_cents), 0))
        .where(CurrencyMovement.organization_id == org_id)
        .group_by(CurrencyMovement.currency, CurrencyMovement.account)
    )).all()
    return [{"currency": c, "account": a, "foreign_cents": int(f), "book_main_cents": int(m)} for c, a, f, m in rows]


async def ensure_fx_account(db: AsyncSession, org_id: uuid.UUID) -> uuid.UUID:
    account_id = await db.scalar(select(Account.id).where(Account.organization_id == org_id, Account.account_code == FX_ACCOUNT_CODE))
    if account_id is None:
        account = Account(id=uuid.uuid4(), organization_id=org_id, account_code=FX_ACCOUNT_CODE, name=FX_ACCOUNT_NAME,
                          account_type="other_income", normal_balance="credit", is_system_account=True)
        db.add(account)
        await db.flush()
        account_id = account.id
    return account_id


async def revalue(db: AsyncSession, org: Organization, currency: str, rate: Decimal, day: date, user_id: uuid.UUID) -> int:
    """Bring the books' value of money held in `currency` to the new rate. Returns the gain (+) or loss (-)."""
    from app.services.accounting.journal_service import JournalLineInput, create_and_post_journal_entry
    from app.services.sales_service import _account_ids

    total = 0
    lines = []
    accounts = None
    for h in await holdings(db, org.id):
        if h["currency"] != currency:
            continue
        target = round_to_exponent(Decimal(h["foreign_cents"]) * rate, org.currency_exponent)
        diff = target - h["book_main_cents"]
        if diff == 0:
            continue
        if accounts is None:
            accounts = await _account_ids(db, org.id)
        db.add(CurrencyMovement(id=uuid.uuid4(), organization_id=org.id, currency=currency, account=h["account"],
                                amount_foreign_cents=0, amount_main_cents=diff, movement_date=day,
                                source_type="revaluation", source_id=None))
        amount = Decimal(abs(diff)) / 100
        account_id = accounts[h["account"]]
        lines.append(JournalLineInput(account_id, debit=amount) if diff > 0 else JournalLineInput(account_id, credit=amount))
        total += diff
    if not lines:
        return 0
    fx = await ensure_fx_account(db, org.id)
    amount = Decimal(abs(total)) / 100
    if total > 0:
        lines.append(JournalLineInput(fx, credit=amount))
    elif total < 0:
        lines.append(JournalLineInput(fx, debit=amount))
    if total != 0 or len(lines) > 1:
        await create_and_post_journal_entry(
            db, org.id, day, [l for l in lines],
            description=f"{currency} held revalued at 1 {currency} = {rate.normalize():f} {org.currency.upper()}",
            source_type="fx_revaluation", source_id=uuid.uuid4(), posted_by=user_id, commit=False,
        )
    return total


def validate_new_currency(main: str, currency: str) -> tuple[str, int]:
    code = (currency or "").strip().upper()
    if code not in SUPPORTED_CURRENCIES:
        raise HTTPException(status_code=422, detail=f"{code or 'That'} is not a currency we support yet.")
    if code == main.upper():
        raise HTTPException(status_code=422, detail=f"{code} is already your main currency.")
    return code, currency_exponent(code)


def validate_rate(rate: Decimal) -> Decimal:
    if rate <= 0 or rate > MAX_RATE:
        raise HTTPException(status_code=422, detail="Enter a rate above 0.")
    return rate.quantize(Decimal("0.00000000000001"))
