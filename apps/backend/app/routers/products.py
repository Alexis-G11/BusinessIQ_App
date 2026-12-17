import dataclasses
import hashlib
import json
import uuid
from datetime import date, datetime
from decimal import Decimal
from typing import Literal
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, File, Header, HTTPException, Query, Response, UploadFile
from fastapi.concurrency import run_in_threadpool
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import func, or_, select, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.database import get_db
from app.models.inventory import InventoryTransaction
from app.models.product import Product, ProductCategory
from app.models.supplier import Supplier
from app.models.accounting import Account, JournalLine
from app.models.organization import Organization
from app.money import validate_currency_precision
from app.services.currency import Converter
from app.permissions import OrgContext, require_permission
from app.plans import require_feature
from app.security import check_user_limit
from app.services.accounting.journal_service import JournalLineInput, create_and_post_journal_entry
from app.services.audit import record_audit_event
from app.services.documents import generate_sku
from app.services.product_import import (
    MAX_BATCH,
    ImportRow,
    RowError,
    find_in_batch_duplicates,
    normalize_row,
    opening_stock_value_cents,
)

router = APIRouter(prefix="/api/v1/products", tags=["products"])

# Money is always stored as whole cents (integers): 1250 = 12.50. Never floats.


class ProductCreate(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    description: str | None = Field(default=None, max_length=1000)
    sku: str | None = Field(default=None, max_length=64)
    barcode: str | None = Field(default=None, max_length=64)
    unit: str | None = Field(default=None, max_length=32)
    category_id: uuid.UUID | None = None
    supplier_id: uuid.UUID | None = None
    cost_price_cents: int = Field(default=0, ge=0)
    selling_price_cents: int = Field(ge=0)
    price_currency: str | None = Field(default=None, max_length=3)  # None = main currency
    reorder_level: int = Field(default=5, ge=0)
    initial_stock: int = Field(default=0, ge=0)


class ProductUpdate(BaseModel):
    # No stock field on purpose: stock only changes through inventory movements.
    name: str | None = Field(default=None, min_length=1, max_length=200)
    description: str | None = Field(default=None, max_length=1000)
    sku: str | None = Field(default=None, max_length=64)
    barcode: str | None = Field(default=None, max_length=64)
    unit: str | None = Field(default=None, max_length=32)
    category_id: uuid.UUID | None = None
    supplier_id: uuid.UUID | None = None
    cost_price_cents: int | None = Field(default=None, ge=0)
    selling_price_cents: int | None = Field(default=None, ge=0)
    price_currency: str | None = Field(default=None, max_length=3)
    reorder_level: int | None = Field(default=None, ge=0)
    is_active: bool | None = None


class ProductOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    name: str
    description: str | None
    sku: str | None
    barcode: str | None
    unit: str | None
    category_id: uuid.UUID | None
    supplier_id: uuid.UUID | None
    cost_price_cents: int
    selling_price_cents: int
    price_currency: str | None = None
    stock_quantity: int
    reorder_level: int
    is_active: bool
    created_at: datetime


NON_NULLABLE = {"name", "selling_price_cents", "cost_price_cents", "reorder_level", "is_active"}


async def _check_refs(db: AsyncSession, org_id: uuid.UUID, category_id, supplier_id) -> None:
    """A product may only point at categories/suppliers of the SAME business."""
    if category_id is not None:
        found = await db.scalar(
            select(ProductCategory.id).where(
                ProductCategory.id == category_id, ProductCategory.organization_id == org_id
            )
        )
        if found is None:
            raise HTTPException(status_code=422, detail="category_id is not valid for this business")
    if supplier_id is not None:
        found = await db.scalar(
            select(Supplier.id).where(Supplier.id == supplier_id, Supplier.organization_id == org_id)
        )
        if found is None:
            raise HTTPException(status_code=422, detail="supplier_id is not valid for this business")


async def _check_sku_free(db: AsyncSession, org_id: uuid.UUID, sku: str | None, exclude_id=None) -> None:
    if not sku:
        return
    stmt = select(Product.id).where(Product.organization_id == org_id, Product.sku == sku)
    if exclude_id is not None:
        stmt = stmt.where(Product.id != exclude_id)
    if await db.scalar(stmt) is not None:
        raise HTTPException(status_code=409, detail="This SKU is already used by another product")


async def _check_barcode_free(db: AsyncSession, org_id: uuid.UUID, barcode: str | None, exclude_id=None) -> None:
    if not barcode:
        return
    stmt = select(Product.id).where(Product.organization_id == org_id, Product.barcode == barcode)
    if exclude_id is not None:
        stmt = stmt.where(Product.id != exclude_id)
    if await db.scalar(stmt) is not None:
        raise HTTPException(status_code=409, detail="This barcode is already used by another product")


async def _get_product(db: AsyncSession, org_id: uuid.UUID, product_id: uuid.UUID) -> Product:
    product = await db.scalar(
        select(Product).where(Product.id == product_id, Product.organization_id == org_id)
    )
    if product is None:
        # Same 404 whether the ID doesn't exist or belongs to another business.
        raise HTTPException(status_code=404, detail="Product not found")
    return product


async def _post_opening_stock(db: AsyncSession, ctx: OrgContext, value_cents: int, description: str) -> None:
    """Dr Inventory / Cr Owner Capital for stock the business already owned."""
    accounts = dict(
        (
            await db.execute(
                select(Account.account_code, Account.id).where(
                    Account.organization_id == ctx.organization_id,
                    Account.account_code.in_(["1200", "3000"]),
                )
            )
        ).all()
    )
    if "1200" not in accounts or "3000" not in accounts:
        raise HTTPException(status_code=500, detail="Accounting is not set up for this business")
    org = await db.get(Organization, ctx.organization_id)
    entry_day = datetime.now(ZoneInfo(org.timezone or "UTC")).date() if org else date.today()
    amount = Decimal(value_cents) / Decimal(100)
    await create_and_post_journal_entry(
        db,
        ctx.organization_id,
        entry_day,
        [
            JournalLineInput(account_id=accounts["1200"], debit=amount, description="Opening stock"),
            JournalLineInput(account_id=accounts["3000"], credit=amount, description="Opening stock contributed by owner"),
        ],
        description=description,
        source_type="opening_stock",
        posted_by=ctx.user.id,
        commit=False,
    )


@router.get("", response_model=list[ProductOut])
async def list_products(
    q: str | None = Query(default=None, max_length=100),
    active_only: bool = True,
    low_stock: bool = False,
    limit: int = Query(default=50, ge=1, le=500),
    offset: int = Query(default=0, ge=0),
    ctx: OrgContext = Depends(require_permission("products.view")),
    db: AsyncSession = Depends(get_db),
):
    stmt = select(Product).where(Product.organization_id == ctx.organization_id)
    if active_only:
        stmt = stmt.where(Product.is_active.is_(True))
    if q:
        like = f"%{q}%"
        stmt = stmt.where(
            or_(Product.name.ilike(like), Product.sku.ilike(like), Product.barcode.ilike(like))
        )
    if low_stock:
        stmt = stmt.where(Product.stock_quantity <= Product.reorder_level)
    stmt = stmt.order_by(Product.name).limit(limit).offset(offset)
    return (await db.execute(stmt)).scalars().all()


@router.post("", response_model=ProductOut, status_code=201)
async def create_product(
    body: ProductCreate,
    response: Response,
    idempotency_key: str = Header(alias="Idempotency-Key", min_length=1, max_length=128),
    ctx: OrgContext = Depends(require_permission("products.manage")),
    db: AsyncSession = Depends(get_db),
):
    conv = await Converter.for_org(db, await db.get(Organization, ctx.organization_id))
    body.price_currency = conv.check(body.price_currency)
    try:
        validate_currency_precision(body.cost_price_cents, ctx.currency_exponent)
        validate_currency_precision(body.selling_price_cents, conv.exponent(body.price_currency))
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc

    request_hash = hashlib.sha256(
        json.dumps(body.model_dump(mode="json"), sort_keys=True, separators=(",", ":")).encode()
    ).hexdigest()
    await db.execute(
        text("select pg_advisory_xact_lock(hashtextextended(:key, 0))"),
        {"key": f"product-create:{ctx.organization_id}:{idempotency_key}"},
    )
    existing = await db.scalar(
        select(Product).where(
            Product.organization_id == ctx.organization_id,
            Product.idempotency_key == idempotency_key,
        )
    )
    if existing is not None:
        if existing.idempotency_request_hash != request_hash:
            raise HTTPException(status_code=409, detail="This Idempotency-Key was used for another product")
        response.status_code = 200
        return existing

    await _check_refs(db, ctx.organization_id, body.category_id, body.supplier_id)
    await _check_sku_free(db, ctx.organization_id, body.sku)
    await _check_barcode_free(db, ctx.organization_id, body.barcode)

    product = Product(
        organization_id=ctx.organization_id,
        stock_quantity=body.initial_stock,
        idempotency_key=idempotency_key,
        idempotency_request_hash=request_hash,
        **body.model_dump(exclude={"initial_stock"}),
    )
    if not (product.sku or "").strip():
        product.sku = await generate_sku(db, ctx.organization_id, product.name)  # every product gets a code
    db.add(product)
    await db.flush()  # gives the product its ID

    if body.initial_stock > 0:
        db.add(
            InventoryTransaction(
                organization_id=ctx.organization_id,
                product_id=product.id,
                movement_type="opening_balance",
                quantity_change=body.initial_stock,
                resulting_quantity=body.initial_stock,
                reference_type="product",
                reference_id=product.id,
                created_by=ctx.user.id,
                reason="opening_stock",
            )
        )
        value_cents = body.initial_stock * (body.cost_price_cents or 0)
        if value_cents > 0:
            await _post_opening_stock(db, ctx, value_cents, f"Opening stock: {product.name}")
    await db.commit()
    await db.refresh(product)
    return product


# ---------------------------------------------------------------------------
# Fast exact lookup (barcode scanners, POS)
# ---------------------------------------------------------------------------


@router.get("/lookup", response_model=ProductOut)
async def lookup_product(
    code: str = Query(min_length=1, max_length=64),
    ctx: OrgContext = Depends(require_permission("products.view")),
    db: AsyncSession = Depends(get_db),
):
    """Find one product by exact barcode or SKU (uses the unique indexes)."""
    code = code.strip()
    product = await db.scalar(
        select(Product)
        .where(Product.organization_id == ctx.organization_id, Product.barcode == code)
        .limit(1)
    )
    if product is None:
        product = await db.scalar(
            select(Product)
            .where(Product.organization_id == ctx.organization_id, func.lower(Product.sku) == code.lower())
            .limit(1)
        )
    if product is None:
        raise HTTPException(status_code=404, detail="No product has this barcode or SKU")
    return product


@router.get("/count")
async def count_products(
    active_only: bool = True,
    ctx: OrgContext = Depends(require_permission("products.view")),
    db: AsyncSession = Depends(get_db),
):
    stmt = select(func.count()).select_from(Product).where(Product.organization_id == ctx.organization_id)
    if active_only:
        stmt = stmt.where(Product.is_active.is_(True))
    return {"count": int(await db.scalar(stmt) or 0)}


# ---------------------------------------------------------------------------
# Bulk import: the app sends parsed CSV/Excel rows in batches
# ---------------------------------------------------------------------------


class ImportRowIn(BaseModel):
    row_number: int = Field(ge=0)
    product_id: uuid.UUID | None = None  # an existing product chosen in the preview (e.g. same name)
    name: str | None = None
    sku: str | None = None
    barcode: str | None = None
    unit: str | None = None
    category: str | None = None
    description: str | None = None
    cost_price: str | None = None
    selling_price: str | None = None
    reorder_level: str | None = None
    opening_stock: str | None = None
    active: str | None = None


class ImportBatchIn(BaseModel):
    mode: Literal["create_or_update", "create_only"] = "create_or_update"
    source: Literal["file", "typed", "ai", "chat", "paste", "spreadsheet"] = "spreadsheet"  # for the activity log
    # Prices in the file are in this currency (None = main). Selling prices stay in it;
    # cost prices are converted to the main currency at today's rate.
    price_currency: str | None = Field(default=None, max_length=3)
    rows: list[ImportRowIn] = Field(min_length=1, max_length=MAX_BATCH)
    # A big file is saved in several batches. They share one upload_id so "Undo this whole file" removes all of them.
    upload_id: str | None = Field(default=None, max_length=64)
    file_name: str | None = Field(default=None, max_length=200)


class ImportRowError(BaseModel):
    row_number: int
    message: str


class ImportBatchOut(BaseModel):
    received: int
    created: int
    updated: int
    skipped: int
    errors: list[ImportRowError]
    warnings: list[ImportRowError]
    opening_stock_units: int
    opening_stock_value_cents: int
    batch_id: str | None = None   # pass to POST /products/remove to undo this upload


def _row_key(batch_key: str, row: ImportRow) -> str:
    return f"import:{batch_key}:{row.row_number}"


def _row_hash(row: ImportRow) -> str:
    return hashlib.sha256(json.dumps(row.__dict__, sort_keys=True, default=str).encode()).hexdigest()


# ---------------------------------------------------------------------------
# Type a list in BusinessIQ, or upload one (Excel, Word, PDF): read it, then show a preview to fix.
# Nothing is saved here; the owner confirms in the app, which then calls /import.
# ---------------------------------------------------------------------------


class PreviewRowsIn(BaseModel):
    rows: list[dict] = Field(min_length=1, max_length=5000)


from app.services.product_reader import FIELD_LABELS as FIELD_LABELS_OUT  # noqa: E402


@router.post("/import/read")
async def read_product_file(
    file: UploadFile = File(...),
    ctx: OrgContext = Depends(require_permission("products.manage")),
    db: AsyncSession = Depends(get_db),
):
    """Read the products in an uploaded file and return them for checking."""
    from app.config import settings
    from app.services import ai_gemini
    from app.services.product_preview import build_preview
    from app.services.product_reader import MAX_FILE_BYTES, ai_read, read_upload

    check_user_limit("import", str(ctx.user.id))
    data = await file.read(MAX_FILE_BYTES + 1)
    try:
        res = await run_in_threadpool(read_upload, file.filename or "", data)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc

    notes = list(res.notes)
    unreadable = [u for u in res.unreadable if u != "__scanned_pdf__"]
    scanned = "__scanned_pdf__" in res.unreadable
    used_ai = False
    if (unreadable or scanned) and settings.ai_backend == "gemini":
        # Rules first; AI only reads what the rules could not.
        try:
            ai_rows, problems = await ai_read(text="\n".join(unreadable) if unreadable else None,
                                              pdf=data if scanned else None)
            known = {(r.get("name") or "").lower() for r in res.rows}
            res.rows.extend(r for r in ai_rows if (r.get("name") or "").lower() not in known)
            used_ai = bool(ai_rows)
            unreadable = problems
        except ai_gemini.GeminiBusy:
            notes.append("Some lines could not be read right now. Try again in a minute, or fix them in the list below.")
        except Exception:
            notes.append("Some lines could not be read. Check them below or add them by hand.")
    elif scanned:
        unreadable = ["This PDF is a picture (scanned), so its text can't be read. Upload the Word or Excel file it came from, or type the list in BusinessIQ."]

    if not res.rows and not unreadable:
        seen = res.columns.get("ignored", []) or res.columns.get("headings_not_found", [])
        raise HTTPException(status_code=422, detail=(
            "No products were found in this file. BusinessIQ looks for a heading row with at least a “Product name” "
            "column and a “Selling price” column, then one product per row under it."
            + (f" Your file's headings were: {', '.join(seen[:8])}. Rename them to match the template." if seen else
               " Download a template to see the layout, copy your products into it, and upload it again.")))
    preview = await build_preview(db, ctx.organization_id, ctx.currency_exponent, res.rows) if res.rows else {
        "rows": [], "counts": {"new": 0, "update": 0, "error": 0, "warning": 0}}
    from app.services.file_check import file_check, fix_list
    return {**preview, "file_kind": res.kind, "fixes": fix_list(res, preview.get("rows", [])), "notes": notes, "unreadable": unreadable[:30], "used_ai": used_ai,
            "file_check": file_check(res, preview.get("counts")),
            "columns": {"understood": [{"heading": c["heading"], "as": FIELD_LABELS_OUT.get(c["field"], c["field"])}
                                       for c in res.columns.get("understood", [])],
                        "ignored": res.columns.get("ignored", [])}}


class TypedListIn(BaseModel):
    text: str = Field(min_length=1, max_length=500_000)


@router.post("/import/typed")
async def read_typed_list(
    body: TypedListIn,
    ctx: OrgContext = Depends(require_permission("products.manage")),
    db: AsyncSession = Depends(get_db),
):
    """Read a list the owner typed in BusinessIQ, one product per line. Nothing is saved."""
    from app.services.product_preview import build_preview
    from app.services.product_reader import read_typed

    check_user_limit("import", str(ctx.user.id))
    res = await run_in_threadpool(read_typed, body.text)
    unreadable = [u for u in res.unreadable if len(u) > 2][:30]
    if not res.rows:
        raise HTTPException(status_code=422, detail=(
            "No products found. Type one product per line, like the example: name, selling price, quantity."))
    preview = await build_preview(db, ctx.organization_id, ctx.currency_exponent, res.rows)
    return {**preview, "file_kind": "typed", "notes": res.notes, "unreadable": unreadable, "used_ai": False}


@router.post("/import/check")
async def check_product_rows(
    body: PreviewRowsIn,
    ctx: OrgContext = Depends(require_permission("products.manage")),
    db: AsyncSession = Depends(get_db),
):
    """Check rows again after the owner edits them in the preview."""
    from app.services.product_preview import build_preview

    return await build_preview(db, ctx.organization_id, ctx.currency_exponent, body.rows)


# ---------------------------------------------------------------------------
# AI product entry (Growth and Pro): the owner writes or says their list,
# the AI turns it into rows, and the same preview and import are used.
# ---------------------------------------------------------------------------

AI_PRODUCTS_PROMPT = (
    "You help a shop owner add products to BusinessIQ, their bookkeeping app. Read everything the owner wrote "
    "(several messages may add to or correct the list; the latest message wins) and return the full, current product list. "
    "For each product: name (include size or weight if said, e.g. 'White Rice 25kg'), category, quantity in stock, "
    "unit (bag, carton, tin, pack, bottle, piece, kg...), purchase price for ONE unit, selling price for ONE unit, barcode. "
    "Rules: never invent a price, quantity, category, barcode or supplier that was not said. Amounts are numbers only "
    "(2k = 2000). If the owner gives a total for several units ('100 bags for 2000'), the price for one is the total "
    "divided by the quantity, and say so in questions so they can confirm. If something important is missing or unclear "
    "(no selling price, an unclear product), ask one short, plain question per problem in questions, in the owner's "
    "language. Keep reply to one or two friendly sentences saying what you understood."
)

AI_PRODUCTS_SCHEMA = {
    "type": "object",
    "properties": {
        "products": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "name": {"type": "string"},
                    "category": {"type": "string"},
                    "opening_stock": {"type": "string"},
                    "unit": {"type": "string"},
                    "cost_price": {"type": "string"},
                    "selling_price": {"type": "string"},
                    "barcode": {"type": "string"},
                },
                "required": ["name"],
            },
        },
        "questions": {"type": "array", "items": {"type": "string"}},
        "reply": {"type": "string"},
    },
    "required": ["products", "reply"],
}


class AIProductsIn(BaseModel):
    messages: list[str] = Field(min_length=1, max_length=20)


@router.post("/ai/read", dependencies=[Depends(require_feature("ai_products"))])
async def ai_read_products(
    body: AIProductsIn,
    ctx: OrgContext = Depends(require_permission("products.manage")),
    db: AsyncSession = Depends(get_db),
):
    """Turn what the owner wrote into product rows for the preview. Nothing is saved here."""
    from app.config import settings
    from app.services import ai_gemini
    from app.services.product_import import clean_text
    from app.services.product_preview import build_preview

    if settings.ai_backend != "gemini":
        raise HTTPException(status_code=503, detail="The AI is not switched on yet. Use Upload your list for now.")
    check_user_limit("import", str(ctx.user.id))
    text_in = "\n\n".join(f"Message {i + 1}: {m.strip()[:6000]}" for i, m in enumerate(body.messages) if m.strip())
    if not text_in:
        raise HTTPException(status_code=422, detail="Write your products first")
    try:
        out = await ai_gemini.gemini_json(AI_PRODUCTS_PROMPT + f" Prices are in {ctx.currency.upper()}.",
                                          [{"text": text_in}], AI_PRODUCTS_SCHEMA, max_tokens=8192)
    except ai_gemini.GeminiBusy as exc:
        raise HTTPException(status_code=503, detail="The AI is busy right now. Try again in a minute.") from exc
    except Exception as exc:
        raise HTTPException(status_code=502, detail="The AI could not read that. Try again, or write one product per line.") from exc

    raw = []
    for p in (out.get("products") or [])[:2000]:
        rec = {f: clean_text(p.get(f)) for f in ("name", "category", "opening_stock", "unit", "cost_price", "selling_price", "barcode")
               if p.get(f) not in (None, "")}
        if rec.get("name"):
            rec["source"] = "chat"
            raw.append(rec)
    preview = await build_preview(db, ctx.organization_id, ctx.currency_exponent, raw) if raw else {
        "rows": [], "counts": {"new": 0, "update": 0, "error": 0, "warning": 0}}
    return {
        **preview,
        "reply": clean_text(out.get("reply") or "") or (f"I found {len(raw)} products." if raw else "I couldn't find any products in that."),
        "questions": [clean_text(q) for q in (out.get("questions") or []) if q][:10],
    }


class FixFileIn(BaseModel):
    rows: list[dict] = Field(min_length=1, max_length=5000)   # preview rows: values, found, issues, file_row
    file_name: str | None = Field(default=None, max_length=200)


@router.post("/import/fix-file")
async def product_fix_file(
    body: FixFileIn,
    ctx: OrgContext = Depends(require_permission("products.manage")),
):
    """An Excel copy of the uploaded products, laid out like the template, with every cell to fix in red and a
    "What to fix" column. The owner corrects the red cells and uploads this same file again."""
    import io as _io

    from openpyxl import Workbook
    from openpyxl.comments import Comment
    from openpyxl.styles import Alignment, Font, PatternFill

    from app.services.file_check import _how_to_fix
    from app.services.product_reader import FIELD_LABELS

    cols = ["name", "selling_price", "cost_price", "opening_stock", "unit", "category", "barcode", "sku", "reorder_level", "description"]
    red, amber = PatternFill("solid", fgColor="FDE2E1"), PatternFill("solid", fgColor="FEF0C7")
    wb = Workbook()
    ws = wb.active
    ws.title = "Products"
    ws.append([FIELD_LABELS[c] for c in cols] + ["What to fix", "Row in your file"])
    for c in ws[1]:
        c.font = Font(bold=True)
    problems = 0
    for r in body.rows:
        values, found = r.get("values") or {}, r.get("found") or {}
        ws.append([found.get(c) or values.get(c) or "" for c in cols] + ["", r.get("file_row") or ""])
        line = ws.max_row
        notes = []
        for issue in r.get("issues") or []:
            if issue.get("level") == "info" or "already in your products" in str(issue.get("message", "")).lower():
                continue
            f = issue.get("field")
            fix = _how_to_fix(f, str(issue.get("message", "")), str(found.get(f, "")) if f else "", FIELD_LABELS.get(f, "the right column"))
            notes.append(fix)
            if f in cols:
                cell = ws.cell(row=line, column=cols.index(f) + 1)
                cell.fill = red if issue.get("level") == "error" else amber
                cell.comment = Comment(fix, "BusinessIQ")
            problems += 1
        if notes:
            note = ws.cell(row=line, column=len(cols) + 1, value=" ".join(dict.fromkeys(notes)))
            note.alignment = Alignment(wrap_text=True, vertical="top")
    for col, width in zip("ABCDEFGHIJKL", (32, 14, 14, 14, 10, 18, 16, 12, 13, 24, 60, 10)):
        ws.column_dimensions[col].width = width
    ws.freeze_panes = "A2"
    help_ws = wb.create_sheet("How to fix")
    for line in [
        "How to use this file",
        "1. Cells in red must be fixed. Cells in yellow should be checked. Point at a red cell to read what to change.",
        "2. The column “What to fix” says the same thing for each product, in plain words.",
        "3. Fix the cells, save the file, then upload it again in BusinessIQ: Products, Import.",
        "4. You don't need to delete the “What to fix” and “Row in your file” columns. BusinessIQ ignores them.",
        "5. To leave a product out, delete its whole row (right-click the row number, Delete).",
    ]:
        help_ws.append([line])
    help_ws["A1"].font = Font(bold=True, size=13)
    help_ws.column_dimensions["A"].width = 110
    buf = _io.BytesIO()
    wb.save(buf)
    base = (body.file_name or "products").rsplit(".", 1)[0][:60].replace('"', "")
    return Response(content=buf.getvalue(),
                    media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                    headers={"Content-Disposition": f'attachment; filename="{base} - to fix.xlsx"',
                             "X-Problems": str(problems)})


class ExportRowsIn(BaseModel):
    rows: list[dict] = Field(min_length=1, max_length=5000)


@router.post("/export-list")
async def export_product_list(
    body: ExportRowsIn,
    ctx: OrgContext = Depends(require_permission("products.view")),
):
    """An Excel copy of a product list (e.g. the one made with the AI), for the owner's records."""
    import io as _io

    from openpyxl import Workbook
    from openpyxl.styles import Font

    wb = Workbook()
    ws = wb.active
    ws.title = "Products"
    cols = [("name", "Name"), ("category", "Category"), ("cost_price", "Purchase price"), ("selling_price", "Selling price"),
            ("unit", "Unit"), ("opening_stock", "Quantity in stock"), ("barcode", "Barcode"), ("sku", "SKU")]
    ws.append([h for _, h in cols])
    for c in ws[1]:
        c.font = Font(bold=True)
    for r in body.rows:
        ws.append([str(r.get(k) or "") for k, _ in cols])
    for col, width in zip("ABCDEFGH", (30, 16, 15, 14, 11, 18, 18, 14)):
        ws.column_dimensions[col].width = width
    buf = _io.BytesIO()
    wb.save(buf)
    return Response(
        content=buf.getvalue(),
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": 'attachment; filename="businessiq-product-list.xlsx"'},
    )


@router.post("/import", response_model=ImportBatchOut)
async def import_products(
    body: ImportBatchIn,
    idempotency_key: str = Header(alias="Idempotency-Key", min_length=1, max_length=100),
    ctx: OrgContext = Depends(require_permission("products.manage")),
    db: AsyncSession = Depends(get_db),
):
    """Create or update up to 2,000 products in one transaction.

    * Rows are matched to existing products by barcode, then SKU.
    * Opening stock is only applied to NEW products. It is recorded as an
      inventory movement and one journal entry (Inventory / Owner Capital), so
      the balance sheet stays correct.
    * Re-sending the same batch with the same Idempotency-Key never duplicates
      products: already-imported rows are reported as skipped.
    """
    check_user_limit("import", str(ctx.user.id))
    org = await db.get(Organization, ctx.organization_id)
    conv = await Converter.for_org(db, org)
    file_currency = conv.check(body.price_currency)
    exponent = conv.exponent(file_currency)
    cost_day = datetime.now(ZoneInfo(org.timezone or "UTC")).date()
    errors: dict[int, str] = {}
    warnings: list[ImportRowError] = []
    parsed: list[ImportRow] = []
    for raw in body.rows:
        try:
            parsed.append(normalize_row(raw.model_dump(), exponent, require_price=False))
        except RowError as exc:
            errors[raw.row_number] = str(exc)
    errors.update(find_in_batch_duplicates(parsed))
    rows = [row for row in parsed if row.row_number not in errors]
    if file_currency:
        # Cost is kept in the main currency (it drives profit and stock value).
        converted = []
        for row in rows:
            if row.cost_price_cents:
                cost_main = (await conv.to_main(file_currency, row.cost_price_cents, cost_day)).main_cents
                row = dataclasses.replace(row, cost_price_cents=cost_main)
            converted.append(row)
        rows = converted

    # Serialise imports per business so SKU/barcode uniqueness checks cannot race.
    await db.execute(
        text("select pg_advisory_xact_lock(hashtextextended(:key, 0))"),
        {"key": f"product-import:{ctx.organization_id}"},
    )

    # Rows already created by an earlier attempt of this same batch.
    row_keys = {_row_key(idempotency_key, row): row for row in rows}
    already = set()
    if row_keys:
        already = set(
            (
                await db.execute(
                    select(Product.idempotency_key).where(
                        Product.organization_id == ctx.organization_id,
                        Product.idempotency_key.in_(list(row_keys)),
                    )
                )
            ).scalars().all()
        )

    chosen_ids = {r.row_number: r.product_id for r in body.rows if r.product_id}
    existing_by_id: dict[uuid.UUID, Product] = {}
    if chosen_ids:
        for product in (await db.execute(
            select(Product).where(Product.organization_id == ctx.organization_id, Product.id.in_(set(chosen_ids.values())))
            .with_for_update()
        )).scalars().all():
            existing_by_id[product.id] = product

    barcodes = [row.barcode for row in rows if row.barcode]
    skus = [row.sku.lower() for row in rows if row.sku]
    existing_by_barcode: dict[str, Product] = {}
    existing_by_sku: dict[str, Product] = {}
    if barcodes or skus:
        conditions = []
        if barcodes:
            conditions.append(Product.barcode.in_(barcodes))
        if skus:
            conditions.append(func.lower(Product.sku).in_(skus))
        found = (
            await db.execute(
                select(Product)
                .where(Product.organization_id == ctx.organization_id, or_(*conditions))
                .with_for_update()
            )
        ).scalars().all()
        for product in found:
            if product.barcode:
                existing_by_barcode[product.barcode] = product
            if product.sku:
                existing_by_sku[product.sku.lower()] = product

    # Categories by name (case-insensitive), created on demand.
    category_names = {row.category.strip() for row in rows if row.category}
    categories: dict[str, uuid.UUID] = {}
    if category_names:
        lowered = [name.lower() for name in category_names]
        for cat_id, cat_name in (
            await db.execute(
                select(ProductCategory.id, ProductCategory.name).where(
                    ProductCategory.organization_id == ctx.organization_id,
                    func.lower(ProductCategory.name).in_(lowered),
                )
            )
        ).all():
            categories[cat_name.lower()] = cat_id
        for name in sorted(category_names):
            if name.lower() not in categories:
                category = ProductCategory(organization_id=ctx.organization_id, name=name)
                db.add(category)
                await db.flush()
                categories[name.lower()] = category.id

    created_products: list[tuple[Product, ImportRow]] = []
    created = updated = skipped = 0
    for row in rows:
        key = _row_key(idempotency_key, row)
        if key in already:
            skipped += 1
            continue
        match = existing_by_id.get(chosen_ids.get(row.row_number)) or (
            existing_by_barcode.get(row.barcode) if row.barcode else None) or (
            existing_by_sku.get(row.sku.lower()) if row.sku else None
        )
        category_id = categories.get(row.category.lower()) if row.category else None
        if match is not None:
            if body.mode == "create_only":
                skipped += 1
                warnings.append(ImportRowError(row_number=row.row_number, message="already exists; left unchanged"))
                continue
            # Barcode/SKU on the row must not belong to a different product.
            if row.sku and row.sku.lower() in existing_by_sku and existing_by_sku[row.sku.lower()].id != match.id:
                errors[row.row_number] = f"SKU {row.sku} belongs to another product"
                continue
            if row.barcode and row.barcode in existing_by_barcode and existing_by_barcode[row.barcode].id != match.id:
                errors[row.row_number] = f"barcode {row.barcode} belongs to another product"
                continue
            match.name = row.name
            if row.sku:
                match.sku = row.sku
            if row.barcode:
                match.barcode = row.barcode
            if row.unit:
                match.unit = row.unit
            if row.description:
                match.description = row.description
            if category_id:
                match.category_id = category_id
            if row.cost_price_cents is not None:
                match.cost_price_cents = row.cost_price_cents
            if row.selling_price_cents is not None:
                match.selling_price_cents = row.selling_price_cents
                match.price_currency = file_currency
            if row.reorder_level is not None:
                match.reorder_level = row.reorder_level
            if row.is_active is not None:
                match.is_active = row.is_active
            if row.opening_stock:
                # A product that was never stocked (still 0, no stock movement at all) takes the file's number as
                # its opening stock, e.g. a first upload that lost its stock column. Otherwise stock is left alone.
                never_stocked = (match.stock_quantity or 0) == 0 and not await db.scalar(
                    select(InventoryTransaction.id).where(InventoryTransaction.product_id == match.id).limit(1))
                if never_stocked and row.opening_stock > 0:
                    match.stock_quantity = row.opening_stock
                    created_products.append((match, row))
                else:
                    warnings.append(ImportRowError(
                        row_number=row.row_number,
                        message="stock is not changed for products that already have stock; use a stock count or purchase",
                    ))
            updated += 1
            continue

        if row.selling_price_cents is None:
            errors[row.row_number] = "selling price is required for new products"
            continue
        product = Product(
            organization_id=ctx.organization_id,
            name=row.name,
            sku=row.sku or await generate_sku(db, ctx.organization_id, row.name),
            barcode=row.barcode,
            unit=row.unit or "piece",
            description=row.description,
            category_id=category_id,
            cost_price_cents=row.cost_price_cents or 0,
            selling_price_cents=row.selling_price_cents,
            price_currency=file_currency,
            reorder_level=row.reorder_level if row.reorder_level is not None else 5,
            stock_quantity=row.opening_stock,
            is_active=True if row.is_active is None else row.is_active,
            idempotency_key=key,
            idempotency_request_hash=_row_hash(row),
        )
        db.add(product)
        created_products.append((product, row))
        if row.barcode:
            existing_by_barcode[row.barcode] = product
        if row.sku:
            existing_by_sku[row.sku.lower()] = product
        created += 1

    await db.flush()

    stock_rows = [(p, r) for p, r in created_products if r.opening_stock > 0]
    for product, row in stock_rows:
        db.add(InventoryTransaction(
            organization_id=ctx.organization_id,
            product_id=product.id,
            movement_type="opening_balance",
            quantity_change=row.opening_stock,
            resulting_quantity=row.opening_stock,
            reference_type="product_import",
            reference_id=product.id,
            created_by=ctx.user.id,
            reason="opening_stock",
        ))
    value_cents = opening_stock_value_cents(
        [(row.opening_stock, product.cost_price_cents or 0) for product, row in stock_rows]
    )
    if value_cents > 0:
        await _post_opening_stock(db, ctx, value_cents, f"Opening stock: {len(stock_rows)} imported products")

    if created or updated:
        record_audit_event(
            db,
            organization_id=ctx.organization_id,
            actor_user_id=ctx.user.id,
            action="products.imported",
            target_type="product_import",
            target_id=None,
            details={
                "created": created,
                "updated": updated,
                "source": body.source,
                "opening_stock_units": sum(r.opening_stock for _, r in stock_rows),
                "batch": idempotency_key,
                "upload_id": body.upload_id,
                "file_name": (body.file_name or "")[:200] or None,
            },
        )
    try:
        await db.commit()
    except IntegrityError:
        await db.rollback()
        raise HTTPException(
            status_code=409,
            detail="Another change touched the same SKUs or barcodes. Retry this batch.",
        )

    return ImportBatchOut(
        received=len(body.rows),
        created=created,
        updated=updated,
        skipped=skipped,
        errors=[ImportRowError(row_number=n, message=m) for n, m in sorted(errors.items())],
        warnings=warnings,
        opening_stock_units=sum(r.opening_stock for _, r in stock_rows),
        opening_stock_value_cents=value_cents,
        batch_id=idempotency_key,
    )


@router.get("/uploads")
async def list_uploads(
    ctx: OrgContext = Depends(require_permission("products.manage")),
    db: AsyncSession = Depends(get_db),
):
    """The product lists added recently (files, typed lists, AI), newest first, each with how many of its products
    are still in BusinessIQ, so the owner can undo a whole file in one tap, from any phone or computer."""
    from app.models.audit import OrganizationAuditEvent

    batch = func.regexp_replace(Product.idempotency_key, r"^import:(.*):[0-9]+$", r"\1")
    rows = (await db.execute(
        select(batch.label("batch"), func.count().label("n"), func.min(Product.created_at).label("first"),
               func.max(Product.created_at).label("last"))
        .where(Product.organization_id == ctx.organization_id, Product.is_active.is_(True),
               Product.idempotency_key.like("import:%"))
        .group_by(batch)
    )).all()
    if not rows:
        return {"uploads": []}
    events = (await db.execute(
        select(OrganizationAuditEvent.details, OrganizationAuditEvent.occurred_at)
        .where(OrganizationAuditEvent.organization_id == ctx.organization_id,
               OrganizationAuditEvent.action == "products.imported",
               OrganizationAuditEvent.details["batch"].astext.in_([r.batch for r in rows]))
    )).all()
    info = {e.details.get("batch"): e.details for e in events}

    # Batches of one file go together: by upload_id when the app sent one, otherwise (older uploads) when one batch
    # was saved within 3 minutes of the one before.
    groups: list[dict] = []
    by_upload: dict[str, dict] = {}
    for r in sorted(rows, key=lambda r: r.first):
        d = info.get(r.batch, {})
        uid = d.get("upload_id")
        g = by_upload.get(uid) if uid else None
        if g is None and not uid and groups and not groups[-1]["upload_id"] \
                and (r.first - groups[-1]["last"]).total_seconds() < 180:
            g = groups[-1]
        if g is None:
            g = {"upload_id": uid, "batches": [], "products": 0, "first": r.first, "last": r.last,
                 "file_name": None, "source": None}
            groups.append(g)
            if uid:
                by_upload[uid] = g
        g["batches"].append(r.batch)
        g["products"] += r.n
        g["last"] = max(g["last"], r.last)
        g["file_name"] = g["file_name"] or d.get("file_name")
        g["source"] = g["source"] or d.get("source")
    groups.sort(key=lambda g: g["first"], reverse=True)
    return {"uploads": [
        {"batches": g["batches"], "products": g["products"], "at": g["first"].isoformat() + "Z",
         "file_name": g["file_name"], "source": g["source"]}
        for g in groups[:30]
    ]}


@router.get("/{product_id}", response_model=ProductOut)
async def get_product(
    product_id: uuid.UUID,
    ctx: OrgContext = Depends(require_permission("products.view")),
    db: AsyncSession = Depends(get_db),
):
    return await _get_product(db, ctx.organization_id, product_id)


@router.patch("/{product_id}", response_model=ProductOut)
async def update_product(
    product_id: uuid.UUID,
    body: ProductUpdate,
    ctx: OrgContext = Depends(require_permission("products.manage")),
    db: AsyncSession = Depends(get_db),
):
    if body.cost_price_cents is not None:
        try:
            validate_currency_precision(body.cost_price_cents, ctx.currency_exponent)
        except ValueError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc
    product = await _get_product(db, ctx.organization_id, product_id)
    values = body.model_dump(exclude_unset=True)  # only what the caller actually sent
    conv = await Converter.for_org(db, await db.get(Organization, ctx.organization_id))
    if "price_currency" in values:
        values["price_currency"] = conv.check(values["price_currency"])
    price_currency = values.get("price_currency", product.price_currency)
    if body.selling_price_cents is not None or "price_currency" in values:
        try:
            validate_currency_precision(values.get("selling_price_cents", product.selling_price_cents), conv.exponent(price_currency))
        except ValueError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc

    for key in NON_NULLABLE & values.keys():
        if values[key] is None:
            raise HTTPException(status_code=422, detail=f"{key} cannot be null")

    await _check_refs(db, ctx.organization_id, values.get("category_id"), values.get("supplier_id"))
    if "sku" in values:
        await _check_sku_free(db, ctx.organization_id, values["sku"], exclude_id=product.id)
    if "barcode" in values:
        await _check_barcode_free(db, ctx.organization_id, values["barcode"], exclude_id=product.id)

    for key, value in values.items():
        setattr(product, key, value)
    await db.commit()
    await db.refresh(product)
    return product


class RemoveProductsIn(BaseModel):
    product_ids: list[uuid.UUID] = Field(default_factory=list, max_length=5000)
    batch_id: str | None = Field(default=None, max_length=100)   # undo one upload
    batch_ids: list[str] = Field(default_factory=list, max_length=200)   # undo a whole file saved in several batches


@router.post("/remove")
async def remove_products(
    body: RemoveProductsIn,
    ctx: OrgContext = Depends(require_permission("products.manage")),
    db: AsyncSession = Depends(get_db),
):
    """Remove products, e.g. a wrong file that was uploaded.

    A product that was never sold, bought, ordered or counted is deleted completely, and its opening stock is taken
    back out of the books with one reversing entry. A product with history is hidden instead (archived), so past
    sales and reports stay right."""
    from app.models.purchases import PurchaseItem
    from app.models.sales import SaleItem
    from app.models.stock_orders import StockOrderItem

    stmt = select(Product).where(Product.organization_id == ctx.organization_id)
    batches = [b for b in ([body.batch_id] if body.batch_id else []) + body.batch_ids if b]
    if batches:
        stmt = stmt.where(or_(*[Product.idempotency_key.startswith(f"import:{b}:", autoescape=True) for b in batches]))
    elif body.product_ids:
        stmt = stmt.where(Product.id.in_(body.product_ids))
    else:
        raise HTTPException(status_code=422, detail="Choose the products to remove.")
    products = (await db.execute(stmt.with_for_update())).scalars().all()
    if not products:
        raise HTTPException(status_code=404, detail="Those products were not found. They may have been removed already.")

    ids = [p.id for p in products]

    async def used(model, col) -> set:
        return set((await db.execute(select(col).where(col.in_(ids)).distinct())).scalars().all())

    with_history = (await used(SaleItem, SaleItem.product_id)) | (await used(PurchaseItem, PurchaseItem.product_id)) \
        | (await used(StockOrderItem, StockOrderItem.product_id)) | (await used(JournalLine, JournalLine.product_id))
    moved = set((await db.execute(select(InventoryTransaction.product_id).where(
        InventoryTransaction.product_id.in_(ids), InventoryTransaction.movement_type != "opening_balance").distinct())).scalars().all())
    with_history |= moved

    deleted, archived, kept_names, value_cents = 0, 0, [], 0
    to_delete: list = []
    for p in products:
        if p.id in with_history:
            if p.is_active:
                p.is_active = False
                archived += 1
                kept_names.append(p.name)
            continue
        value_cents += max(0, int(p.stock_quantity or 0)) * int(p.cost_price_cents or 0)
        to_delete.append(p.id)
    # In bulk, so a file of thousands of products is removed in a few seconds.
    for i in range(0, len(to_delete), 1000):
        part = to_delete[i:i + 1000]
        await db.execute(InventoryTransaction.__table__.delete().where(InventoryTransaction.product_id.in_(part)))
        await db.execute(Product.__table__.delete().where(Product.id.in_(part),
                                                          Product.organization_id == ctx.organization_id))
    deleted = len(to_delete)

    if value_cents > 0:   # take the removed opening stock back out: Owner capital / Inventory
        accounts = dict((await db.execute(select(Account.account_code, Account.id).where(
            Account.organization_id == ctx.organization_id, Account.account_code.in_(["1200", "3000"])))).all())
        org = await db.get(Organization, ctx.organization_id)
        amount = Decimal(value_cents) / Decimal(100)
        await create_and_post_journal_entry(
            db, ctx.organization_id, datetime.now(ZoneInfo(org.timezone or "UTC")).date(),
            [JournalLineInput(account_id=accounts["3000"], debit=amount, description="Opening stock removed"),
             JournalLineInput(account_id=accounts["1200"], credit=amount, description="Opening stock removed")],
            description=f"Removed {deleted} product{'s' if deleted != 1 else ''} added by mistake",
            source_type="opening_stock", posted_by=ctx.user.id, commit=False)
    record_audit_event(db, organization_id=ctx.organization_id, actor_user_id=ctx.user.id, action="products.removed",
                       target_type="product", target_id=None,
                       details={"deleted": deleted, "archived": archived, "batch_ids": batches[:50]})
    await db.commit()
    return {"deleted": deleted, "archived": archived, "kept_names": kept_names[:20],
            "stock_value_removed_cents": value_cents}


@router.delete("/{product_id}", status_code=204)
async def archive_product(
    product_id: uuid.UUID,
    ctx: OrgContext = Depends(require_permission("products.manage")),
    db: AsyncSession = Depends(get_db),
):
    """Products are archived, never deleted: past sales still point at them."""
    product = await _get_product(db, ctx.organization_id, product_id)
    product.is_active = False
    await db.commit()
