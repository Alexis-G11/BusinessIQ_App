"""Which paid plan a business is on (starter | growth | pro).

Revision ID: d4a7c2e9f1b3
Revises: c8e1a4f6b2d9
"""
import sqlalchemy as sa
from alembic import op

revision = "d4a7c2e9f1b3"
down_revision = "c8e1a4f6b2d9"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("organizations", sa.Column("plan", sa.String(), nullable=False, server_default="starter"))
    op.create_check_constraint("ck_organizations_plan", "organizations", "plan IN ('starter', 'growth', 'pro')")
    # Businesses already paying get the top plan, so nobody loses a feature they had.
    op.execute("UPDATE organizations SET plan = 'pro' WHERE subscription_status = 'active'")


def downgrade() -> None:
    op.drop_constraint("ck_organizations_plan", "organizations", type_="check")
    op.drop_column("organizations", "plan")
