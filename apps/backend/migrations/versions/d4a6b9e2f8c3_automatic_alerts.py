"""Automatic stock and delivery alerts: on by default, SMS, one message per event.

Revision ID: d4a6b9e2f8c3
Revises: c3f5a8d1e7b2
"""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision = "d4a6b9e2f8c3"
down_revision = "c3f5a8d1e7b2"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("stock_alert_settings", sa.Column("sms_enabled", sa.Boolean(), nullable=False, server_default=sa.true()))
    op.add_column("stock_alert_settings", sa.Column("phones", postgresql.ARRAY(sa.String()), nullable=False,
                                                    server_default="{}"))
    op.alter_column("stock_alert_settings", "email_enabled", server_default=sa.true())
    # Alerts are automatic now: nobody has to switch them on.
    op.execute("UPDATE stock_alert_settings SET email_enabled = true")
    op.create_table(
        "stock_alert_log",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True),
        sa.Column("organization_id", postgresql.UUID(as_uuid=True),
                  sa.ForeignKey("organizations.id", ondelete="CASCADE"), nullable=False),
        sa.Column("kind", sa.String(12), nullable=False),          # low | due | overdue
        sa.Column("ref_id", postgresql.UUID(as_uuid=True), nullable=False),  # product or order line
        sa.Column("event_key", sa.String(40), nullable=False),
        sa.Column("email_status", sa.String(16), nullable=False, server_default="skipped"),
        sa.Column("sms_status", sa.String(16), nullable=False, server_default="skipped"),
        sa.Column("attempts", sa.Integer(), nullable=False, server_default="1"),
        sa.Column("detail", sa.String(300), nullable=True),
        sa.Column("created_at", sa.DateTime(), nullable=False, server_default=sa.func.now()),
        sa.Column("updated_at", sa.DateTime(), nullable=False, server_default=sa.func.now()),
        sa.UniqueConstraint("organization_id", "kind", "ref_id", "event_key", name="uq_stock_alert_log_event"),
        sa.CheckConstraint("kind in ('low','due','overdue')", name="ck_stock_alert_log_kind"),
    )
    op.execute("ALTER TABLE stock_alert_log ENABLE ROW LEVEL SECURITY")
    op.execute("""DO $$ BEGIN
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
          EXECUTE 'REVOKE ALL ON stock_alert_log FROM anon, authenticated';
        END IF; END $$;""")


def downgrade() -> None:
    op.drop_table("stock_alert_log")
    op.alter_column("stock_alert_settings", "email_enabled", server_default=sa.false())
    op.drop_column("stock_alert_settings", "phones")
    op.drop_column("stock_alert_settings", "sms_enabled")
