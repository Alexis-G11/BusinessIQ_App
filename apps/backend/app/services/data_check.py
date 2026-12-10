"""Data check: find the record-keeping mistakes that make a shop's numbers wrong.

The engine's figures are only as good as what the shop enters. This module looks
at the shop's own records and lists what to fix, in plain words, with the page
that fixes it. It never changes data.

`build_checks` is pure (plain values in, checks out) so it can be tested without
a database; the router gathers the values.
"""
from dataclasses import dataclass, field
from datetime import date, timedelta

from app.services.forecasting import MIN_FORECAST_DAYS, profile

ALERTS_READY_DAYS = 28      # weekday-aware unusual-day alerts need about four weeks
SEASON_READY_DAYS = 56      # salary-day patterns need about two months
COUNT_EVERY_DAYS = 35       # a full stock count at least once a month
QUIET_DAYS = 2              # no sales recorded for this many open days: probably not entered


@dataclass
class Facts:
    today: date
    revenue_by_day: dict[date, float]          # last 90 days, complete and partial
    product_count: int
    no_cost: list[str] = field(default_factory=list)          # active products with no cost price
    no_cost_count: int = 0
    below_cost: list[str] = field(default_factory=list)       # selling price under cost price
    below_cost_count: int = 0
    negative_stock: list[str] = field(default_factory=list)   # more sold than was ever in stock
    negative_stock_count: int = 0
    last_count: date | None = None                            # last stock count (adjustment)
    sale_count: int = 0


def _names(items: list[str], total: int) -> str:
    shown = ", ".join(items[:3])
    more = total - min(total, 3)
    return f"{shown} and {more} more" if more > 0 else shown


def _n(count: int, one: str, many: str) -> str:
    return f"{count} {one if count == 1 else many}"


def _check(key, status, title, detail, action_label=None, route=None, count=None):
    return {"key": key, "status": status, "title": title, "detail": detail,
            "action": {"label": action_label, "route": route} if route else None, "count": count}


def build_checks(f: Facts) -> dict:
    checks: list[dict] = []

    # 1. Products
    if f.product_count == 0:
        # A first step, not a mistake in the records: shown in the guide, not counted as "to fix".
        checks.append(_check("products", "info", "First step: add your products",
                             "Nothing can be counted until your products are in. Add them one by one or upload your price list.",
                             "Add products", "/(app)/products/new"))
    else:
        checks.append(_check("products", "ok", f"{f.product_count} products added",
                             "Keep this list complete: every item you sell should be here."))

    # 2. Cost prices: without them profit is overstated.
    if f.no_cost_count:
        checks.append(_check("cost_price", "fix", _n(f.no_cost_count, "product has", "products have") + " no cost price",
                             f"Profit counts these as free stock, so your profit looks higher than it is. "
                             f"Enter what you pay the supplier for {_names(f.no_cost, f.no_cost_count)}.",
                             "Fix cost prices", "/(app)/products", f.no_cost_count))
    elif f.product_count:
        checks.append(_check("cost_price", "ok", "Every product has a cost price",
                             "Profit is worked out from these, so update them when supplier prices change."))

    if f.below_cost_count:
        checks.append(_check("below_cost", "fix", _n(f.below_cost_count, "product sells", "products sell") + " for less than it costs" if f.below_cost_count == 1 else _n(f.below_cost_count, "product sells", "products sell") + " for less than they cost",
                             f"Check the selling and cost price of {_names(f.below_cost, f.below_cost_count)}. "
                             "If it is a typing mistake, correct it; if it is on purpose, you lose money on each one.",
                             "Check prices", "/(app)/products", f.below_cost_count))

    # 3. Stock
    if f.negative_stock_count:
        checks.append(_check("negative_stock", "fix", _n(f.negative_stock_count, "product shows", "products show") + " stock below zero",
                             f"More was sold than was ever recorded coming in for {_names(f.negative_stock, f.negative_stock_count)}. "
                             "Usually the opening stock was not entered or a purchase was missed. Count them and enter the real number.",
                             "Count stock", "/(app)/inventory", f.negative_stock_count))
    if f.product_count:
        if f.last_count is None:
            checks.append(_check("stock_count", "info", "You have not counted your stock in the app yet",
                                 "Count what is on your shelves once a month and enter it with Count stock. "
                                 "It corrects theft, breakage and mistakes, so stock alerts stay right.",
                                 "Count stock", "/(app)/inventory"))
        elif (f.today - f.last_count).days > COUNT_EVERY_DAYS:
            checks.append(_check("stock_count", "info", f"Last stock count was {(f.today - f.last_count).days} days ago",
                                 "Count your shelves once a month so stock levels and alerts stay right.",
                                 "Count stock", "/(app)/inventory"))
        else:
            checks.append(_check("stock_count", "ok", "Stock counted this month",
                                 "Keep counting once a month."))

    # 4. Sales recording
    start = f.today - timedelta(days=89)
    series = [float(f.revenue_by_day.get(start + timedelta(days=i), 0) or 0) for i in range(90)]
    complete = series[:-1]                          # today is still being recorded
    first = next((i for i, v in enumerate(complete) if v > 0), None)
    recorded_days = sum(1 for v in complete if v > 0)
    span = (len(complete) - first) if first is not None else 0

    missing: list[str] = []
    quiet = False
    if first is not None:
        hist = complete[first:]
        pr = profile(hist, start + timedelta(days=first))
        missing = [(start + timedelta(days=first + i)).isoformat() for i in pr.missing if first + i >= len(complete) - 30]
        # Recent open days with nothing recorded.
        open_recent = [i for i in range(len(hist) - 1, max(-1, len(hist) - 8), -1)
                       if (start + timedelta(days=first + i)).weekday() not in pr.closed]
        quiet = len(open_recent) >= QUIET_DAYS and all(hist[i] == 0 for i in open_recent[:QUIET_DAYS])

    if f.sale_count == 0:
        checks.append(_check("sales", "info", "Next step: record your first sale",
                             "Record every sale, or the day's totals, every day you open. Nothing else works without this.",
                             "Record sales", "/(app)/sales/daily"))
    elif quiet:
        checks.append(_check("sales", "fix", "No sales recorded in the last few open days",
                             "If you wrote sales on paper, enter them now with the right date. Days left empty make "
                             "your totals too low and the forecast wrong.", "Enter day totals", "/(app)/sales/daily"))
    if missing:
        days_txt = ", ".join(date.fromisoformat(d).strftime("%a %d %b") for d in missing[-4:])
        checks.append(_check("missing_days", "fix", _n(len(missing), "usual trading day has", "usual trading days have") + " no sales",
                             f"These days are normally open for you but have nothing recorded: {days_txt}. "
                             "If you traded, enter the totals with that date. If you were closed, you can ignore this.",
                             "Enter day totals", "/(app)/sales/daily", len(missing)))
    elif f.sale_count and not quiet:
        checks.append(_check("sales", "ok", "Sales are recorded every open day", "Keep entering them daily."))

    readiness = {
        "recorded_days": recorded_days,
        "span_days": span,
        "forecast_ready": recorded_days >= MIN_FORECAST_DAYS,
        "alerts_ready": span >= ALERTS_READY_DAYS,
        "patterns_ready": span >= SEASON_READY_DAYS,
        "forecast_needs": max(0, MIN_FORECAST_DAYS - recorded_days),
        "alerts_needs": max(0, ALERTS_READY_DAYS - span),
        "patterns_needs": max(0, SEASON_READY_DAYS - span),
    }
    to_fix = sum(1 for c in checks if c["status"] == "fix")
    return {"checks": checks, "to_fix": to_fix, "readiness": readiness, "as_of": f.today.isoformat()}
