"""Goods ordered from a supplier that have not arrived yet ("Pending"), and stock alert settings.

A pending item is not stock: it can't be sold and isn't counted as On hand. When it arrives
(all of it, or part), a normal received purchase is made for what arrived, so stock, costs,
what is owed to the supplier and the books work exactly like any other purchase.
"""
import uuid
from datetime import date, datetime

from sqlalchemy import (
    BigInteger, Boolean, CheckConstraint, Date, DateTime, ForeignKey, Integer, String, Text, UniqueConstraint,
)
from sqlalchemy.dialects.postgresql import ARRAY, UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.database import Base


class StockOrder(Base):
    __tablename__ = "stock_orders"
    __table_args__ = (
        UniqueConstraint("organization_id", "reference", name="uq_stock_orders_reference"),
        UniqueConstraint("organization_id", "idempotency_key", name="uq_stock_orders_idempotency"),
        CheckConstraint("status in ('open','done','cancelled')", name="ck_stock_orders_status"),
        CheckConstraint("pay_method is null or pay_method in ('cash','mobile_money','bank','card')",
                        name="ck_stock_orders_pay_method"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID, primary_key=True, default=uuid.uuid4)
    organization_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("organizations.id", ondelete="CASCADE"))
    supplier_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("suppliers.id"), nullable=True)
    reference: Mapped[str] = mapped_column(String(30), nullable=False)
    order_date: Mapped[date] = mapped_column(Date, nullable=False)
    expected_date: Mapped[date] = mapped_column(Date, nullable=False)
    # How the goods are paid for when they arrive: a method = paid on arrival, None = owed to the supplier.
    pay_method: Mapped[str | None] = mapped_column(String(20), nullable=True)
    status: Mapped[str] = mapped_column(String(12), nullable=False, default="open")
    note: Mapped[str | None] = mapped_column(Text, nullable=True)
    idempotency_key: Mapped[str | None] = mapped_column(String(128), nullable=True)
    created_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow)


class StockOrderItem(Base):
    __tablename__ = "stock_order_items"
    __table_args__ = (
        CheckConstraint("quantity > 0 AND received_quantity >= 0 AND cancelled_quantity >= 0 "
                        "AND received_quantity + cancelled_quantity <= quantity AND unit_cost_cents >= 0",
                        name="ck_stock_order_items_quantities"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID, primary_key=True, default=uuid.uuid4)
    order_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("stock_orders.id", ondelete="CASCADE"))
    organization_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("organizations.id", ondelete="CASCADE"))
    product_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("products.id"))
    position: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    quantity: Mapped[int] = mapped_column(BigInteger, nullable=False)
    received_quantity: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0)
    cancelled_quantity: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0)
    unit_cost_cents: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0)
    expected_date: Mapped[date] = mapped_column(Date, nullable=False)  # moved by "New date"
    last_received_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)


class StockAlertSettings(Base):
    __tablename__ = "stock_alert_settings"

    organization_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("organizations.id", ondelete="CASCADE"),
                                                       primary_key=True)
    email_enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    emails: Mapped[list[str]] = mapped_column(ARRAY(String), nullable=False, default=list)
    sms_enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    phones: Mapped[list[str]] = mapped_column(ARRAY(String), nullable=False, default=list)
    last_sent_on: Mapped[date | None] = mapped_column(Date, nullable=True)
    updated_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow)


class StockAlertLog(Base):
    """One row per alert event, so the same low stock or late delivery is never sent twice."""
    __tablename__ = "stock_alert_log"
    __table_args__ = (
        UniqueConstraint("organization_id", "kind", "ref_id", "event_key", name="uq_stock_alert_log_event"),
        CheckConstraint("kind in ('low','due','overdue')", name="ck_stock_alert_log_kind"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    organization_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("organizations.id", ondelete="CASCADE"))
    kind: Mapped[str] = mapped_column(String(12))
    ref_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True))
    event_key: Mapped[str] = mapped_column(String(40))
    email_status: Mapped[str] = mapped_column(String(16), default="skipped")
    sms_status: Mapped[str] = mapped_column(String(16), default="skipped")
    attempts: Mapped[int] = mapped_column(Integer, default=1)
    detail: Mapped[str | None] = mapped_column(String(300), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow)
    updated_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow)
