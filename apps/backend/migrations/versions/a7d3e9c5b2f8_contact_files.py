"""Saved receipts and invoices on a customer's or supplier's page (photos or PDFs).

Revision ID: a7d3e9c5b2f8
Revises: f6c8d2a4b1e7
"""
import sqlalchemy as sa
from alembic import op

revision = "a7d3e9c5b2f8"
down_revision = "f6c8d2a4b1e7"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "contact_files",
        sa.Column("id", sa.UUID(), primary_key=True),
        sa.Column("organization_id", sa.UUID(), sa.ForeignKey("organizations.id", ondelete="CASCADE"), nullable=False),
        sa.Column("customer_id", sa.UUID(), sa.ForeignKey("customers.id", ondelete="CASCADE"), nullable=True),
        sa.Column("supplier_id", sa.UUID(), sa.ForeignKey("suppliers.id", ondelete="CASCADE"), nullable=True),
        sa.Column("title", sa.String(200), nullable=True),
        sa.Column("doc_date", sa.Date(), nullable=True),
        sa.Column("filename", sa.String(200), nullable=False),
        sa.Column("content_type", sa.String(80), nullable=False),
        sa.Column("size", sa.BigInteger(), nullable=False),
        sa.Column("data", sa.LargeBinary(), nullable=False),
        sa.Column("created_by", sa.UUID(), sa.ForeignKey("users.id"), nullable=True),
        sa.Column("created_at", sa.DateTime(), nullable=False, server_default=sa.text("now()")),
        sa.CheckConstraint("(customer_id IS NULL) <> (supplier_id IS NULL)", name="ck_contact_files_one_contact"),
    )
    op.create_index("ix_contact_files_customer", "contact_files", ["organization_id", "customer_id"])
    op.create_index("ix_contact_files_supplier", "contact_files", ["organization_id", "supplier_id"])
    op.execute("ALTER TABLE contact_files ENABLE ROW LEVEL SECURITY")
    op.execute("""
        DO $$ BEGIN
          IF (SELECT count(*) = 2 FROM pg_roles WHERE rolname IN ('anon', 'authenticated')) THEN
            REVOKE ALL ON contact_files FROM anon, authenticated;
          END IF;
        END $$;
    """)


def downgrade() -> None:
    op.drop_table("contact_files")
