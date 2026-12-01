"""WhatsApp bookkeeping: connected numbers and received messages.

Revision ID: e5b8d1f3a7c4
Revises: d4a7c2e9f1b3
"""
import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "e5b8d1f3a7c4"
down_revision = "d4a7c2e9f1b3"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "whatsapp_links",
        sa.Column("id", sa.UUID(), nullable=False),
        sa.Column("organization_id", sa.UUID(), nullable=False),
        sa.Column("user_id", sa.UUID(), nullable=False),
        sa.Column("phone", sa.String(20), nullable=True),
        sa.Column("code_hash", sa.String(64), nullable=True),
        sa.Column("code_expires_at", sa.DateTime(), nullable=True),
        sa.Column("verified_at", sa.DateTime(), nullable=True),
        sa.Column("last_message_at", sa.DateTime(), nullable=True),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.ForeignKeyConstraint(["organization_id"], ["organizations.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("organization_id", "user_id", name="uq_whatsapp_links_member"),
    )
    op.create_index("uq_whatsapp_links_phone", "whatsapp_links", ["phone"], unique=True,
                    postgresql_where=sa.text("verified_at IS NOT NULL"))

    op.create_table(
        "whatsapp_messages",
        sa.Column("id", sa.UUID(), nullable=False),
        sa.Column("wa_message_id", sa.String(200), nullable=False),
        sa.Column("phone", sa.String(20), nullable=False),
        sa.Column("organization_id", sa.UUID(), nullable=True),
        sa.Column("user_id", sa.UUID(), nullable=True),
        sa.Column("kind", sa.String(20), nullable=False),
        sa.Column("body", sa.Text(), nullable=True),
        sa.Column("intent", sa.String(20), nullable=True),
        sa.Column("status", sa.String(20), nullable=False),
        sa.Column("pending", postgresql.JSONB(), nullable=True),
        sa.Column("result_id", sa.UUID(), nullable=True),
        sa.Column("reply", sa.Text(), nullable=True),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.ForeignKeyConstraint(["organization_id"], ["organizations.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="SET NULL"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("wa_message_id", name="uq_whatsapp_messages_wa_id"),
    )
    op.create_index("ix_whatsapp_messages_phone_created", "whatsapp_messages", ["phone", "created_at"])
    op.create_index("ix_whatsapp_messages_org_created", "whatsapp_messages", ["organization_id", "created_at"])

    # Only the API reads or writes these tables.
    for table in ("whatsapp_links", "whatsapp_messages"):
        op.execute(f"ALTER TABLE {table} ENABLE ROW LEVEL SECURITY")
        op.execute(f"""
            DO $$ BEGIN
              IF (SELECT count(*) = 2 FROM pg_roles WHERE rolname IN ('anon', 'authenticated')) THEN
                REVOKE ALL ON {table} FROM anon, authenticated;
              END IF;
            END $$;
        """)


def downgrade() -> None:
    op.drop_index("ix_whatsapp_messages_org_created", table_name="whatsapp_messages")
    op.drop_index("ix_whatsapp_messages_phone_created", table_name="whatsapp_messages")
    op.drop_table("whatsapp_messages")
    op.drop_index("uq_whatsapp_links_phone", table_name="whatsapp_links")
    op.drop_table("whatsapp_links")
