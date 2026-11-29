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

from app.services.forecasting import Forecast, detect_anomalies, forecast_daily  # noqa: F401  (re-exported)

MIN_FORECAST_DAYS = 14        # history needed before we forecast at all
MIN_ACTIVE_DAYS = 7           # days with at least one sale
SEASONAL_DAYS = 28            # history needed to learn weekday patterns
Z_80 = 1.2816                 # 80% prediction interval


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

    exponent = int(d.get("currency_exponent", 2) or 0)

    def money(value: float) -> str:
        # The currency's usual way, always with thousands separators: RWF 1,500 / USD 1,500.00.
        return f"{currency} {value:,.{exponent}f}"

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
    def day_name(iso: str) -> str:
        try:
            return date.fromisoformat(iso).strftime("%a %d %b").replace(" 0", " ")
        except ValueError:
            return iso

    flags = d.get("anomalies") or []
    gaps = [a for a in flags if a.get("kind") == "no_sales"]
    if gaps:
        names = ", ".join(day_name(a["date"]) for a in gaps[-3:])
        more = f" and {len(gaps) - 3} more" if len(gaps) > 3 else ""
        insights.append({
            "tone": "warning",
            "title": f"No sales recorded on {names}{more}",
            "detail": "You usually trade on that day. If the shop was open, its sales may not be uploaded yet, so profit and the forecast are understated.",
        })
    for anomaly in [a for a in flags if a.get("kind") != "no_sales"][-2:]:
        expected = anomaly.get("expected")
        insights.append({
            "tone": "neutral",
            "title": f"Unusually {anomaly['direction']} revenue on {day_name(anomaly['date'])}",
            "detail": (f"{money(anomaly['value'])}, against about {money(expected)} on a normal day like it."
                       if expected else f"{money(anomaly['value'])} that day — far from your typical daily revenue."),
        })
    return insights
