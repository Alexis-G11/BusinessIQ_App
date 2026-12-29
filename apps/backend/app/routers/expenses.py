import uuid
from datetime import date, datetime
from typing import Literal

from fastapi import APIRouter, Depends, File, Header, HTTPException, Query, Response, UploadFile
from pydantic import BaseModel, Field
from sqlalchemy import delete, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.database import get_db
from app.models.accounting import Account, JournalEntry
from app.models.currency import CurrencyMovement
from app.models.expenses import Expense, ExpenseCategory
from app.models.money import ExpenseAttachment
from app.models.payments import Payment, PaymentAllocation
from app.models.supplier import Supplier
from app.permissions import OrgContext, require_permission
from app.services.expenses_service import create_expense, create_expense_category
from app.services.accounting.journal_service import JournalLineInput, create_and_post_journal_entry
from app.money import cents_to_decimal, validate_currency_precision
from app.services.expenses_calc import expense_ledger_lines
from app.services.expenses_service import METHOD_ACCOUNT

router = APIRouter(prefix="/api/v1", tags=["expenses"])

PaymentMethod = Literal["cash", "bank", "card", "mobile_money", "other"]


class ExpenseCategoryIn(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    account_id: uuid.UUID


class ExpenseCategoryOut(BaseModel):
    id: uuid.UUID
    name: str
    account_id: uuid.UUID
    account_code: str
    account_name: str


class ExpenseAccountOut(BaseModel):
    id: uuid.UUID
    account_code: str
    name: str


class ExpenseIn(BaseModel):
    category_id: uuid.UUID
    amount_cents: int = Field(gt=0, le=1_000_000_000_000_000)
    amount_paid_cents: int = Field(default=0, ge=0, le=1_000_000_000_000_000)
    payment_method: PaymentMethod | None = None
    incurred_at: date
    supplier_id: uuid.UUID | None = None
    description: str = Field(min_length=1, max_length=1000)
    notes: str | None = Field(default=None, max_length=4000)
    currency: str | None = Field(default=None, max_length=3)  # amounts above are in this currency; None = main
    due_date: date | None = None  # when an unpaid bill should be paid (default: the usual supplier terms)


class ExpenseOut(BaseModel):
    id: uuid.UUID
    category_id: uuid.UUID
    category_name: str
    supplier_id: uuid.UUID | None
    supplier_name: str | None
    amount_cents: int
    amount_paid_cents: int
    balance_cents: int
    payment_status: str
    payment_method: str | None
    incurred_at: date
    description: str
    notes: str | None
    created_by: uuid.UUID | None
    created_at: datetime
    currency: str | None = None
    amount_foreign_cents: int | None = None
    reference: str | None = None
    due_date: date | None = None
    days_overdue: int = 0
    attachments: int = 0


class ExpenseSummaryRow(BaseModel):
    category_id: uuid.UUID
    category_name: str
    total_cents: int
    count: int


class ExpenseSummaryOut(BaseModel):
    total_cents: int
    count: int
    categories: list[ExpenseSummaryRow]


async def _category_out(db: AsyncSession, category: ExpenseCategory) -> ExpenseCategoryOut:
    account = await db.scalar(
        select(Account).where(
            Account.id == category.account_id,
            Account.organization_id == category.organization_id,
        )
    )
    return ExpenseCategoryOut(
        id=category.id,
        name=category.name,
        account_id=account.id,
        account_code=account.account_code,
        account_name=account.name,
    )


async def _expense_out(
    db: AsyncSession,
    organization_id: uuid.UUID,
    expense: Expense,
    category_name: str | None = None,
    supplier_name: str | None = None,
) -> ExpenseOut:
    if category_name is None:
        category_name = await db.scalar(
            select(ExpenseCategory.name).where(
                ExpenseCategory.id == expense.category_id,
                ExpenseCategory.organization_id == organization_id,
            )
        )
    if expense.supplier_id is not None and supplier_name is None:
        supplier_name = await db.scalar(
            select(Supplier.name).where(
                Supplier.id == expense.supplier_id,
                Supplier.organization_id == organization_id,
            )
        )
    payment_method = await db.scalar(
        select(Payment.method)
        .join(PaymentAllocation, PaymentAllocation.payment_id == Payment.id)
        .where(
            Payment.organization_id == organization_id,
            PaymentAllocation.reference_type == "expense",
            PaymentAllocation.reference_id == expense.id,
        )
    )
    return ExpenseOut(
        id=expense.id,
        category_id=expense.category_id,
        category_name=category_name or "",
        supplier_id=expense.supplier_id,
        supplier_name=supplier_name,
        amount_cents=expense.amount_cents,
        amount_paid_cents=expense.amount_paid_cents,
        balance_cents=expense.amount_cents - expense.amount_paid_cents,
        payment_status="paid"
        if expense.amount_paid_cents == expense.amount_cents
        else "overdue"
        if expense.due_date is not None and expense.due_date < date.today()
        else "unpaid"
        if expense.amount_paid_cents == 0
        else "partial",
        payment_method=payment_method,
        incurred_at=expense.incurred_at,
        description=expense.description,
        notes=expense.notes,
        created_by=expense.created_by,
        created_at=expense.created_at,
        currency=expense.currency,
        amount_foreign_cents=expense.amount_foreign_cents,
        reference=expense.reference,
        due_date=expense.due_date,
        days_overdue=max(0, (date.today() - expense.due_date).days)
        if expense.due_date is not None and expense.amount_paid_cents < expense.amount_cents else 0,
        attachments=int(await db.scalar(select(func.count()).select_from(ExpenseAttachment).where(
            ExpenseAttachment.expense_id == expense.id)) or 0),
    )


@router.get("/expense-categories", response_model=list[ExpenseCategoryOut])
async def list_expense_categories(
    ctx: OrgContext = Depends(require_permission("expenses.view")),
    db: AsyncSession = Depends(get_db),
):
    rows = (
        await db.execute(
            select(ExpenseCategory, Account.account_code, Account.name)
            .join(
                Account,
                (Account.id == ExpenseCategory.account_id)
                & (Account.organization_id == ctx.organization_id)
                & (Account.account_type == "expense"),
            )
            .where(ExpenseCategory.organization_id == ctx.organization_id)
            .order_by(ExpenseCategory.name)
        )
    ).all()
    return [
        ExpenseCategoryOut(
            id=category.id,
            name=category.name,
            account_id=category.account_id,
            account_code=account_code,
            account_name=account_name,
        )
        for category, account_code, account_name in rows
    ]


@router.get("/expense-accounts", response_model=list[ExpenseAccountOut])
async def list_expense_accounts(
    ctx: OrgContext = Depends(require_permission("expenses.view")),
    db: AsyncSession = Depends(get_db),
):
    rows = (
        await db.execute(
            select(Account.id, Account.account_code, Account.name)
            .where(
                Account.organization_id == ctx.organization_id,
                Account.account_type == "expense",
                Account.is_active.is_(True),
            )
            .order_by(Account.account_code)
        )
    ).all()
    return [
        ExpenseAccountOut(id=account_id, account_code=account_code, name=name)
        for account_id, account_code, name in rows
    ]


@router.post("/expense-categories", response_model=ExpenseCategoryOut, status_code=201)
async def add_expense_category(
    body: ExpenseCategoryIn,
    ctx: OrgContext = Depends(require_permission("expenses.create")),
    db: AsyncSession = Depends(get_db),
):
    category = await create_expense_category(
        db,
        organization_id=ctx.organization_id,
        name=body.name.strip(),
        account_id=body.account_id,
    )
    return await _category_out(db, category)


@router.post("/expenses", response_model=ExpenseOut, status_code=201)
async def add_expense(
    body: ExpenseIn,
    response: Response,
    idempotency_key: str = Header(alias="Idempotency-Key", min_length=1, max_length=128),
    ctx: OrgContext = Depends(require_permission("expenses.create")),
    db: AsyncSession = Depends(get_db),
):
    expense, created = await create_expense(
        db,
        organization_id=ctx.organization_id,
        user_id=ctx.user.id,
        category_id=body.category_id,
        amount_cents=body.amount_cents,
        amount_paid_cents=body.amount_paid_cents,
        payment_method=body.payment_method,
        incurred_at=body.incurred_at,
        supplier_id=body.supplier_id,
        description=body.description.strip(),
        notes=body.notes.strip() if body.notes and body.notes.strip() else None,
        idempotency_key=idempotency_key,
        currency=body.currency,
        due_date=body.due_date,
    )
    if not created:
        response.status_code = 200

    return await _expense_out(db, ctx.organization_id, expense)


@router.get("/expenses", response_model=list[ExpenseOut])
async def list_expenses(
    category_id: uuid.UUID | None = None,
    supplier_id: uuid.UUID | None = None,
    date_from: date | None = None,
    date_to: date | None = None,
    status: Literal["all", "paid", "unpaid", "overdue"] = "all",
    q: str | None = Query(default=None, max_length=100),
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    ctx: OrgContext = Depends(require_permission("expenses.view")),
    db: AsyncSession = Depends(get_db),
):
    stmt = (
        select(Expense, ExpenseCategory.name, Supplier.name)
        .join(
            ExpenseCategory,
            (ExpenseCategory.id == Expense.category_id)
            & (ExpenseCategory.organization_id == ctx.organization_id),
        )
        .outerjoin(
            Supplier,
            (Supplier.id == Expense.supplier_id)
            & (Supplier.organization_id == ctx.organization_id),
        )
        .where(Expense.organization_id == ctx.organization_id)
    )
    if category_id is not None:
        stmt = stmt.where(Expense.category_id == category_id)
    if supplier_id is not None:
        stmt = stmt.where(Expense.supplier_id == supplier_id)
    if date_from is not None:
        stmt = stmt.where(Expense.incurred_at >= date_from)
    if date_to is not None:
        stmt = stmt.where(Expense.incurred_at <= date_to)
    if status == "paid":
        stmt = stmt.where(Expense.amount_paid_cents >= Expense.amount_cents)
    elif status == "unpaid":
        stmt = stmt.where(Expense.amount_paid_cents < Expense.amount_cents)
    elif status == "overdue":
        stmt = stmt.where(Expense.amount_paid_cents < Expense.amount_cents, Expense.due_date < date.today())
    if q and q.strip():
        like = f"%{q.strip().lower()}%"
        stmt = stmt.where(or_(func.lower(Expense.description).like(like), func.lower(Expense.reference).like(like),
                              func.lower(ExpenseCategory.name).like(like), func.lower(Supplier.name).like(like)))
    rows = (
        await db.execute(
            stmt.order_by(Expense.incurred_at.desc(), Expense.created_at.desc())
            .limit(limit)
            .offset(offset)
        )
    ).all()
    return [
        await _expense_out(db, ctx.organization_id, expense, category_name, supplier_name)
        for expense, category_name, supplier_name in rows
    ]


@router.get("/expenses/summary", response_model=ExpenseSummaryOut)
async def expense_summary(
    date_from: date | None = None,
    date_to: date | None = None,
    ctx: OrgContext = Depends(require_permission("expenses.view")),
    db: AsyncSession = Depends(get_db),
):
    stmt = (
        select(
            Expense.category_id,
            ExpenseCategory.name,
            func.sum(Expense.amount_cents),
            func.count(Expense.id),
        )
        .join(
            ExpenseCategory,
            (ExpenseCategory.id == Expense.category_id)
            & (ExpenseCategory.organization_id == ctx.organization_id),
        )
        .where(Expense.organization_id == ctx.organization_id)
        .group_by(Expense.category_id, ExpenseCategory.name)
        .order_by(func.sum(Expense.amount_cents).desc(), ExpenseCategory.name)
    )
    if date_from is not None:
        stmt = stmt.where(Expense.incurred_at >= date_from)
    if date_to is not None:
        stmt = stmt.where(Expense.incurred_at <= date_to)
    rows = (await db.execute(stmt)).all()
    categories = [
        ExpenseSummaryRow(
            category_id=category_id,
            category_name=name,
            total_cents=int(total),
            count=int(count),
        )
        for category_id, name, total, count in rows
    ]
    return ExpenseSummaryOut(
        total_cents=sum(category.total_cents for category in categories),
        count=sum(category.count for category in categories),
        categories=categories,
    )



# ---------------------------------------------------------------- overview, edits and receipts

@router.get("/expenses/overview")
async def expenses_overview(
    date_from: date, date_to: date, prev_from: date | None = None, prev_to: date | None = None,
    ctx: OrgContext = Depends(require_permission("expenses.view")), db: AsyncSession = Depends(get_db),
):
    """Totals for a period (and the previous one): recognised, paid, still owed, overdue, count, by category."""
    async def totals(a: date, b: date):
        r = (await db.execute(select(func.count(), func.coalesce(func.sum(Expense.amount_cents), 0),
                                     func.coalesce(func.sum(Expense.amount_paid_cents), 0))
                              .where(Expense.organization_id == ctx.organization_id, Expense.incurred_at >= a,
                                     Expense.incurred_at <= b))).one()
        return {"count": int(r[0]), "total_cents": int(r[1]), "paid_cents": int(r[2]), "unpaid_cents": int(r[1]) - int(r[2])}
    cur = await totals(date_from, date_to)
    prev = await totals(prev_from, prev_to) if prev_from and prev_to else None
    overdue = await db.scalar(select(func.coalesce(func.sum(Expense.amount_cents - Expense.amount_paid_cents), 0)).where(
        Expense.organization_id == ctx.organization_id, Expense.amount_paid_cents < Expense.amount_cents,
        Expense.due_date < date.today()))
    cats = (await db.execute(
        select(ExpenseCategory.name, func.sum(Expense.amount_cents), func.count())
        .join(ExpenseCategory, ExpenseCategory.id == Expense.category_id)
        .where(Expense.organization_id == ctx.organization_id, Expense.incurred_at >= date_from, Expense.incurred_at <= date_to)
        .group_by(ExpenseCategory.name).order_by(func.sum(Expense.amount_cents).desc()))).all()
    return {"current": cur, "previous": prev, "overdue_cents": int(overdue or 0),
            "categories": [{"name": n, "total_cents": int(t), "count": int(c)} for n, t, c in cats]}


class ExpensePatch(BaseModel):
    description: str | None = Field(default=None, min_length=1, max_length=1000)
    notes: str | None = Field(default=None, max_length=4000)
    due_date: date | None = None
    # Money details (owner only). The books are corrected to match.
    category_id: uuid.UUID | None = None
    amount_cents: int | None = Field(default=None, gt=0, le=1_000_000_000_000_000)
    incurred_at: date | None = None
    payment_method: PaymentMethod | None = None


async def _correct_money(db: AsyncSession, ctx: OrgContext, e: Expense, body: ExpensePatch) -> dict:
    """Change the category, amount, date or payment method: the old entry in the books is voided
    and a right one posted, so reports show only the corrected expense."""
    from datetime import timedelta
    from zoneinfo import ZoneInfo

    from app.models.organization import Organization

    category_id = body.category_id or e.category_id
    amount = body.amount_cents or e.amount_cents
    day = body.incurred_at or e.incurred_at

    # Money paid when it was recorded has no entry of its own; later payments do.
    payments = (await db.scalars(select(Payment).join(PaymentAllocation, PaymentAllocation.payment_id == Payment.id)
        .where(Payment.organization_id == ctx.organization_id, PaymentAllocation.reference_type == "expense",
               PaymentAllocation.reference_id == e.id))).all()
    later_ids = set((await db.scalars(select(JournalEntry.source_id).where(
        JournalEntry.organization_id == ctx.organization_id, JournalEntry.source_type == "payment",
        JournalEntry.status == "posted", JournalEntry.source_id.in_([p.id for p in payments])))).all())
    first = next((p for p in payments if p.id not in later_ids), None)
    method = body.payment_method or (first.method if first else None)

    if (category_id, amount, day, method) == (e.category_id, e.amount_cents, e.incurred_at, first.method if first else None):
        return {}
    if not ctx.is_owner:
        raise HTTPException(403, "Only the business owner can change the amount, date, category or payment.")
    if e.currency:
        raise HTTPException(409, "This expense is in another currency. Delete it and add it again.")
    if body.payment_method and first is None:
        raise HTTPException(409, "Nothing was paid when this expense was recorded, so there is no payment method to change.")
    org = await db.get(Organization, ctx.organization_id)
    try:
        validate_currency_precision(amount, org.currency_exponent)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
    if day > datetime.now(ZoneInfo(org.timezone or "UTC")).date():
        raise HTTPException(422, "The expense date cannot be in the future")

    first_paid = first.amount_cents if first else 0
    later_paid = e.amount_paid_cents - first_paid
    # "Paid in full when recorded" stays paid in full at the new amount.
    if first and first_paid == e.amount_cents:
        first_paid = amount
    if amount < first_paid + later_paid:
        raise HTTPException(422, "The amount can't be less than what has already been paid.")
    if first_paid < amount and e.supplier_id is None:
        raise HTTPException(422, "Money still owed needs a supplier.")

    account_code = await db.scalar(
        select(Account.account_code).join(ExpenseCategory, ExpenseCategory.account_id == Account.id)
        .where(ExpenseCategory.id == category_id, ExpenseCategory.organization_id == ctx.organization_id,
               Account.organization_id == ctx.organization_id, Account.is_active.is_(True)))
    if account_code is None:
        raise HTTPException(404, "Expense category not found")
    lines = expense_ledger_lines(account_code, amount, first_paid, METHOD_ACCOUNT[method] if first else None)
    accounts = dict((await db.execute(select(Account.account_code, Account.id).where(
        Account.organization_id == ctx.organization_id, Account.account_code.in_({l.account_code for l in lines})))).all())

    old_entries = (await db.scalars(select(JournalEntry).where(
        JournalEntry.organization_id == ctx.organization_id, JournalEntry.status == "posted",
        JournalEntry.source_type == "expense", JournalEntry.source_id == e.id))).all()
    for entry in old_entries:
        entry.status = "voided"

    changes = {"category_id": [str(e.category_id), str(category_id)], "amount_cents": [e.amount_cents, amount],
               "date": [e.incurred_at.isoformat(), day.isoformat()]}
    if first:
        first.amount_cents, first.method, first.payment_date = first_paid, method, day
        allocation = await db.scalar(select(PaymentAllocation).where(
            PaymentAllocation.payment_id == first.id, PaymentAllocation.reference_id == e.id))
        allocation.amount_cents = first_paid
    if e.due_date:
        e.due_date = max(day, e.due_date + timedelta(days=(day - e.incurred_at).days))
    e.category_id, e.amount_cents, e.incurred_at = category_id, amount, day
    e.amount_paid_cents = first_paid + later_paid
    if e.amount_paid_cents < amount and e.due_date is None:
        from app.services.health import targets_for
        e.due_date = day + timedelta(days=int((await targets_for(db, ctx.organization_id)).supplier_terms_days))

    await create_and_post_journal_entry(
        db, ctx.organization_id, day,
        [JournalLineInput(accounts[l.account_code], debit=cents_to_decimal(l.debit_cents),
                          credit=cents_to_decimal(l.credit_cents),
                          supplier_id=e.supplier_id if l.account_code == "2000" else None) for l in lines],
        description=f"Expense: {e.description}", source_type="expense", source_id=e.id,
        posted_by=ctx.user.id, commit=False)
    return changes


@router.patch("/expenses/{expense_id}", response_model=ExpenseOut)
async def edit_expense(
    expense_id: uuid.UUID, body: ExpensePatch,
    ctx: OrgContext = Depends(require_permission("expenses.create")), db: AsyncSession = Depends(get_db),
):
    """Correct an expense: its words and due date, and (owner only) its money details."""
    from app.services.audit import record_audit_event

    e = await db.scalar(select(Expense).where(Expense.id == expense_id, Expense.organization_id == ctx.organization_id)
                        .with_for_update())
    if e is None:
        raise HTTPException(404, "Expense not found")
    changes = {}
    if body.description is not None:
        changes["description"] = [e.description, body.description.strip()]
        e.description = body.description.strip()
    if body.notes is not None:
        e.notes = body.notes.strip() or None
        changes["notes"] = True
    changes.update(await _correct_money(db, ctx, e, body))
    if body.due_date is not None:
        if body.due_date < e.incurred_at:
            raise HTTPException(422, "The due date can't be before the expense date.")
        changes["due_date"] = [e.due_date.isoformat() if e.due_date else None, body.due_date.isoformat()]
        e.due_date = body.due_date
    record_audit_event(db, organization_id=ctx.organization_id, actor_user_id=ctx.user.id, action="expense.edited",
                       target_type="expense", target_id=e.id, details=changes)
    await db.commit()
    return await _expense_out(db, ctx.organization_id, e)


@router.delete("/expenses/{expense_id}", status_code=204)
async def delete_expense(
    expense_id: uuid.UUID,
    ctx: OrgContext = Depends(require_permission("expenses.create")), db: AsyncSession = Depends(get_db),
):
    """Delete an expense entered by mistake (owner only). Its payments are removed with it and its
    entries in the books are marked voided, so every report leaves them out. Receipts go too."""
    from app.services.audit import record_audit_event

    if not ctx.is_owner:
        raise HTTPException(403, "Only the business owner can delete an expense.")
    e = await db.scalar(select(Expense).where(Expense.id == expense_id, Expense.organization_id == ctx.organization_id)
                        .with_for_update())
    if e is None:
        raise HTTPException(404, "Expense not found")

    payment_ids = list((await db.scalars(
        select(PaymentAllocation.payment_id).join(Payment, Payment.id == PaymentAllocation.payment_id)
        .where(Payment.organization_id == ctx.organization_id, PaymentAllocation.reference_type == "expense",
               PaymentAllocation.reference_id == e.id))).all())
    if payment_ids:
        shared = await db.scalar(select(func.count()).select_from(PaymentAllocation).where(
            PaymentAllocation.payment_id.in_(payment_ids),
            or_(PaymentAllocation.reference_type != "expense", PaymentAllocation.reference_id != e.id)))
        if shared:
            raise HTTPException(409, "This expense was paid together with other bills in one payment, so it can't be deleted.")

    # The expense's own entry, and the entries of any later payments for it.
    entries = (await db.scalars(select(JournalEntry).where(
        JournalEntry.organization_id == ctx.organization_id, JournalEntry.status == "posted",
        or_((JournalEntry.source_type == "expense") & (JournalEntry.source_id == e.id),
            (JournalEntry.source_type == "payment") & (JournalEntry.source_id.in_(payment_ids)))))).all()
    for entry in entries:
        entry.status = "voided"

    # Money in other currencies goes back too.
    await db.execute(delete(CurrencyMovement).where(
        CurrencyMovement.organization_id == ctx.organization_id,
        CurrencyMovement.source_id.in_([e.id, *payment_ids])))
    if payment_ids:
        await db.execute(delete(PaymentAllocation).where(PaymentAllocation.payment_id.in_(payment_ids)))
        await db.execute(delete(Payment).where(Payment.id.in_(payment_ids), Payment.organization_id == ctx.organization_id))

    record_audit_event(db, organization_id=ctx.organization_id, actor_user_id=ctx.user.id, action="expense.deleted",
                       target_type="expense", target_id=e.id,
                       details={"reference": e.reference, "description": e.description, "amount_cents": e.amount_cents,
                                "amount_paid_cents": e.amount_paid_cents, "date": e.incurred_at.isoformat()})
    await db.delete(e)
    await db.commit()


ALLOWED = {"image/jpeg", "image/png", "image/webp", "application/pdf"}
MAX_ATTACHMENT = 3 * 1024 * 1024


@router.post("/expenses/{expense_id}/attachments", status_code=201)
async def add_attachment(
    expense_id: uuid.UUID, file: UploadFile = File(...),
    ctx: OrgContext = Depends(require_permission("expenses.create")), db: AsyncSession = Depends(get_db),
):
    """A photo or PDF of the receipt (up to 3 MB)."""
    e = await db.scalar(select(Expense.id).where(Expense.id == expense_id, Expense.organization_id == ctx.organization_id))
    if e is None:
        raise HTTPException(404, "Expense not found")
    ctype = (file.content_type or "").lower()
    if ctype not in ALLOWED:
        raise HTTPException(422, "Attach a photo (JPG, PNG) or a PDF.")
    data = await file.read(MAX_ATTACHMENT + 1)
    if len(data) > MAX_ATTACHMENT:
        raise HTTPException(422, "The file is too big: up to 3 MB. Take the photo again at a lower size.")
    count = await db.scalar(select(func.count()).select_from(ExpenseAttachment).where(ExpenseAttachment.expense_id == expense_id))
    if count >= 5:
        raise HTTPException(422, "Up to 5 files per expense.")
    a = ExpenseAttachment(organization_id=ctx.organization_id, expense_id=expense_id,
                          filename=(file.filename or "receipt")[:200], content_type=ctype, size=len(data), data=data,
                          created_by=ctx.user.id)
    db.add(a)
    await db.commit()
    return {"id": str(a.id), "filename": a.filename, "size": a.size, "content_type": a.content_type}


@router.get("/expenses/{expense_id}/attachments")
async def list_attachments(
    expense_id: uuid.UUID,
    ctx: OrgContext = Depends(require_permission("expenses.view")), db: AsyncSession = Depends(get_db),
):
    rows = (await db.execute(select(ExpenseAttachment.id, ExpenseAttachment.filename, ExpenseAttachment.size,
                                    ExpenseAttachment.content_type, ExpenseAttachment.created_at)
                             .where(ExpenseAttachment.expense_id == expense_id,
                                    ExpenseAttachment.organization_id == ctx.organization_id)
                             .order_by(ExpenseAttachment.created_at))).all()
    return [{"id": str(i), "filename": f, "size": s, "content_type": c, "created_at": t.isoformat()} for i, f, s, c, t in rows]


@router.get("/expenses/attachments/{attachment_id}")
async def get_attachment(
    attachment_id: uuid.UUID,
    ctx: OrgContext = Depends(require_permission("expenses.view")), db: AsyncSession = Depends(get_db),
):
    a = await db.scalar(select(ExpenseAttachment).where(ExpenseAttachment.id == attachment_id,
                                                        ExpenseAttachment.organization_id == ctx.organization_id))
    if a is None:
        raise HTTPException(404, "File not found")
    return Response(content=a.data, media_type=a.content_type,
                    headers={"Content-Disposition": f'inline; filename="{a.filename}"', "Cache-Control": "private, max-age=300"})
