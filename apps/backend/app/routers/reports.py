import uuid
from datetime import date
from decimal import Decimal

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.database import get_db
from app.models.accounting import Account, JournalEntry, JournalLine
from app.permissions import OrgContext, require_permission
from app.services.accounting.cash_flow import CASH_CODES, EntryLine, build_cash_flow
from app.services.accounting.financial_reports import (
    IncomeStatementAccount,
    build_balance_sheet,
    build_income_statement,
)

router = APIRouter(prefix="/api/v1/reports", tags=["reports"])


class IncomeStatementLineOut(BaseModel):
    account_code: str
    account_name: str
    account_type: str
    amount: Decimal


class IncomeStatementOut(BaseModel):
    organization_id: uuid.UUID
    period_start: date
    period_end: date
    currency: str
    currency_basis: str
    accounting_basis: str
    source: str
    lines: list[IncomeStatementLineOut]
    revenue: Decimal
    cost_of_goods_sold: Decimal
    gross_profit: Decimal
    operating_expenses: Decimal
    operating_income: Decimal
    other_income: Decimal
    other_expenses: Decimal
    net_income: Decimal


class BalanceSheetOut(BaseModel):
    organization_id: uuid.UUID
    as_of: date
    currency: str
    currency_basis: str
    accounting_basis: str
    source: str
    has_activity: bool
    assets: list[IncomeStatementLineOut]
    liabilities: list[IncomeStatementLineOut]
    equity_accounts: list[IncomeStatementLineOut]
    current_earnings: Decimal
    total_assets: Decimal
    total_liabilities: Decimal
    total_equity: Decimal
    liabilities_and_equity: Decimal
    difference: Decimal
    is_balanced: bool


@router.get("/income-statement", response_model=IncomeStatementOut)
async def income_statement(
    from_date: date = Query(alias="from"),
    to_date: date = Query(alias="to"),
    ctx: OrgContext = Depends(require_permission("reports.view")),
    db: AsyncSession = Depends(get_db),
):
    """Return an accrual-basis statement from posted journal activity only."""
    if from_date > to_date:
        raise HTTPException(status_code=422, detail="The report start date must not be after its end date")

    totals = func.coalesce(func.sum(JournalLine.debit), 0)
    credits = func.coalesce(func.sum(JournalLine.credit), 0)
    result = await db.execute(
        select(
            Account.account_code,
            Account.name,
            Account.account_type,
            totals.label("debits"),
            credits.label("credits"),
        )
        .select_from(Account)
        .join(JournalLine, JournalLine.account_id == Account.id)
        .join(JournalEntry, JournalEntry.id == JournalLine.journal_entry_id)
        .where(
            Account.organization_id == ctx.organization_id,
            JournalEntry.organization_id == ctx.organization_id,
            JournalEntry.status == "posted",
            JournalEntry.entry_date >= from_date,
            JournalEntry.entry_date <= to_date,
            Account.account_type.in_((
                "revenue", "cost_of_goods_sold", "expense", "other_income", "other_expense",
            )),
        )
        .group_by(Account.id, Account.account_code, Account.name, Account.account_type)
        .order_by(Account.account_code)
    )
    accounts = [
        IncomeStatementAccount(
            account_code=code,
            account_name=name,
            account_type=account_type,
            debit=Decimal(debits or 0),
            credit=Decimal(credits or 0),
        )
        for code, name, account_type, debits, credits in result.all()
    ]
    statement = build_income_statement(accounts)
    return IncomeStatementOut(
        organization_id=ctx.organization_id,
        period_start=from_date,
        period_end=to_date,
        currency=ctx.currency,
        currency_basis="business_currency",
        accounting_basis="accrual",
        source="posted_journal_entries",
        lines=[IncomeStatementLineOut(**line.__dict__) for line in statement.lines],
        revenue=statement.revenue,
        cost_of_goods_sold=statement.cost_of_goods_sold,
        gross_profit=statement.gross_profit,
        operating_expenses=statement.operating_expenses,
        operating_income=statement.operating_income,
        other_income=statement.other_income,
        other_expenses=statement.other_expenses,
        net_income=statement.net_income,
    )


@router.get("/balance-sheet", response_model=BalanceSheetOut)
async def balance_sheet(
    as_of: date,
    ctx: OrgContext = Depends(require_permission("reports.view")),
    db: AsyncSession = Depends(get_db),
):
    """Return posted balances through a date, including current earnings in equity."""
    report_types = (
        "asset", "liability", "equity", "revenue", "cost_of_goods_sold", "expense",
        "other_income", "other_expense",
    )
    result = await db.execute(
        select(
            Account.account_code,
            Account.name,
            Account.account_type,
            func.coalesce(func.sum(JournalLine.debit), 0).label("debits"),
            func.coalesce(func.sum(JournalLine.credit), 0).label("credits"),
        )
        .select_from(Account)
        .join(JournalLine, JournalLine.account_id == Account.id)
        .join(JournalEntry, JournalEntry.id == JournalLine.journal_entry_id)
        .where(
            Account.organization_id == ctx.organization_id,
            JournalEntry.organization_id == ctx.organization_id,
            JournalEntry.status == "posted",
            JournalEntry.entry_date <= as_of,
            Account.account_type.in_(report_types),
        )
        .group_by(Account.id, Account.account_code, Account.name, Account.account_type)
        .order_by(Account.account_code)
    )
    accounts = [
        IncomeStatementAccount(
            account_code=code,
            account_name=name,
            account_type=account_type,
            debit=Decimal(debits or 0),
            credit=Decimal(credits or 0),
        )
        for code, name, account_type, debits, credits in result.all()
    ]
    earnings = build_income_statement(
        account for account in accounts
        if account.account_type in {"revenue", "cost_of_goods_sold", "expense", "other_income", "other_expense"}
    ).net_income
    statement = build_balance_sheet(accounts, earnings)

    def output_lines(lines):
        return [
            IncomeStatementLineOut(
                account_code=line.account_code,
                account_name=line.account_name,
                account_type=line.account_type,
                amount=line.amount,
            )
            for line in lines
        ]

    return BalanceSheetOut(
        organization_id=ctx.organization_id,
        as_of=as_of,
        currency=ctx.currency,
        currency_basis="business_currency",
        accounting_basis="accrual",
        source="posted_journal_entries",
        has_activity=bool(accounts),
        assets=output_lines(statement.assets),
        liabilities=output_lines(statement.liabilities),
        equity_accounts=output_lines(statement.equity_accounts),
        current_earnings=statement.current_earnings,
        total_assets=statement.total_assets,
        total_liabilities=statement.total_liabilities,
        total_equity=statement.total_equity,
        liabilities_and_equity=statement.liabilities_and_equity,
        difference=statement.difference,
        is_balanced=statement.is_balanced,
    )


# ---------------------------------------------------------------------------
# Cash-flow statement (direct method, reconciled to the cash accounts)
# ---------------------------------------------------------------------------


class CashFlowLineOut(BaseModel):
    label: str
    amount: Decimal


class CashFlowSectionOut(BaseModel):
    key: str
    label: str
    total: Decimal
    lines: list[CashFlowLineOut]


class CashFlowOut(BaseModel):
    organization_id: uuid.UUID
    period_start: date
    period_end: date
    currency: str
    method: str
    opening_cash: Decimal
    net_change: Decimal
    closing_cash: Decimal
    closing_cash_in_books: Decimal
    is_reconciled: bool
    sections: list[CashFlowSectionOut]


async def _cash_balance(db: AsyncSession, org_id: uuid.UUID, through: date) -> Decimal:
    value = await db.scalar(
        select(func.coalesce(func.sum(JournalLine.debit), 0) - func.coalesce(func.sum(JournalLine.credit), 0))
        .select_from(JournalLine)
        .join(JournalEntry, JournalEntry.id == JournalLine.journal_entry_id)
        .join(Account, Account.id == JournalLine.account_id)
        .where(
            JournalEntry.organization_id == org_id,
            Account.organization_id == org_id,
            JournalEntry.status == "posted",
            JournalEntry.entry_date <= through,
            Account.account_code.in_(sorted(CASH_CODES)),
        )
    )
    return Decimal(value or 0)


@router.get("/cash-flow", response_model=CashFlowOut)
async def cash_flow(
    from_date: date = Query(alias="from"),
    to_date: date = Query(alias="to"),
    ctx: OrgContext = Depends(require_permission("reports.view")),
    db: AsyncSession = Depends(get_db),
):
    """Where cash came from and went, for a period. Direct method from posted
    entries; opening cash + net change is checked against the books' closing cash."""
    if from_date > to_date:
        raise HTTPException(status_code=422, detail="The report start date must not be after its end date")
    # Every line of every posted entry in the period that touches Cash or Bank.
    touching = (
        select(JournalEntry.id)
        .join(JournalLine, JournalLine.journal_entry_id == JournalEntry.id)
        .join(Account, Account.id == JournalLine.account_id)
        .where(
            JournalEntry.organization_id == ctx.organization_id,
            Account.organization_id == ctx.organization_id,
            JournalEntry.status == "posted",
            JournalEntry.entry_date >= from_date,
            JournalEntry.entry_date <= to_date,
            Account.account_code.in_(sorted(CASH_CODES)),
        )
        .distinct()
    )
    rows = (
        await db.execute(
            select(JournalLine.journal_entry_id, Account.account_code, Account.account_type, Account.name,
                   func.coalesce(JournalLine.debit, 0), func.coalesce(JournalLine.credit, 0))
            .join(Account, Account.id == JournalLine.account_id)
            .where(JournalLine.journal_entry_id.in_(touching), Account.organization_id == ctx.organization_id)
        )
    ).all()
    flow = build_cash_flow([EntryLine(e, code, kind, name, Decimal(d), Decimal(c)) for e, code, kind, name, d, c in rows])
    opening = await _cash_balance(db, ctx.organization_id, date.fromordinal(from_date.toordinal() - 1))
    closing_books = await _cash_balance(db, ctx.organization_id, to_date)
    closing = opening + flow.net_change
    sections_total = sum((s["total"] for s in flow.sections), Decimal(0))
    return CashFlowOut(
        organization_id=ctx.organization_id,
        period_start=from_date,
        period_end=to_date,
        currency=ctx.currency,
        method="direct",
        opening_cash=opening,
        net_change=flow.net_change,
        closing_cash=closing,
        closing_cash_in_books=closing_books,
        is_reconciled=(closing == closing_books and sections_total == flow.net_change),
        sections=[CashFlowSectionOut(**s) for s in flow.sections],
    )
