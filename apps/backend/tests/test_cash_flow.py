from decimal import Decimal as D

from app.services.accounting.cash_flow import EntryLine, build_cash_flow


def L(e, code, kind, name, dr=0, cr=0):
    return EntryLine(e, code, kind, name, D(dr), D(cr))


def section(flow, key):
    return next((s for s in flow.sections if s["key"] == key), None)


def test_direct_method_classification_and_totals():
    lines = [
        # cash sale 1,000 with cost 700 (stock movement cancels inside operating)
        L(1, "1000", "asset", "Cash", dr=1000), L(1, "4000", "revenue", "Sales Revenue", cr=1000),
        L(1, "5000", "cost_of_goods_sold", "Cost of Goods Sold", dr=700), L(1, "1200", "asset", "Inventory", cr=700),
        # rent paid from bank
        L(2, "6000", "expense", "Rent Expense", dr=300), L(2, "1010", "asset", "Bank", cr=300),
        # supplier paid 400 for an earlier credit purchase
        L(3, "2000", "liability", "Accounts Payable", dr=400), L(3, "1010", "asset", "Bank", cr=400),
        # owner puts in 5,000
        L(4, "1010", "asset", "Bank", dr=5000), L(4, "3000", "equity", "Owner Capital", cr=5000),
        # moving cash to the bank is not a cash flow
        L(5, "1010", "asset", "Bank", dr=200), L(5, "1000", "asset", "Cash", cr=200),
        # no cash involved: ignored
        L(6, "1200", "asset", "Inventory", dr=900), L(6, "2000", "liability", "Accounts Payable", cr=900),
        # a laptop bought for the shop
        L(7, "1500", "asset", "Equipment", dr=800), L(7, "1000", "asset", "Cash", cr=800),
    ]
    flow = build_cash_flow(lines)
    op = {l["label"]: l["amount"] for l in section(flow, "operating")["lines"]}
    assert op == {"Received from customers": D(1000), "Paid to suppliers for stock": D(-400), "Paid for rent": D(-300)}
    assert section(flow, "financing")["total"] == D(5000)
    assert section(flow, "investing")["lines"] == [{"label": "Equipment", "amount": D(-800)}]
    assert flow.net_change == D(1000 - 300 - 400 + 5000 - 800)
    assert sum(s["total"] for s in flow.sections) == flow.net_change
