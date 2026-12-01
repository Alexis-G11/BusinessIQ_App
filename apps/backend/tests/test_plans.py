from app.config import settings
from app.plans import PLANS, cheapest_plan_with, effective_plan, feature_for_path, features_for


def test_prices_and_order():
    assert [p.price_usd for p in PLANS.values()] == [5, 12, 19]
    assert PLANS["starter"].features < PLANS["growth"].features < PLANS["pro"].features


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
    monkeypatch.setattr(settings, "billing_enabled", False)
    assert effective_plan("active", "starter") == "pro"           # free pilot: everything
    monkeypatch.setattr(settings, "billing_enabled", True)
    assert effective_plan("trialing", "starter") == "pro"          # trial: everything
    assert effective_plan("active", "growth") == "growth"
    assert "ai_assistant" not in features_for("active", "growth")
    assert cheapest_plan_with("ai_assistant").key == "pro" and cheapest_plan_with("purchases").key == "growth"
