"""Owner money, transfers and loans; sales returns linked to their sale; expense receipt attachments.

Revision ID: c3f5a8d1e7b2
Revises: b8e4f1a2c9d3
"""
import sqlalchemy as sa
from alembic import op

revision = "c3f5a8d1e7b2"
down_revision = "b8e4f1a2c9d3"
branch_labels = None
depends_on = None

TABLES = ("money_movements", "expense_attachments")


def upgrade() -> None:
    op.create_table(
        "money_movements",
        sa.Column("id", sa.UUID(), primary_key=True),
        sa.Column("organization_id", sa.UUID(), sa.ForeignKey("organizations.id", ondelete="CASCADE"), nullable=False),
        sa.Column("kind", sa.String(12), nullable=False),
        sa.Column("amount_cents", sa.BigInteger(), nullable=False),
        sa.Column("from_method", sa.String(20), nullable=True),
        sa.Column("to_method", sa.String(20), nullable=True),
        sa.Column("party", sa.String(120), nullable=True),
        sa.Column("movement_date", sa.Date(), nullable=False),
        sa.Column("note", sa.Text(), nullable=True),
        sa.Column("journal_entry_id", sa.UUID(), sa.ForeignKey("journal_entries.id"), nullable=True),
        sa.Column("idempotency_key", sa.String(128), nullable=False),
        sa.Column("created_by", sa.UUID(), sa.ForeignKey("users.id"), nullable=True),
        sa.Column("created_at", sa.DateTime(), nullable=False, server_default=sa.text("now()")),
        sa.UniqueConstraint("organization_id", "idempotency_key", name="uq_money_movements_idempotency"),
        sa.CheckConstraint("kind in ('owner_in','owner_out','transfer','loan_in','loan_out')", name="ck_money_movements_kind"),
        sa.CheckConstraint("amount_cents > 0", name="ck_money_movements_amount"),
    )
    op.create_index("ix_money_movements_org_date", "money_movements", ["organization_id", "movement_date"])
    op.create_table(
        "expense_attachments",
        sa.Column("id", sa.UUID(), primary_key=True),
        sa.Column("organization_id", sa.UUID(), sa.ForeignKey("organizations.id", ondelete="CASCADE"), nullable=False),
        sa.Column("expense_id", sa.UUID(), sa.ForeignKey("expenses.id", ondelete="CASCADE"), nullable=False),
        sa.Column("filename", sa.String(200), nullable=False),
        sa.Column("content_type", sa.String(80), nullable=False),
        sa.Column("size", sa.BigInteger(), nullable=False),
        sa.Column("data", sa.LargeBinary(), nullable=False),
        sa.Column("created_by", sa.UUID(), sa.ForeignKey("users.id"), nullable=True),
        sa.Column("created_at", sa.DateTime(), nullable=False, server_default=sa.text("now()")),
    )
    op.create_index("ix_expense_attachments_expense", "expense_attachments", ["expense_id"])
    op.add_column("sales", sa.Column("return_of_id", sa.UUID(), sa.ForeignKey("sales.id"), nullable=True))
    op.create_index("ix_sales_return_of", "sales", ["return_of_id"], postgresql_where=sa.text("return_of_id IS NOT NULL"))
    for t in TABLES:
        op.execute(f"ALTER TABLE {t} ENABLE ROW LEVEL SECURITY")
        op.execute(f"""
            DO $$ BEGIN
              IF (SELECT count(*) = 2 FROM pg_roles WHERE rolname IN ('anon', 'authenticated')) THEN
                REVOKE ALL ON {t} FROM anon, authenticated;
              END IF;
            END $$;
        """)


def downgrade() -> None:
    op.drop_index("ix_sales_return_of", table_name="sales")
    op.drop_column("sales", "return_of_id")
    op.drop_table("expense_attachments")
    op.drop_table("money_movements")
