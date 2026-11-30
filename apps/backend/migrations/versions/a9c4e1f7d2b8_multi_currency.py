"""Second currencies: owner-set exchange rates, amounts kept in their own currency, cash per currency."""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql


revision: str = "a9c4e1f7d2b8"
down_revision: Union[str, Sequence[str], None] = "f6b2d93a1e07"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

_FOREIGN = {
    "sales": "total_foreign_cents",
    "payments": "amount_foreign_cents",
    "expenses": "amount_foreign_cents",
    "purchases": "total_foreign_cents",
}


def upgrade() -> None:
    op.create_table(
        "business_currencies",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True),
        sa.Column("organization_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("organizations.id", ondelete="CASCADE"), nullable=False),
        sa.Column("currency", sa.String(3), nullable=False),
        sa.Column("currency_exponent", sa.Integer(), nullable=False),
        sa.Column("created_at", sa.DateTime(), nullable=True),
        sa.UniqueConstraint("organization_id", "currency", name="uq_business_currencies_org_currency"),
    )
    op.create_table(
        "exchange_rates",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True),
        sa.Column("organization_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("organizations.id", ondelete="CASCADE"), nullable=False),
        sa.Column("currency", sa.String(3), nullable=False),
        sa.Column("rate", sa.Numeric(28, 14), nullable=False),
        sa.Column("effective_on", sa.Date(), nullable=False),
        sa.Column("created_by", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("created_at", sa.DateTime(), nullable=True),
        sa.CheckConstraint("rate > 0", name="ck_exchange_rates_positive"),
    )
    op.create_index("ix_exchange_rates_lookup", "exchange_rates", ["organization_id", "currency", "effective_on"])
    op.create_table(
        "currency_movements",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True),
        sa.Column("organization_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("organizations.id", ondelete="CASCADE"), nullable=False),
        sa.Column("currency", sa.String(3), nullable=False),
        sa.Column("account", sa.String(), nullable=False),
        sa.Column("amount_foreign_cents", sa.BigInteger(), nullable=False),
        sa.Column("amount_main_cents", sa.BigInteger(), nullable=False),
        sa.Column("movement_date", sa.Date(), nullable=False),
        sa.Column("source_type", sa.String(), nullable=False),
        sa.Column("source_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("created_at", sa.DateTime(), nullable=True),
        sa.CheckConstraint("account IN ('cash', 'bank')", name="ck_currency_movements_account"),
    )
    op.create_index("ix_currency_movements_org_currency", "currency_movements", ["organization_id", "currency", "account"])
    for table in ("business_currencies", "exchange_rates", "currency_movements"):
        op.execute(f"ALTER TABLE {table} ENABLE ROW LEVEL SECURITY")

    op.add_column("products", sa.Column("price_currency", sa.String(3), nullable=True))
    for table, foreign in _FOREIGN.items():
        op.add_column(table, sa.Column("currency", sa.String(3), nullable=True))
        op.add_column(table, sa.Column("exchange_rate", sa.Numeric(28, 14), nullable=True))
        op.add_column(table, sa.Column(foreign, sa.BigInteger(), nullable=True))


def downgrade() -> None:
    for table, foreign in _FOREIGN.items():
        op.drop_column(table, foreign)
        op.drop_column(table, "exchange_rate")
        op.drop_column(table, "currency")
    op.drop_column("products", "price_currency")
    op.drop_index("ix_currency_movements_org_currency", table_name="currency_movements")
    op.drop_table("currency_movements")
    op.drop_index("ix_exchange_rates_lookup", table_name="exchange_rates")
    op.drop_table("exchange_rates")
    op.drop_table("business_currencies")
