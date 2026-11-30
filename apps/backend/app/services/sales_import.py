"""Import sales exported from another system (a shop's POS / till).

The POS stays where the sale happens; BusinessIQ does the books. Each uploaded
row is one line of a receipt. Rows are grouped into receipts, matched to
products (barcode, then SKU, then exact name), and recorded exactly like a sale
made in BusinessIQ: sale + items, stock movements, payment, and balanced ledger
entries.

Safety rules:
* A receipt is never recorded twice. Its key is the POS receipt number (or, when
  the export has no receipt numbers, the row's date + product + quantity +
  amount), stored as the sale's idempotency key "pos:<key>".
* A receipt with any bad line is skipped whole, so totals never go half in.
* Every amount is checked against the business currency's precision.

Refunds / returns: a line with a negative quantity or amount (or marked as a
refund or return in a "type" column) is a refund. The refund lines of a receipt
are recorded together as one refund (a sale record with status "refunded"):
the money goes back out of the till, the goods go back into stock, and revenue
and cost of goods go down, in one balanced journal entry per day.
"""
from __future__ import annotations

import hashlib
import re
import uuid
from collections import defaultdict
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta
from decimal import ROUND_CEILING, Decimal, InvalidOperation
from zoneinfo import ZoneInfo

from fastapi import HTTPException
from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.inventory import InventoryTransaction
from app.models.organization import Organization
from app.models.payments import Payment, PaymentAllocation
from app.models.product import Product
from app.models.sales import Sale, SaleItem
from app.services.accounting.journal_service import JournalLineInput, create_and_post_journal_entry
from app.services.audit import record_audit_event
from app.services.currency import Converter, Money, record_movement
from app.services.product_import import (
    RowError,
    _clean_number,
    _PLAIN_NUMBER,
    clean_text,
    parse_amount_to_cents,
)
from app.services.sales_calc import MAX_CENTS, Totals, build_ledger_lines

MAX_LINES = 2000
KEY_PREFIX = "pos:"

# ---------------------------------------------------------------- parsing


_METHOD_WORDS = [
    ("mobile_money", ("momo", "mobile", "mtn", "airtel", "m-pesa", "mpesa", "orange money", "wallet")),
    ("card", ("card", "visa", "master", "amex", "debit", "credit card", "pos", "tpe")),
    ("bank", ("bank", "transfer", "cheque", "check", "eft", "wire")),
    ("cash", ("cash", "espece", "espèce", "amafaranga", "notes")),
]


def parse_method(value, default: str = "cash") -> str:
    raw = clean_text(value).lower() if value is not None else ""
    if not raw:
        return default
    for method, words in _METHOD_WORDS:
        if any(word in raw for word in words):
            return method
    return "other"


_EXCEL_EPOCH = date(1899, 12, 30)


def parse_sale_date(value, order: str = "dmy") -> date:
    """Dates as POS systems export them: 2026-11-28, 28/11/2026, 11/28/2026 (order='mdy'),
    28-11-26, 28.11.2026, 2026/11/28, with or without a time, or an Excel day number."""
    raw = clean_text(value) if value is not None else ""
    if not raw:
        raise RowError("date is required")
    text_value = raw.split("T")[0].split(" ")[0]
    try:
        if re.fullmatch(r"\d{4,5}(\.\d+)?", text_value) and 20000 < float(text_value) < 80000:
            return _EXCEL_EPOCH + timedelta(days=int(float(text_value)))
        m = re.fullmatch(r"(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})", text_value)
        if m:
            return date(int(m[1]), int(m[2]), int(m[3]))
        m = re.fullmatch(r"(\d{1,2})[-/.](\d{1,2})[-/.](\d{2}|\d{4})", text_value)
        if m:
            a, b, y = int(m[1]), int(m[2]), int(m[3])
            year = y + 2000 if y < 100 else y
            day, month = (b, a) if order == "mdy" else (a, b)
            return date(year, month, day)
        for fmt in ("%d %b %Y", "%d %B %Y", "%b %d %Y", "%B %d %Y", "%d-%b-%Y", "%d-%b-%y"):
            try:
                return datetime.strptime(raw.replace(",", ""), fmt).date()
            except ValueError:
                continue
    except ValueError as exc:
        raise RowError(f"date '{raw}' is not a real date") from exc
    raise RowError(f"date '{raw}' is not in a format we can read (use e.g. 2026-11-28 or 28/11/2026)")


def parse_sale_quantity(value) -> Decimal:
    if value is None or clean_text(value) == "":
        return Decimal(1)
    raw = clean_text(value)
    cleaned = _clean_number(raw)
    if not _PLAIN_NUMBER.match(cleaned):
        raise RowError(f"quantity '{raw}' is not a number")
    try:
        quantity = Decimal(cleaned)
    except InvalidOperation as exc:
        raise RowError(f"quantity '{raw}' is not a number") from exc
    if quantity == 0:
        raise RowError("quantity cannot be 0")
    if abs(quantity) > 1_000_000:
        raise RowError("quantity is too large")
    return quantity


_REFUND_WORDS = ("refund", "return", "void", "credit note", "reversal", "retour", "rembourse")


def _signed_amount(value, field: str) -> tuple[int | None, bool]:
    """(cents, negative) for an amount that may be written -1,200 or (1,200)."""
    if value is None or clean_text(value) == "":
        return None, False
    raw = clean_text(value)
    negative = raw.startswith("-") or (raw.startswith("(") and raw.endswith(")"))
    unsigned = raw.strip("()").lstrip("-").strip()
    return parse_amount_to_cents(unsigned, 2, field), negative


def _ceil_to_unit(cents_value: Decimal, exponent: int) -> int:
    """Round UP to the smallest amount the currency allows (1/100 for 2 decimals, 100 for none)."""
    unit = 10 ** (2 - exponent)
    return int((Decimal(cents_value) / unit).to_integral_value(rounding=ROUND_CEILING)) * unit


@dataclass
class ParsedLine:
    row_number: int
    receipt_key: str
    receipt_label: str
    sale_date: date
    barcode: str | None
    sku: str | None
    name: str | None
    quantity: int
    unit_price_cents: int | None      # price per unit before discount, if known
    net_line_cents: int | None        # amount paid for the line after its discount, if known
    discount_cents: int
    method: str
    weighed: bool = False
    refund: bool = False
    currency: str | None = None   # None = the business's main currency


def parse_line(raw: dict, exponent: int, *, date_order: str, default_method: str) -> ParsedLine:
    row_number = int(raw.get("row_number") or 0)
    sale_day = parse_sale_date(raw.get("date"), date_order)
    barcode = clean_text(raw["barcode"]).replace(" ", "").replace("-", "") if raw.get("barcode") else None
    sku = clean_text(raw["sku"]) if raw.get("sku") else None
    name = clean_text(raw["product"]) if raw.get("product") else None
    if not (barcode or sku or name):
        raise RowError("each line needs a barcode, SKU or product name")
    qty = parse_sale_quantity(raw.get("quantity"))
    unit, unit_neg = _signed_amount(raw.get("unit_price"), "unit price")
    total, total_neg = _signed_amount(raw.get("line_total"), "line total")
    discount = _signed_amount(raw.get("discount"), "discount")[0] or 0
    if unit is None and total is None:
        raise RowError("each line needs a unit price or a line total")
    kind = clean_text(raw.get("type")).lower() if raw.get("type") else ""
    refund = qty < 0 or unit_neg or total_neg or any(word in kind for word in _REFUND_WORDS)
    qty = abs(qty)

    weighed = qty != qty.to_integral_value()
    if weighed:
        # Sold by weight (e.g. 0.75 kg): stock is counted in whole units, so the
        # line is recorded as 1 unit at the amount actually charged.
        net = total if total is not None else int(Decimal(unit) * qty) - discount
        unit, total, discount, qty = None, net, 0, Decimal(1)
    quantity = int(qty)

    receipt = clean_text(raw.get("receipt")) if raw.get("receipt") else ""
    if receipt:
        key = f"{sale_day.isoformat()}|{receipt}"
        label = receipt
    else:
        # No receipt numbers (e.g. a daily item summary): each row is its own sale.
        fingerprint = f"{sale_day}|{barcode or ''}|{sku or ''}|{(name or '').lower()}|{quantity}|{unit}|{total}|{discount}"
        key = "row:" + hashlib.sha256(fingerprint.encode()).hexdigest()[:24]
        label = f"row {row_number}"
    if refund:
        # The refund lines of a receipt become their own record, next to its sale.
        key += "|refund"

    line = ParsedLine(
        row_number=row_number,
        receipt_key=key,
        receipt_label=label,
        sale_date=sale_day,
        barcode=barcode,
        sku=sku,
        name=name,
        quantity=quantity,
        unit_price_cents=unit,
        net_line_cents=total,
        discount_cents=discount,
        method=parse_method(raw.get("payment_method"), default_method),
        weighed=weighed,
        refund=refund,
    )
    _check_precision(line, exponent)
    return line


def _check_precision(line: ParsedLine, exponent: int) -> None:
    unit = 10 ** (2 - exponent)
    for label, value in (("unit price", line.unit_price_cents), ("line total", line.net_line_cents), ("discount", line.discount_cents)):
        if value is not None and value % unit:
            places = "no decimals" if exponent == 0 else f"at most {exponent} decimal places"
            raise RowError(f"{label} must have {places} for this currency")


def line_amounts(line: ParsedLine, list_price_cents: int, exponent: int) -> tuple[int, int]:
    """(gross_cents, discount_cents) for one line, where gross = quantity × unit price.

    * unit price given: gross = qty × unit; discount from the file (or the gap to
      the line total if both are given).
    * only a line total given: the unit price is the line total ÷ quantity,
      rounded UP to what the currency allows; the tiny rounding difference is
      recorded as discount so the amount charged is exactly the line total.
    """
    q = line.quantity
    if line.unit_price_cents is not None:
        gross = q * line.unit_price_cents
        if line.net_line_cents is not None:
            discount = max(0, gross - line.net_line_cents)
            if line.net_line_cents > gross:
                # The total is higher than qty × price: trust the total (price per unit changed).
                unit = _ceil_to_unit(Decimal(line.net_line_cents) / q, exponent)
                return q * unit, q * unit - line.net_line_cents
        else:
            discount = line.discount_cents
    else:
        net = line.net_line_cents or 0
        paid = net
        if line.discount_cents:
            # A separate discount column next to a total: assume the total is after discount.
            paid = net
        unit = _ceil_to_unit(Decimal(paid + line.discount_cents) / q, exponent) if q else list_price_cents
        gross = q * unit
        discount = gross - paid
    if discount > gross:
        raise RowError("the discount is larger than the line amount")
    return gross, discount


# ------------------------------------------------------------ importing


@dataclass
class ImportResult:
    receipts_created: int = 0
    refunds_created: int = 0
    refunded_cents: int = 0
    receipts_already_imported: int = 0
    lines_imported: int = 0
    revenue_cents: int = 0
    errors: list[dict] = field(default_factory=list)
    warnings: list[dict] = field(default_factory=list)


async def _match_products(db: AsyncSession, org_id: uuid.UUID, lines: list[ParsedLine]) -> dict[int, Product]:
    barcodes = {l.barcode for l in lines if l.barcode}
    skus = {l.sku.lower() for l in lines if l.sku}
    names = {l.name.lower() for l in lines if l.name}
    by_barcode: dict[str, Product] = {}
    by_sku: dict[str, Product] = {}
    by_name: dict[str, list[Product]] = defaultdict(list)
    if barcodes:
        for p in (await db.execute(select(Product).where(Product.organization_id == org_id, Product.barcode.in_(barcodes)))).scalars():
            by_barcode[p.barcode] = p
    if skus:
        for p in (await db.execute(select(Product).where(Product.organization_id == org_id, func.lower(Product.sku).in_(skus)))).scalars():
            by_sku[p.sku.lower()] = p
    if names:
        for p in (await db.execute(select(Product).where(Product.organization_id == org_id, func.lower(Product.name).in_(names)))).scalars():
            by_name[p.name.lower()].append(p)
    matched: dict[int, Product] = {}
    for line in lines:
        product = (by_barcode.get(line.barcode) if line.barcode else None) or (by_sku.get(line.sku.lower()) if line.sku else None)
        if product is None and line.name:
            candidates = by_name.get(line.name.lower(), [])
            if len(candidates) > 1:
                raise RowError(f"'{line.name}' matches {len(candidates)} products; add the barcode or SKU column")
            product = candidates[0] if candidates else None
        if product is not None:
            matched[line.row_number] = product
    return matched


async def import_sales_batch(
    db: AsyncSession,
    *,
    organization_id: uuid.UUID,
    user_id: uuid.UUID,
    rows: list[dict],
    date_order: str = "dmy",
    default_method: str = "cash",
    default_currency: str | None = None,
) -> ImportResult:
    result = ImportResult()
    org = await db.get(Organization, organization_id)
    conv = await Converter.for_org(db, org)
    file_currency = conv.check(default_currency)
    today = datetime.now(ZoneInfo(org.timezone or "UTC")).date()

    def line_currency(raw: dict) -> str | None:
        value = clean_text(raw.get("currency")).upper() if raw.get("currency") else ""
        if not value:
            return file_currency
        value = {"$": "USD", "US$": "USD", "USD$": "USD", "L$": "LRD", "LD": "LRD", "LD$": "LRD", "FRW": "RWF", "RF": "RWF"}.get(value, value)
        try:
            return conv.check(value)
        except HTTPException as exc:
            raise RowError(str(exc.detail)) from exc

    # 1. Parse every row; group into receipts.
    receipts: dict[str, list[ParsedLine]] = defaultdict(list)
    bad_receipts: dict[str, str] = {}
    for raw in rows:
        try:
            code = line_currency(raw)
            line = parse_line(raw, conv.exponent(code), date_order=date_order, default_method=default_method)
            line.currency = code
        except RowError as exc:
            result.errors.append({"row_number": int(raw.get("row_number") or 0), "message": str(exc)})
            receipt = clean_text(raw.get("receipt")) if raw.get("receipt") else None
            if receipt:
                bad_receipts[receipt] = str(exc)
            continue
        if line.sale_date > today:
            result.errors.append({"row_number": line.row_number, "message": "the sale date is in the future"})
            bad_receipts[line.receipt_label] = "date in the future"
            continue
        if line.weighed:
            result.warnings.append({"row_number": line.row_number, "message": "sold by weight: recorded as 1 unit at the amount charged"})
        receipts[line.receipt_key].append(line)

    # A receipt with a bad line is skipped whole (its other lines too).
    for key in list(receipts):
        label = receipts[key][0].receipt_label
        if label in bad_receipts:
            for line in receipts.pop(key):
                result.errors.append({"row_number": line.row_number, "message": f"skipped: receipt {label} has a line with a problem ({bad_receipts[label]})"})

    if not receipts:
        return result

    # 2. Serialise imports and sale numbering for this business.
    await db.execute(text("select pg_advisory_xact_lock(hashtextextended(:key, 0))"), {"key": f"sale:{organization_id}"})

    # 3. Receipts imported before are skipped (never counted twice).
    keys = {k: KEY_PREFIX + k for k in receipts}
    existing = set(
        (await db.execute(select(Sale.idempotency_key).where(Sale.organization_id == organization_id, Sale.idempotency_key.in_(list(keys.values()))))).scalars()
    )
    for key in list(receipts):
        if keys[key] in existing:
            result.receipts_already_imported += 1
            receipts.pop(key)
    if not receipts:
        return result

    # 4. Match products, then lock them in a fixed order.
    all_lines = [l for ls in receipts.values() for l in ls]
    try:
        matched = await _match_products(db, organization_id, all_lines)
    except RowError as exc:
        # An ambiguous name: report on every line that uses it.
        for line in all_lines:
            result.errors.append({"row_number": line.row_number, "message": str(exc)})
        return result
    for key in list(receipts):
        missing = [l for l in receipts[key] if l.row_number not in matched]
        if missing:
            for line in receipts.pop(key):
                what = line.barcode or line.sku or line.name
                msg = f"no product matches '{what}': add it to Products (or import your product list) and upload again" if line in missing else f"skipped: receipt {line.receipt_label} has a product we couldn't find"
                result.errors.append({"row_number": line.row_number, "message": msg})
    if not receipts:
        return result
    product_ids = sorted({matched[l.row_number].id for ls in receipts.values() for l in ls})
    products = {
        p.id: p
        for p in (await db.execute(select(Product).where(Product.organization_id == organization_id, Product.id.in_(product_ids)).order_by(Product.id).with_for_update())).scalars()
    }

    count = await db.scalar(select(func.count()).select_from(Sale).where(Sale.organization_id == organization_id))
    per_day: dict[date, dict] = defaultdict(lambda: {"subtotal": 0, "discount": 0, "paid": defaultdict(int), "cogs": 0, "sales": 0})
    refunds_per_day: dict[date, dict] = defaultdict(lambda: {"subtotal": 0, "discount": 0, "paid": defaultdict(int), "cogs": 0, "sales": 0})
    low_stock_warned: set[uuid.UUID] = set()

    # 5. Build each receipt as a sale. Amounts are worked out in the receipt's own
    #    currency, then valued in the main currency (at the rate of the sale's day) for the books.
    for key, lines in receipts.items():
        try:
            if len({l.currency for l in lines}) > 1:
                raise RowError("this receipt has lines in two currencies; each receipt needs one currency")
            exponent = conv.exponent(lines[0].currency)
            items: dict[uuid.UUID, dict] = {}
            subtotal = discount = 0
            for line in lines:
                product = products[matched[line.row_number].id]
                gross, disc = line_amounts(line, product.selling_price_cents, exponent)
                subtotal += gross
                discount += disc
                item = items.setdefault(product.id, {"qty": 0, "gross": 0})
                item["qty"] += line.quantity
                item["gross"] += gross
            if subtotal > MAX_CENTS:
                raise RowError("this receipt is too large to record")
        except RowError as exc:
            for line in lines:
                result.errors.append({"row_number": line.row_number, "message": str(exc)})
            continue

        first = lines[0]
        is_refund = first.refund
        total_r = subtotal - discount                  # in the receipt's currency
        unit_r: dict[uuid.UUID, int] = {}
        for product_id, item in items.items():
            qty = item["qty"]
            # Unit price chosen so qty × price covers the gross recorded for this product.
            unit_r[product_id] = item["gross"] // qty if item["gross"] % qty == 0 else _ceil_to_unit(Decimal(item["gross"]) / qty, exponent)
        try:
            if first.currency:
                rate = await conv.rate(first.currency, first.sale_date)
                unit_main = {pid: (await conv.to_main(first.currency, u, first.sale_date)).main_cents for pid, u in unit_r.items()}
                money = Money(first.currency, total_r, (await conv.to_main(first.currency, total_r, first.sale_date)).main_cents, rate)
            else:
                rate = None
                unit_main = unit_r
                money = Money(None, None, total_r, None)
        except HTTPException as exc:
            for line in lines:
                result.errors.append({"row_number": line.row_number, "message": str(exc.detail)})
            continue
        subtotal = sum(items[pid]["qty"] * unit_main[pid] for pid in items)
        total = money.main_cents
        if total > subtotal:  # rounding: never let the discount go below zero
            total = money.main_cents = subtotal
        discount = subtotal - total
        count += 1
        from_report = first.receipt_label.startswith("row ")
        if is_refund:
            notes = "Refund imported from POS sales report" if from_report else f"Refund imported from POS receipt {first.receipt_label}"
        else:
            notes = "Imported from POS sales report" if from_report else f"Imported from POS receipt {first.receipt_label}"
        # IDs are set here (not by the database) so nothing has to be written
        # until the end: the whole batch then goes in a few combined statements.
        sale = Sale(
            id=uuid.uuid4(),
            organization_id=organization_id,
            reference=f"{'R' if is_refund else 'S'}-{count:06d}",
            sale_date=first.sale_date,
            status="refunded" if is_refund else "completed",
            subtotal_cents=subtotal,
            discount_cents=discount,
            tax_cents=0,
            total_cents=total,
            amount_paid_cents=total,
            payment_status="paid",
            notes=notes,
            created_by=user_id,
            idempotency_key=keys[key],
            currency=first.currency,
            exchange_rate=rate,
            total_foreign_cents=total_r if first.currency else None,
        )
        db.add(sale)

        cogs = 0
        for product_id, item in items.items():
            product = products[product_id]
            qty = item["qty"]
            unit_price = unit_main[product_id]
            unit_cost = product.cost_price_cents or 0
            db.add(SaleItem(id=uuid.uuid4(), sale_id=sale.id, product_id=product_id, product_name=product.name, quantity=qty,
                            unit_price_cents=unit_price, unit_cost_cents=unit_cost))
            cogs += qty * unit_cost
            change = qty if is_refund else -qty  # returned goods go back on the shelf
            product.stock_quantity = (product.stock_quantity or 0) + change
            db.add(InventoryTransaction(id=uuid.uuid4(), organization_id=organization_id, product_id=product_id,
                                        movement_type="return" if is_refund else "sale",
                                        quantity_change=change, resulting_quantity=product.stock_quantity,
                                        reference_type="sale", reference_id=sale.id, created_by=user_id))
            if not is_refund and product.stock_quantity < 0 and product_id not in low_stock_warned:
                low_stock_warned.add(product_id)
                result.warnings.append({"row_number": lines[0].row_number,
                                        "message": f"'{product.name}' is now below zero in BusinessIQ ({product.stock_quantity}); record the delivery or a stock count"})

        method = first.method
        if total > 0:
            payment = Payment(id=uuid.uuid4(), organization_id=organization_id, method=method, amount_cents=total,
                              direction="out" if is_refund else "in",
                              payment_date=first.sale_date, created_by=user_id, idempotency_key=f"{keys[key]}:1",
                              currency=money.currency, exchange_rate=money.rate, amount_foreign_cents=money.foreign_cents)
            db.add(payment)
            db.add(PaymentAllocation(id=uuid.uuid4(), payment_id=payment.id, reference_type="sale", reference_id=sale.id, amount_cents=total))
            record_movement(db, organization_id, money, method=method, direction="out" if is_refund else "in",
                            day=first.sale_date, source_type="refund" if is_refund else "sale", source_id=sale.id)

        day = (refunds_per_day if is_refund else per_day)[first.sale_date]
        day["subtotal"] += sale.subtotal_cents
        day["discount"] += sale.discount_cents
        day["paid"][method] += total
        day["cogs"] += cogs
        day["sales"] += 1
        result.lines_imported += len(lines)
        if is_refund:
            result.refunds_created += 1
            result.refunded_cents += total
        else:
            result.receipts_created += 1
            result.revenue_cents += total

    # 6. Write every sale, item, stock movement and payment of the batch at once.
    await db.flush()

    # 7. One balanced journal entry per day of imported sales, and one per day of
    #    refunds (the same lines with debit and credit swapped).
    if per_day or refunds_per_day:
        from app.services.sales_service import _account_ids  # local import avoids a cycle

        accounts = await _account_ids(db, organization_id)
        for refund, days in ((False, per_day), (True, refunds_per_day)):
            for day_date, day in sorted(days.items()):
                totals = Totals(day["subtotal"], day["discount"], 0, day["subtotal"] - day["discount"])
                ledger = build_ledger_lines(totals, dict(day["paid"]), day["cogs"])
                if len(ledger) < 2:
                    continue
                n = day["sales"]
                lines_in = [
                    JournalLineInput(accounts[l.account], debit=l.credit, credit=l.debit) if refund
                    else JournalLineInput(accounts[l.account], debit=l.debit, credit=l.credit)
                    for l in ledger
                ]
                await create_and_post_journal_entry(
                    db, organization_id, day_date, lines_in,
                    description=(f"POS refunds import: {n} refund{'s' if n != 1 else ''}" if refund
                                 else f"POS sales import: {n} receipt{'s' if n != 1 else ''}"),
                    source_type="sales_import_refund" if refund else "sales_import",
                    source_id=uuid.uuid4(), posted_by=user_id, commit=False,
                )
        record_audit_event(db, organization_id=organization_id, actor_user_id=user_id, action="sales.imported",
                           target_type="sale", target_id=None,
                           details={"receipts": result.receipts_created, "revenue_cents": result.revenue_cents,
                                    "refunds": result.refunds_created, "refunded_cents": result.refunded_cents})
    await db.commit()
    return result
