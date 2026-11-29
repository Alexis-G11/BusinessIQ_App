"""Cash-flow statement (direct method) built from posted journal entries.

Every entry that touches a cash account (Cash 1000, Bank 1010) is classified by
its OTHER lines: if Cash goes up by 100 because Sales Revenue was credited, that
is "received from customers". A non-cash line's cash effect is −(debit − credit),
so within a balanced entry the effects add up exactly to the change in cash.
Moves between Cash and Bank cancel out (they are not a cash flow).

Classification by account:
  Operating  revenue, receivables, other income, stock / cost of goods,
             supplier payables, sales tax, expenses
  Investing  any other asset (equipment, deposits, …)
  Financing  owner capital, drawings, retained earnings, other liabilities (loans)

The statement reconciles: opening cash + net change = closing cash.
"""
from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass, field
from decimal import Decimal

CASH_CODES = {"1000", "1010"}

# (section, line label) by account code; unknown codes fall back by account type.
_BY_CODE = {
    "4000": ("operating", "Received from customers"),
    "4900": ("operating", "Received from customers"),
    "1100": ("operating", "Received from customers"),
    "7000": ("operating", "Other income received"),
    "1200": ("operating", "Paid to suppliers for stock"),
    "5000": ("operating", "Paid to suppliers for stock"),
    "2000": ("operating", "Paid to suppliers for stock"),
    "2100": ("operating", "Sales tax"),
    "3000": ("financing", "Money put in by the owner"),
    "3100": ("financing", "Money taken out by the owner"),
    "3200": ("financing", "Money taken out by the owner"),
}
_SECTION_LABEL = {
    "operating": "Cash from running the business",
    "investing": "Cash from equipment and investments",
    "financing": "Cash from the owner and loans",
}
_ORDER = {"operating": 0, "investing": 1, "financing": 2}
_LINE_ORDER = [
    "Received from customers", "Other income received", "Paid to suppliers for stock", "Sales tax",
]


def classify(code: str, account_type: str, name: str) -> tuple[str, str]:
    if code in _BY_CODE:
        return _BY_CODE[code]
    if account_type in ("expense", "other_expense", "cost_of_goods_sold"):
        label = name.removesuffix(" Expense").strip() or name
        return "operating", f"Paid for {label.lower()}" if label else "Paid for expenses"
    if account_type in ("revenue", "other_income"):
        return "operating", "Other income received"
    if account_type == "equity":
        return "financing", "Money put in by the owner"
    if account_type == "liability":
        return "financing", f"{name} (loans and other debts)"
    return "investing", f"{name}"


@dataclass
class EntryLine:
    entry_id: object
    code: str
    account_type: str
    name: str
    debit: Decimal
    credit: Decimal


@dataclass
class CashFlow:
    sections: list[dict] = field(default_factory=list)
    net_change: Decimal = Decimal(0)


def build_cash_flow(lines: list[EntryLine]) -> CashFlow:
    """lines: every line of every posted entry in the period (all accounts)."""
    by_entry: dict[object, list[EntryLine]] = defaultdict(list)
    for line in lines:
        by_entry[line.entry_id].append(line)

    amounts: dict[tuple[str, str], Decimal] = defaultdict(Decimal)
    net = Decimal(0)
    for entry_lines in by_entry.values():
        cash_change = sum((l.debit - l.credit for l in entry_lines if l.code in CASH_CODES), Decimal(0))
        if not any(l.code in CASH_CODES for l in entry_lines):
            continue
        net += cash_change
        for l in entry_lines:
            if l.code in CASH_CODES:
                continue
            effect = -(l.debit - l.credit)
            if effect:
                amounts[classify(l.code, l.account_type, l.name)] += effect

    sections: dict[str, list[tuple[str, Decimal]]] = defaultdict(list)
    for (section, label), amount in amounts.items():
        if amount:
            sections[section].append((label, amount))
    out = []
    for key in sorted(sections, key=_ORDER.get):
        items = sorted(sections[key], key=lambda x: (_LINE_ORDER.index(x[0]) if x[0] in _LINE_ORDER else 50, -abs(x[1])))
        out.append({
            "key": key,
            "label": _SECTION_LABEL[key],
            "total": sum((a for _, a in items), Decimal(0)),
            "lines": [{"label": label, "amount": amount} for label, amount in items],
        })
    return CashFlow(sections=out, net_change=net)
