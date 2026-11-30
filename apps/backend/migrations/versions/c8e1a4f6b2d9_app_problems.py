"""Problems recorded automatically for the BusinessIQ owner (pilot monitor).

Revision ID: c8e1a4f6b2d9
Revises: b3d5f7a9c1e2
"""
import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "c8e1a4f6b2d9"
down_revision = "b3d5f7a9c1e2"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "app_problems",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("source", sa.String(10), nullable=False),
        sa.Column("organization_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("user_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("where", sa.String(200), nullable=False),
        sa.Column("kind", sa.String(100), nullable=False),
        sa.Column("message", sa.String(500), nullable=False),
        sa.Column("count", sa.Integer(), nullable=False, server_default="1"),
        sa.Column("day_key", sa.String(64), nullable=False),
        sa.Column("first_seen_at", sa.DateTime(), nullable=False),
        sa.Column("last_seen_at", sa.DateTime(), nullable=False),
        sa.ForeignKeyConstraint(["organization_id"], ["organizations.id"], ondelete="SET NULL"),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="SET NULL"),
        sa.PrimaryKeyConstraint("id"),
        sa.CheckConstraint("source IN ('server', 'app')", name="ck_app_problems_source"),
    )
    op.create_index("ix_app_problems_last_seen", "app_problems", ["last_seen_at"])
    op.create_index("uq_app_problems_day", "app_problems", ["day_key"], unique=True)
    # Only the API reads or writes this table.
    op.execute("ALTER TABLE app_problems ENABLE ROW LEVEL SECURITY")
    op.execute("""
        DO $$ BEGIN
          IF (SELECT count(*) = 2 FROM pg_roles WHERE rolname IN ('anon', 'authenticated')) THEN
            REVOKE ALL ON app_problems FROM anon, authenticated;
          END IF;
        END $$;
    """)


def downgrade() -> None:
    op.drop_index("uq_app_problems_day", table_name="app_problems")
    op.drop_index("ix_app_problems_last_seen", table_name="app_problems")
    op.drop_table("app_problems")
