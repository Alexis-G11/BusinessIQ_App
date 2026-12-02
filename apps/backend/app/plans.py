"""BusinessIQ plans: what each price includes. Change prices, features and limits here only.

How access is decided (see `features_for`):
* Billing switched off (free pilot): every business gets everything.
* On a free trial: everything (the top plan), so owners see the full product before choosing.
* Paid (subscription_status "active"): the features of the business's own plan.
The API enforces this (`plan_guard`), so a locked feature can't be reached by calling the API directly.
"""
from dataclasses import dataclass, field

from fastapi import Depends, HTTPException, Request

from app.config import settings
from app.permissions import OrgContext, get_org_context

# Feature keys -> what an owner sees on the Plan page.
FEATURES: dict[str, str] = {
    "sales": "Sales & POS, receipts and daily totals",
    "products": "Products, inventory and stock counts",
    "expenses": "Expenses",
    "dashboard": "Today, Dashboard and 14-day sales forecast",
    "income_statement": "Profit and loss report",
    "setup_check": "Setup guide and data check",
    "sales_import": "Upload sales from your POS",
    "purchases": "Purchases, suppliers and what you owe",
    "credit": "Customers, credit sales, invoices and payments",
    "receivables": "Receivables and payables",
    "stock_alerts": "Stock alerts and reorder suggestions",
    "business_health": "Business Health check",
    "full_reports": "Balance sheet and cash flow reports",
    "multi_currency": "Extra currencies (USD, LRD and more)",
    "analytics": "Analytics: trends, busy days, margins",
    "ai_products": "Add products by telling the AI (write or say your list)",
    "ai_assistant": "AI Assistant",
    "activity_log": "Team activity log",
    "voice_bookkeeping": "WhatsApp bookkeeping: record sales and expenses by text or voice note (coming soon)",
}


@dataclass(frozen=True)
class Plan:
    key: str
    name: str
    price_usd: int
    tagline: str
    features: frozenset[str]
    max_users: int
    max_extra_currencies: int
    highlights: list[str] = field(default_factory=list)


_STARTER = {"sales", "products", "expenses", "dashboard", "income_statement", "setup_check"}
_GROWTH = _STARTER | {"sales_import", "purchases", "credit", "receivables", "stock_alerts", "business_health",
                      "full_reports", "multi_currency", "ai_products"}
_PRO = _GROWTH | {"analytics", "ai_assistant", "activity_log", "voice_bookkeeping"}

PLANS: dict[str, Plan] = {
    "starter": Plan("starter", "Starter", 5, "For a small shop keeping its first digital books.", frozenset(_STARTER),
                    max_users=2, max_extra_currencies=0),
    "growth": Plan("growth", "Growth", 12, "For shops that buy on credit, sell on credit and stock many products.",
                   frozenset(_GROWTH), max_users=5, max_extra_currencies=2),
    "pro": Plan("pro", "Pro", 19, "For supermarkets and busy shops that want AI and deeper insight.",
                frozenset(_PRO), max_users=15, max_extra_currencies=5),
}
PLAN_ORDER = ["starter", "growth", "pro"]
TOP_PLAN = "pro"

# API paths locked to a feature (longest prefix wins). Methods: None = all methods.
PATH_FEATURES: list[tuple[str, set[str] | None, str]] = [
    ("/api/v1/sales/import", None, "sales_import"),
    ("/api/v1/products/ai", None, "ai_products"),
    ("/api/v1/purchases", None, "purchases"),
    ("/api/v1/suppliers", None, "purchases"),
    ("/api/v1/payables", None, "receivables"),
    ("/api/v1/receivables", None, "receivables"),
    ("/api/v1/owed", None, "receivables"),
    ("/api/v1/payments/supplier", None, "purchases"),
    ("/api/v1/payments", None, "credit"),
    ("/api/v1/customers", None, "credit"),
    ("/api/v1/analytics/alerts", None, "stock_alerts"),
    ("/api/v1/stock/low", None, "stock_alerts"),
    ("/api/v1/stock/alert-settings", None, "stock_alerts"),
    ("/api/v1/stock/orders", None, "purchases"),
    ("/api/v1/stock/pending", None, "purchases"),
    ("/api/v1/stock/receive", None, "purchases"),
    ("/api/v1/analytics/live", None, "analytics"),
    ("/api/v1/health", None, "business_health"),
    ("/api/v1/reports/balance-sheet", None, "full_reports"),
    ("/api/v1/reports/cash-flow", None, "full_reports"),
    ("/api/v1/reports/trial-balance", None, "full_reports"),
    ("/api/v1/reports/ledger", None, "full_reports"),
    ("/api/v1/reports/doc/balance", None, "full_reports"),
    ("/api/v1/reports/doc/cash", None, "full_reports"),
    ("/api/v1/reports/xlsx/balance", None, "full_reports"),
    ("/api/v1/reports/xlsx/cash", None, "full_reports"),
    ("/api/v1/reports/xlsx/all", None, "full_reports"),
    ("/api/v1/reports/activity", None, "full_reports"),
    ("/api/v1/currencies", {"POST", "PATCH", "PUT"}, "multi_currency"),
    ("/api/v1/assistant/chat", None, "ai_assistant"),
    ("/api/v1/audit", None, "activity_log"),
]


def effective_plan(subscription_status: str, plan: str | None) -> str:
    """The plan whose features apply right now."""
    if not settings.billing_enabled or subscription_status == "trialing":
        return TOP_PLAN
    return plan if plan in PLANS else "starter"


def features_for(subscription_status: str, plan: str | None) -> frozenset[str]:
    return PLANS[effective_plan(subscription_status, plan)].features


def cheapest_plan_with(feature: str) -> Plan:
    return next(PLANS[k] for k in PLAN_ORDER if feature in PLANS[k].features)


def feature_for_path(method: str, path: str) -> str | None:
    best = None
    for prefix, methods, feature in PATH_FEATURES:
        if (path == prefix or path.startswith(prefix + "/") or path.startswith(prefix + "?")) and (methods is None or method in methods):
            if best is None or len(prefix) > len(best[0]):
                best = (prefix, feature)
    return best[1] if best else None


def upgrade_error(feature: str) -> HTTPException:
    plan = cheapest_plan_with(feature)
    return HTTPException(
        status_code=402,
        detail=f"{FEATURES[feature].split(' (')[0]} is part of the {plan.name} plan (${plan.price_usd}/month). Upgrade on the Plan page to use it.",
        headers={"X-Required-Plan": plan.key, "X-Feature": feature},
    )


async def plan_guard(request: Request, ctx: OrgContext = Depends(get_org_context)) -> None:
    """Refuse API calls to features outside the business's plan (402 Payment Required)."""
    feature = feature_for_path(request.method, request.url.path)
    if feature is None:
        return
    if feature not in features_for(ctx.subscription_status, getattr(ctx, "plan", None)):
        raise upgrade_error(feature)


def require_feature(feature: str):
    async def checker(ctx: OrgContext = Depends(get_org_context)) -> None:
        if feature not in features_for(ctx.subscription_status, getattr(ctx, "plan", None)):
            raise upgrade_error(feature)
    return checker


def plan_limits(ctx: OrgContext) -> Plan:
    """The plan whose limits apply (staff seats, extra currencies)."""
    return PLANS[effective_plan(ctx.subscription_status, getattr(ctx, "plan", None))]


def limit_error(what: str, used: int, plan: Plan) -> HTTPException:
    nxt = next((PLANS[k] for k in PLAN_ORDER[PLAN_ORDER.index(plan.key) + 1:]), None)
    more = f" The {nxt.name} plan (${nxt.price_usd}/month) allows more." if nxt else ""
    return HTTPException(status_code=402, detail=f"Your {plan.name} plan allows {used} {what}.{more}",
                         headers={"X-Required-Plan": nxt.key if nxt else plan.key})
