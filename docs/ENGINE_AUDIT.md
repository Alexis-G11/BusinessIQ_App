# Analytics engine audit (30 Nov 2026)

The forecaster, unusual-day detector and stock warnings were stress-tested on ten
kinds of shop, then rebuilt where they failed. Script: `apps/backend/scripts/engine_audit.py app.services.forecasting`; regression tests: `apps/backend/tests/test_forecasting.py`.

## Method

Each scenario simulates a year of daily revenue with a known structure, 6 random
seeds each. The engine is run exactly as the dashboard runs it (90 days of
history, 14-day forecast) at a rolling origin every 7 days: about 200 forecasts
and 2,800 forecast days per scenario. The last history day is made part-recorded
(20 to 70% of its value), because on the live dashboard "today" is still open.

* **MASE**: error divided by the error of "same day last week". Below 1 beats it.
* **Range coverage**: share of actual days inside the 80% forecast range. Target 80%.
* **False alarms**: unusual-day flags per month on normal data.
* **Shock detection**: share of injected days at 3x or 0.15x normal that are flagged.

## Results: before and after

| Shop | MASE before | MASE after | Error (WAPE) before | after | 80% range covered before | after | False alarms / month before | after | Shocks found before | after |
|---|---|---|---|---|---|---|---|---|---|---|
| Steady supermarket | 0.99 | 0.79 | 14.0% | 11.1% | 96% | 79% | 0.05 | 0.05 | 77% | 100% |
| Kiosk, closed Sundays, noisy | 0.92 | 0.81 | 37.9% | 33.4% | 91% | 84% | 0.15 | 0.17 | 37% | 40% |
| Growing (+90% a year) | 1.04 | 0.81 | 14.7% | 11.4% | 94% | 79% | 0.08 | 0.05 | 76% | 100% |
| Declining (-45% a year) | 1.00 | 0.82 | 14.3% | 11.7% | 96% | 80% | 0.06 | 0.03 | 77% | 100% |
| Sudden jump (new branch) | 1.20 | 0.85 | 18.5% | 13.1% | 90% | 77% | 0.11 | 0.21 | 74% | 100% |
| Salary-day peaks | 0.99 | 0.31 | 37.6% | 11.9% | 79% | 79% | 0.91 | 0.02 | 49% | 99% |
| Holidays and closures | 0.96 | 0.77 | 14.3% | 11.5% | 96% | 80% | 0.18 | 0.17 | 79% | 94% |
| Very noisy (40%) | 0.82 | 0.80 | 38.9% | 37.9% | 91% | 79% | 0.12 | 0.53 | 34% | 27% |
| Wholesale, lumpy orders | 0.77 | 0.74 | 61.5% | 58.5% | 82% | 77% | 5.1 | 0.0 | 41% | 3% |
| Missed uploads (6% of days) | 0.94 | 0.72 | 20.3% | 15.5% | 94% | 78% | 1.06 | 1.44* | 69% | 100% |

\* These flags are the missed uploads themselves, now reported as "No sales recorded".

Stock warnings, one supermarket-year, 10 dates, 1,514 products each:

| Sales pace rule | Precision | Recall | Accuracy |
|---|---|---|---|
| Before: 30-day average | 91.9% | 88.1% | 94.0% |
| After: faster of 7-day and 30-day average | 91.8% | 97.1% | 96.5% |

## What was wrong, and the fix

1. **Today's half-recorded sales trained the forecast.** The last history day was today, so the model always saw a "bad day". Now only complete days are used; the forecast starts tomorrow.
2. **Closed days dragged the level down.** A Sunday-closed shop's zeros were divided by a tiny weekday factor and fed to the trend model. Closed weekdays are now detected (70% or more zero), forecast as 0 and kept out of fitting.
3. **Missed uploads looked like real zero days.** A zero on a weekday the shop trades 80% of the time is now treated as missing: kept out of the model and reported to the owner.
4. **Salary-day peaks were invisible.** A month-position factor is learned from 8+ weeks and kept only if it repeats in each month. Error fell from 37.6% to 11.9% for such shops; no effect is invented for shops without it.
5. **The model rarely beat "same day last week"** (MASE about 1.0). It now backtests four candidates (trend model, recent level, their blend, last week) over three rolling weeks instead of one, and uses the best.
6. **Forecast ranges were too wide** (95% inside an "80%" range). Ranges now come from the backtest's own errors: 77 to 84% coverage across all ten shops.
7. **Unusual days ignored the weekday.** Every Saturday peak or closed Sunday could be "unusual", and the check ran on today's half day. Days are now compared with what is normal for that weekday, time of month and recent level, complete days only; each flag carries the expected value.
8. **Lumpy businesses got 5 alerts a month.** When big days are routine (more than 5% of days), they are no longer reported.
9. **Stock warnings were late for products speeding up.** Pace is now the faster of the 7-day and 30-day averages.

## Known limits (say these to customers and in the thesis)

* Error is mostly noise the shop really has: a steady supermarket's day can be forecast to about 11%, a small kiosk's only to about 33%, a wholesaler's to about 59%. The range shown says so.
* Unusual days below about 1.5x or above about 0.7x normal are not flagged; small, gradual changes show in the revenue-change insight instead.
* For wholesale-type businesses unusual-day alerts are mostly switched off by design.
* With 90 days of history, yearly seasons (December, school fees) are not learned; the model follows them as they happen.
* Stock pace uses sales only. A product that was out of stock for part of the month looks slower than it is.
* All tests use simulated shops. The first pilot shops' real data should be run through `engine_audit.py` before marketing any accuracy figure.
