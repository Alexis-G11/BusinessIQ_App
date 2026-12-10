"""Contacts with what is owed: one line per customer or supplier, with the balance and a plain status.

GET /customers/balances and /suppliers/balances. Available on both plans (Contacts is a Simple module)."""
import uuid
from datetime import date

from fastapi import APIRouter, Depends, Query
from sqlalchemy import case, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.database import get_db
from app.models.customer import Customer
from app.models.expenses import Expense
from app.models.purchases import Purchase
from app.models.sales import Sale
from app.models.supplier import Supplier
from app.permissions import OrgContext, require_permission
from app.routers.analytics import business_today

router = APIRouter(tags=["contacts"])


def _status(owed: int, overdue: int, paid_part: int) -> str:
    if owed <= 0:
        return "paid"
    if overdue > 0:
        return "overdue"
    return "partial" if paid_part > 0 else "owes"


def _rows(people, money: dict, today: date) -> list[dict]:
    out = []
    for p in people:
        owed, overdue, paid_part, last, n = money.get(p.id, (0, 0, 0, None, 0))
        out.append({"id": str(p.id), "name": p.name, "phone": p.phone, "email": p.email,
                    "owed_cents": int(owed or 0), "overdue_cents": int(overdue or 0), "open_count": int(n or 0),
                    "last_date": last.isoformat() if last else None,
                    "status": _status(int(owed or 0), int(overdue or 0), int(paid_part or 0))})
    # Who owes most, and is late, comes first; then everyone else by name.
    out.sort(key=lambda r: ({"overdue": 0, "partial": 1, "owes": 1, "paid": 2}[r["status"]], -r["owed_cents"], r["name"].lower()))
    return out


@router.get("/api/v1/customers/balances")
async def customer_balances(
    q: str | None = Query(default=None, max_length=100),
    ctx: OrgContext = Depends(require_permission("customers.view")),
    db: AsyncSession = Depends(get_db),
):
    today = await business_today(db, ctx.organization_id)
    stmt = select(Customer).where(Customer.organization_id == ctx.organization_id)
    if q:
        like = f"%{q}%"
        stmt = stmt.where(or_(Customer.name.ilike(like), Customer.phone.ilike(like), Customer.email.ilike(like)))
    people = (await db.execute(stmt.order_by(Customer.name).limit(2000))).scalars().all()
    owed = Sale.total_cents - Sale.amount_paid_cents
    due = func.coalesce(Sale.due_date, Sale.sale_date)
    rows = (await db.execute(
        select(Sale.customer_id, func.sum(case((owed > 0, owed), else_=0)),
               func.sum(case(((owed > 0) & (due < today), owed), else_=0)),
               func.sum(case(((owed > 0) & (Sale.amount_paid_cents > 0), 1), else_=0)),
               func.max(Sale.sale_date), func.sum(case((owed > 0, 1), else_=0)))
        .where(Sale.organization_id == ctx.organization_id, Sale.status == "completed", Sale.customer_id.is_not(None))
        .group_by(Sale.customer_id))).all()
    return {"items": _rows(people, {r[0]: r[1:] for r in rows}, today)}


@router.get("/api/v1/suppliers/balances")
async def supplier_balances(
    q: str | None = Query(default=None, max_length=100),
    ctx: OrgContext = Depends(require_permission("suppliers.view")),
    db: AsyncSession = Depends(get_db),
):
    today = await business_today(db, ctx.organization_id)
    stmt = select(Supplier).where(Supplier.organization_id == ctx.organization_id)
    if q:
        like = f"%{q}%"
        stmt = stmt.where(or_(Supplier.name.ilike(like), Supplier.phone.ilike(like)))
    people = (await db.execute(stmt.order_by(Supplier.name).limit(2000))).scalars().all()
    money: dict[uuid.UUID, list] = {}
    for model, total, day in ((Purchase, Purchase.total_cents, Purchase.purchase_date),
                              (Expense, Expense.amount_cents, Expense.incurred_at)):
        owed = total - model.amount_paid_cents
        due = func.coalesce(model.due_date, day)
        where = [model.organization_id == ctx.organization_id, model.supplier_id.is_not(None)]
        if model is Purchase:
            where.append(Purchase.status == "received")
        for sid, o, od, part, last, n in (await db.execute(
                select(model.supplier_id, func.sum(case((owed > 0, owed), else_=0)),
                       func.sum(case(((owed > 0) & (due < today), owed), else_=0)),
                       func.sum(case(((owed > 0) & (model.amount_paid_cents > 0), 1), else_=0)),
                       func.max(day), func.sum(case((owed > 0, 1), else_=0)))
                .where(*where).group_by(model.supplier_id))).all():
            m = money.setdefault(sid, [0, 0, 0, None, 0])
            m[0] += int(o or 0); m[1] += int(od or 0); m[2] += int(part or 0); m[4] += int(n or 0)
            m[3] = max(filter(None, [m[3], last]), default=None)
    return {"items": _rows(people, {k: tuple(v) for k, v in money.items()}, today)}
