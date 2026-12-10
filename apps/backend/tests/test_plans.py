from app.config import settings
from app.plans import PLANS, cheapest_plan_with, effective_plan, feature_for_path, features_for


def test_prices_and_order():
    assert list(PLANS) == ["simple", "full"]
    assert PLANS["simple"].features < PLANS["full"].features


def test_paths_map_to_features():
    assert feature_for_path("GET", "/api/v1/purchases") == "purchases"
    assert feature_for_path("POST", "/api/v1/payments/supplier") == "purchases"
    assert feature_for_path("GET", "/api/v1/payments/abc") == "credit"
    assert feature_for_path("POST", "/api/v1/assistant/chat") == "ai_assistant"
    assert feature_for_path("GET", "/api/v1/assistant/status") is None
    assert feature_for_path("GET", "/api/v1/currencies") is None
    assert feature_for_path("POST", "/api/v1/currencies") == "multi_currency"
    assert feature_for_path("GET", "/api/v1/reports/income-statement") is None
    assert feature_for_path("GET", "/api/v1/reports/balance-sheet") == "full_reports"
    assert feature_for_path("POST", "/api/v1/sales") is None
    assert feature_for_path("POST", "/api/v1/sales/import") == "sales_import"


def test_who_gets_what(monkeypatch):
    # Always the business's own plan, in the pilot and on trial too. New businesses are on Simple.
    for billing in (False, True):
        monkeypatch.setattr(settings, "billing_enabled", billing)
        assert effective_plan("trialing", "simple") == "simple"
        assert effective_plan("active", "full") == "full"
        assert effective_plan("active", None) == "simple"
    assert effective_plan("active", "pro") == "full" and effective_plan("active", "growth") == "simple"
    simple = features_for("active", "simple")
    # The eight Simple modules: Today, Health, Sales & POS, Inventory, Stock alerts, Contacts, Payments, Expenses.
    assert {"dashboard", "business_health", "sales", "sales_import", "products", "purchases", "stock_alerts",
            "credit", "expenses"} <= simple
    # Full only: AI Assistant, Analytics, Financial Obligations, formal reports.
    for f in ("ai_assistant", "analytics", "receivables", "full_reports"):
        assert f not in simple and f in features_for("active", "full")
        assert cheapest_plan_with(f).key == "full"
    assert feature_for_path("GET", "/api/v1/owed/receivables") == "receivables"
    assert feature_for_path("GET", "/api/v1/analytics/dashboard") == "analytics"
    assert feature_for_path("GET", "/api/v1/reports/xlsx/expenses") == "expenses"
    assert feature_for_path("GET", "/api/v1/reports/doc/income") == "full_reports"
