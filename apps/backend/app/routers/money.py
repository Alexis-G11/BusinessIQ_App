"""Owner money, moving money between cash and the bank, and loans. Each posts one balanced journal entry.

  Owner puts money in:   Dr Cash/Bank   Cr Owner capital (3000)
  Owner takes money out: Dr Owner drawings (3100)   Cr Cash/Bank
  Transfer:              Dr the account it went to   Cr the account it came from (not income, not expense)
  Loan received:         Dr Cash/Bank   Cr Loans (2500)
  Loan repaid:           Dr Loans (2500)   Cr Cash/Bank
"""
import uuid
from datetime import date, datetime
from decimal import Decimal
from typing import Literal
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, Header, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.database import get_db
from app.models.accounting import Account, JournalEntry, JournalLine
from app.models.money import MoneyMovement
from app.models.organization import Organization
from app.money import cents_to_decimal, validate_currency_precision
from app.permissions import OrgContext, require_permission
from app.services.accounting.journal_service import JournalLineInput, create_and_post_journal_entry
from app.services.audit import record_audit_event

router = APIRouter(prefix="/api/v1/money", tags=["money"])
Method = Literal["cash", "bank", "mobile_money", "card"]
ACCOUNT = {"cash": "1000", "bank": "1010", "mobile_money": "1010", "card": "1010"}
LABEL = {"owner_in": "Money put in by the owner", "owner_out": "Money taken out by the owner",
         "transfer": "Money moved", "loan_in": "Loan received", "loan_out": "Loan repaid"}


class MoveIn(BaseModel):
    kind: Literal["owner_in", "owner_out", "transfer", "loan_in", "loan_out"]
    amount_cents: int = Field(gt=0, le=1_000_000_000_000_000)
    method: Method | None = None           # owner money and loans: where the money is
    from_method: Method | None = None      # transfers
    to_method: Method | None = None
    party: str | None = Field(default=None, max_length=120)
    movement_date: date | None = None
    note: str | None = Field(default=None, max_length=500)


async def _account_id(db: AsyncSession, org_id: uuid.UUID, code: str) -> uuid.UUID:
    acct = await db.scalar(select(Account.id).where(Account.organization_id == org_id, Account.account_code == code))
    if acct is None and code == "2500":
        a = Account(organization_id=org_id, account_code="2500", name="Loans", account_type="liability",
                    normal_balance="credit", is_active=True, is_system_account=True)
        db.add(a)
        await db.flush()
        return a.id
    if acct is None:
        raise HTTPException(500, "Accounting is not set up for this business")
    return acct


def _out(m: MoneyMovement) -> dict:
    return {"id": str(m.id), "kind": m.kind, "label": LABEL[m.kind], "amount_cents": m.amount_cents,
            "from_method": m.from_method, "to_method": m.to_method, "party": m.party,
            "movement_date": m.movement_date.isoformat(), "note": m.note, "created_at": m.created_at.isoformat()}


@router.post("", status_code=201)
async def record(
    body: MoveIn,
    idempotency_key: str = Header(alias="Idempotency-Key", min_length=1, max_length=128),
    ctx: OrgContext = Depends(require_permission("payments.record")),
    db: AsyncSession = Depends(get_db),
):
    existing = await db.scalar(select(MoneyMovement).where(MoneyMovement.organization_id == ctx.organization_id,
                                                           MoneyMovement.idempotency_key == idempotency_key))
    if existing is not None:
        return _out(existing)
    org = await db.get(Organization, ctx.organization_id)
    try:
        validate_currency_precision(body.amount_cents, ctx.currency_exponent)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
    today = datetime.now(ZoneInfo(org.timezone or "UTC")).date()
    day = body.movement_date or today
    if day > today:
        raise HTTPException(422, "The date can't be in the future.")
    if body.kind == "transfer":
        if not body.from_method or not body.to_method:
            raise HTTPException(422, "Choose where the money came from and where it went.")
        if ACCOUNT[body.from_method] == ACCOUNT[body.to_method]:
            raise HTTPException(422, "Cash to cash, or bank to bank, is not a move: choose cash and bank.")
    elif not body.method:
        raise HTTPException(422, "Choose cash, bank or mobile money.")

    await db.execute(text("select pg_advisory_xact_lock(hashtextextended(:k, 0))"),
                     {"k": f"money:{ctx.organization_id}:{idempotency_key}"})
    amount = cents_to_decimal(body.amount_cents)
    money_acct = await _account_id(db, ctx.organization_id, ACCOUNT[body.method]) if body.method else None
    if body.kind == "owner_in":
        lines = [(money_acct, amount, 0), (await _account_id(db, ctx.organization_id, "3000"), 0, amount)]
    elif body.kind == "owner_out":
        lines = [(await _account_id(db, ctx.organization_id, "3100"), amount, 0), (money_acct, 0, amount)]
    elif body.kind == "loan_in":
        lines = [(money_acct, amount, 0), (await _account_id(db, ctx.organization_id, "2500"), 0, amount)]
    elif body.kind == "loan_out":
        lines = [(await _account_id(db, ctx.organization_id, "2500"), amount, 0), (money_acct, 0, amount)]
    else:
        lines = [(await _account_id(db, ctx.organization_id, ACCOUNT[body.to_method]), amount, 0),
                 (await _account_id(db, ctx.organization_id, ACCOUNT[body.from_method]), 0, amount)]
    if body.kind in ("owner_out", "loan_out", "transfer"):
        # Can't take out more than is there.
        src = ACCOUNT[body.from_method] if body.kind == "transfer" else ACCOUNT[body.method]
        have = await db.scalar(
            select(func.coalesce(func.sum(func.coalesce(JournalLine.debit, 0) - func.coalesce(JournalLine.credit, 0)), 0))
            .select_from(JournalLine).join(JournalEntry, JournalEntry.id == JournalLine.journal_entry_id)
            .join(Account, Account.id == JournalLine.account_id)
            .where(JournalEntry.organization_id == ctx.organization_id, JournalEntry.status == "posted",
                   Account.account_code == src, JournalEntry.entry_date <= day))
        if Decimal(have or 0) < amount:
            where = "cash" if src == "1000" else "the bank and mobile money"
            raise HTTPException(422, f"There is only {Decimal(have or 0):,.2f} in {where} on that day.")
    if body.kind == "loan_out":
        owed = await db.scalar(
            select(func.coalesce(func.sum(func.coalesce(JournalLine.credit, 0) - func.coalesce(JournalLine.debit, 0)), 0))
            .select_from(JournalLine).join(JournalEntry, JournalEntry.id == JournalLine.journal_entry_id)
            .join(Account, Account.id == JournalLine.account_id)
            .where(JournalEntry.organization_id == ctx.organization_id, JournalEntry.status == "posted",
                   Account.account_code == "2500"))
        if Decimal(owed or 0) < amount:
            raise HTTPException(422, "That is more than the loans recorded. Record the loan first.")

    m = MoneyMovement(organization_id=ctx.organization_id, kind=body.kind, amount_cents=body.amount_cents,
                      from_method=body.from_method if body.kind == "transfer" else (body.method if body.kind in ("owner_out", "loan_out") else None),
                      to_method=body.to_method if body.kind == "transfer" else (body.method if body.kind in ("owner_in", "loan_in") else None),
                      party=(body.party or "").strip() or None, movement_date=day, note=(body.note or "").strip() or None,
                      idempotency_key=idempotency_key, created_by=ctx.user.id)
    db.add(m)
    await db.flush()
    desc = LABEL[body.kind] + (f": {m.party}" if m.party else "") + (f" ({m.note})" if m.note else "")
    entry = await create_and_post_journal_entry(
        db, ctx.organization_id, day,
        [JournalLineInput(a, debit=Decimal(dr), credit=Decimal(cr)) for a, dr, cr in lines],
        description=desc, source_type="money", source_id=m.id, posted_by=ctx.user.id, commit=False)
    m.journal_entry_id = entry.id
    record_audit_event(db, organization_id=ctx.organization_id, actor_user_id=ctx.user.id, action=f"money.{body.kind}",
                       target_type="money_movement", target_id=m.id, details={"amount_cents": body.amount_cents})
    await db.commit()
    return _out(m)


@router.get("")
async def list_movements(
    limit: int = Query(default=100, ge=1, le=500),
    ctx: OrgContext = Depends(require_permission("payments.view")),
    db: AsyncSession = Depends(get_db),
):
    rows = (await db.execute(select(MoneyMovement).where(MoneyMovement.organization_id == ctx.organization_id)
                             .order_by(MoneyMovement.movement_date.desc(), MoneyMovement.created_at.desc()).limit(limit))).scalars().all()
    loans = await db.scalar(
        select(func.coalesce(func.sum(func.coalesce(JournalLine.credit, 0) - func.coalesce(JournalLine.debit, 0)), 0))
        .select_from(JournalLine).join(JournalEntry, JournalEntry.id == JournalLine.journal_entry_id)
        .join(Account, Account.id == JournalLine.account_id)
        .where(JournalEntry.organization_id == ctx.organization_id, JournalEntry.status == "posted", Account.account_code == "2500"))
    return {"items": [_out(m) for m in rows], "loans_owed": float(loans or 0)}
