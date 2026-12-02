"""Business Health targets and daily history; due dates on supplier bills and expenses; expense numbers.

Bills already owed get a due date 30 days after the bill date (the usual supplier terms; the owner
can change the default). Expenses get numbers EXP-YYYY-NNNN per business and year, in date order.

Revision ID: b8e4f1a2c9d3
Revises: a7d3e9c2b6f1
"""
import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "b8e4f1a2c9d3"
down_revision = "a7d3e9c2b6f1"
branch_labels = None
depends_on = None

TABLES = ("business_targets", "business_health_snapshots")


def upgrade() -> None:
    op.add_column("purchases", sa.Column("due_date", sa.Date(), nullable=True))
    op.add_column("expenses", sa.Column("due_date", sa.Date(), nullable=True))
    op.add_column("expenses", sa.Column("reference", sa.String(30), nullable=True))
    op.create_table(
        "business_targets",
        sa.Column("organization_id", sa.UUID(), sa.ForeignKey("organizations.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("net_margin_target", sa.Numeric(6, 2), nullable=True),
        sa.Column("gross_margin_target", sa.Numeric(6, 2), nullable=True),
        sa.Column("cash_buffer_days", sa.Integer(), nullable=False, server_default="30"),
        sa.Column("supplier_terms_days", sa.Integer(), nullable=False, server_default="30"),
        sa.Column("updated_at", sa.DateTime(), nullable=False, server_default=sa.text("now()")),
        sa.Column("updated_by", sa.UUID(), sa.ForeignKey("users.id"), nullable=True),
        sa.CheckConstraint("cash_buffer_days BETWEEN 1 AND 365 AND supplier_terms_days BETWEEN 0 AND 365", name="ck_business_targets_days"),
        sa.CheckConstraint("(net_margin_target IS NULL OR net_margin_target BETWEEN -100 AND 100) AND "
                           "(gross_margin_target IS NULL OR gross_margin_target BETWEEN -100 AND 100)", name="ck_business_targets_margins"),
    )
    op.create_table(
        "business_health_snapshots",
        sa.Column("id", sa.UUID(), primary_key=True),
        sa.Column("organization_id", sa.UUID(), sa.ForeignKey("organizations.id", ondelete="CASCADE"), nullable=False),
        sa.Column("day", sa.Date(), nullable=False),
        sa.Column("overall", sa.String(20), nullable=False),
        sa.Column("statuses", postgresql.JSONB(), nullable=False),
        sa.Column("figures", postgresql.JSONB(), nullable=False),
        sa.Column("final", sa.Boolean(), nullable=False, server_default="false"),
        sa.Column("updated_at", sa.DateTime(), nullable=False, server_default=sa.text("now()")),
        sa.UniqueConstraint("organization_id", "day", name="uq_health_snapshot_day"),
    )
    for t in TABLES:
        op.execute(f"ALTER TABLE {t} ENABLE ROW LEVEL SECURITY")
        op.execute(f"""
            DO $$ BEGIN
              IF (SELECT count(*) = 2 FROM pg_roles WHERE rolname IN ('anon', 'authenticated')) THEN
                REVOKE ALL ON {t} FROM anon, authenticated;
              END IF;
            END $$;
        """)
    # Bills already owed: due 30 days after the bill date.
    op.execute("UPDATE purchases SET due_date = purchase_date + 30 WHERE total_cents > amount_paid_cents AND due_date IS NULL")
    op.execute("UPDATE expenses SET due_date = incurred_at + 30 WHERE amount_cents > amount_paid_cents AND due_date IS NULL")
    # Number the expenses already there, per business and year, in date order.
    op.execute("""
        CREATE TEMP TABLE _exp ON COMMIT DROP AS
        SELECT id, organization_id, extract(year FROM incurred_at)::int AS yr,
               row_number() OVER (PARTITION BY organization_id, extract(year FROM incurred_at)
                                  ORDER BY incurred_at, created_at, id) AS n
        FROM expenses;
        UPDATE expenses e SET reference = 'EXP-' || x.yr || '-' || lpad(x.n::text, greatest(4, length(x.n::text)), '0')
        FROM _exp x WHERE x.id = e.id;
        INSERT INTO document_counters (organization_id, kind, year, last_number)
        SELECT organization_id, 'EXP', yr, max(n) FROM _exp GROUP BY organization_id, yr
        ON CONFLICT (organization_id, kind, year) DO UPDATE SET last_number = greatest(document_counters.last_number, EXCLUDED.last_number);
    """)
    op.create_index("uq_expenses_reference", "expenses", ["organization_id", "reference"], unique=True,
                    postgresql_where=sa.text("reference IS NOT NULL"))


def downgrade() -> None:
    op.drop_index("uq_expenses_reference", table_name="expenses")
    op.execute("DELETE FROM document_counters WHERE kind = 'EXP'")
    op.drop_table("business_health_snapshots")
    op.drop_table("business_targets")
    op.drop_column("expenses", "reference")
    op.drop_column("expenses", "due_date")
    op.drop_column("purchases", "due_date")
