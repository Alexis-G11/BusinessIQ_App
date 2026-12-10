from datetime import date, timedelta

from app.services.data_check import Facts, build_checks

TODAY = date(2026, 11, 30)


def _days(n, closed_sunday=True, gaps=()):
    out = {}
    for i in range(1, n + 1):
        d = TODAY - timedelta(days=i)
        if closed_sunday and d.weekday() == 6:
            continue
        if d in gaps:
            continue
        out[d] = 1000.0 + (i % 7) * 50
    return out


def keys(r, status):
    return {c["key"] for c in r["checks"] if c["status"] == status}


def test_new_shop_is_told_to_add_products_and_sales():
    r = build_checks(Facts(today=TODAY, revenue_by_day={}, product_count=0))
    assert {"products", "sales"} <= keys(r, "info") and r["to_fix"] == 0
    assert r["readiness"]["forecast_ready"] is False
    assert r["readiness"]["forecast_needs"] == 14


def test_clean_shop_has_nothing_to_fix():
    r = build_checks(Facts(today=TODAY, revenue_by_day=_days(60), product_count=40,
                           last_count=TODAY - timedelta(days=10), sale_count=300))
    assert r["to_fix"] == 0, r["checks"]
    assert r["readiness"]["forecast_ready"] and r["readiness"]["alerts_ready"] and r["readiness"]["patterns_ready"]


def test_missing_cost_and_negative_stock_are_named():
    r = build_checks(Facts(today=TODAY, revenue_by_day=_days(30), product_count=10,
                           no_cost=["Rice 25kg", "Sugar 1kg", "Milk", "Bread"], no_cost_count=6,
                           negative_stock=["Soap"], negative_stock_count=1, sale_count=50))
    fix = {c["key"]: c for c in r["checks"] if c["status"] == "fix"}
    assert "Rice 25kg, Sugar 1kg, Milk and 3 more" in fix["cost_price"]["detail"]
    assert "Soap" in fix["negative_stock"]["detail"]
    assert "stock_count" in keys(r, "info")


def test_unrecorded_trading_day_is_flagged_but_closed_sundays_are_not():
    gap = TODAY - timedelta(days=9)
    if gap.weekday() == 6:
        gap -= timedelta(days=1)
    r = build_checks(Facts(today=TODAY, revenue_by_day=_days(60, gaps={gap}), product_count=5,
                           last_count=TODAY, sale_count=200))
    fix = {c["key"]: c for c in r["checks"] if c["status"] == "fix"}
    assert fix["missing_days"]["count"] == 1
    assert gap.strftime("%d %b") in fix["missing_days"]["detail"]


def test_shop_that_stopped_recording_is_told():
    data = {d: v for d, v in _days(40).items() if (TODAY - d).days > 4}
    r = build_checks(Facts(today=TODAY, revenue_by_day=data, product_count=5, last_count=TODAY, sale_count=100))
    assert "sales" in keys(r, "fix")
