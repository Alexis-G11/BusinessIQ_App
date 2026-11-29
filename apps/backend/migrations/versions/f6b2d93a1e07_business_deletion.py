"""Owner-requested deletion of a business, with a grace period."""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql


revision: str = "f6b2d93a1e07"
down_revision: Union[str, Sequence[str], None] = "e3f8a1c27b54"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column("organizations", sa.Column("deletion_requested_at", sa.DateTime(), nullable=True))
    op.add_column("organizations", sa.Column("deletion_requested_by_user_id", postgresql.UUID(as_uuid=True), nullable=True))
    op.add_column("organizations", sa.Column("deletion_scheduled_for", sa.DateTime(), nullable=True))
    op.add_column("organizations", sa.Column("deleted_at", sa.DateTime(), nullable=True))
    op.create_index(
        "ix_organizations_deletion_due", "organizations", ["deletion_scheduled_for"],
        postgresql_where=sa.text("deletion_scheduled_for IS NOT NULL AND deleted_at IS NULL"),
    )


def downgrade() -> None:
    op.drop_index("ix_organizations_deletion_due", table_name="organizations")
    op.drop_column("organizations", "deleted_at")
    op.drop_column("organizations", "deletion_scheduled_for")
    op.drop_column("organizations", "deletion_requested_by_user_id")
    op.drop_column("organizations", "deletion_requested_at")
