"""Invoices and receipts: document numbers, due dates, and numbering what is already there.

- A sale paid in full when it is made gets a receipt number (RCT-2026-0001).
- A sale not fully paid when it is made gets an invoice number (INV-2026-0001) and a due date.
- A later customer payment gets its own receipt number, from the same RCT series.

Existing sales and payments are numbered here, per business and per year, in date order.
A sale counts as a credit sale if it is still owed, or if it was later paid by a customer
payment (a journal entry whose source is "payment").

Revision ID: f2c6a9d8e1b5
Revises: e5b8d1f3a7c4
"""
import sqlalchemy as sa
from alembic import op

revision = "f2c6a9d8e1b5"
down_revision = "e5b8d1f3a7c4"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("sales", sa.Column("invoice_number", sa.String(30), nullable=True))
    op.add_column("sales", sa.Column("receipt_number", sa.String(30), nullable=True))
    op.add_column("sales", sa.Column("due_date", sa.Date(), nullable=True))
    op.add_column("payments", sa.Column("receipt_number", sa.String(30), nullable=True))
    op.add_column("sale_items", sa.Column("position", sa.SmallInteger(), nullable=True))  # line order on documents
    op.add_column("organizations", sa.Column("invoice_due_days", sa.Integer(), nullable=False, server_default="14"))
    op.add_column("organizations", sa.Column("document_note", sa.Text(), nullable=True))
    op.create_check_constraint("ck_organizations_invoice_due_days", "organizations", "invoice_due_days BETWEEN 0 AND 365")

    op.create_table(
        "document_counters",
        sa.Column("organization_id", sa.UUID(), sa.ForeignKey("organizations.id", ondelete="CASCADE"), nullable=False),
        sa.Column("kind", sa.String(10), nullable=False),
        sa.Column("year", sa.Integer(), nullable=False),
        sa.Column("last_number", sa.Integer(), nullable=False),
        sa.PrimaryKeyConstraint("organization_id", "kind", "year"),
    )
    op.execute("ALTER TABLE document_counters ENABLE ROW LEVEL SECURITY")
    op.execute("""
        DO $$ BEGIN
          IF (SELECT count(*) = 2 FROM pg_roles WHERE rolname IN ('anon', 'authenticated')) THEN
            REVOKE ALL ON document_counters FROM anon, authenticated;
          END IF;
        END $$;
    """)

    # ---- number what is already there ----
    op.execute("""
        CREATE TEMP TABLE _credit_sales ON COMMIT DROP AS
        SELECT s.id FROM sales s
        WHERE s.status = 'completed' AND (
          s.payment_status <> 'paid'
          OR EXISTS (
            SELECT 1 FROM payment_allocations a
            JOIN journal_entries j ON j.source_type = 'payment' AND j.source_id = a.payment_id
            WHERE a.reference_type = 'sale' AND a.reference_id = s.id
          )
        )
    """)
    op.execute("""
        WITH numbered AS (
          SELECT s.id, s.organization_id, EXTRACT(YEAR FROM s.sale_date)::int AS yr,
                 ROW_NUMBER() OVER (PARTITION BY s.organization_id, EXTRACT(YEAR FROM s.sale_date)
                                    ORDER BY s.sale_date, s.created_at, s.id) AS n
          FROM sales s JOIN _credit_sales c ON c.id = s.id
        )
        UPDATE sales s
        SET invoice_number = 'INV-' || numbered.yr || '-' || lpad(numbered.n::text, greatest(4, length(numbered.n::text)), '0'),
            due_date = s.sale_date + 30
        FROM numbered WHERE numbered.id = s.id
    """)
    op.execute("""
        WITH docs AS (
          SELECT 'sale' AS src, s.id, s.organization_id, s.sale_date AS d, s.created_at AS c
          FROM sales s
          WHERE s.status = 'completed' AND s.id NOT IN (SELECT id FROM _credit_sales)
          UNION ALL
          SELECT 'payment', p.id, p.organization_id, p.payment_date, p.created_at
          FROM payments p
          JOIN journal_entries j ON j.source_type = 'payment' AND j.source_id = p.id
          WHERE p.direction = 'in' AND p.customer_id IS NOT NULL
        ),
        numbered AS (
          SELECT src, id, EXTRACT(YEAR FROM d)::int AS yr,
                 ROW_NUMBER() OVER (PARTITION BY organization_id, EXTRACT(YEAR FROM d) ORDER BY d, c, id) AS n
          FROM docs
        )
        UPDATE sales s SET receipt_number = 'RCT-' || numbered.yr || '-' || lpad(numbered.n::text, greatest(4, length(numbered.n::text)), '0')
        FROM numbered WHERE numbered.src = 'sale' AND numbered.id = s.id
    """)
    # Payments in the same series: recompute the same numbering, apply to payments.
    op.execute("""
        WITH docs AS (
          SELECT 'sale' AS src, s.id, s.organization_id, s.sale_date AS d, s.created_at AS c
          FROM sales s
          WHERE s.status = 'completed' AND s.id NOT IN (SELECT id FROM _credit_sales)
          UNION ALL
          SELECT 'payment', p.id, p.organization_id, p.payment_date, p.created_at
          FROM payments p
          JOIN journal_entries j ON j.source_type = 'payment' AND j.source_id = p.id
          WHERE p.direction = 'in' AND p.customer_id IS NOT NULL
        ),
        numbered AS (
          SELECT src, id, EXTRACT(YEAR FROM d)::int AS yr,
                 ROW_NUMBER() OVER (PARTITION BY organization_id, EXTRACT(YEAR FROM d) ORDER BY d, c, id) AS n
          FROM docs
        )
        UPDATE payments p SET receipt_number = 'RCT-' || numbered.yr || '-' || lpad(numbered.n::text, greatest(4, length(numbered.n::text)), '0')
        FROM numbered WHERE numbered.src = 'payment' AND numbered.id = p.id
    """)
    # Counters continue from the highest number used.
    op.execute("""
        INSERT INTO document_counters (organization_id, kind, year, last_number)
        SELECT organization_id, kind, yr, max(n) FROM (
          SELECT organization_id, 'INV' AS kind, split_part(invoice_number, '-', 2)::int AS yr,
                 split_part(invoice_number, '-', 3)::int AS n FROM sales WHERE invoice_number IS NOT NULL
          UNION ALL
          SELECT organization_id, 'RCT', split_part(receipt_number, '-', 2)::int,
                 split_part(receipt_number, '-', 3)::int FROM sales WHERE receipt_number IS NOT NULL
          UNION ALL
          SELECT organization_id, 'RCT', split_part(receipt_number, '-', 2)::int,
                 split_part(receipt_number, '-', 3)::int FROM payments WHERE receipt_number IS NOT NULL
        ) x GROUP BY organization_id, kind, yr
    """)

    op.create_index("uq_sales_org_invoice_number", "sales", ["organization_id", "invoice_number"], unique=True,
                    postgresql_where=sa.text("invoice_number IS NOT NULL"))
    op.create_index("uq_sales_org_receipt_number", "sales", ["organization_id", "receipt_number"], unique=True,
                    postgresql_where=sa.text("receipt_number IS NOT NULL"))
    op.create_index("uq_payments_org_receipt_number", "payments", ["organization_id", "receipt_number"], unique=True,
                    postgresql_where=sa.text("receipt_number IS NOT NULL"))
    op.create_index("ix_sales_org_due_open", "sales", ["organization_id", "due_date"],
                    postgresql_where=sa.text("invoice_number IS NOT NULL AND payment_status <> 'paid'"))


def downgrade() -> None:
    op.drop_index("ix_sales_org_due_open", table_name="sales")
    op.drop_index("uq_payments_org_receipt_number", table_name="payments")
    op.drop_index("uq_sales_org_receipt_number", table_name="sales")
    op.drop_index("uq_sales_org_invoice_number", table_name="sales")
    op.drop_table("document_counters")
    op.drop_constraint("ck_organizations_invoice_due_days", "organizations")
    op.drop_column("organizations", "document_note")
    op.drop_column("organizations", "invoice_due_days")
    op.drop_column("payments", "receipt_number")
    op.drop_column("sale_items", "position")
    op.drop_column("sales", "due_date")
    op.drop_column("sales", "receipt_number")
    op.drop_column("sales", "invoice_number")
