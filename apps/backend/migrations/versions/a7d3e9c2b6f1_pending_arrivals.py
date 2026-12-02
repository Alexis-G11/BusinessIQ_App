"""Pending arrivals: orders from suppliers that have not arrived yet, and stock alert emails.

Revision ID: a7d3e9c2b6f1
Revises: f2c6a9d8e1b5
"""
import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "a7d3e9c2b6f1"
down_revision = "f2c6a9d8e1b5"
branch_labels = None
depends_on = None

TABLES = ("stock_orders", "stock_order_items", "stock_alert_settings")


def upgrade() -> None:
    op.create_table(
        "stock_orders",
        sa.Column("id", sa.UUID(), primary_key=True),
        sa.Column("organization_id", sa.UUID(), sa.ForeignKey("organizations.id", ondelete="CASCADE"), nullable=False),
        sa.Column("supplier_id", sa.UUID(), sa.ForeignKey("suppliers.id"), nullable=True),
        sa.Column("reference", sa.String(30), nullable=False),
        sa.Column("order_date", sa.Date(), nullable=False),
        sa.Column("expected_date", sa.Date(), nullable=False),
        sa.Column("pay_method", sa.String(20), nullable=True),
        sa.Column("status", sa.String(12), nullable=False, server_default="open"),
        sa.Column("note", sa.Text(), nullable=True),
        sa.Column("idempotency_key", sa.String(128), nullable=True),
        sa.Column("created_by", sa.UUID(), sa.ForeignKey("users.id"), nullable=True),
        sa.Column("created_at", sa.DateTime(), nullable=False, server_default=sa.text("now()")),
        sa.UniqueConstraint("organization_id", "reference", name="uq_stock_orders_reference"),
        sa.UniqueConstraint("organization_id", "idempotency_key", name="uq_stock_orders_idempotency"),
        sa.CheckConstraint("status in ('open','done','cancelled')", name="ck_stock_orders_status"),
        sa.CheckConstraint("pay_method is null or pay_method in ('cash','mobile_money','bank','card')",
                           name="ck_stock_orders_pay_method"),
    )
    op.create_index("ix_stock_orders_org_status", "stock_orders", ["organization_id", "status"])
    op.create_table(
        "stock_order_items",
        sa.Column("id", sa.UUID(), primary_key=True),
        sa.Column("order_id", sa.UUID(), sa.ForeignKey("stock_orders.id", ondelete="CASCADE"), nullable=False),
        sa.Column("organization_id", sa.UUID(), sa.ForeignKey("organizations.id", ondelete="CASCADE"), nullable=False),
        sa.Column("product_id", sa.UUID(), sa.ForeignKey("products.id"), nullable=False),
        sa.Column("position", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("quantity", sa.BigInteger(), nullable=False),
        sa.Column("received_quantity", sa.BigInteger(), nullable=False, server_default="0"),
        sa.Column("cancelled_quantity", sa.BigInteger(), nullable=False, server_default="0"),
        sa.Column("unit_cost_cents", sa.BigInteger(), nullable=False, server_default="0"),
        sa.Column("expected_date", sa.Date(), nullable=False),
        sa.Column("last_received_at", sa.DateTime(), nullable=True),
        sa.CheckConstraint("quantity > 0 AND received_quantity >= 0 AND cancelled_quantity >= 0 "
                           "AND received_quantity + cancelled_quantity <= quantity AND unit_cost_cents >= 0",
                           name="ck_stock_order_items_quantities"),
    )
    op.create_index("ix_stock_order_items_order", "stock_order_items", ["order_id", "position"])
    op.create_index("ix_stock_order_items_open", "stock_order_items", ["organization_id", "expected_date"],
                    postgresql_where=sa.text("received_quantity + cancelled_quantity < quantity"))
    op.create_index("ix_stock_order_items_product", "stock_order_items", ["organization_id", "product_id"])
    op.create_table(
        "stock_alert_settings",
        sa.Column("organization_id", sa.UUID(), sa.ForeignKey("organizations.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("email_enabled", sa.Boolean(), nullable=False, server_default="false"),
        sa.Column("emails", postgresql.ARRAY(sa.String()), nullable=False, server_default="{}"),
        sa.Column("last_sent_on", sa.Date(), nullable=True),
        sa.Column("updated_at", sa.DateTime(), nullable=False, server_default=sa.text("now()")),
    )
    op.add_column("purchases", sa.Column("order_id", sa.UUID(), sa.ForeignKey("stock_orders.id"), nullable=True))
    op.create_index("ix_purchases_order", "purchases", ["order_id"], postgresql_where=sa.text("order_id IS NOT NULL"))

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
    op.drop_index("ix_purchases_order", table_name="purchases")
    op.drop_column("purchases", "order_id")
    op.drop_table("stock_alert_settings")
    op.drop_table("stock_order_items")
    op.drop_table("stock_orders")
