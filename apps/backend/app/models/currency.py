"""A business's second (and third...) currencies.

The business keeps its books in its main currency (organizations.currency). It can
add other currencies it trades in, with the rate the owner sets. Every amount in
another currency is converted to the main currency at the rate of its day for the
books, and the original amount is kept beside it. Cash and mobile money held in
another currency are tracked as currency movements, so the owner can see how much
of each currency is in the till and the books can be revalued when the rate moves.
"""
import uuid
from datetime import date, datetime
from decimal import Decimal

from sqlalchemy import BigInteger, CheckConstraint, Date, DateTime, ForeignKey, Index, Integer, Numeric, String, UniqueConstraint
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.database import Base


class BusinessCurrency(Base):
    __tablename__ = "business_currencies"
    __table_args__ = (UniqueConstraint("organization_id", "currency", name="uq_business_currencies_org_currency"),)

    id: Mapped[uuid.UUID] = mapped_column(UUID, primary_key=True, default=uuid.uuid4)
    organization_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("organizations.id", ondelete="CASCADE"), nullable=False)
    currency: Mapped[str] = mapped_column(String(3), nullable=False)  # upper-case ISO code
    currency_exponent: Mapped[int] = mapped_column(Integer, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow)


class ExchangeRate(Base):
    """1 unit of `currency` = `rate` units of the business's main currency, from `effective_on`."""

    __tablename__ = "exchange_rates"
    __table_args__ = (
        CheckConstraint("rate > 0", name="ck_exchange_rates_positive"),
        Index("ix_exchange_rates_lookup", "organization_id", "currency", "effective_on"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID, primary_key=True, default=uuid.uuid4)
    organization_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("organizations.id", ondelete="CASCADE"), nullable=False)
    currency: Mapped[str] = mapped_column(String(3), nullable=False)
    rate: Mapped[Decimal] = mapped_column(Numeric(28, 14), nullable=False)
    effective_on: Mapped[date] = mapped_column(Date, nullable=False)
    created_by: Mapped[uuid.UUID | None] = mapped_column(UUID, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow)


class CurrencyMovement(Base):
    """Money in another currency coming into or going out of the till / bank / MoMo.

    amount_foreign_cents: signed, in the currency's own hundredths (+ in, - out).
    amount_main_cents: the same movement in the main currency as booked (signed).
    A revaluation has amount_foreign_cents = 0 and moves only the main value.
    """

    __tablename__ = "currency_movements"
    __table_args__ = (
        CheckConstraint("account IN ('cash', 'bank')", name="ck_currency_movements_account"),
        Index("ix_currency_movements_org_currency", "organization_id", "currency", "account"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID, primary_key=True, default=uuid.uuid4)
    organization_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("organizations.id", ondelete="CASCADE"), nullable=False)
    currency: Mapped[str] = mapped_column(String(3), nullable=False)
    account: Mapped[str] = mapped_column(String, nullable=False)  # cash | bank (bank includes MoMo and card)
    amount_foreign_cents: Mapped[int] = mapped_column(BigInteger, nullable=False)
    amount_main_cents: Mapped[int] = mapped_column(BigInteger, nullable=False)
    movement_date: Mapped[date] = mapped_column(Date, nullable=False)
    source_type: Mapped[str] = mapped_column(String, nullable=False)  # sale|refund|customer_payment|supplier_payment|expense|purchase|daily_totals|revaluation
    source_id: Mapped[uuid.UUID | None] = mapped_column(UUID, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow)
