"""Daily revenue forecasting and unusual-day detection, built for small-shop data.

Design rules, each one from a failure seen in the stress test (docs/ENGINE_AUDIT.md):

* The last day the dashboard has is usually TODAY, and today is only part
  recorded. Callers pass complete days only; the forecast starts the next day.
* Shops close on fixed weekdays. A weekday that is mostly zero is "closed": it is
  forecast as 0 and kept out of model fitting, so it cannot drag the level down.
* A zero on a day the shop normally trades is far more likely a missed upload
  than a real zero. Those days are kept out of fitting and reported, never
  silently treated as "no sales".
* Weekday pattern and month position (salary days) are learned from the recent
  past, and only kept when the data shows them clearly.
* No single model wins everywhere. Three candidates are backtested on three
  rolling weeks and the most accurate one is used; the forecast range comes
  from the same backtest errors, so an 80% range means about 80%.
"""
from __future__ import annotations

import math
import statistics
from dataclasses import dataclass, field
from datetime import date, timedelta

MIN_FORECAST_DAYS = 14
MIN_ACTIVE_DAYS = 7
Z_80 = 1.2816

CLOSED_SHARE = 0.7      # a weekday with this share of zero days is a closing day
OPEN_SHARE = 0.8        # a weekday active this often: a zero there is a likely missed upload
PHASES = ((26, 31), (1, 2), (3, 9), (10, 20), (21, 25))  # month-end salary days first


def _phase(d: date) -> int:
    if d.day >= 26 or d.day <= 2:
        return 0
    if d.day <= 9:
        return 1
    if d.day <= 20:
        return 2
    return 3


@dataclass(frozen=True)
class Forecast:
    method: str
    horizon_days: int
    points: list[dict]
    total: float
    total_low: float
    total_high: float
    backtest_mae: float | None
    naive_mae: float | None
    history_days: int
    missing_days: list[str] = field(default_factory=list)
    closed_weekdays: list[int] = field(default_factory=list)
    today_expected: dict | None = None


@dataclass
class _Profile:
    values: list[float | None]   # None = closed or probably missing; excluded from fitting
    closed: set[int]
    missing: list[int]
    weekday: list[float]
    phase: list[float]


def _sanitize(values: list[float]) -> list[float]:
    return [float(v) if isinstance(v, (int, float)) and math.isfinite(v) and v > 0 else 0.0 for v in values]


def profile(history: list[float], start: date) -> _Profile:
    """Closed weekdays, probable missed uploads, weekday and month-position factors."""
    clean = _sanitize(history)
    n = len(clean)
    by_wd: dict[int, list[float]] = {w: [] for w in range(7)}
    for i, v in enumerate(clean):
        by_wd[(start + timedelta(days=i)).weekday()].append(v)
    closed = {w for w, vs in by_wd.items() if len(vs) >= 3 and sum(1 for v in vs if v == 0) / len(vs) >= CLOSED_SHARE}
    trades = {w for w, vs in by_wd.items() if vs and sum(1 for v in vs if v > 0) / len(vs) >= OPEN_SHARE}
    vals: list[float | None] = []
    missing = []
    for i, v in enumerate(clean):
        wd = (start + timedelta(days=i)).weekday()
        if wd in closed:
            vals.append(None)
        elif v == 0 and wd in trades:
            vals.append(None)
            missing.append(i)
        else:
            vals.append(v)

    # Cap one-off spikes at 3x the median of the same weekday (model input only).
    for w in range(7):
        same = sorted(v for i, v in enumerate(vals) if v is not None and v > 0 and (start + timedelta(days=i)).weekday() == w)
        if len(same) >= 4:
            cap = 3 * same[len(same) // 2]
            for i, v in enumerate(vals):
                if v is not None and (start + timedelta(days=i)).weekday() == w and v > cap:
                    vals[i] = cap

    # Weekday factors from the last 8 weeks, median per weekday over the median open day.
    recent = range(max(0, n - 56), n)
    open_vals = [vals[i] for i in recent if vals[i] is not None and vals[i] > 0]
    weekday = [1.0] * 7
    if n >= 21 and open_vals:
        mid = statistics.median(open_vals)
        for w in range(7):
            if w in closed:
                weekday[w] = 0.0
                continue
            same = [vals[i] for i in recent if vals[i] is not None and (start + timedelta(days=i)).weekday() == w]
            if len(same) >= 2 and mid > 0:
                weekday[w] = min(max(statistics.median(same) / mid, 0.2), 5.0)
    # Normalise so open days average 1.
    open_w = [weekday[w] for w in range(7) if w not in closed]
    if open_w:
        m = statistics.fmean(open_w)
        weekday = [f / m if f > 0 else 0.0 for f in weekday]

    # Month position (salary days): only with two months of data and a clear effect.
    phase = [1.0] * 4
    if n >= 56:
        des = [(i, vals[i] / weekday[(start + timedelta(days=i)).weekday()]) for i in range(n)
               if vals[i] is not None and weekday[(start + timedelta(days=i)).weekday()] > 0]
        if des:
            overall = statistics.median(v for _, v in des)
            for p in range(4):
                bucket = [v for i, v in des if _phase(start + timedelta(days=i)) == p]
                if len(bucket) >= 6 and overall > 0:
                    f = statistics.median(bucket) / overall
                    # Same direction in each month seen, or it is noise.
                    months = {}
                    for i, v in des:
                        d = start + timedelta(days=i)
                        if _phase(d) == p:
                            months.setdefault((d.year, d.month), []).append(v)
                    signs = [statistics.median(vs) / overall - 1 for vs in months.values() if len(vs) >= 2]
                    consistent = len(signs) >= 2 and all((s > 0) == (f > 1) for s in signs)
                    if abs(f - 1) >= 0.08 and consistent:
                        phase[p] = min(max(f, 0.5), 2.0)
    return _Profile(vals, closed, missing, weekday, phase)


def _factor(pr: _Profile, d: date) -> float:
    return pr.weekday[d.weekday()] * pr.phase[_phase(d)]


def _holt_fit(series: list[float], phi: float = 0.9):
    best = None
    for alpha in (0.05, 0.1, 0.2, 0.3, 0.5):
        for beta in (0.0, 0.05, 0.1):
            level = series[0]
            k = min(len(series) - 1, 6)
            trend = (series[k] - series[0]) / max(1, k) if k else 0.0
            sse = 0.0
            for j, v in enumerate(series[1:], start=1):
                pred = level + phi * trend
                if j > 3:
                    sse += (v - pred) ** 2
                new = alpha * v + (1 - alpha) * pred
                trend = beta * (new - level) + (1 - beta) * phi * trend
                level = new
            if best is None or sse < best[0]:
                best = (sse, level, trend)
    return best[1], best[2]


def _predict(pr: _Profile, start: date, n_train: int, steps: int, method: str) -> list[float]:
    """Forecast `steps` days after the first `n_train` days of the profiled history."""
    idx = [i for i in range(n_train) if pr.values[i] is not None and _factor(pr, start + timedelta(days=i)) > 0]
    des = [pr.values[i] / _factor(pr, start + timedelta(days=i)) for i in idx]
    first = start + timedelta(days=n_train)
    days = [first + timedelta(days=h) for h in range(steps)]
    if not des:
        return [0.0] * steps
    if method == "naive":
        out = []
        for d in days:
            back = (d - start).days - 7
            while back >= n_train:
                back -= 7
            v = pr.values[back] if 0 <= back < n_train else None
            out.append(v if v is not None else (statistics.median(des[-14:]) * _factor(pr, d)))
        return [max(0.0, v) for v in out]
    recent_level = statistics.median(des[-14:])
    if method == "level":
        return [max(0.0, recent_level * _factor(pr, d)) for d in days]
    level, trend = _holt_fit(des)
    holt = []
    damp = 0.0
    k = 0
    for d in days:
        if _factor(pr, d) > 0:
            k += 1
            damp += 0.9 ** k
        holt.append(max(0.0, (level + damp * trend) * _factor(pr, d)))
    if method == "holt":
        return holt
    # "blend": the average of the two; averaging usually beats either alone.
    return [(h + recent_level * _factor(pr, d)) / 2 for h, d in zip(holt, days)]


NAMES = {
    "blend": "Blend of trend model and recent level, with weekday pattern",
    "holt": "Holt damped trend with weekday pattern",
    "level": "Recent level with weekday pattern",
    "naive": "Same day last week",
}


def forecast_daily(history: list[float], history_start: date, horizon: int = 14, skip: int = 0) -> Forecast | None:
    """Forecast the `horizon` days after a history of COMPLETE days.

    `skip` drops that many days first: the dashboard passes complete days up to
    yesterday with skip=1, so the forecast shown starts tomorrow, after today.

    Returns None when there is too little history; callers show a
    data-sufficiency message instead of a number.
    """
    clean = _sanitize(history)
    if len(clean) < MIN_FORECAST_DAYS or sum(1 for v in clean if v > 0) < MIN_ACTIVE_DAYS:
        return None
    n = len(clean)
    pr = profile(clean, history_start)

    # Rolling backtest: up to three 7-day weeks at the end of the history.
    origins = [n - 7 * k for k in (3, 2, 1) if n - 7 * k >= MIN_FORECAST_DAYS]
    scores: dict[str, list[float]] = {m: [] for m in NAMES}
    ratios: dict[str, list[tuple[int, float]]] = {m: [] for m in NAMES}
    for o in origins:
        sub = profile(clean[:o], history_start)
        for m in NAMES:
            preds = _predict(sub, history_start, o, 7, m)
            for h, (p, a) in enumerate(zip(preds, clean[o:o + 7]), start=1):
                if pr.values[o + h - 1] is None:
                    continue  # closed or missing: nothing to learn
                scores[m].append(abs(a - p))
                if p > 0:
                    ratios[m].append((h, (a - p) / p))
    if any(scores[m] for m in NAMES):
        mae = {m: statistics.fmean(v) for m, v in scores.items() if v}
        chosen = min(mae, key=mae.get)
        backtest_mae = round(mae[chosen], 2)
        naive_mae = round(mae["naive"], 2) if "naive" in mae else None
    else:
        chosen, backtest_mae, naive_mae = "blend", None, None

    preds = _predict(pr, history_start, n, horizon + skip, chosen)

    # Forecast range from backtest errors (relative), widened slowly with the step.
    rel = [r for _, r in ratios.get(chosen, [])]
    if len(rel) >= 8:
        rel.sort()
        lo_q = rel[max(0, int(0.1 * len(rel)) - 0)]
        hi_q = rel[min(len(rel) - 1, int(0.9 * len(rel)))]
        spread_sd = None
    else:
        lo_q = hi_q = None
        des = [v for v in pr.values if v is not None]
        spread_sd = (statistics.pstdev(des) / statistics.fmean(des)) if len(des) > 2 and statistics.fmean(des) > 0 else 0.25
    first = history_start + timedelta(days=n)
    points = []
    for h, v in enumerate(preds, start=1):
        d = first + timedelta(days=h - 1)
        if v <= 0 and _factor(pr, d) == 0:
            lo = hi = 0.0
        else:
            widen = math.sqrt(1 + (h - 1) / 14)
            if lo_q is not None:
                lo = v * (1 + min(lo_q, -0.03) * widen)
                hi = v * (1 + max(hi_q, 0.03) * widen)
            else:
                lo = v * (1 - Z_80 * spread_sd * widen)
                hi = v * (1 + Z_80 * spread_sd * widen)
        points.append({"date": d.isoformat(), "value": round(v, 2), "low": round(max(0.0, lo), 2), "high": round(max(hi, v), 2)})
    today_expected = points[0] if skip else None
    points = points[skip:]
    total = sum(p["value"] for p in points)
    # Daily errors partly cancel over two weeks; sqrt(n) of the daily spread is
    # the independent case, the plain sum the fully correlated one. Take the middle.
    k = max(1, sum(1 for p in points if p["high"] > 0))
    shrink = (1 + 1 / math.sqrt(k)) / 2
    return Forecast(
        method=NAMES[chosen],
        horizon_days=horizon,
        points=points,
        total=round(total, 2),
        total_low=round(max(0.0, total - shrink * sum(p["value"] - p["low"] for p in points)), 2),
        total_high=round(total + shrink * sum(p["high"] - p["value"] for p in points), 2),
        backtest_mae=backtest_mae,
        naive_mae=naive_mae,
        history_days=n,
        missing_days=[(history_start + timedelta(days=i)).isoformat() for i in pr.missing],
        closed_weekdays=sorted(pr.closed),
        today_expected=today_expected,
    )


def detect_anomalies(values: list[float], start: date, threshold: float = 3.5,
                     history: list[float] | None = None, history_start: date | None = None) -> list[dict]:
    """Days far from what is normal FOR THAT DAY (weekday, month position, recent level).

    `values` are complete days to check; `history` is earlier complete days used
    to learn what is normal (optional). Each flag has a `kind`: high, low, or
    no_sales (nothing recorded on a day the shop normally trades).
    """
    vals = _sanitize(values)
    hist = _sanitize(history or [])
    hstart = history_start or (start - timedelta(days=len(hist)))
    allv = hist + vals
    offset = len(hist)
    if sum(1 for v in allv if v > 0) < 10:
        return []
    pr = profile(allv, hstart)
    # Expected value for each day: local level (median of nearby de-seasonalised days) x factors.
    des = {i: pr.values[i] / _factor(pr, hstart + timedelta(days=i))
           for i in range(len(allv)) if pr.values[i] is not None and _factor(pr, hstart + timedelta(days=i)) > 0}
    if len(des) < 10:
        return []
    keys = sorted(des)

    def local_level(i: int) -> float:
        near = [des[j] for j in keys if j != i and abs(j - i) <= 14]
        return statistics.median(near) if len(near) >= 5 else statistics.median(des.values())

    resid = {i: des[i] / max(local_level(i), 1e-9) - 1 for i in keys}
    med = statistics.median(resid.values())
    mad = statistics.median(abs(r - med) for r in resid.values())
    mad = max(mad, 0.03)  # very steady shops: ignore wobbles under ~6%
    scored = {i: 0.6745 * (r - med) / mad for i, r in resid.items()}
    # A business whose big days are routine (wholesale orders) should not be told
    # about every one: if many days would be flagged one way, that way is normal.
    n_hi = sum(1 for s in scored.values() if s >= threshold)
    n_lo = sum(1 for s in scored.values() if s <= -threshold)
    allow_hi = n_hi <= max(2, 0.05 * len(scored))
    allow_lo = n_lo <= max(2, 0.05 * len(scored))
    out = []
    missing = set(pr.missing)
    for i in range(offset, len(allv)):
        d = hstart + timedelta(days=i)
        if i in missing:
            out.append({"date": d.isoformat(), "value": 0.0, "direction": "low", "kind": "no_sales"})
            continue
        s = scored.get(i)
        if s is None:
            continue
        if s >= threshold and allow_hi:
            out.append({"date": d.isoformat(), "value": round(allv[i], 2), "direction": "high", "kind": "high",
                        "expected": round(local_level(i) * _factor(pr, d), 2)})
        elif s <= -threshold and allow_lo:
            out.append({"date": d.isoformat(), "value": round(allv[i], 2), "direction": "low", "kind": "low",
                        "expected": round(local_level(i) * _factor(pr, d), 2)})
    return out
