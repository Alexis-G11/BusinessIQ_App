"""Pure analytics: forecasting, comparisons, stock cover and plain-language insights.

Nothing here touches the database, so every rule is unit-tested. Outputs are
labelled: `actual` figures come from the books, `forecast` figures are model
estimates with an uncertainty range, and `insight` text is a calculation the
owner can verify.
"""
from __future__ import annotations

import math
import statistics
from dataclasses import dataclass
from datetime import date, timedelta

MIN_FORECAST_DAYS = 14        # history needed before we forecast at all
MIN_ACTIVE_DAYS = 7           # days with at least one sale
SEASONAL_DAYS = 28            # history needed to learn weekday patterns
Z_80 = 1.2816                 # 80% prediction interval


@dataclass(frozen=True)
class Forecast:
    method: str
    horizon_days: int
    points: list[dict]          # {date, value, low, high}
    total: float
    total_low: float
    total_high: float
    backtest_mae: float | None
    naive_mae: float | None
    history_days: int


def pct_change(current: float, previous: float) -> float | None:
    """Percentage change, or None when there is no meaningful base."""
    if previous == 0:
        return None
    return round((current - previous) / abs(previous) * 100, 1)


def safe_ratio(numerator: float, denominator: float) -> float | None:
    if denominator == 0:
        return None
    return round(numerator / denominator * 100, 1)


def clean_history(values: list[float], start: date | None = None) -> list[float]:
    """Make a daily series safe to model.

    * Non-numbers, infinities and negatives (refund-heavy days) become 0.
    * One-off spikes (a wholesale order, a data-entry slip) are capped so a single
      day cannot drag the forecast: at 3× the median of the same weekday when
      there is enough history, otherwise at the Q3 + 3×IQR fence of active days.
      Actual figures shown elsewhere are never altered; only the model input is.
    """
    clean = [v if isinstance(v, (int, float)) and math.isfinite(v) and v > 0 else 0.0 for v in values]
    active = sorted(v for v in clean if v > 0)
    if len(active) < 8:
        return clean
    q1 = active[len(active) // 4]
    q3 = active[(3 * len(active)) // 4]
    global_cap = q3 + 3 * max(q3 - q1, q3 * 0.1)
    caps = [global_cap] * 7
    if start is not None:
        for weekday in range(7):
            same = sorted(
                v for i, v in enumerate(clean)
                if v > 0 and (start + timedelta(days=i)).weekday() == weekday
            )
            if len(same) >= 4:
                caps[weekday] = min(global_cap, 3 * same[len(same) // 2])
        return [min(v, caps[(start + timedelta(days=i)).weekday()]) for i, v in enumerate(clean)]
    return [min(v, global_cap) for v in clean]


def _weekday_factors(history: list[float], start: date) -> list[float]:
    """Average level per weekday relative to the overall mean (1.0 = normal day)."""
    overall = statistics.fmean(history) if history else 0
    if overall <= 0:
        return [1.0] * 7
    buckets: list[list[float]] = [[] for _ in range(7)]
    for offset, value in enumerate(history):
        buckets[(start + timedelta(days=offset)).weekday()].append(value)
    factors = []
    for values in buckets:
        factor = (statistics.fmean(values) / overall) if values else 1.0
        factors.append(min(max(factor, 0.05), 5.0))
    return factors


def _holt(series: list[float], alpha: float, beta: float, phi: float = 0.9):
    """Damped-trend Holt smoothing. Returns (level, trend, one-step errors)."""
    level = series[0]
    trend = (series[min(len(series) - 1, 6)] - series[0]) / max(1, min(len(series) - 1, 6))
    errors = []
    for value in series[1:]:
        predicted = level + phi * trend
        errors.append(value - predicted)
        new_level = alpha * value + (1 - alpha) * predicted
        trend = beta * (new_level - level) + (1 - beta) * phi * trend
        level = new_level
    return level, trend, errors


def _fit(series: list[float]):
    best = None
    for alpha in (0.1, 0.2, 0.3, 0.5, 0.7):
        for beta in (0.0, 0.05, 0.1, 0.2):
            level, trend, errors = _holt(series, alpha, beta)
            sse = sum(e * e for e in errors[3:]) if len(errors) > 3 else sum(e * e for e in errors)
            if best is None or sse < best[0]:
                best = (sse, alpha, beta, level, trend, errors)
    return best


def _project(level: float, trend: float, steps: int, phi: float = 0.9) -> list[float]:
    out = []
    damp = 0.0
    for h in range(1, steps + 1):
        damp += phi ** h
        out.append(level + damp * trend)
    return out


def forecast_daily(history: list[float], history_start: date, horizon: int = 14) -> Forecast | None:
    """Forecast daily totals with weekday seasonality and damped trend.

    Returns None when there is not enough history; callers must then show a
    data-sufficiency message instead of a number.
    """
    if len(history) < MIN_FORECAST_DAYS or sum(1 for v in history if v > 0) < MIN_ACTIVE_DAYS:
        return None
    history = clean_history(history, history_start)

    seasonal = len(history) >= SEASONAL_DAYS
    factors = _weekday_factors(history, history_start) if seasonal else [1.0] * 7

    def deseason(values: list[float], start: date) -> list[float]:
        return [v / factors[(start + timedelta(days=i)).weekday()] for i, v in enumerate(values)]

    def holt_predict(train: list[float], start: date, steps: int):
        fitted = _fit(deseason(train, start))
        first = start + timedelta(days=len(train))
        preds = [max(0.0, v * factors[(first + timedelta(days=i)).weekday()]) for i, v in enumerate(_project(fitted[3], fitted[4], steps))]
        return preds, fitted[5]

    def weekday_avg_predict(train: list[float], start: date, steps: int):
        """Average of the same weekday over the last four weeks (robust for steady shops)."""
        first = start + timedelta(days=len(train))
        preds = []
        for i in range(steps):
            same = [train[len(train) - 7 * w + (i % 7)] for w in range(1, 5) if len(train) - 7 * w + (i % 7) >= 0 and len(train) - 7 * w + (i % 7) < len(train)]
            preds.append(statistics.fmean(same) if same else statistics.fmean(train[-7:]))
        return preds, []

    # Backtest: hold out the last 7 days; keep whichever method predicted them best,
    # and report the seasonal-naive baseline (same day last week) for comparison.
    backtest_mae = naive_mae = None
    chosen = "holt"
    if len(history) >= MIN_FORECAST_DAYS + 7:
        train, test = history[:-7], history[-7:]
        holt_preds, _ = holt_predict(train, history_start, 7)
        holt_mae = statistics.fmean(abs(a - p) for a, p in zip(test, holt_preds))
        naive_mae = round(statistics.fmean(abs(a - p) for a, p in zip(test, train[-7:])), 2)
        backtest_mae = round(holt_mae, 2)
        if seasonal:
            avg_preds, _ = weekday_avg_predict(train, history_start, 7)
            avg_mae = statistics.fmean(abs(a - p) for a, p in zip(test, avg_preds))
            if avg_mae < holt_mae:
                chosen = "weekday_avg"
                backtest_mae = round(avg_mae, 2)
                residual_errors = [a - p for a, p in zip(test, avg_preds)]
        if naive_mae < backtest_mae:
            chosen = "last_week"
            backtest_mae = naive_mae
            residual_errors = [a - p for a, p in zip(test, train[-7:])]

    if chosen == "holt":
        base_preds, errors = holt_predict(history, history_start, horizon)
        sigma = statistics.pstdev(errors[3:]) if len(errors) > 4 else (statistics.pstdev(errors) if len(errors) > 1 else 0.0)
        method = "Holt damped trend + weekday pattern" if seasonal else "Holt damped trend"
    elif chosen == "weekday_avg":
        base_preds, _ = weekday_avg_predict(history, history_start, horizon)
        sigma = math.sqrt(statistics.fmean(e * e for e in residual_errors))
        method = "Same-weekday average of the last 4 weeks"
    else:
        base_preds = [history[-7 + (i % 7)] for i in range(horizon)]
        sigma = math.sqrt(statistics.fmean(e * e for e in residual_errors))
        method = "Same day last week"

    start = history_start + timedelta(days=len(history))
    points = []
    for step, value in enumerate(base_preds, start=1):
        day = start + timedelta(days=step - 1)
        spread = Z_80 * sigma * math.sqrt(step if chosen == "holt" else 1 + (step - 1) / 7)
        points.append({
            "date": day.isoformat(),
            "value": round(value, 2),
            "low": round(max(0.0, value - spread), 2),
            "high": round(value + spread, 2),
        })
    total = sum(p["value"] for p in points)
    # Conservative range for the total: daily errors are treated as fully correlated.
    return Forecast(
        method=method,
        horizon_days=horizon,
        points=points,
        total=round(total, 2),
        total_low=round(sum(p["low"] for p in points), 2),
        total_high=round(sum(p["high"] for p in points), 2),
        backtest_mae=backtest_mae,
        naive_mae=naive_mae,
        history_days=len(history),
    )


def detect_anomalies(values: list[float], start: date, threshold: float = 3.5) -> list[dict]:
    """Days far from typical (robust z-score on median absolute deviation)."""
    active = [v for v in values if v > 0]
    if len(active) < 10:
        return []
    median = statistics.median(values)
    mad = statistics.median(abs(v - median) for v in values)
    if mad == 0:
        return []
    out = []
    for i, value in enumerate(values):
        score = 0.6745 * (value - median) / mad
        if abs(score) >= threshold:
            out.append({
                "date": (start + timedelta(days=i)).isoformat(),
                "value": round(value, 2),
                "direction": "high" if score > 0 else "low",
            })
    return out


def days_of_cover(stock: int, avg_daily_units: float) -> float | None:
    if avg_daily_units <= 0:
        return None
    return round(stock / avg_daily_units, 1)


def suggested_reorder_quantity(stock: int, reorder_level: int, avg_daily_units: float, cover_days: int = 21) -> int:
    """Enough to cover `cover_days` of demand, and never below twice the reorder level."""
    target = max(reorder_level * 2, math.ceil(avg_daily_units * cover_days))
    return max(0, target - stock)


def build_insights(d: dict) -> list[dict]:
    """Plain-language, verifiable observations from the dashboard figures."""
    insights: list[dict] = []
    currency = d.get("currency", "")
    days = d.get("period_days", 30)

    def money(value: float) -> str:
        return f"{currency} {value:,.0f}" if abs(value) >= 100 else f"{currency} {value:,.2f}"

    k = d["kpis"]
    change = k.get("revenue_change_pct")
    if change is not None and abs(change) >= 5:
        insights.append({
            "tone": "positive" if change > 0 else "warning",
            "title": f"Revenue {'up' if change > 0 else 'down'} {abs(change):.0f}%",
            "detail": f"{money(k['revenue'])} in the last {days} days versus {money(k['revenue_previous'])} in the {days} days before.",
        })
    if k["revenue"] > 0 and k["net_profit"] < 0:
        insights.append({
            "tone": "critical",
            "title": "Spending more than you earn",
            "detail": f"Costs exceeded revenue by {money(-k['net_profit'])} over the last {days} days.",
        })
    elif k.get("net_margin_pct") is not None and k["revenue"] > 0:
        insights.append({
            "tone": "neutral",
            "title": f"Net margin {k['net_margin_pct']:.0f}%",
            "detail": f"You kept {money(k['net_profit'])} of every {money(k['revenue'])} earned this period.",
        })

    expenses = d.get("expense_breakdown") or []
    total_exp = sum(e["amount"] for e in expenses)
    if expenses and total_exp > 0:
        top = expenses[0]
        label = top["name"].removesuffix(" Expense").strip() or top["name"]
        share = top["amount"] / total_exp * 100
        if share >= 35:
            insights.append({
                "tone": "warning",
                "title": f"{label} is {share:.0f}% of expenses",
                "detail": f"{money(top['amount'])} of the {money(total_exp)} you spent this period went to {label.lower()}.",
            })

    inv = d.get("inventory") or {}
    if inv.get("out_of_stock", 0) > 0:
        insights.append({
            "tone": "critical",
            "title": f"{inv['out_of_stock']} product{'s' if inv['out_of_stock'] != 1 else ''} out of stock",
            "detail": "Customers can't buy these right now. Reorder them from Inventory → Alerts.",
        })
    risk = inv.get("stockout_risk", 0)
    if risk:
        insights.append({
            "tone": "warning",
            "title": f"{risk} product{'s' if risk != 1 else ''} may run out within 7 days",
            "detail": "Based on the last 30 days of sales. See suggested reorder quantities in Alerts.",
        })

    aging = d.get("receivables_aging") or {}
    overdue = sum(aging.get(b, 0) for b in ("31_60", "61_90", "over_90"))
    if overdue > 0:
        insights.append({
            "tone": "warning",
            "title": f"{money(overdue)} owed for over 30 days",
            "detail": "Follow up with these customers; older debts are harder to collect.",
        })

    dq = d.get("data_quality") or {}
    share = dq.get("revenue_share_without_cost_pct") or 0
    if share >= 5:
        insights.append({
            "tone": "warning",
            "title": f"{share:.0f}% of sales have no cost price",
            "detail": "Profit looks higher than it really is. Add cost prices to those products (Products → edit, or re-import).",
        })
    elif dq.get("products_missing_cost"):
        n = dq["products_missing_cost"]
        insights.append({
            "tone": "neutral",
            "title": f"{n} product{'s' if n != 1 else ''} without a cost price",
            "detail": "Add cost prices so gross profit stays accurate when these products sell.",
        })
    if dq.get("products_priced_below_cost"):
        n = dq["products_priced_below_cost"]
        insights.append({
            "tone": "warning",
            "title": f"{n} product{'s are' if n != 1 else ' is'} priced below cost",
            "detail": "Every sale of these loses money. Check the selling and cost prices.",
        })

    fc = d.get("forecast")
    if fc:
        insights.append({
            "tone": "neutral",
            "title": f"Next {fc['horizon_days']} days: about {money(fc['total'])} in revenue",
            "detail": f"Forecast range {money(fc['total_low'])} to {money(fc['total_high'])} (80% likely), from {fc['history_days']} days of history.",
        })
    for anomaly in (d.get("anomalies") or [])[:2]:
        insights.append({
            "tone": "neutral",
            "title": f"Unusually {anomaly['direction']} revenue on {anomaly['date']}",
            "detail": f"{money(anomaly['value'])} that day — far from your typical daily revenue.",
        })
    return insights
