"""SaaS launch: 64-bit money, MFA flag, billing tables, product import indexes.

* Widens every integer money / quantity column to BIGINT. Amounts are stored as
  hundredths of the major unit, so a 32-bit column capped a single RWF amount at
  about 21 million francs.
* users.mfa_enabled lets the API demand a second factor (aal2) once a user has
  enrolled an authenticator app.
* organizations.stripe_subscription_id, stripe_events (webhook idempotency) and
  assistant_usage (AI fair-use limit).
* Unique SKU / barcode per business and search indexes so imports and lookups
  stay fast with millions of products.

Revision ID: 1a5c7e9b3d42
Revises: 9e7a2c41d5b0
Create Date: 2026-11-28
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql


revision: str = "1a5c7e9b3d42"
down_revision: Union[str, Sequence[str], None] = "9e7a2c41d5b0"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


WIDEN = {
    "products": ["cost_price_cents", "selling_price_cents", "stock_quantity"],
    "sales": ["subtotal_cents", "discount_cents", "tax_cents", "total_cents", "amount_paid_cents"],
    "sale_items": ["quantity", "unit_price_cents", "unit_cost_cents"],
    "purchases": ["total_cents", "amount_paid_cents"],
    "purchase_items": ["quantity", "unit_cost_cents"],
    "expenses": ["amount_cents", "amount_paid_cents"],
    "payments": ["amount_cents"],
    "payment_allocations": ["amount_cents"],
    "inventory_transactions": ["quantity_change", "resulting_quantity"],
}


def upgrade() -> None:
    for table, columns in WIDEN.items():
        for column in columns:
            op.alter_column(table, column, type_=sa.BigInteger(), existing_type=sa.Integer())

    op.add_column(
        "users",
        sa.Column("mfa_enabled", sa.Boolean(), server_default=sa.text("false"), nullable=False),
    )
    op.add_column("organizations", sa.Column("stripe_subscription_id", sa.String(), nullable=True))
    op.create_index(
        "ix_organizations_stripe_customer_id", "organizations", ["stripe_customer_id"], unique=False
    )

    op.create_table(
        "stripe_events",
        sa.Column("id", sa.String(), primary_key=True),
        sa.Column("event_type", sa.String(), nullable=False),
        sa.Column("received_at", sa.DateTime(), server_default=sa.text("CURRENT_TIMESTAMP"), nullable=False),
    )
    op.create_table(
        "assistant_usage",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True),
        sa.Column("user_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
        sa.Column(
            "organization_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("organizations.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("usage_date", sa.Date(), nullable=False),
        sa.Column("message_count", sa.Integer(), server_default="0", nullable=False),
        sa.UniqueConstraint("user_id", "usage_date", name="uq_assistant_usage_user_day"),
    )
    # Server-only tables: no browser (anon/authenticated) access through the Data API.
    op.execute("ALTER TABLE stripe_events ENABLE ROW LEVEL SECURITY")
    op.execute("ALTER TABLE assistant_usage ENABLE ROW LEVEL SECURITY")

    # One SKU and one barcode per business. Fails if duplicates already exist:
    # resolve them first (see SETUP_GUIDE.md, "Upgrading an existing database").
    op.execute(
        "CREATE UNIQUE INDEX IF NOT EXISTS uq_products_org_sku "
        "ON products (organization_id, sku) WHERE sku IS NOT NULL AND sku <> ''"
    )
    op.execute(
        "CREATE UNIQUE INDEX IF NOT EXISTS uq_products_org_barcode "
        "ON products (organization_id, barcode) WHERE barcode IS NOT NULL AND barcode <> ''"
    )
    op.execute("CREATE INDEX IF NOT EXISTS ix_products_org_name ON products (organization_id, name)")
    op.execute("CREATE EXTENSION IF NOT EXISTS pg_trgm")
    op.execute("CREATE INDEX IF NOT EXISTS ix_products_name_trgm ON products USING gin (name gin_trgm_ops)")
    op.execute(
        "CREATE INDEX IF NOT EXISTS ix_products_low_stock "
        "ON products (organization_id) WHERE is_active AND stock_quantity <= reorder_level"
    )

    # Dashboard / analytics read paths.
    op.execute("CREATE INDEX IF NOT EXISTS ix_journal_entries_org_date ON journal_entries (organization_id, entry_date)")
    op.execute("CREATE INDEX IF NOT EXISTS ix_journal_lines_entry ON journal_lines (journal_entry_id)")
    op.execute("CREATE INDEX IF NOT EXISTS ix_sales_org_date ON sales (organization_id, sale_date)")
    op.execute("CREATE INDEX IF NOT EXISTS ix_sale_items_sale ON sale_items (sale_id)")
    op.execute("CREATE INDEX IF NOT EXISTS ix_payments_org_date ON payments (organization_id, payment_date)")
    op.execute("CREATE INDEX IF NOT EXISTS ix_expenses_org_date ON expenses (organization_id, incurred_at)")
    op.execute(
        "CREATE INDEX IF NOT EXISTS ix_inventory_tx_org_product_date "
        "ON inventory_transactions (organization_id, product_id, created_at)"
    )


def downgrade() -> None:
    for name in (
        "ix_inventory_tx_org_product_date", "ix_expenses_org_date", "ix_payments_org_date",
        "ix_sale_items_sale", "ix_sales_org_date", "ix_journal_lines_entry", "ix_journal_entries_org_date",
        "ix_products_low_stock", "ix_products_name_trgm", "ix_products_org_name",
        "uq_products_org_barcode", "uq_products_org_sku",
    ):
        op.execute(f"DROP INDEX IF EXISTS {name}")
    op.drop_table("assistant_usage")
    op.drop_table("stripe_events")
    op.drop_index("ix_organizations_stripe_customer_id", table_name="organizations")
    op.drop_column("organizations", "stripe_subscription_id")
    op.drop_column("users", "mfa_enabled")
    for table, columns in WIDEN.items():
        for column in columns:
            op.alter_column(table, column, type_=sa.Integer(), existing_type=sa.BigInteger())
