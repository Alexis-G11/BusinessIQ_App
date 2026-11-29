"""Regression tests for the failure modes found in the engine stress test (docs/ENGINE_AUDIT.md)."""
import random
from datetime import date, timedelta

from app.services.forecasting import detect_anomalies, forecast_daily, profile

START = date(2026, 6, 1)  # a Monday


def shop(days=90, seed=1, closed_sunday=False, payday=False, base=1000.0, noise=0.1):
    rnd = random.Random(seed)
    week = [0.95, 0.8, 1.05, 1.0, 1.1, 1.35, 0.75]
    out = []
    for i in range(days):
        d = START + timedelta(days=i)
        lvl = base * week[d.weekday()]
        if closed_sunday and d.weekday() == 6:
            out.append(0.0)
            continue
        if payday and (d.day >= 26 or d.day <= 2):
            lvl *= 1.6
        out.append(max(0.0, rnd.gauss(lvl, lvl * noise)))
    return out


def test_closed_weekday_is_forecast_as_zero_and_does_not_drag_the_level():
    h = shop(closed_sunday=True)
    fc = forecast_daily(h, START)
    assert fc is not None and 6 in fc.closed_weekdays
    for p in fc.points:
        if date.fromisoformat(p["date"]).weekday() == 6:
            assert p["value"] == 0 and p["high"] == 0
    open_days = [p["value"] for p in fc.points if date.fromisoformat(p["date"]).weekday() != 6]
    # Mean open-day forecast stays near the true open-day level (~1000), not 6/7 of it.
    assert 880 < sum(open_days) / len(open_days) < 1150


def test_missed_uploads_are_reported_and_ignored_by_the_model():
    h = shop()
    gaps = [40, 41, 75]
    for g in gaps:
        h[g] = 0.0
    fc = forecast_daily(h, START)
    assert set(fc.missing_days) == {(START + timedelta(days=g)).isoformat() for g in gaps}
    clean = forecast_daily(shop(), START)
    assert abs(fc.total - clean.total) / clean.total < 0.06


def test_salary_days_are_learned_when_they_repeat():
    h = shop(days=120, payday=True)
    pr = profile(h, START)
    assert pr.phase[0] > 1.3  # month-end days
    plain = profile(shop(days=120), START)
    assert plain.phase == [1.0, 1.0, 1.0, 1.0]  # no effect invented where there is none


def test_skip_starts_the_forecast_after_today():
    h = shop()
    fc = forecast_daily(h, START, horizon=14, skip=1)
    assert fc.today_expected["date"] == (START + timedelta(days=90)).isoformat()
    assert fc.points[0]["date"] == (START + timedelta(days=91)).isoformat()
    assert len(fc.points) == 14


def test_ranges_are_ordered_and_totals_consistent():
    fc = forecast_daily(shop(noise=0.3), START)
    for p in fc.points:
        assert 0 <= p["low"] <= p["value"] <= p["high"]
    assert fc.total_low <= fc.total <= fc.total_high
    assert abs(fc.total - sum(p["value"] for p in fc.points)) < 0.05


def test_eighty_percent_range_covers_about_eighty_percent():
    inside = n = 0
    for seed in range(12):
        s = shop(days=130, seed=seed, noise=0.2)
        fc = forecast_daily(s[:90], START)
        truth = s[90:104]
        inside += sum(p["low"] <= a <= p["high"] for p, a in zip(fc.points, truth))
        n += len(truth)
    assert 0.65 <= inside / n <= 0.95


def test_unusual_days_respect_the_weekday_pattern():
    h = shop(days=90)
    # Saturdays are 35% above average by design: never flagged as unusual.
    assert detect_anomalies(h[60:], START + timedelta(days=60), history=h[:60], history_start=START) == []
    h2 = list(h)
    h2[70] *= 3
    flags = detect_anomalies(h2[60:], START + timedelta(days=60), history=h2[:60], history_start=START)
    assert [f["date"] for f in flags] == [(START + timedelta(days=70)).isoformat()]
    assert flags[0]["kind"] == "high" and flags[0]["expected"] > 0


def test_closed_days_are_not_unusual_but_missing_trading_days_are():
    h = shop(days=90, closed_sunday=True)
    h[80] = 0.0 if (START + timedelta(days=80)).weekday() != 6 else h[80]
    flags = detect_anomalies(h[60:], START + timedelta(days=60), history=h[:60], history_start=START)
    kinds = {f["date"]: f["kind"] for f in flags}
    assert kinds == {(START + timedelta(days=80)).isoformat(): "no_sales"}


def test_routine_big_orders_are_not_reported_every_time():
    rnd = random.Random(3)
    h = [1000 * (rnd.uniform(3, 6) if rnd.random() < 0.2 else rnd.uniform(0.8, 1.2)) for _ in range(90)]
    flags = detect_anomalies(h[60:], START + timedelta(days=60), history=h[:60], history_start=START)
    assert sum(1 for f in flags if f["kind"] == "high") == 0
