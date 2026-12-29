"""A business's own data: export everything, or delete the business.

Export: one zip of CSV files (one per kind of record) with a short README.

Delete: the owner asks; the business keeps working for a 7-day grace period in
which the request can be cancelled; then every business record is removed in
one transaction. What stays: the locked audit and team-history records (the
database refuses to change them), kept against an anonymous "Deleted business"
placeholder with no name, contact details or tax number.
"""
from __future__ import annotations

import asyncio
import csv
import io
import logging
import uuid
import zipfile
from datetime import date, datetime, timedelta
from decimal import Decimal

from sqlalchemy import select, text, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.organization import Organization
from app.models.user import OrganizationUser

logger = logging.getLogger(__name__)

GRACE_DAYS = 7

# (file name, SQL). Every query is limited to one business with :org.
EXPORT_TABLES: list[tuple[str, str]] = [
    ("products.csv", "SELECT * FROM products WHERE organization_id = :org ORDER BY name"),
    ("product_categories.csv", "SELECT * FROM product_categories WHERE organization_id = :org ORDER BY name"),
    ("customers.csv", "SELECT * FROM customers WHERE organization_id = :org ORDER BY name"),
    ("suppliers.csv", "SELECT * FROM suppliers WHERE organization_id = :org ORDER BY name"),
    ("sales.csv", "SELECT * FROM sales WHERE organization_id = :org ORDER BY sale_date, reference"),
    ("sale_items.csv", "SELECT si.* FROM sale_items si JOIN sales s ON s.id = si.sale_id WHERE s.organization_id = :org ORDER BY s.sale_date, s.reference"),
    ("payments.csv", "SELECT * FROM payments WHERE organization_id = :org ORDER BY payment_date"),
    ("payment_allocations.csv", "SELECT pa.* FROM payment_allocations pa JOIN payments p ON p.id = pa.payment_id WHERE p.organization_id = :org"),
    ("purchases.csv", "SELECT * FROM purchases WHERE organization_id = :org"),
    ("purchase_items.csv", "SELECT pi.* FROM purchase_items pi JOIN purchases p ON p.id = pi.purchase_id WHERE p.organization_id = :org"),
    ("expenses.csv", "SELECT * FROM expenses WHERE organization_id = :org"),
    ("expense_categories.csv", "SELECT * FROM expense_categories WHERE organization_id = :org ORDER BY name"),
    ("stock_movements.csv", "SELECT * FROM inventory_transactions WHERE organization_id = :org ORDER BY created_at"),
    ("currencies.csv", "SELECT * FROM business_currencies WHERE organization_id = :org ORDER BY currency"),
    ("exchange_rates.csv", "SELECT * FROM exchange_rates WHERE organization_id = :org ORDER BY currency, effective_on"),
    ("money_by_currency_movements.csv", "SELECT * FROM currency_movements WHERE organization_id = :org ORDER BY movement_date, created_at"),
    ("chart_of_accounts.csv", "SELECT * FROM accounts WHERE organization_id = :org ORDER BY account_code"),
    ("journal_entries.csv", "SELECT * FROM journal_entries WHERE organization_id = :org ORDER BY entry_date, created_at"),
    ("journal_lines.csv",
     "SELECT jl.*, a.account_code, a.name AS account_name, je.entry_date FROM journal_lines jl "
     "JOIN journal_entries je ON je.id = jl.journal_entry_id JOIN accounts a ON a.id = jl.account_id "
     "WHERE je.organization_id = :org ORDER BY je.entry_date, jl.journal_entry_id"),
]

README = """BusinessIQ data export
======================

Business: {name}
Exported: {when} UTC

One CSV file per kind of record. Open them in Excel, Google Sheets or LibreOffice.

* Money columns ending in "_cents" are in hundredths of your currency
  ({currency}): 150050 means 1,500.50. Divide by 100.
* "id" columns link the files together: sale_items.sale_id is a sales.id,
  journal_lines.journal_entry_id is a journal_entries.id, and so on.
* sales.csv includes refunds (status "refunded").
* Amounts are in your main currency. When something was in another currency,
  its "currency", "exchange_rate" and "..._foreign_cents" columns show the
  original amount and the rate used (1 unit = rate units of the main currency).
* journal_entries.csv and journal_lines.csv are your full double-entry books.
"""


def _cell(value) -> str:
    if value is None:
        return ""
    if isinstance(value, (datetime, date)):
        return value.isoformat()
    if isinstance(value, Decimal):
        return format(value, "f")
    if isinstance(value, (dict, list)):
        import json
        return json.dumps(value, ensure_ascii=False)
    return str(value)


async def build_export_zip(db: AsyncSession, organization_id: uuid.UUID) -> tuple[bytes, str]:
    org = await db.get(Organization, organization_id)
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("README.txt", README.format(name=org.name, when=datetime.utcnow().strftime("%Y-%m-%d %H:%M"), currency=org.currency.upper()))
        for name, sql in EXPORT_TABLES:
            with zf.open(name, "w") as raw:
                out = io.TextIOWrapper(raw, encoding="utf-8-sig", newline="")
                writer = csv.writer(out)
                result = await db.stream(text(sql), {"org": organization_id})
                writer.writerow(list(result.keys()))
                async for part in result.partitions(2000):
                    writer.writerows([_cell(v) for v in row] for row in part)
                out.flush()
                out.detach()
    safe = "".join(ch if ch.isalnum() else "-" for ch in org.name).strip("-").lower() or "business"
    return buffer.getvalue(), f"businessiq-{safe}-{datetime.utcnow():%Y-%m-%d}.zip"


# Order matters: rows that point at others go first.
_PURGE_SQL = [
    "DELETE FROM payment_allocations WHERE payment_id IN (SELECT id FROM payments WHERE organization_id = :org)",
    "DELETE FROM sale_items WHERE sale_id IN (SELECT id FROM sales WHERE organization_id = :org)",
    "DELETE FROM purchase_items WHERE purchase_id IN (SELECT id FROM purchases WHERE organization_id = :org)",
    "DELETE FROM journal_lines WHERE journal_entry_id IN (SELECT id FROM journal_entries WHERE organization_id = :org)",
    "DELETE FROM journal_entries WHERE organization_id = :org",
    "DELETE FROM payments WHERE organization_id = :org",
    "DELETE FROM sales WHERE organization_id = :org",
    "DELETE FROM purchases WHERE organization_id = :org",
    "DELETE FROM expenses WHERE organization_id = :org",
    "DELETE FROM inventory_transactions WHERE organization_id = :org",
    "DELETE FROM products WHERE organization_id = :org",
    "DELETE FROM product_categories WHERE organization_id = :org",
    "DELETE FROM expense_categories WHERE organization_id = :org",
    "DELETE FROM accounts WHERE organization_id = :org",
    "DELETE FROM customers WHERE organization_id = :org",
    "DELETE FROM suppliers WHERE organization_id = :org",
    "DELETE FROM currency_movements WHERE organization_id = :org",
    "DELETE FROM exchange_rates WHERE organization_id = :org",
    "DELETE FROM business_currencies WHERE organization_id = :org",
    "DELETE FROM organization_invitations WHERE organization_id = :org",
    "DELETE FROM organization_trial_decisions WHERE organization_id = :org",
    "DELETE FROM assistant_usage WHERE organization_id = :org",
    "DELETE FROM user_roles WHERE organization_id = :org",
    "UPDATE platform_feedback SET organization_id = NULL WHERE organization_id = :org",
]


# "Start fresh": remove what was recorded, keep the business, people, products and contacts.
_RESET_TABLES = (
    "payment_allocations", "sale_items", "purchase_items", "money_movements", "currency_movements",
    "journal_lines", "journal_entries", "payments", "sales", "purchases", "stock_orders", "expenses",
    "inventory_transactions", "business_health_snapshots", "stock_alert_log",
)


async def reset_records(db: AsyncSession, organization_id: uuid.UUID) -> None:
    """Clear one business's records and set stock to zero (caller commits)."""
    by_org = {sql.split()[2]: sql for sql in _PURGE_SQL if sql.startswith("DELETE")}
    for table in _RESET_TABLES:
        sql = by_org.get(table, f"DELETE FROM {table} WHERE organization_id = :org")
        await db.execute(text(sql), {"org": organization_id})
    await db.execute(text("UPDATE products SET stock_quantity = 0 WHERE organization_id = :org"),
                     {"org": organization_id})


async def purge_business(db: AsyncSession, organization_id: uuid.UUID) -> None:
    """Remove every record of one business (caller commits)."""
    org = await db.get(Organization, organization_id, with_for_update=True)
    if org is None or org.deleted_at is not None:
        return
    actor = org.deletion_requested_by_user_id
    for sql in _PURGE_SQL:
        await db.execute(text(sql), {"org": organization_id})
    now = datetime.utcnow()
    # Team history refers to memberships, so they stay, closed.
    await db.execute(
        update(OrganizationUser)
        .where(OrganizationUser.organization_id == organization_id, OrganizationUser.revoked_at.is_(None))
        .values(revoked_at=now, revoked_by_user_id=actor or OrganizationUser.user_id)
    )
    org.name = "Deleted business"
    for attr in ("legal_name", "business_type", "industry", "tax_identifier", "address", "phone", "email", "website",
                 "stripe_customer_id", "stripe_subscription_id", "fiscal_year_start"):
        setattr(org, attr, None)
    org.subscription_status = "canceled"
    org.deleted_at = now
    org.deletion_scheduled_for = None


async def purge_due_businesses(session_factory) -> int:
    """Delete every business whose grace period is over. Safe to run any time."""
    async with session_factory() as db:
        due = (await db.execute(
            select(Organization.id).where(
                Organization.deletion_scheduled_for.is_not(None),
                Organization.deletion_scheduled_for <= datetime.utcnow(),
                Organization.deleted_at.is_(None),
            )
        )).scalars().all()
    done = 0
    for org_id in due:
        async with session_factory() as db:
            try:
                await purge_business(db, org_id)
                await db.commit()
                done += 1
                logger.info("Deleted business %s after its grace period", org_id)
            except Exception:
                await db.rollback()
                logger.exception("Could not delete business %s; will retry", org_id)
    return done


async def purge_loop(session_factory, every_seconds: int = 3600) -> None:
    """Runs inside the API process: check for due deletions now and then every hour."""
    while True:
        try:
            await purge_due_businesses(session_factory)
        except Exception:
            logger.exception("Deletion check failed")
        await asyncio.sleep(every_seconds)


def scheduled_for(now: datetime | None = None) -> datetime:
    return (now or datetime.utcnow()) + timedelta(days=GRACE_DAYS)
