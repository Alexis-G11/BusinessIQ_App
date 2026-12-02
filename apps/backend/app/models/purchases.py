import uuid
from datetime import date, datetime
from decimal import Decimal
from sqlalchemy import Numeric, BigInteger, CheckConstraint, Date, DateTime, ForeignKey, Integer, String, Text, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column
from sqlalchemy.dialects.postgresql import UUID
from app.database import Base


class Purchase(Base):
    __tablename__ = "purchases"
    __table_args__ = (
        UniqueConstraint("organization_id", "reference", name="uq_purchases_org_reference"),
        UniqueConstraint("organization_id", "idempotency_key", name="uq_purchases_org_idempotency"),
        CheckConstraint("status in ('ordered','received','cancelled')", name="ck_purchases_status_valid"),
        CheckConstraint(
            "total_cents >= 0 AND amount_paid_cents >= 0 AND amount_paid_cents <= total_cents",
            name="ck_purchases_amounts",
        ),
        CheckConstraint(
            "amount_paid_cents = total_cents OR supplier_id IS NOT NULL",
            name="ck_purchases_credit_supplier",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID, primary_key=True, default=uuid.uuid4)
    organization_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("organizations.id"))
    supplier_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("suppliers.id"), nullable=True)
    reference: Mapped[str] = mapped_column(String, nullable=False)
    purchase_date: Mapped[date] = mapped_column(Date, default=date.today)
    due_date: Mapped[date | None] = mapped_column(Date, nullable=True)  # when a bill on credit should be paid
    status: Mapped[str] = mapped_column(String, default="received")  # ordered|received|cancelled
    total_cents: Mapped[int] = mapped_column(BigInteger, nullable=False)
    amount_paid_cents: Mapped[int] = mapped_column(BigInteger, default=0, nullable=False)
    currency: Mapped[str | None] = mapped_column(String(3), nullable=True)
    exchange_rate: Mapped[Decimal | None] = mapped_column(Numeric(28, 14), nullable=True)
    total_foreign_cents: Mapped[int | None] = mapped_column(BigInteger, nullable=True)
    idempotency_key: Mapped[str] = mapped_column(String, nullable=True)
    note: Mapped[str] = mapped_column(Text, nullable=True)
    order_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("stock_orders.id"), nullable=True)  # arrived from this order
    created_by: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow)


class PurchaseItem(Base):
    __tablename__ = "purchase_items"
    __table_args__ = (
        CheckConstraint("quantity > 0 AND unit_cost_cents >= 0", name="ck_purchase_items_valid"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID, primary_key=True, default=uuid.uuid4)
    purchase_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("purchases.id"))
    product_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("products.id"))
    quantity: Mapped[int] = mapped_column(BigInteger, nullable=False)
    unit_cost_cents: Mapped[int] = mapped_column(BigInteger, nullable=False)  # what you paid, this time