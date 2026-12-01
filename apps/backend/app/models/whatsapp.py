import uuid
from datetime import datetime

from sqlalchemy import DateTime, ForeignKey, Index, String, Text, UniqueConstraint, text
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.database import Base


class WhatsAppLink(Base):
    """A team member's WhatsApp number, connected to one business.

    The member asks the app for a one-time code and sends "LINK <code>" from their
    phone to the BusinessIQ number: that proves the number is theirs. Only the code's
    hash is stored.
    """

    __tablename__ = "whatsapp_links"
    __table_args__ = (
        UniqueConstraint("organization_id", "user_id", name="uq_whatsapp_links_member"),
        # A number can be connected to one business at a time.
        Index("uq_whatsapp_links_phone", "phone", unique=True, postgresql_where=text("verified_at IS NOT NULL")),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID, primary_key=True, default=uuid.uuid4)
    organization_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("organizations.id", ondelete="CASCADE"), nullable=False)
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    phone: Mapped[str | None] = mapped_column(String(20), nullable=True)          # digits only, with country code
    code_hash: Mapped[str | None] = mapped_column(String(64), nullable=True)
    code_expires_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    verified_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    last_message_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, nullable=False, default=datetime.utcnow)


class WhatsAppMessage(Base):
    """One message received on WhatsApp, what it was understood as, and what happened.

    `wa_message_id` is unique, so a webhook Meta delivers twice is handled once.
    A sale or expense waits here as `pending` until the sender replies YES.
    """

    __tablename__ = "whatsapp_messages"
    __table_args__ = (
        Index("ix_whatsapp_messages_phone_created", "phone", "created_at"),
        Index("ix_whatsapp_messages_org_created", "organization_id", "created_at"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID, primary_key=True, default=uuid.uuid4)
    wa_message_id: Mapped[str] = mapped_column(String(200), nullable=False, unique=True)
    phone: Mapped[str] = mapped_column(String(20), nullable=False)
    organization_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("organizations.id", ondelete="CASCADE"), nullable=True)
    user_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    kind: Mapped[str] = mapped_column(String(20), nullable=False)        # text | audio | image | document | other
    body: Mapped[str | None] = mapped_column(Text, nullable=True)        # the text, or what the voice note said
    intent: Mapped[str | None] = mapped_column(String(20), nullable=True)
    # received | pending | saved | cancelled | answered | replied | error
    status: Mapped[str] = mapped_column(String(20), nullable=False, default="received")
    pending: Mapped[dict | None] = mapped_column(JSONB, nullable=True)   # what YES will save
    result_id: Mapped[uuid.UUID | None] = mapped_column(UUID, nullable=True)  # the sale or expense saved
    reply: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, nullable=False, default=datetime.utcnow)
