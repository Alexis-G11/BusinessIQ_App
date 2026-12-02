from datetime import date

from app.services.stock_notify import render_email
from app.services.stock_orders import pending_status, stock_status


def test_traffic_light():
    assert stock_status(0, 5) == "out" and stock_status(-2, 5) == "out"
    assert stock_status(5, 5) == "low" and stock_status(6, 5) == "in"


def test_pending_status():
    d = date(2026, 12, 2)
    assert pending_status(date(2026, 12, 1), d) == "overdue"
    assert pending_status(d, d) == "due_today"
    assert pending_status(date(2026, 12, 9), d) == "pending"


EMPTY_LOW = {"items": [], "out_count": 0, "low_count": 0, "soon_count": 0}
EMPTY_ARR = {"due_today": [], "overdue": [], "due_today_count": 0, "overdue_count": 0}


def test_no_email_when_nothing_needs_the_owner():
    assert render_email("Shop", EMPTY_LOW, EMPTY_ARR) is None


def test_email_lists_what_to_do():
    low = {**EMPTY_LOW, "out_count": 1, "low_count": 1, "items": [
        {"name": "Soap <bar>", "status": "out", "stock": 0, "buy": 12, "pending": 0, "unit": "piece"},
        {"name": "Sugar 1kg", "status": "low", "stock": 3, "buy": 40, "pending": 10, "unit": "bag"},
        {"name": "Salt", "status": "low", "stock": 1, "buy": 0, "pending": 50, "unit": "bag"}]}
    arr = {**EMPTY_ARR, "due_today_count": 1, "due_today": [
        {"name": "Rice 25kg", "quantity": 10, "unit": "bag", "supplier": "Kigali Wholesale", "expected_date": "2026-12-02"}]}
    subject, html, text = render_email("Cityline", low, arr)
    assert subject == "Cityline: 1 out of stock, 1 running low, 1 arriving today"
    assert "Salt</b>: 1 bag left, 50 bag already on the way, nothing more to buy" in html
    assert "Soap &lt;bar&gt;" in html and "<bar>" not in html
    assert "Sugar 1kg</b>: 3 bag left, buy about 40 bag (10 bag already on the way)" in html
    assert "Rice 25kg: 10 bag from Kigali Wholesale" in text
