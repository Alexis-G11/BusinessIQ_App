from datetime import date, timedelta

from app.services.analytics import (
    build_insights,
    days_of_cover,
    detect_anomalies,
    forecast_daily,
    pct_change,
    suggested_reorder_quantity,
)

START = date(2026, 9, 7)  # a Monday


def weekly_series(weeks: int, weekday=100.0, weekend=300.0, growth=0.0):
    out = []
    for i in range(weeks * 7):
        base = weekend if (START + timedelta(days=i)).weekday() >= 5 else weekday
        out.append(base + growth * i)
    return out


def test_pct_change_handles_zero_base():
    assert pct_change(110, 100) == 10.0
    assert pct_change(5, 0) is None
    assert pct_change(-50, -100) == 50.0


def test_no_forecast_without_enough_history():
    assert forecast_daily([100.0] * 10, START) is None
    sparse = [0.0] * 20 + [50.0] * 3
    assert forecast_daily(sparse, START) is None


def test_forecast_learns_weekday_pattern():
    history = weekly_series(8)
    fc = forecast_daily(history, START, horizon=14)
    assert fc is not None
    assert "weekday" in fc.method
    by_day = {date.fromisoformat(p["date"]).weekday(): p["value"] for p in fc.points}
    assert by_day[5] > by_day[2] * 2  # Saturday well above Wednesday
    assert all(p["low"] <= p["value"] <= p["high"] for p in fc.points)
    assert fc.total_low <= fc.total <= fc.total_high
    # A stable pattern should beat (or match) the seasonal-naive baseline.
    assert fc.backtest_mae is not None and fc.backtest_mae <= fc.naive_mae + 1


def test_forecast_never_negative():
    falling = [max(0.0, 500 - 25 * i) + (5 if i % 3 else 0) for i in range(30)]
    fc = forecast_daily(falling, START)
    assert fc is not None
    assert all(p["value"] >= 0 and p["low"] >= 0 for p in fc.points)


def test_anomalies_flag_extreme_days_only():
    values = [100.0 + (i % 5) for i in range(30)]
    values[12] = 2000.0
    found = detect_anomalies(values, START)
    assert [a["date"] for a in found] == [(START + timedelta(days=12)).isoformat()]
    assert found[0]["direction"] == "high"


def test_stock_cover_and_reorder_suggestion():
    assert days_of_cover(10, 0) is None
    assert days_of_cover(10, 4) == 2.5
    assert suggested_reorder_quantity(stock=3, reorder_level=5, avg_daily_units=2) == 39  # 21 days * 2 - 3
    assert suggested_reorder_quantity(stock=3, reorder_level=10, avg_daily_units=0) == 17  # 2x reorder level


def test_insights_are_plain_and_specific():
    dashboard = {
        "currency": "RWF",
        "period_days": 30,
        "kpis": {
            "revenue": 1_000_000.0, "revenue_previous": 800_000.0, "revenue_change_pct": 25.0,
            "net_profit": -50_000.0, "net_margin_pct": -5.0,
        },
        "expense_breakdown": [{"name": "Rent Expense", "amount": 600_000.0}, {"name": "Utilities", "amount": 100_000.0}],
        "inventory": {"out_of_stock": 2, "stockout_risk": 1},
        "receivables_aging": {"0_30": 10.0, "31_60": 20_000.0, "61_90": 0, "over_90": 5_000.0},
        "forecast": None,
        "anomalies": [],
    }
    titles = [i["title"] for i in build_insights(dashboard)]
    assert "Revenue up 25%" in titles
    assert "Spending more than you earn" in titles
    assert any(t.startswith("Rent is 86%") for t in titles)
    assert "2 products out of stock" in titles
    assert "1 product may run out within 7 days" in titles
    assert any("owed for over 30 days" in t for t in titles)


def test_model_selection_never_loses_badly_to_last_week():
    import random
    rng = random.Random(3)
    # Steady weekly rhythm with noise: the weekday average should be chosen or Holt must do as well.
    history = [v * rng.uniform(0.85, 1.15) for v in weekly_series(10)]
    fc = forecast_daily(history, START)
    assert fc is not None and fc.backtest_mae is not None
    assert fc.backtest_mae <= fc.naive_mae
    assert all(p["low"] <= p["value"] <= p["high"] for p in fc.points)


def test_weekday_average_method_keeps_weekday_shape():
    history = weekly_series(6)
    fc = forecast_daily(history, START, horizon=14)
    by_day = {}
    for p in fc.points:
        by_day.setdefault(date.fromisoformat(p["date"]).weekday(), []).append(p["value"])
    assert min(by_day[6]) > max(by_day[1])


def test_one_off_spike_does_not_drag_the_forecast():
    from app.services.analytics import clean_history

    base = weekly_series(6)
    spiked = list(base)
    spiked[-10] = 100_000.0  # one wholesale order
    assert max(clean_history(spiked, START)) <= 900
    a = forecast_daily(base, START)
    b = forecast_daily(spiked, START)
    assert abs(a.total - b.total) / a.total < 0.10


def test_bad_values_never_break_the_model():
    from app.services.analytics import clean_history

    assert clean_history([float("nan"), -5.0, float("inf"), 10.0]) == [0.0, 0.0, 0.0, 10.0]


def test_data_quality_insights():
    d = {"currency": "USD", "period_days": 30, "kpis": {"revenue": 100.0, "revenue_previous": 100.0, "revenue_change_pct": 0, "net_profit": 10.0, "net_margin_pct": 10.0},
         "data_quality": {"revenue_share_without_cost_pct": 22.0, "products_missing_cost": 40, "products_priced_below_cost": 3}}
    titles = [i["title"] for i in build_insights(d)]
    assert "22% of sales have no cost price" in titles
    assert "3 products are priced below cost" in titles
