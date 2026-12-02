"""Business Health: the owner's own targets, and one saved assessment per day (history)."""
import uuid
from datetime import date, datetime
from decimal import Decimal

from sqlalchemy import Boolean, Date, DateTime, ForeignKey, Integer, Numeric, String, UniqueConstraint
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.database import Base


class BusinessTargets(Base):
    __tablename__ = "business_targets"

    organization_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("organizations.id", ondelete="CASCADE"), primary_key=True)
    net_margin_target: Mapped[Decimal | None] = mapped_column(Numeric(6, 2), nullable=True)    # % of sales kept as profit
    gross_margin_target: Mapped[Decimal | None] = mapped_column(Numeric(6, 2), nullable=True)  # % left after cost of goods
    cash_buffer_days: Mapped[int] = mapped_column(Integer, nullable=False, default=30)          # days of spending to keep
    supplier_terms_days: Mapped[int] = mapped_column(Integer, nullable=False, default=30)       # usual days to pay a bill
    updated_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow)
    updated_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"), nullable=True)


class HealthSnapshot(Base):
    __tablename__ = "business_health_snapshots"
    __table_args__ = (UniqueConstraint("organization_id", "day", name="uq_health_snapshot_day"),)

    id: Mapped[uuid.UUID] = mapped_column(UUID, primary_key=True, default=uuid.uuid4)
    organization_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("organizations.id", ondelete="CASCADE"))
    day: Mapped[date] = mapped_column(Date, nullable=False)
    overall: Mapped[str] = mapped_column(String(20), nullable=False)
    statuses: Mapped[dict] = mapped_column(JSONB, nullable=False)   # {"profitability": "good", ...}
    figures: Mapped[dict] = mapped_column(JSONB, nullable=False)    # a few key numbers for the history chart
    final: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow)
