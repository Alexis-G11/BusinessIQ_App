"""Indexes on product_id where products are referenced.

Without them, removing a product makes the database scan every stock movement, journal line, purchase item and
order item to check nothing still points at it. Undoing a file of 2,400 products took about a minute; with these
it takes a few seconds. They also speed up a product's history and stock pages.

Revision ID: f6c8d2a4b1e7
Revises: e5b7c1d3f9a4
"""
from alembic import op

revision = "f6c8d2a4b1e7"
down_revision = "e5b7c1d3f9a4"
branch_labels = None
depends_on = None

INDEXES = [
    ("ix_inventory_transactions_product", "inventory_transactions", ""),
    ("ix_journal_lines_product", "journal_lines", " WHERE product_id IS NOT NULL"),
    ("ix_purchase_items_product", "purchase_items", ""),
    ("ix_stock_order_items_product_id", "stock_order_items", ""),
]


def upgrade() -> None:
    for name, table, where in INDEXES:
        op.execute(f"CREATE INDEX IF NOT EXISTS {name} ON {table} (product_id){where}")


def downgrade() -> None:
    for name, _table, _where in INDEXES:
        op.execute(f"DROP INDEX IF EXISTS {name}")
