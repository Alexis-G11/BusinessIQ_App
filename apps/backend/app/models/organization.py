import uuid
from datetime import datetime, date
from sqlalchemy import Text, CheckConstraint, String, DateTime, Date, Integer
from sqlalchemy.orm import Mapped, mapped_column, relationship
from sqlalchemy.dialects.postgresql import UUID, JSONB
from app.database import Base


class Organization(Base):
    __tablename__ = "organizations"
    __table_args__ = (
        CheckConstraint("plan IN ('starter', 'growth', 'pro')", name="ck_organizations_plan"),
        CheckConstraint(
            "trial_ends_at IS NULL OR trial_started_at IS NULL OR trial_ends_at >= trial_started_at",
            name="ck_organizations_trial_window_order",
        ),
        CheckConstraint(
            "currency_exponent BETWEEN 0 AND 2",
            name="ck_organizations_currency_exponent",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID, primary_key=True, default=uuid.uuid4)
    name: Mapped[str] = mapped_column(String, nullable=False)
    legal_name: Mapped[str] = mapped_column(String, nullable=True)
    business_type: Mapped[str] = mapped_column(String, nullable=True)  # sole_proprietor|llc|corporation|partnership|other
    industry: Mapped[str] = mapped_column(String, nullable=True)
    country: Mapped[str] = mapped_column(String, default="RW", nullable=True)
    currency: Mapped[str] = mapped_column(String, default="rwf")
    currency_exponent: Mapped[int] = mapped_column(Integer, default=2, nullable=False)
    timezone: Mapped[str] = mapped_column(String, default="Africa/Kigali")
    tax_identifier: Mapped[str] = mapped_column(String, nullable=True)
    address: Mapped[dict] = mapped_column(JSONB, nullable=True)
    phone: Mapped[str] = mapped_column(String, nullable=True)
    email: Mapped[str] = mapped_column(String, nullable=True)
    website: Mapped[str] = mapped_column(String, nullable=True)
    fiscal_year_start: Mapped[date] = mapped_column(Date, nullable=True)

    # Platform (SaaS) billing — the business owner pays BusinessIQ
    stripe_customer_id: Mapped[str] = mapped_column(String, nullable=True)
    stripe_subscription_id: Mapped[str | None] = mapped_column(String, nullable=True)
    
    subscription_status: Mapped[str] = mapped_column(String, default="trialing")
    # Which paid plan (starter | growth | pro); applies once the subscription is active (app/plans.py).
    plan: Mapped[str] = mapped_column(String, nullable=False, default="starter", server_default="starter")
    trial_started_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    trial_ends_at: Mapped[datetime] = mapped_column(DateTime, nullable=True)
    business_size: Mapped[str] = mapped_column(String, nullable=True)  # micro|small|medium
    invoice_due_days: Mapped[int] = mapped_column(Integer, nullable=False, default=14, server_default="14")
    document_note: Mapped[str | None] = mapped_column(Text, nullable=True)  # printed on invoices: how to pay
    tax_rate_bps: Mapped[int] = mapped_column(Integer, default=0) #sales tax in basis points: 800 = 8.00%
    
    # Deleting a business: requested by the owner, carried out after a 7-day grace period.
    deletion_requested_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    deletion_requested_by_user_id: Mapped[uuid.UUID | None] = mapped_column(UUID, nullable=True)
    deletion_scheduled_for: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow)
    updated_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)

    organization_users: Mapped[list["OrganizationUser"]] = relationship(back_populates="organization")
