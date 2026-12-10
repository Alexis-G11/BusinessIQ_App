"""Two plans: Simple Business (default for new businesses) and Full Business.

Existing businesses move to Full so nothing they use disappears; new ones start on Simple.

Revision ID: e5b7c1d3f9a4
Revises: d4a6b9e2f8c3
"""
from alembic import op

revision = "e5b7c1d3f9a4"
down_revision = "d4a6b9e2f8c3"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.drop_constraint("ck_organizations_plan", "organizations", type_="check")
    op.execute("UPDATE organizations SET plan = 'full'")
    op.alter_column("organizations", "plan", server_default="simple")
    op.create_check_constraint("ck_organizations_plan", "organizations", "plan IN ('simple', 'full')")


def downgrade() -> None:
    op.drop_constraint("ck_organizations_plan", "organizations", type_="check")
    op.execute("UPDATE organizations SET plan = CASE WHEN plan = 'full' THEN 'pro' ELSE 'starter' END")
    op.alter_column("organizations", "plan", server_default="starter")
    op.create_check_constraint("ck_organizations_plan", "organizations", "plan IN ('starter', 'growth', 'pro')")
