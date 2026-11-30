import uuid
from datetime import datetime

from sqlalchemy import CheckConstraint, DateTime, ForeignKey, Index, Integer, String
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.database import Base


class AppProblem(Base):
    """Something that went wrong for a customer, recorded automatically for the BusinessIQ owner.

    Holds where and what failed, never form contents, amounts, names or tokens.
    Repeats of the same problem on the same day are counted on one row.
    """

    __tablename__ = "app_problems"
    __table_args__ = (
        CheckConstraint("source IN ('server', 'app')", name="ck_app_problems_source"),
        Index("ix_app_problems_last_seen", "last_seen_at"),
        Index("uq_app_problems_day", "day_key", unique=True),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID, primary_key=True, default=uuid.uuid4)
    source: Mapped[str] = mapped_column(String(10), nullable=False)
    organization_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("organizations.id", ondelete="SET NULL"), nullable=True)
    user_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    where: Mapped[str] = mapped_column(String(200), nullable=False)      # route or screen
    kind: Mapped[str] = mapped_column(String(100), nullable=False)       # error type or HTTP status
    message: Mapped[str] = mapped_column(String(500), nullable=False)    # short, scrubbed
    count: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    # One row per problem per business per day: hash of day + source + org + where + kind + message.
    day_key: Mapped[str] = mapped_column(String(64), nullable=False)
    first_seen_at: Mapped[datetime] = mapped_column(DateTime, nullable=False, default=datetime.utcnow)
    last_seen_at: Mapped[datetime] = mapped_column(DateTime, nullable=False, default=datetime.utcnow)
