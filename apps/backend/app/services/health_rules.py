"""Business Health rules: pure functions from figures to a status, with the reasons in plain words.

No universal "20% is good" rule. Profit is judged against (1) whether there is a profit at all,
(2) the business's own history, and (3) the owner's own target when one is set. Cash is judged
against what must be paid soon and normal spending, never by the bank balance alone. Every
status comes with the evidence ("why") and the rule that was used ("how we judge"), so the owner
can check it. When the records can't support a judgement, the status is "insufficient".
"""
from __future__ import annotations

from dataclasses import dataclass, field

# Order from worst to best, per scale.
PROFIT_SCALE = ["critical", "weak", "moderate", "good", "excellent"]
CASH_SCALE = ["critical", "weak", "moderate", "good", "strong"]
SEVERITY = {  # common severity for the overall view: 0 critical .. 3 fine
    "critical": 0, "weak": 1, "declining": 1, "volatile": 1, "moderate": 2,
    "good": 3, "excellent": 3, "strong": 3, "improving": 3, "stable": 3,
}
LABEL = {
    "critical": "Critical", "weak": "Weak", "moderate": "Moderate", "good": "Good", "excellent": "Excellent",
    "strong": "Strong", "improving": "Improving", "stable": "Stable", "declining": "Declining",
    "volatile": "Up and down", "insufficient": "Not enough data",
}


QUIET_SALE_DAYS = 7  # days with no sale before profit and sales stop being judged


def pct(part: float, whole: float) -> float | None:
    return None if not whole else round(part / whole * 100, 1)


def change_pct(now: float, before: float) -> float | None:
    """Percentage change; None when the earlier figure is zero or negative (no meaningful %)."""
    if before is None or before <= 0:
        return None
    return round((now - before) / before * 100, 1)


def days_text(d: float) -> str:
    d = max(0, d)
    if d > 365:
        return "more than a year"
    if d > 60:
        return f"about {d / 30:.0f} months"
    return f"about {d:.0f} days"


def fmt_pct(v: float | None) -> str:
    return "n/a" if v is None else f"{v:.1f}%"


@dataclass
class Finding:
    key: str
    title: str
    status: str
    headline: str
    why: list[str] = field(default_factory=list)
    rule: str = ""
    facts: list[dict] = field(default_factory=list)
    actions: list[str] = field(default_factory=list)
    ask: str = ""

    def out(self) -> dict:
        return {"key": self.key, "title": self.title, "status": self.status, "label": LABEL.get(self.status, self.status),
                "headline": self.headline, "why": self.why, "rule": self.rule, "facts": self.facts,
                "actions": self.actions, "ask": self.ask}


# ---------------------------------------------------------------- profitability

@dataclass
class Period:
    revenue: float          # net sales (after returns)
    cogs: float
    expenses: float         # operating expenses
    other: float            # other income minus other expenses
    active_days: int        # days with any sales or expenses recorded
    days_since_sale: int | None = None   # None: no sale ever; 0: a sale today
    window: str = ""        # the dates the figures cover, e.g. "11 Nov to 10 Dec 2026"

    @property
    def gross(self) -> float:
        return self.revenue - self.cogs

    @property
    def operating(self) -> float:
        return self.gross - self.expenses

    @property
    def net(self) -> float:
        return self.operating + self.other

    @property
    def gross_margin(self) -> float | None:
        return pct(self.gross, self.revenue)

    @property
    def net_margin(self) -> float | None:
        return pct(self.net, self.revenue)


def profitability(cur: Period, prev: Period, longer: Period, contributors: list[tuple[str, float, float]],
                  target_net: float | None, target_gross: float | None, money) -> Finding:
    """cur/prev: last 30 days and the 30 before; longer: last 90 days.
    contributors: (expense account, this period, previous period) for explaining changes."""
    f = Finding("profitability", "Profit", "insufficient", "", ask="Why is my profit changing, and what can I do about it?")
    f.rule = ("A loss over the last 30 days is Critical. Otherwise we compare your last 30 days with the 30 days before "
              "and with your target if you set one. No fixed percentage is used for every business: a good margin for a "
              "supermarket is different from a restaurant's. Margins are worked out from totals, not averaged by day.")
    if cur.days_since_sale is None or cur.days_since_sale >= QUIET_SALE_DAYS:
        # Never judge today's profit from an old margin: a week with no sales means we cannot tell.
        f.headline = "No recent sales have been recorded. Profit cannot be judged for this period."
        f.why = ["No sale has ever been recorded." if cur.days_since_sale is None else
                 f"The last sale was recorded {cur.days_since_sale} days ago. If the shop was open, sales are missing; "
                 "if it was closed, there was no profit to judge."]
        if cur.window:
            f.why.append(f"Period checked: {cur.window}.")
        f.actions = ["If you sold on these days, enter the sales (or the day's totals) with the right dates."]
        return f
    if cur.revenue <= 0 or cur.active_days < 7:
        f.headline = "Not enough sales recorded in the last 30 days to judge profit."
        f.why = [f"BusinessIQ found {cur.active_days} day(s) with records in the last 30 days. At least 7 are needed."]
        f.actions = ["Record every sale and expense for a week, then check again."]
        return f
    nm, gm = cur.net_margin, cur.gross_margin
    f.facts = [
        {"label": "Period checked", "value": cur.window or "Last 30 days", "note": "last sale today" if not cur.days_since_sale else f"last sale {cur.days_since_sale} day(s) ago"},
        {"label": "Sales (last 30 days)", "value": money(cur.revenue)},
        {"label": "Gross profit", "value": money(cur.gross), "note": f"{fmt_pct(gm)} of sales"},
        {"label": "Running costs", "value": money(cur.expenses)},
        {"label": "Net profit", "value": money(cur.net), "note": f"{fmt_pct(nm)} of sales"},
    ]
    if prev.revenue > 0:
        f.facts.append({"label": "Net profit, 30 days before", "value": money(prev.net), "note": f"{fmt_pct(prev.net_margin)} of sales"})

    rev_ch = change_pct(cur.revenue, prev.revenue)
    exp_ch = change_pct(cur.expenses, prev.expenses)
    gm_drop = (prev.gross_margin - gm) if (prev.revenue > 0 and gm is not None and prev.gross_margin is not None) else None
    nm_drop = (prev.net_margin - nm) if (prev.revenue > 0 and nm is not None and prev.net_margin is not None) else None
    deteriorating = bool((nm_drop is not None and nm_drop >= 2) or (gm_drop is not None and gm_drop >= 2)
                         or (rev_ch is not None and exp_ch is not None and exp_ch - rev_ch >= 10))

    if cur.net < 0:
        f.status = "critical"
        f.headline = f"You spent more than you earned: a loss of {money(-cur.net)} in the last 30 days."
        f.why.append(f"Sales were {money(cur.revenue)}, but the cost of the goods sold ({money(cur.cogs)}) and running costs "
                     f"({money(cur.expenses)}) were higher.")
    elif target_net is not None:
        if nm >= target_net * 1.25 and not deteriorating:
            f.status, f.headline = "excellent", f"You keep {fmt_pct(nm)} of sales as profit, well above your {target_net:g}% target."
        elif nm >= target_net:
            f.status, f.headline = "good", f"You keep {fmt_pct(nm)} of sales as profit, meeting your {target_net:g}% target."
        elif nm >= target_net / 2:
            f.status, f.headline = "moderate", f"You keep {fmt_pct(nm)} of sales as profit, below your {target_net:g}% target."
        else:
            f.status, f.headline = "weak", f"You keep {fmt_pct(nm)} of sales as profit, far below your {target_net:g}% target."
        if deteriorating and f.status in ("good", "excellent"):
            f.status = "moderate"
            f.headline += " But profit is getting worse."
    else:
        if cur.net < cur.revenue * 0.01:
            f.status, f.headline = "weak", f"You are only just breaking even: {money(cur.net)} profit on {money(cur.revenue)} of sales."
        elif deteriorating:
            f.status, f.headline = "moderate", f"You are making a profit ({fmt_pct(nm)} of sales), but it is getting worse."
        else:
            f.status, f.headline = "good", f"You are making a profit: {fmt_pct(nm)} of sales, steady or better than before."
        f.why.append("You have not set a profit target, so this compares you with your own past. Set one to see how you do against your goal.")

    # Explain what moved.
    if prev.revenue > 0:
        if rev_ch is not None:
            f.why.append(f"Sales {'rose' if rev_ch >= 0 else 'fell'} {abs(rev_ch):.1f}% compared with the 30 days before.")
        if exp_ch is not None and abs(exp_ch) >= 5:
            f.why.append(f"Running costs {'rose' if exp_ch >= 0 else 'fell'} {abs(exp_ch):.1f}%.")
        if gm_drop is not None and abs(gm_drop) >= 1:
            f.why.append(f"Gross margin {'fell' if gm_drop > 0 else 'rose'} {abs(gm_drop):.1f} points "
                         f"(from {fmt_pct(prev.gross_margin)} to {fmt_pct(gm)}): "
                         + ("goods cost you more, or you sold at lower prices." if gm_drop > 0 else "you kept more from each sale."))
        rising = sorted(((n, c - p) for n, c, p in contributors if c - p > 0), key=lambda x: -x[1])[:3]
        if rising and (deteriorating or cur.net < 0):
            f.why.append("Costs that grew the most: " + ", ".join(f"{n} (+{money(d)})" for n, d in rising) + ".")
    else:
        f.why.append("There are no records for the 30 days before, so no comparison yet.")
    if target_gross is not None and gm is not None and gm < target_gross:
        f.why.append(f"Gross margin {fmt_pct(gm)} is below your {target_gross:g}% target for it.")
    if longer.revenue > 0 and longer.net_margin is not None:
        f.facts.append({"label": "Net profit, last 90 days", "value": money(longer.net), "note": f"{fmt_pct(longer.net_margin)} of sales"})

    if f.status in ("critical", "weak", "moderate"):
        f.actions = [a for a in [
            "Check the costs that grew the most, and whether each is still needed." if contributors else "",
            "Check buying prices: if suppliers raised prices, raise your selling prices too." if (gm_drop or 0) > 0 or cur.net < 0 else "",
            "Look at products sold below their cost (Products page)." if cur.net < 0 else "",
        ] if a]
    return f


# ---------------------------------------------------------------- cash

@dataclass
class CashFacts:
    cash: float                 # cash + bank now
    has_cash_records: bool
    due_7: float                # supplier bills overdue or due within 7 days
    due_30: float               # ... within 30 days (includes due_7)
    overdue_pay: float          # supplier bills already overdue
    collect_7: float            # customer money due within 7 days (not yet received)
    out_30: float               # money paid out in the last 30 days
    in_30: float                # money received in the last 30 days
    out_prev_30: float
    in_prev_30: float
    net_90: float               # net cash change over 90 days
    days_of_records: int        # days with cash movements in the last 90


def cash_position(c: CashFacts, buffer_days: int, money) -> Finding:
    f = Finding("cash", "Cash", "insufficient", "", ask="Can I pay what I owe in the next few weeks? How can I improve my cash?")
    f.rule = (f"Cash is judged against what you must pay soon, not just the balance. Critical: cash is less than supplier "
              f"bills overdue or due within 7 days. Weak: you can pay those, but what is left covers less than 7 days of "
              f"normal spending. Moderate: it covers less than {buffer_days} days (your chosen safety cushion). Good: "
              f"{buffer_days} days or more. Strong: Good, and more money came in than went out over 90 days. Money "
              f"customers owe is shown separately: it is not cash until they pay.")
    if not c.has_cash_records or c.days_of_records < 5:
        f.headline = "Not enough cash records to judge your cash."
        f.why = ["Record cash and mobile money/bank payments for a few days (sales, expenses, supplier payments)."]
        return f
    daily_out = c.out_30 / 30 if c.out_30 > 0 else 0
    after_due = c.cash - c.due_7
    cushion_days = (after_due / daily_out) if daily_out > 0 else None
    f.facts = [
        {"label": "Cash and bank now", "value": money(c.cash)},
        {"label": "Supplier bills overdue or due in 7 days", "value": money(c.due_7)},
        {"label": "Left after paying them", "value": money(after_due)},
        {"label": "Normal spending per day", "value": money(daily_out), "note": "average of the last 30 days"},
        {"label": "Customers should pay in 7 days", "value": money(c.collect_7), "note": "not cash yet"},
        {"label": "Supplier bills due in 30 days", "value": money(c.due_30)},
    ]
    if cushion_days is not None:
        f.facts.insert(4, {"label": "How long the rest would last", "value": days_text(cushion_days)})

    if after_due < 0:
        f.status = "critical"
        f.headline = f"Your cash ({money(c.cash)}) is less than the supplier bills due within 7 days ({money(c.due_7)})."
        f.why.append(f"You are short by {money(-after_due)}.")
        if c.collect_7 > 0:
            f.why.append(f"Customers should pay {money(c.collect_7)} in the next 7 days"
                         + (", which would cover the gap if they pay on time." if c.collect_7 >= -after_due else ", which is not enough to cover the gap."))
    elif cushion_days is None:
        f.status = "good" if c.cash > 0 else "weak"
        f.headline = f"You have {money(c.cash)} and no recent spending recorded."
    elif cushion_days < 7:
        f.status = "weak"
        f.headline = f"You can pay the bills due this week, but what is left lasts only {days_text(cushion_days)}."
    elif cushion_days < buffer_days:
        f.status = "moderate"
        f.headline = f"After this week's bills, your cash lasts {days_text(cushion_days)} (your cushion is {buffer_days} days)."
    else:
        f.status = "strong" if c.net_90 > 0 else "good"
        f.headline = (f"After this week's bills, your cash lasts {days_text(cushion_days)}"
                      + (", and more money came in than went out over 90 days." if c.net_90 > 0 else "."))
    if c.overdue_pay > 0:
        f.why.append(f"{money(c.overdue_pay)} of supplier bills are already overdue.")
    net30, prev30 = c.in_30 - c.out_30, c.in_prev_30 - c.out_prev_30
    f.why.append(f"Last 30 days: {money(c.in_30)} came in and {money(c.out_30)} went out ({'+' if net30 >= 0 else '−'}{money(abs(net30))}).")
    if c.in_prev_30 or c.out_prev_30:
        f.why.append("Cash flow is " + ("improving" if net30 > prev30 else "getting worse" if net30 < prev30 else "about the same")
                     + f" compared with the 30 days before ({'+' if prev30 >= 0 else '−'}{money(abs(prev30))}).")
    if f.status in ("critical", "weak", "moderate"):
        f.actions = [a for a in [
            "Follow up customers who owe you money (Receivables).",
            "Ask suppliers for more time on the largest bills (Payables)." if c.due_7 > 0 else "",
            "Delay buying stock that sells slowly.",
        ] if a]
    return f


# ---------------------------------------------------------------- sales

def sales_performance(cur_rev: float, prev_rev: float, cur_n: int, prev_n: int, weekly: list[float],
                      returns: float, discounts: float, gross_sales: float, history_days: int, money,
                      days_since_sale: int | None = None) -> Finding:
    f = Finding("sales", "Sales", "insufficient", "", ask="How are my sales doing, and which products drive them?")
    f.rule = ("We compare your last 30 days with the 30 days before. Improving: more than 5% higher. Declining: more than "
              "5% lower. Stable: in between. Up and down: weekly sales swing a lot (more than half of the average week).")
    if days_since_sale is not None and days_since_sale >= QUIET_SALE_DAYS and cur_n:
        f.headline = f"No sales recorded in the last {days_since_sale} days."
        f.why = ["If the shop was open, sales are missing and the trend below would be wrong. If it was closed, that explains it."]
        f.actions = ["Enter any missing sales or day totals with the right dates."]
        return f
    if history_days < 14 or cur_n == 0:
        f.headline = "Not enough sales history to see a trend."
        f.why = [f"BusinessIQ has {history_days} day(s) of sales. At least 14 are needed."]
        return f
    ch = change_pct(cur_rev, prev_rev)
    avg_now = cur_rev / cur_n if cur_n else 0
    avg_before = prev_rev / prev_n if prev_n else 0
    f.facts = [
        {"label": "Sales (last 30 days)", "value": money(cur_rev), "note": None if ch is None else f"{ch:+.1f}% vs before"},
        {"label": "Number of sales", "value": f"{cur_n:,}", "note": f"{prev_n:,} before"},
        {"label": "Average sale", "value": money(avg_now), "note": f"{money(avg_before)} before" if prev_n else None},
    ]
    if returns > 0:
        f.facts.append({"label": "Returns", "value": money(returns), "note": f"{fmt_pct(pct(returns, gross_sales))} of sales"})
    if discounts > 0:
        f.facts.append({"label": "Discounts given", "value": money(discounts)})
    full = [w for w in weekly if w is not None]
    volatile = False
    if len(full) >= 4:
        mean = sum(full) / len(full)
        if mean > 0:
            sd = (sum((w - mean) ** 2 for w in full) / len(full)) ** 0.5
            volatile = sd / mean > 0.5
    if ch is None:
        f.status, f.headline = "stable", "Sales are being recorded; there is no earlier period to compare yet."
    elif volatile:
        f.status, f.headline = "volatile", f"Sales go up and down a lot from week to week ({ch:+.1f}% over 30 days)."
    elif ch > 5:
        f.status, f.headline = "improving", f"Sales are up {ch:.1f}% on the 30 days before."
    elif ch < -5:
        f.status, f.headline = "declining", f"Sales are down {abs(ch):.1f}% on the 30 days before."
    else:
        f.status, f.headline = "stable", f"Sales are steady ({ch:+.1f}% on the 30 days before)."
    if prev_n and cur_n:
        n_ch = change_pct(cur_n, prev_n)
        if n_ch is not None and avg_before:
            a_ch = change_pct(avg_now, avg_before)
            f.why.append(f"There were {abs(n_ch):.0f}% {'more' if n_ch >= 0 else 'fewer'} sales, and the average sale was "
                         f"{abs(a_ch or 0):.0f}% {'bigger' if (a_ch or 0) >= 0 else 'smaller'}.")
    if returns and gross_sales and returns / gross_sales > 0.03:
        f.why.append(f"Returns were {fmt_pct(pct(returns, gross_sales))} of sales: worth checking why customers bring goods back.")
    return f


# ---------------------------------------------------------------- debts

def debts(ar_total: float, ar_overdue: float, ar_aging: dict, ap_total: float, ap_overdue: float, ap_due_7: float,
          cash: float, collected_30: float, invoiced_30: float, oldest_overdue_days: int, money) -> Finding:
    f = Finding("debts", "Money owed", "good", "", ask="Who owes me money, and what bills do I need to pay soon?")
    f.rule = ("Critical: supplier bills already overdue are more than your cash. Weak: you have overdue supplier bills, or "
              "more than half of what customers owe is overdue. Moderate: some customer money is overdue. Good: nothing "
              "is overdue.")
    f.facts = [
        {"label": "Customers owe you", "value": money(ar_total), "note": f"{money(ar_overdue)} overdue"},
        {"label": "You owe suppliers", "value": money(ap_total), "note": f"{money(ap_overdue)} overdue"},
        {"label": "Supplier bills due in 7 days", "value": money(ap_due_7)},
        {"label": "Collected from customers (30 days)", "value": money(collected_30)},
    ]
    if ar_total == 0 and ap_total == 0:
        f.headline = "Nobody owes you money and you owe no suppliers."
        return f
    if ap_overdue > 0 and ap_overdue > cash:
        f.status, f.headline = "critical", f"Overdue supplier bills ({money(ap_overdue)}) are more than your cash ({money(cash)})."
    elif ap_overdue > 0:
        f.status, f.headline = "weak", f"{money(ap_overdue)} of supplier bills are overdue."
    elif ar_total and ar_overdue / ar_total > 0.5:
        f.status, f.headline = "weak", f"More than half of what customers owe you is overdue ({money(ar_overdue)} of {money(ar_total)})."
    elif ar_overdue > 0:
        f.status, f.headline = "moderate", f"{money(ar_overdue)} that customers owe you is overdue."
    else:
        f.headline = "Nothing is overdue."
    if ar_overdue > 0:
        f.why.append(f"The oldest overdue customer debt is {oldest_overdue_days} days late.")
        late = {k: v for k, v in ar_aging.items() if v}
        if late:
            f.why.append("Overdue by age: " + ", ".join(f"{k} {money(v)}" for k, v in late.items()) + ".")
    if invoiced_30 > 0:
        f.why.append(f"In the last 30 days you sold {money(invoiced_30)} on credit and collected {money(collected_30)} from customers.")
    if f.status != "good":
        f.actions = [a for a in [
            "Send reminders to customers with overdue invoices." if ar_overdue else "",
            "Pay or agree new dates for overdue supplier bills." if ap_overdue else "",
        ] if a]
    return f


# ---------------------------------------------------------------- stock

def inventory(active: int, out_selling: list[str], out_total: int, low: int, negative: int, slow_value: float,
              slow_count: int, stock_value: float, cogs_30: float, money) -> Finding:
    f = Finding("inventory", "Stock", "good", "", ask="Which products should I restock or stop buying?")
    f.rule = ("Critical: products that sold in the last 30 days are now out of stock. Weak: stock counts below zero "
              "(the records need checking) or many products running low. Moderate: some products are low, or money is "
              "sitting in stock that has not sold for 60 days. Each product uses its own \"Alert me at\" number.")
    if active == 0:
        f.status, f.headline = "insufficient", "No products recorded yet."
        return f
    days = (stock_value / (cogs_30 / 30)) if cogs_30 > 0 else None
    f.facts = [
        {"label": "Products", "value": f"{active:,}"},
        {"label": "Out of stock", "value": f"{out_total:,}", "note": f"{len(out_selling)} of them were selling"},
        {"label": "Running low", "value": f"{low:,}"},
        {"label": "Stock value (at cost)", "value": money(stock_value)},
        {"label": "Not sold in 60 days", "value": money(slow_value), "note": f"{slow_count:,} products"},
    ]
    if days is not None:
        f.facts.append({"label": "Stock lasts at the current pace", "value": days_text(days)})
    if out_selling:
        f.status = "critical"
        f.headline = f"{len(out_selling)} product{'s' if len(out_selling) != 1 else ''} that customers buy {'are' if len(out_selling) != 1 else 'is'} out of stock."
        f.why.append("For example: " + ", ".join(out_selling[:5]) + ".")
    elif negative:
        f.status, f.headline = "weak", f"{negative} product{'s show' if negative != 1 else ' shows'} stock below zero, so the counts need checking."
    elif low > max(5, active * 0.1):
        f.status, f.headline = "weak", f"{low} products are running low."
    elif low or slow_value > 0:
        f.status = "moderate"
        f.headline = (f"{low} product{'s are' if low != 1 else ' is'} running low." if low
                      else f"{money(slow_value)} is sitting in stock that has not sold for 60 days.")
    else:
        f.headline = "Products are in stock and selling."
    if negative and f.status != "weak":
        f.why.append(f"{negative} product(s) show stock below zero: count them and fix with Change the number.")
    if slow_value > 0 and f.status != "moderate":
        f.why.append(f"{money(slow_value)} is in {slow_count} product(s) that have not sold for 60 days.")
    if f.status != "good":
        f.actions = [a for a in [
            "Open Stock alerts and order what is out or low." if out_selling or low else "",
            "Count the products below zero and correct them." if negative else "",
            "Stop reordering products that do not sell; consider a discount to clear them." if slow_value else "",
        ] if a]
    return f


# ---------------------------------------------------------------- overall

def overall(findings: list[Finding]) -> dict:
    """The overall view never hides a critical problem behind good results elsewhere."""
    judged = [f for f in findings if f.status != "insufficient"]
    core = [f for f in findings if f.key in ("profitability", "cash", "sales")]
    if not judged or (core and all(f.status == "insufficient" for f in core)):
        return {"status": "insufficient", "label": "Not enough data",
                "headline": "Record a few weeks of sales, expenses and payments to see your business health.", "why": []}
    critical = [f for f in judged if SEVERITY.get(f.status, 3) == 0]
    weak = [f for f in judged if SEVERITY.get(f.status, 3) == 1]
    moderate = [f for f in judged if SEVERITY.get(f.status, 3) == 2]
    if critical:
        status, label = "critical", "Needs urgent attention"
        headline = "Fix this first: " + " ".join(f.headline for f in critical)
    elif weak:
        status, label = "weak", "Needs attention"
        headline = "Some areas need attention: " + ", ".join(f.title.lower() for f in weak) + "."
    elif moderate:
        status, label = "moderate", "Mostly fine"
        headline = "Nothing urgent, but keep an eye on " + ", ".join(f.title.lower() for f in moderate) + "."
    else:
        status, label = "good", "Healthy"
        headline = "Profit, cash, sales, debts and stock all look fine."
    why = ["This is the most serious of the five areas below, not an average: one serious problem is never hidden by good results elsewhere."]
    missing = [f.title.lower() for f in findings if f.status == "insufficient"]
    if missing:
        why.append("Not judged yet (not enough records): " + ", ".join(missing) + ".")
    return {"status": status, "label": label, "headline": headline, "why": why}
