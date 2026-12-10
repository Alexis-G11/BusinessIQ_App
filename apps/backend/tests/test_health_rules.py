from app.services import health_rules as R

money = lambda v: f"RWF {v:,.0f}"


def P(rev, cogs, exp, days=30, other=0):
    return R.Period(rev, cogs, exp, other, days, days_since_sale=0 if days else None)


def test_spending_more_than_earning_is_never_good():
    f = R.profitability(P(1000, 700, 400), P(1000, 700, 200), P(3000, 2100, 900), [], None, None, money)
    assert f.status == "critical" and "spent more than you earned" in f.headline


def test_no_universal_threshold_an_8_percent_steady_business_is_good():
    cur, prev = P(10000, 6000, 3200), P(10000, 6000, 3200)  # 8% net margin, unchanged
    f = R.profitability(cur, prev, P(30000, 18000, 9600), [], None, None, money)
    assert f.status == "good" and "8.0%" in f.headline


def test_profitable_but_deteriorating_names_the_causes():
    # The document's example: 8% margin, sales +12%, running costs +24%, gross margin down.
    prev = P(10000, 6000, 2500)            # GM 40%, opex 2,500
    cur = P(11200, 7000, 3100)             # sales +12%, opex +24%, GM 37.5%
    contributors = [("Transport", 900, 400), ("Rent", 1000, 1000), ("Salaries", 1200, 1100)]
    f = R.profitability(cur, prev, P(30000, 19000, 8000), contributors, None, None, money)
    assert f.status == "moderate" and "getting worse" in f.headline
    text = " ".join(f.why)
    assert "Sales rose 12.0%" in text and "Running costs rose 24.0%" in text
    assert "Gross margin fell 2.5 points" in text and "Transport (+RWF 500)" in text
    assert f.actions


def test_owner_target_decides_good_or_excellent():
    cur = P(10000, 6000, 1500)  # 25% net
    assert R.profitability(cur, cur, cur, [], 30, None, money).status == "moderate"
    assert R.profitability(cur, cur, cur, [], 20, None, money).status == "excellent"
    assert R.profitability(cur, cur, cur, [], 10, None, money).status == "excellent"
    assert R.profitability(cur, cur, cur, [], 24, None, money).status == "good"


def test_not_enough_records():
    f = R.profitability(P(500, 300, 100, days=3), P(0, 0, 0, 0), P(500, 300, 100, 3), [], None, None, money)
    assert f.status == "insufficient"


def C(cash, due_7, out_30, collect_7=0, net_90=1, overdue=0):
    return R.CashFacts(cash, True, due_7, due_7, overdue, collect_7, out_30, out_30 * 1.1, out_30, out_30, net_90, 60)


def test_positive_cash_that_cannot_cover_this_weeks_bills_is_critical():
    f = R.cash_position(C(cash=5000, due_7=8000, out_30=3000, collect_7=4000), 30, money)
    assert f.status == "critical" and "short by RWF 3,000" in " ".join(f.why)
    assert any("not cash yet" == x.get("note") for x in f.facts)  # collections are never counted as cash


def test_cash_cushion_levels():
    daily = 30000 / 30  # 1,000 a day
    assert R.cash_position(C(5000, 0, 30000), 30, money).status == "weak"        # 5 days
    assert R.cash_position(C(20000, 0, 30000), 30, money).status == "moderate"   # 20 days
    assert R.cash_position(C(40000, 0, 30000, net_90=-1), 30, money).status == "good"
    assert R.cash_position(C(40000, 0, 30000, net_90=5), 30, money).status == "strong"
    assert R.cash_position(C(40000, 0, 30000), 60, money).status == "moderate"   # owner wants 60 days
    assert daily == 1000


def test_a_critical_area_is_never_hidden_by_good_ones():
    good = R.Finding("profitability", "Profit", "excellent", "Great profit")
    cash = R.Finding("cash", "Cash", "critical", "Cash is less than bills due this week.")
    o = R.overall([good, cash, R.Finding("sales", "Sales", "improving", ""), R.Finding("debts", "Money owed", "good", "")])
    assert o["status"] == "critical" and "Cash is less" in o["headline"]


def test_overall_insufficient_and_moderate():
    assert R.overall([R.Finding("a", "A", "insufficient", "")])["status"] == "insufficient"
    o = R.overall([R.Finding("a", "Profit", "good", ""), R.Finding("b", "Stock", "moderate", ""), R.Finding("c", "Sales", "insufficient", "")])
    assert o["status"] == "moderate" and "stock" in o["headline"] and "sales" in o["why"][1]


def test_change_pct_handles_zero_and_negative_bases():
    assert R.change_pct(100, 0) is None and R.change_pct(100, -50) is None
    assert R.change_pct(150, 100) == 50.0


def test_sales_trends():
    weekly = [100, 105, 98, 102]
    assert R.sales_performance(1100, 1000, 50, 45, weekly, 0, 0, 1100, 90, money).status == "improving"
    assert R.sales_performance(900, 1000, 50, 45, weekly, 0, 0, 900, 90, money).status == "declining"
    assert R.sales_performance(1020, 1000, 50, 45, weekly, 0, 0, 1020, 90, money).status == "stable"
    assert R.sales_performance(1020, 1000, 50, 45, [10, 200, 5, 190], 0, 0, 1020, 90, money).status == "volatile"
    assert R.sales_performance(500, 0, 5, 0, [], 0, 0, 500, 10, money).status == "insufficient"


def test_debts_and_stock():
    assert R.debts(0, 0, {}, 0, 0, 0, 100, 0, 0, 0, money).status == "good"
    assert R.debts(1000, 0, {}, 500, 600, 0, 100, 0, 0, 0, money).status == "critical"
    assert R.debts(1000, 600, {"1–30 days": 600}, 0, 0, 0, 100, 0, 0, 5, money).status == "weak"
    assert R.inventory(10, ["Rice"], 1, 0, 0, 0, 0, 100, 50, money).status == "critical"
    assert R.inventory(10, [], 0, 0, 2, 0, 0, 100, 50, money).status == "weak"
    assert R.inventory(10, [], 0, 0, 0, 0, 0, 100, 50, money).status == "good"
    assert R.days_text(6587) == "more than a year" and R.days_text(90) == "about 3 months"


def test_a_week_without_sales_never_shows_an_old_margin_as_good():
    money = lambda v: f"RWF {v:,.0f}"
    cur = R.Period(1_000_000, 600_000, 198_000, 0, 20, days_since_sale=7, window="11 Nov to 10 Dec 2026")
    f = R.profitability(cur, cur, cur, [], None, None, money)
    assert f.status == "insufficient"
    assert "No recent sales" in f.headline and any("7 days ago" in w for w in f.why)
    s = R.sales_performance(1_000_000, 900_000, 50, 40, [1.0] * 8, 0, 0, 1_000_000, 60, money, days_since_sale=7)
    assert s.status == "insufficient"
