"""Stress test of BusinessIQ's analytics engine on many kinds of shop.

Each scenario simulates a year of daily revenue with a known structure, then runs
the engine the way the dashboard does (90 days of history, horizon 14) at many
rolling origins. Reports forecast accuracy against benchmarks, interval coverage,
and anomaly false alarms on normal data plus detection of injected shocks.

Usage (from apps/backend): python scripts/engine_audit.py [module]   (use app.services.forecasting for the current engine)
"""
import importlib, json, math, random, statistics, sys
from datetime import date, timedelta

import os
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
A = importlib.import_module(sys.argv[1] if len(sys.argv) > 1 else "app.services.analytics")
START = date(2025, 11, 3)  # a Monday
N = 365


def weekday(i): return (START + timedelta(days=i)).weekday()


def make(kind, seed):
    rnd = random.Random(seed)
    base = rnd.uniform(200, 5000) * (1000 if kind == "supermarket" else 1)
    wk = [0.95, 0.8, 1.05, 1.0, 1.1, 1.35, 0.75]
    out = []
    for i in range(N):
        d = START + timedelta(days=i)
        lvl = base * wk[weekday(i)]
        cv = 0.12
        if kind == "kiosk":
            cv = 0.35
            if weekday(i) == 6: lvl = 0                       # closed Sundays
        if kind == "growing": lvl *= 1 + 0.9 * i / N
        if kind == "declining": lvl *= 1 - 0.45 * i / N
        if kind == "level_shift" and i >= 200: lvl *= 1.7   # new branch / big contract
        if kind == "payday":                                 # month-end salary spike
            if d.day >= 26 or d.day <= 2: lvl *= 1.6
            elif 10 <= d.day <= 20: lvl *= 0.85
        if kind == "holidays":
            if d.month == 12 and 15 <= d.day <= 24: lvl *= 1.8
            if (d.month, d.day) in ((12, 25), (1, 1), (4, 7)): lvl = 0
        if kind == "noisy": cv = 0.4
        if kind == "wholesale":                               # lumpy big orders
            cv = 0.25
            if rnd.random() < 0.2: lvl *= rnd.uniform(3, 6)
        v = 0 if lvl == 0 else max(0.0, rnd.gauss(lvl, lvl * cv))
        if kind == "missing_uploads" and rnd.random() < 0.06: v = 0.0  # owner forgot to upload that day
        out.append(round(v, 2))
    return out


KINDS = ["supermarket", "kiosk", "growing", "declining", "level_shift", "payday", "holidays", "noisy", "wholesale", "missing_uploads"]


def snaive(hist, h): return [hist[-7 + (i % 7)] for i in range(h)]


def evaluate(kind, seeds=6, partial_today=True):
    ae_m = ae_n = act = 0.0
    cover = total = 0
    for seed in seeds_list(seeds):
        s = make(kind, seed)
        for o in range(120, N - 14, 7):
            hist = s[o - 90:o]
            start = START + timedelta(days=o - 90)
            if partial_today:
                # The dashboard's last history day is TODAY, usually only part-recorded.
                hist = hist[:-1] + [hist[-1] * random.Random(o + seed).uniform(0.2, 0.7)]
            fc = forecast(hist, start)
            if fc is None: continue
            # When the engine forecasts from tomorrow, actuals are o..o+13 (today is index o-1).
            first = date.fromisoformat(fc.points[0]["date"])
            off = (first - START).days
            act_v = s[off:off + 14]
            nai = snaive(s[off - 7:off], 14)
            for a, p, q in zip(act_v, fc.points, nai):
                ae_m += abs(a - p["value"]); ae_n += abs(a - q); act += a
                cover += p["low"] <= a <= p["high"]; total += 1
    return {"WAPE_%": round(ae_m / act * 100, 1), "MASE": round(ae_m / ae_n, 3), "cover80_%": round(cover / total * 100, 1)}


def seeds_list(n): return list(range(101, 101 + n))


NEW = A.__name__.endswith("forecasting")


def forecast(hist, start):
    if NEW:  # the new engine is given complete days only: today's partial day is left out
        return A.forecast_daily(hist[:-1], start, 14)
    return A.forecast_daily(hist, start, 14)


def anomaly_check(kind, seeds=6):
    """False alarms per 30-day window on normal data, and detection of injected shocks."""
    fa = windows = hit = shots = 0
    for seed in seeds_list(seeds):
        s = make(kind, seed)
        for o in range(120, N, 15):
            win = s[o - 30:o]; st = START + timedelta(days=o - 30)
            fn = getattr(A, "detect_anomalies")
            try:
                flags = fn(win, st, history=s[o - 90:o - 30], history_start=START + timedelta(days=o - 90))
            except TypeError:
                flags = fn(win, st)
            fa += len(flags); windows += 1
            rnd = random.Random(seed * 7 + o)
            j = rnd.randrange(30)
            if win[j] <= 0: continue
            w2 = list(win); w2[j] = win[j] * rnd.choice([0.15, 3.0])
            try:
                f2 = fn(w2, st, history=s[o - 90:o - 30], history_start=START + timedelta(days=o - 90))
            except TypeError:
                f2 = fn(w2, st)
            shots += 1; hit += any(f["date"] == (st + timedelta(days=j)).isoformat() for f in f2)
    return {"false_alarms_per_month": round(fa / windows, 2), "shock_detect_%": round(hit / shots * 100, 1)}


if __name__ == "__main__":
    rows = {}
    for k in KINDS:
        r = evaluate(k); r.update(anomaly_check(k)); rows[k] = r
        print(f"{k:16s} {r}")
    json.dump(rows, open("engine_audit_" + (sys.argv[1].split('.')[-1] if len(sys.argv) > 1 else "current") + ".json", "w"), indent=1)
