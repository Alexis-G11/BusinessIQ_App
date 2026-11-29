import uuid
from datetime import datetime

from sqlalchemy import Boolean, CheckConstraint, DateTime, ForeignKey, Index, SmallInteger, String, Text, text
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.database import Base


class PlatformFeedback(Base):
    """What a BusinessIQ customer (a business owner or team member) thinks of BusinessIQ."""

    __tablename__ = "platform_feedback"
    __table_args__ = (
        CheckConstraint("rating BETWEEN 1 AND 5", name="ck_platform_feedback_rating"),
        CheckConstraint("kind IN ('review', 'problem', 'idea')", name="ck_platform_feedback_kind"),
        CheckConstraint("status IN ('new', 'published', 'hidden')", name="ck_platform_feedback_status"),
        CheckConstraint("status <> 'published' OR allow_public", name="ck_platform_feedback_publish_consent"),
        Index("ix_platform_feedback_created_at", "created_at"),
        Index("ix_platform_feedback_user_created", "user_id", "created_at"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID, primary_key=True, default=uuid.uuid4)
    user_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    organization_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("organizations.id", ondelete="SET NULL"), nullable=True
    )
    rating: Mapped[int] = mapped_column(SmallInteger, nullable=False)
    kind: Mapped[str] = mapped_column(String, nullable=False, server_default=text("'review'"))
    comment: Mapped[str | None] = mapped_column(Text, nullable=True)
    # Consent to show this review on BusinessIQ's website, with the name below.
    allow_public: Mapped[bool] = mapped_column(Boolean, nullable=False, server_default=text("false"))
    public_name: Mapped[str | None] = mapped_column(String, nullable=True)
    public_business: Mapped[str | None] = mapped_column(String, nullable=True)
    public_location: Mapped[str | None] = mapped_column(String, nullable=True)
    status: Mapped[str] = mapped_column(String, nullable=False, server_default=text("'new'"))
    page: Mapped[str | None] = mapped_column(String, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, nullable=False, default=datetime.utcnow)
    published_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
