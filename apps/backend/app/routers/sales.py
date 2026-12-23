import uuid
from datetime import date, datetime
from decimal import Decimal
from typing import Literal
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, Header, HTTPException, Query, Response
from pydantic import BaseModel, Field
from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.database import get_db
from app.models.customer import Customer
from app.models.organization import Organization
from app.models.product import Product
from app.models.sales import Sale, SaleItem
from app.models.payments import Payment, PaymentAllocation
from app.permissions import OrgContext, require_permission
from app.security import check_user_limit
from app.services import stock_notify
from app.services.sales_import import MAX_LINES, import_sales_batch
from app.money import validate_currency_precision
from app.services.currency import Converter
from app.services.sales_service import SaleItemInput, SalePaymentInput, create_sale, load_sale, percent_discount, unit_prices
from app.services.sales_calc import SaleError, compute_totals

router = APIRouter(prefix="/api/v1/sales", tags=["sales"])

PaymentMethod = Literal["cash", "bank", "card", "mobile_money", "other"]


class SaleItemIn(BaseModel):
    product_id: uuid.UUID
    quantity: int = Field(ge=1, le=100000)


class SalePaymentIn(BaseModel):
    method: PaymentMethod
    amount_cents: int = Field(gt=0, le=1_000_000_000_000_000)  # in `currency`
    currency: str | None = Field(default=None, max_length=3)    # None = main currency


class SaleCreate(BaseModel):
    customer_id: uuid.UUID | None = None
    items: list[SaleItemIn] = Field(min_length=1, max_length=100)
    payments: list[SalePaymentIn] = Field(default_factory=list, max_length=10)
    discount_cents: int = Field(default=0, ge=0, le=1_000_000_000_000_000)
    discount_percent: Decimal | None = Field(default=None, ge=0, le=100, decimal_places=2)  # instead of an amount
    notes: str | None = Field(default=None, max_length=500)
    sale_date: date | None = None  # defaults to today in the business's timezone
    currency: str | None = Field(default=None, max_length=3)  # the receipt's currency; None = main
    due_date: date | None = None  # when the rest is due, if not paid in full; default: the business's terms


class SaleQuoteIn(BaseModel):
    items: list[SaleItemIn] = Field(min_length=1, max_length=100)
    discount_cents: int = Field(default=0, ge=0, le=1_000_000_000_000_000)
    discount_percent: Decimal | None = Field(default=None, ge=0, le=100, decimal_places=2)
    currency: str | None = Field(default=None, max_length=3)


class SaleQuoteLineOut(BaseModel):
    product_id: uuid.UUID
    product_name: str
    quantity: int
    unit_price_cents: int
    line_total_cents: int


class SaleQuoteOut(BaseModel):
    items: list[SaleQuoteLineOut]
    subtotal_cents: int
    discount_cents: int
    tax_cents: int
    total_cents: int
    currency: str                       # the currency of the amounts above
    rates: dict[str, Decimal] = {}      # today's rate of each other currency (1 unit = rate main units)
    main_currency: str = ""


class SaleItemOut(BaseModel):
    product_id: uuid.UUID
    product_name: str
    quantity: int
    unit_price_cents: int
    line_total_cents: int


class SalePaymentOut(BaseModel):
    id: uuid.UUID
    method: str
    amount_cents: int
    payment_date: date
    currency: str | None = None
    amount_foreign_cents: int | None = None


class SaleOut(BaseModel):
    id: uuid.UUID
    reference: str | None
    sale_date: date
    status: str
    customer_id: uuid.UUID | None
    customer_name: str | None
    subtotal_cents: int
    discount_cents: int
    tax_cents: int
    total_cents: int
    amount_paid_cents: int
    balance_cents: int  # what the customer still owes on this sale
    payment_status: str
    notes: str | None
    created_by: uuid.UUID | None
    created_at: datetime
    currency: str | None = None
    exchange_rate: Decimal | None = None
    total_foreign_cents: int | None = None
    items: list[SaleItemOut]
    payments: list[SalePaymentOut]
    invoice_number: str | None = None   # INV-2026-0001 when not paid in full at once
    receipt_number: str | None = None   # RCT-2026-0001 when paid in full at once
    due_date: date | None = None


class SaleSummary(BaseModel):
    id: uuid.UUID
    reference: str | None
    sale_date: date
    status: str
    customer_id: uuid.UUID | None
    customer_name: str | None
    total_cents: int
    amount_paid_cents: int
    balance_cents: int
    payment_status: str
    created_at: datetime
    items: list[dict] = []        # what was sold: [{"name", "quantity"}], so each credit shows its products
    receipt_number: str | None = None   # what the customer holds on paper
    invoice_number: str | None = None
    notes: str | None = None            # for a return: "Return from RCT-2026-0012"


async def _sale_out(db: AsyncSession, organization_id: uuid.UUID, sale_id: uuid.UUID) -> SaleOut:
    sale, items, payments, customer_name = await load_sale(db, organization_id, sale_id)
    return SaleOut(
        invoice_number=sale.invoice_number,
        receipt_number=sale.receipt_number,
        due_date=sale.due_date,
        id=sale.id,
        reference=sale.reference,
        sale_date=sale.sale_date,
        status=sale.status,
        customer_id=sale.customer_id,
        customer_name=customer_name,
        subtotal_cents=sale.subtotal_cents,
        discount_cents=sale.discount_cents,
        tax_cents=sale.tax_cents,
        total_cents=sale.total_cents,
        amount_paid_cents=sale.amount_paid_cents,
        balance_cents=sale.total_cents - sale.amount_paid_cents,
        payment_status=sale.payment_status,
        notes=sale.notes,
        created_by=sale.created_by,
        created_at=sale.created_at,
        currency=sale.currency,
        exchange_rate=sale.exchange_rate,
        total_foreign_cents=sale.total_foreign_cents,
        items=[
            SaleItemOut(
                product_id=i.product_id,
                product_name=i.product_name,
                quantity=i.quantity,
                unit_price_cents=i.unit_price_cents,
                line_total_cents=i.quantity * i.unit_price_cents,
            )
            for i in items
        ],
        payments=[
            SalePaymentOut(id=p.id, method=p.method, amount_cents=p.amount_cents, payment_date=p.payment_date,
                           currency=p.currency, amount_foreign_cents=p.amount_foreign_cents)
            for p in payments
        ],
    )


@router.post("/quote", response_model=SaleQuoteOut)
async def quote_sale(
    body: SaleQuoteIn,
    ctx: OrgContext = Depends(require_permission("sales.create")),
    db: AsyncSession = Depends(get_db),
):
    """Preview totals using this business's current product prices and tax settings."""
    quantities: dict[uuid.UUID, int] = {}
    for item in body.items:
        quantities[item.product_id] = quantities.get(item.product_id, 0) + item.quantity

    products = (
        await db.execute(
            select(Product)
            .where(
                Product.organization_id == ctx.organization_id,
                Product.id.in_(list(quantities)),
            )
            .order_by(Product.id)
        )
    ).scalars().all()
    product_by_id = {product.id: product for product in products}
    if set(quantities) - set(product_by_id):
        raise HTTPException(status_code=404, detail="One or more products were not found")

    organization = await db.get(Organization, ctx.organization_id)
    if organization is None:
        raise HTTPException(status_code=404, detail="Business not found")
    conv = await Converter.for_org(db, organization)
    receipt = conv.check(body.currency)
    day = datetime.now(ZoneInfo(organization.timezone or "UTC")).date()
    prices = await unit_prices(conv, product_by_id, receipt, day)

    quote_lines: list[SaleQuoteLineOut] = []
    line_totals: list[int] = []
    for product_id, quantity in quantities.items():
        product = product_by_id[product_id]
        if not product.is_active:
            raise HTTPException(status_code=409, detail=f"'{product.name}' is archived and cannot be sold")
        if (product.stock_quantity or 0) < quantity:
            raise HTTPException(status_code=409, detail=f"Not enough stock for '{product.name}'")
        line_total = quantity * prices[product_id]
        line_totals.append(line_total)
        quote_lines.append(
            SaleQuoteLineOut(
                product_id=product.id,
                product_name=product.name,
                quantity=quantity,
                unit_price_cents=prices[product_id],
                line_total_cents=line_total,
            )
        )
    discount = body.discount_cents
    if body.discount_percent:
        discount = percent_discount(sum(line_totals), body.discount_percent, conv.exponent(receipt))
    try:
        validate_currency_precision(discount, conv.exponent(receipt))
        totals = compute_totals(
            line_totals,
            discount,
            organization.tax_rate_bps or 0,
            conv.exponent(receipt),
        )
    except (SaleError, ValueError) as exc:
        raise HTTPException(status_code=422, detail=str(exc))
    rates = {code: await conv.rate(code, day) for code in conv.extra}
    return SaleQuoteOut(items=quote_lines, currency=receipt or conv.main, rates=rates, main_currency=conv.main, **totals.__dict__)


@router.post("", response_model=SaleOut, status_code=201)
async def record_sale(
    body: SaleCreate,
    response: Response,
    idempotency_key: str = Header(alias="Idempotency-Key", min_length=1, max_length=128),
    ctx: OrgContext = Depends(require_permission("sales.create")),
    db: AsyncSession = Depends(get_db),
):
    """Record a sale. Send an Idempotency-Key header so a retried request cannot create a second sale."""
    sale, created = await create_sale(
        db,
        organization_id=ctx.organization_id,
        user_id=ctx.user.id,
        items=[SaleItemInput(i.product_id, i.quantity) for i in body.items],
        payments=[SalePaymentInput(p.method, p.amount_cents, p.currency) for p in body.payments],
        customer_id=body.customer_id,
        discount_cents=body.discount_cents,
        discount_percent=body.discount_percent,
        notes=body.notes,
        sale_date=body.sale_date,
        idempotency_key=idempotency_key,
        currency=body.currency,
        due_date=body.due_date,
    )
    if not created:
        response.status_code = 200  # an earlier identical request: here is the original sale
    stock_notify.check_soon(ctx.organization_id)  # a sale may have just run something low
    return await _sale_out(db, ctx.organization_id, sale.id)


@router.get("", response_model=list[SaleSummary])
async def list_sales(
    date_from: date | None = None,
    date_to: date | None = None,
    customer_id: uuid.UUID | None = None,
    payment_status: Literal["paid", "partial", "unpaid"] | None = None,
    with_customer: bool = False,
    q: str | None = Query(default=None, max_length=80),          # sale, receipt or invoice number, customer name or phone, product
    product_id: uuid.UUID | None = None,                           # sales that include this product
    method: Literal["cash", "mobile_money", "card", "bank", "credit", "other"] | None = None,
    status: Literal["completed", "refunded", "voided"] | None = None,
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    ctx: OrgContext = Depends(require_permission("sales.view")),
    db: AsyncSession = Depends(get_db),
):
    stmt = (
        select(Sale, Customer.name)
        .outerjoin(Customer, Customer.id == Sale.customer_id)
        .where(Sale.organization_id == ctx.organization_id)
    )
    if date_from is not None:
        stmt = stmt.where(Sale.sale_date >= date_from)
    if date_to is not None:
        stmt = stmt.where(Sale.sale_date <= date_to)
    if customer_id is not None:
        stmt = stmt.where(Sale.customer_id == customer_id)
    if payment_status is not None:
        stmt = stmt.where(Sale.payment_status == payment_status)
    if with_customer:
        stmt = stmt.where(Sale.customer_id.is_not(None))
    if q and q.strip():
        like = f"%{q.strip()}%"
        stmt = stmt.where(or_(Sale.reference.ilike(like), Sale.invoice_number.ilike(like), Sale.receipt_number.ilike(like),
                              Customer.name.ilike(like), Customer.phone.ilike(like),
                              select(SaleItem.id).where(SaleItem.sale_id == Sale.id, SaleItem.product_name.ilike(like)).exists()))
    if product_id is not None:
        stmt = stmt.where(select(SaleItem.id).where(SaleItem.sale_id == Sale.id, SaleItem.product_id == product_id).exists())
    if status is not None:
        stmt = stmt.where(Sale.status == status)
    if method == "credit":   # sold on credit: not paid in full at the time
        stmt = stmt.where(Sale.invoice_number.is_not(None))
    elif method is not None:
        stmt = stmt.where(select(PaymentAllocation.id).join(Payment, Payment.id == PaymentAllocation.payment_id).where(
            PaymentAllocation.reference_type == "sale", PaymentAllocation.reference_id == Sale.id,
            Payment.method == method).exists())
    stmt = stmt.order_by(Sale.sale_date.desc(), Sale.created_at.desc()).limit(limit).offset(offset)
    rows = (await db.execute(stmt)).all()
    from app.models.product import Product
    lines: dict[uuid.UUID, list[dict]] = {}
    if rows:
        for sid, pname, qty in (await db.execute(
                select(SaleItem.sale_id, Product.name, SaleItem.quantity)
                .join(Product, Product.id == SaleItem.product_id)
                .where(SaleItem.sale_id.in_([r[0].id for r in rows])).order_by(SaleItem.sale_id))).all():
            lines.setdefault(sid, []).append({"name": pname, "quantity": int(qty)})
    return [
        SaleSummary(
            items=lines.get(s.id, []),
            id=s.id,
            reference=s.reference,
            sale_date=s.sale_date,
            status=s.status,
            customer_id=s.customer_id,
            customer_name=name,
            total_cents=s.total_cents,
            amount_paid_cents=s.amount_paid_cents,
            balance_cents=s.total_cents - s.amount_paid_cents,
            payment_status=s.payment_status,
            created_at=s.created_at,
            receipt_number=s.receipt_number,
            invoice_number=s.invoice_number,
            notes=s.notes,
        )
        for s, name in rows
    ]


@router.get("/{sale_id}", response_model=SaleOut)
async def get_sale(
    sale_id: uuid.UUID,
    ctx: OrgContext = Depends(require_permission("sales.view")),
    db: AsyncSession = Depends(get_db),
):
    return await _sale_out(db, ctx.organization_id, sale_id)


# ---------------------------------------------------------------------------
# Upload sales recorded in another system (POS / till export)
# ---------------------------------------------------------------------------


class SalesImportRow(BaseModel):
    row_number: int = Field(ge=1)
    date: str | None = Field(default=None, max_length=40)
    receipt: str | None = Field(default=None, max_length=100)
    barcode: str | None = Field(default=None, max_length=64)
    sku: str | None = Field(default=None, max_length=64)
    product: str | None = Field(default=None, max_length=200)
    quantity: str | None = Field(default=None, max_length=30)
    unit_price: str | None = Field(default=None, max_length=40)
    line_total: str | None = Field(default=None, max_length=40)
    discount: str | None = Field(default=None, max_length=40)
    payment_method: str | None = Field(default=None, max_length=60)
    type: str | None = Field(default=None, max_length=60)
    currency: str | None = Field(default=None, max_length=10)


class SalesImportIn(BaseModel):
    rows: list[SalesImportRow] = Field(min_length=1, max_length=MAX_LINES)
    date_order: Literal["dmy", "mdy"] = "dmy"
    currency: str | None = Field(default=None, max_length=3)  # lines without a currency are in this one; None = main
    default_payment_method: Literal["cash", "card", "mobile_money", "bank", "other"] = "cash"


class SalesImportIssue(BaseModel):
    row_number: int
    message: str


class SalesImportOut(BaseModel):
    receipts_created: int
    receipts_already_imported: int
    lines_imported: int
    revenue_cents: int
    refunds_created: int = 0
    refunded_cents: int = 0
    errors: list[SalesImportIssue]
    warnings: list[SalesImportIssue]


@router.post("/import", response_model=SalesImportOut)
async def import_sales(
    body: SalesImportIn,
    ctx: OrgContext = Depends(require_permission("sales.create")),
    db: AsyncSession = Depends(get_db),
):
    """Record up to 2,000 receipt lines exported from a POS, in one transaction.

    Lines are grouped into receipts by receipt number (keep each receipt's lines
    in the same upload batch). A receipt that was imported before is skipped, so
    uploading the same file again never counts a sale twice.
    """
    check_user_limit("import", str(ctx.user.id))
    result = await import_sales_batch(
        db,
        organization_id=ctx.organization_id,
        user_id=ctx.user.id,
        rows=[r.model_dump() for r in body.rows],
        date_order=body.date_order,
        default_method=body.default_payment_method,
        default_currency=body.currency,
    )
    stock_notify.check_soon(ctx.organization_id)
    return SalesImportOut(
        receipts_created=result.receipts_created,
        receipts_already_imported=result.receipts_already_imported,
        lines_imported=result.lines_imported,
        revenue_cents=result.revenue_cents,
        refunds_created=result.refunds_created,
        refunded_cents=result.refunded_cents,
        errors=[SalesImportIssue(**e) for e in result.errors],
        warnings=[SalesImportIssue(**w) for w in result.warnings],
    )


class ReturnLineIn(BaseModel):
    product_id: uuid.UUID
    quantity: int = Field(gt=0)


class ReturnIn(BaseModel):
    items: list[ReturnLineIn] = Field(min_length=1, max_length=200)
    refund: Literal["cash", "mobile_money", "bank", "card", "credit"]
    restock: bool = True
    note: str | None = Field(default=None, max_length=500)


@router.post("/{sale_id}/return", status_code=201)
async def return_goods(
    sale_id: uuid.UUID,
    body: ReturnIn,
    idempotency_key: str = Header(alias="Idempotency-Key", min_length=1, max_length=128),
    ctx: OrgContext = Depends(require_permission("sales.create")),
    db: AsyncSession = Depends(get_db),
):
    """A customer brings goods back: money back (cash, mobile money, bank, card) or less owed on the sale ("credit")."""
    from app.services.returns import ReturnLine, create_return

    ret, created = await create_return(
        db, organization_id=ctx.organization_id, user_id=ctx.user.id, sale_id=sale_id,
        lines=[ReturnLine(i.product_id, i.quantity) for i in body.items], refund=body.refund, restock=body.restock,
        note=body.note, idempotency_key=idempotency_key)
    return {"id": str(ret.id), "reference": ret.reference, "total_cents": ret.total_cents, "created": created}
