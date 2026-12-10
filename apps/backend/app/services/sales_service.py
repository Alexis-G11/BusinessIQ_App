import uuid
from dataclasses import dataclass
from decimal import ROUND_HALF_UP, Decimal
from datetime import date, datetime
from zoneinfo import ZoneInfo

from fastapi import HTTPException
from sqlalchemy import func, select, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.accounting import Account
from app.models.customer import Customer
from app.models.inventory import InventoryTransaction
from app.models.organization import Organization
from app.services.documents import number_new_sale
from app.models.payments import Payment, PaymentAllocation
from app.models.product import Product
from app.models.sales import Sale, SaleItem
from app.money import validate_currency_precision
from app.services.accounting.journal_service import JournalLineInput, create_and_post_journal_entry
from app.services.audit import record_audit_event
from app.services.currency import Converter, record_movement
from app.services.sales_calc import (
    ACCOUNT_CODE,
    MAX_CENTS,
    SaleError,
    Totals,
    build_ledger_lines,
    compute_totals,
    payment_status,
)


def percent_discount(subtotal_cents: int, percent: Decimal, exponent: int) -> int:
    """A percentage of the subtotal, rounded to what the currency can show (whole RWF, cents for USD)."""
    if percent < 0 or percent > 100:
        raise HTTPException(status_code=422, detail="The discount must be between 0% and 100%.")
    step = 10 ** max(0, 2 - exponent)
    raw = Decimal(subtotal_cents) * percent / Decimal(100) / step
    return int(raw.quantize(Decimal(1), rounding=ROUND_HALF_UP)) * step


@dataclass(frozen=True)
class SaleItemInput:
    product_id: uuid.UUID
    quantity: int


@dataclass(frozen=True)
class SalePaymentInput:
    method: str
    amount_cents: int            # in `currency` (hundredths)
    currency: str | None = None  # None = the business's main currency


async def unit_prices(conv: Converter, products: dict, receipt_currency: str | None, day: date) -> dict[uuid.UUID, int]:
    """Each product's selling price in the receipt's currency (converted at the day's rate when needed)."""
    return {
        pid: await conv.convert(p.price_currency, p.selling_price_cents, receipt_currency, day)
        for pid, p in products.items()
    }


async def _find_by_key(db: AsyncSession, organization_id: uuid.UUID, key: str) -> Sale | None:
    return await db.scalar(
        select(Sale).where(Sale.organization_id == organization_id, Sale.idempotency_key == key)
    )


async def _account_ids(db: AsyncSession, organization_id: uuid.UUID) -> dict[str, uuid.UUID]:
    """Logical account name -> this business's account id."""
    rows = (
        await db.execute(
            select(Account.account_code, Account.id).where(
                Account.organization_id == organization_id,
                Account.account_code.in_(list(ACCOUNT_CODE.values())),
            )
        )
    ).all()
    by_code = {code: account_id for code, account_id in rows}
    missing = [name for name, code in ACCOUNT_CODE.items() if code not in by_code]
    if missing:
        raise HTTPException(status_code=500, detail="Accounting is not set up for this business")
    return {name: by_code[code] for name, code in ACCOUNT_CODE.items()}


async def create_sale(
    db: AsyncSession,
    *,
    organization_id: uuid.UUID,
    user_id: uuid.UUID,
    items: list[SaleItemInput],
    payments: list[SalePaymentInput],
    customer_id: uuid.UUID | None = None,
    discount_cents: int = 0,
    discount_percent: Decimal | None = None,
    notes: str | None = None,
    sale_date: date | None = None,
    idempotency_key: str | None = None,
    currency: str | None = None,
    due_date: date | None = None,
) -> tuple[Sale, bool]:
    """Record a sale: the sale, its items, stock, payments and the ledger entry, in ONE transaction.

    Returns (sale, created). created=False means this request was already processed
    (same idempotency key) and the original sale is returned instead of a duplicate.
    """
    # 0. A retry of a request we already processed?
    if idempotency_key:
        existing = await _find_by_key(db, organization_id, idempotency_key)
        if existing is not None:
            return existing, False

    org = await db.get(Organization, organization_id)
    conv = await Converter.for_org(db, org)
    receipt = conv.check(currency)              # None = main currency
    receipt_exponent = conv.exponent(receipt)
    try:
        validate_currency_precision(discount_cents, receipt_exponent)
        for payment in payments:
            validate_currency_precision(payment.amount_cents, conv.exponent(payment.currency))
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    today = datetime.now(ZoneInfo(org.timezone or "UTC")).date()  # "today" in the business's own timezone
    sale_day = sale_date or today
    if sale_day > today:
        raise HTTPException(status_code=422, detail="The sale date cannot be in the future")

    # 1. Merge repeated products into one line each
    wanted: dict[uuid.UUID, int] = {}
    for item in items:
        wanted[item.product_id] = wanted.get(item.product_id, 0) + item.quantity

    # 2. The customer must belong to this business
    if customer_id is not None:
        found = await db.scalar(
            select(Customer.id).where(Customer.id == customer_id, Customer.organization_id == organization_id)
        )
        if found is None:
            raise HTTPException(status_code=422, detail="customer_id is not valid for this business")

    # 3. Lock the products in a fixed order (prevents deadlocks and double-selling the last unit)
    rows = (
        await db.execute(
            select(Product)
            .where(Product.organization_id == organization_id, Product.id.in_(list(wanted)))
            .order_by(Product.id)
            .with_for_update()
        )
    ).scalars().all()
    products = {p.id: p for p in rows}
    if set(wanted) - set(products):
        raise HTTPException(status_code=404, detail="One or more products were not found")
    for product_id, quantity in wanted.items():
        product = products[product_id]
        try:
            validate_currency_precision(product.selling_price_cents, conv.exponent(product.price_currency))
            validate_currency_precision(product.cost_price_cents or 0, org.currency_exponent)
        except ValueError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc
        if not product.is_active:
            raise HTTPException(status_code=409, detail=f"'{product.name}' is archived and cannot be sold")
        available = product.stock_quantity or 0
        if available < quantity:
            raise HTTPException(
                status_code=409,
                detail=f"Not enough stock for '{product.name}': {available} available, {quantity} requested",
            )

    # 4. The server works out every number from the database's prices, never from the client.
    #    Prices are worked out in the receipt's currency; the books get the main-currency value.
    prices = await unit_prices(conv, {pid: products[pid] for pid in wanted}, receipt, sale_day)
    if discount_percent:   # worked out here from the real subtotal, so it always matches the receipt
        discount_cents = percent_discount(sum(wanted[pid] * prices[pid] for pid in wanted), discount_percent, receipt_exponent)
        tag = f"Discount {discount_percent.normalize():f}%"
        notes = f"{tag}. {notes}" if notes else tag
    try:
        receipt_totals = compute_totals(
            [wanted[pid] * prices[pid] for pid in wanted],
            discount_cents,
            org.tax_rate_bps or 0,
            receipt_exponent,
        )
    except SaleError as exc:
        raise HTTPException(status_code=422, detail=str(exc))
    if receipt is None:
        unit_main = prices
        totals = receipt_totals
        rate = None
    else:
        rate = await conv.rate(receipt, sale_day)
        unit_main = {pid: (await conv.to_main(receipt, prices[pid], sale_day)).main_cents for pid in wanted}
        subtotal_main = sum(wanted[pid] * unit_main[pid] for pid in wanted)
        tax_main = (await conv.to_main(receipt, receipt_totals.tax_cents, sale_day)).main_cents
        # The receipt's total is converted as one amount (what the customer pays); the
        # small rounding between line prices and that total is carried as discount.
        total_main = (await conv.to_main(receipt, receipt_totals.total_cents, sale_day)).main_cents
        discount_main = subtotal_main + tax_main - total_main
        if discount_main < 0:  # the rounded line prices came to slightly less: they set the total
            discount_main, total_main = 0, subtotal_main + tax_main
        totals = Totals(subtotal_main, discount_main, tax_main, total_main)

    # Payments may be in any of the business's currencies; each is valued in the main currency.
    paid = [(pay, await conv.to_main(pay.currency, pay.amount_cents, sale_day)) for pay in payments]
    paid_total = sum(m.main_cents for _, m in paid)
    if paid and receipt_totals.total_cents and paid_total != totals.total_cents:
        # Converting several amounts can leave a rounding difference of a unit or two:
        # a sale paid in full stays paid in full.
        tolerance = len(paid) * conv.main_unit + (conv.main_unit if receipt else 0)
        gap = totals.total_cents - paid_total
        if abs(gap) <= tolerance and any(m.currency for _, m in paid):
            last_pay, last_money = paid[-1]
            if last_money.main_cents + gap > 0:
                last_money.main_cents += gap
                paid_total += gap
    try:
        if paid_total > MAX_CENTS:
            raise SaleError("The payments are too large to record")
        status = payment_status(totals.total_cents, paid_total)
    except SaleError as exc:
        raise HTTPException(status_code=422, detail=str(exc))
    if status != "paid" and customer_id is None:
        raise HTTPException(
            status_code=422,
            detail="A sale that is not fully paid needs a customer, because the rest is owed",
        )

    # 5. Receipt number, serialised per business (the lock is released when the transaction ends)
    await db.execute(
        text("select pg_advisory_xact_lock(hashtextextended(:key, 0))"),
        {"key": f"sale:{organization_id}"},
    )
    count = await db.scalar(select(func.count()).select_from(Sale).where(Sale.organization_id == organization_id))
    reference = f"S-{count + 1:06d}"

    sale = Sale(
        organization_id=organization_id,
        customer_id=customer_id,
        reference=reference,
        sale_date=sale_day,
        status="completed",
        subtotal_cents=totals.subtotal_cents,
        discount_cents=totals.discount_cents,
        tax_cents=totals.tax_cents,
        total_cents=totals.total_cents,
        amount_paid_cents=paid_total,
        payment_status=status,
        notes=notes,
        created_by=user_id,
        idempotency_key=idempotency_key,
        currency=receipt,
        exchange_rate=rate,
        total_foreign_cents=receipt_totals.total_cents if receipt else None,
    )
    db.add(sale)
    await db.flush()  # gives the sale its id
    # Its document: a receipt when paid in full now, otherwise an invoice with a due date
    if due_date is not None and due_date < sale_day:
        raise HTTPException(status_code=422, detail="The due date cannot be before the sale date")
    await number_new_sale(db, sale, due_days=org.invoice_due_days if org.invoice_due_days is not None else 14, due_date=due_date)

    # 6. Items and stock movements, remembering price and cost as they were at this moment
    cogs_cents = 0
    for position, (product_id, quantity) in enumerate(wanted.items(), start=1):
        product = products[product_id]
        unit_cost = product.cost_price_cents or 0
        db.add(
            SaleItem(
                position=position,
                sale_id=sale.id,
                product_id=product_id,
                product_name=product.name,
                quantity=quantity,
                unit_price_cents=unit_main[product_id],
                unit_cost_cents=unit_cost,
            )
        )
        cogs_cents += quantity * unit_cost
        new_stock = (product.stock_quantity or 0) - quantity
        product.stock_quantity = new_stock
        db.add(
            InventoryTransaction(
                organization_id=organization_id,
                product_id=product_id,
                movement_type="sale",
                quantity_change=-quantity,
                resulting_quantity=new_stock,
                reference_type="sale",
                reference_id=sale.id,
                created_by=user_id,
            )
        )

    # 7. Payments received with the sale
    paid_by_method: dict[str, int] = {}
    for number, (pay, money) in enumerate(paid, start=1):
        payment = Payment(
            organization_id=organization_id,
            customer_id=customer_id,
            method=pay.method,
            amount_cents=money.main_cents,
            direction="in",
            payment_date=sale_day,
            created_by=user_id,
            idempotency_key=f"{idempotency_key}:{number}" if idempotency_key else None,
            currency=money.currency,
            exchange_rate=money.rate,
            amount_foreign_cents=money.foreign_cents,
        )
        db.add(payment)
        await db.flush()
        db.add(
            PaymentAllocation(
                payment_id=payment.id,
                reference_type="sale",
                reference_id=sale.id,
                amount_cents=money.main_cents,
            )
        )
        record_movement(db, organization_id, money, method=pay.method, direction="in", day=sale_day,
                        source_type="sale", source_id=sale.id)
        paid_by_method[pay.method] = paid_by_method.get(pay.method, 0) + money.main_cents

    # 8. The ledger entry (balanced by construction), saved by the same commit as everything above
    ledger = build_ledger_lines(totals, paid_by_method, cogs_cents)
    if len(ledger) >= 2:
        accounts = await _account_ids(db, organization_id)
        lines = [
            JournalLineInput(
                accounts[line.account],
                debit=line.debit,
                credit=line.credit,
                customer_id=customer_id if line.for_customer else None,
            )
            for line in ledger
        ]
        await create_and_post_journal_entry(
            db,
            organization_id,
            sale_day,
            lines,
            description=f"Sale {reference}",
            source_type="sale",
            source_id=sale.id,
            posted_by=user_id,
            commit=False,
        )

    record_audit_event(
        db,
        organization_id=organization_id,
        actor_user_id=user_id,
        action="sale.created",
        target_type="sale",
        target_id=sale.id,
        details={
            "reference": reference,
            "total_cents": totals.total_cents,
            "payment_status": status,
            "item_count": len(wanted),
        },
    )

    # 9. Save everything together, or nothing at all
    try:
        await db.commit()
    except IntegrityError:
        await db.rollback()
        if idempotency_key:  # two identical requests raced: hand back the winner
            existing = await _find_by_key(db, organization_id, idempotency_key)
            if existing is not None:
                return existing, False
        raise
    return sale, True


async def load_sale(db: AsyncSession, organization_id: uuid.UUID, sale_id: uuid.UUID):
    """A sale with its items, payments and customer name. 404 if it is not this business's."""
    sale = await db.scalar(select(Sale).where(Sale.id == sale_id, Sale.organization_id == organization_id))
    if sale is None:
        raise HTTPException(status_code=404, detail="Sale not found")
    items = (
        await db.execute(select(SaleItem).where(SaleItem.sale_id == sale.id).order_by(SaleItem.product_name))
    ).scalars().all()
    payments = (
        await db.execute(
            select(Payment)
            .join(PaymentAllocation, PaymentAllocation.payment_id == Payment.id)
            .where(
                PaymentAllocation.reference_type == "sale",
                PaymentAllocation.reference_id == sale.id,
                Payment.organization_id == organization_id,
            )
            .order_by(Payment.created_at)
        )
    ).scalars().all()
    customer_name = None
    if sale.customer_id is not None:
        customer_name = await db.scalar(select(Customer.name).where(Customer.id == sale.customer_id))
    return sale, items, payments, customer_name
