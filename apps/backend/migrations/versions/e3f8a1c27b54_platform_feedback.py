"""Customer feedback and reviews of BusinessIQ itself."""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql


revision: str = "e3f8a1c27b54"
down_revision: Union[str, Sequence[str], None] = "1a5c7e9b3d42"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "platform_feedback",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("user_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("organization_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("rating", sa.SmallInteger(), nullable=False),
        sa.Column("kind", sa.String(), server_default=sa.text("'review'"), nullable=False),
        sa.Column("comment", sa.Text(), nullable=True),
        sa.Column("allow_public", sa.Boolean(), server_default=sa.text("false"), nullable=False),
        sa.Column("public_name", sa.String(), nullable=True),
        sa.Column("public_business", sa.String(), nullable=True),
        sa.Column("public_location", sa.String(), nullable=True),
        sa.Column("status", sa.String(), server_default=sa.text("'new'"), nullable=False),
        sa.Column("page", sa.String(), nullable=True),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("published_at", sa.DateTime(), nullable=True),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="SET NULL"),
        sa.ForeignKeyConstraint(["organization_id"], ["organizations.id"], ondelete="SET NULL"),
        sa.PrimaryKeyConstraint("id"),
        sa.CheckConstraint("rating BETWEEN 1 AND 5", name="ck_platform_feedback_rating"),
        sa.CheckConstraint("kind IN ('review', 'problem', 'idea')", name="ck_platform_feedback_kind"),
        sa.CheckConstraint("status IN ('new', 'published', 'hidden')", name="ck_platform_feedback_status"),
        sa.CheckConstraint("status <> 'published' OR allow_public", name="ck_platform_feedback_publish_consent"),
    )
    op.create_index("ix_platform_feedback_created_at", "platform_feedback", ["created_at"])
    op.create_index("ix_platform_feedback_user_created", "platform_feedback", ["user_id", "created_at"])
    # The table is only reached through the API. Keep it out of Supabase's public Data API.
    op.execute("ALTER TABLE platform_feedback ENABLE ROW LEVEL SECURITY")


def downgrade() -> None:
    op.drop_index("ix_platform_feedback_user_created", table_name="platform_feedback")
    op.drop_index("ix_platform_feedback_created_at", table_name="platform_feedback")
    op.drop_table("platform_feedback")
