from datetime import date

import pytest

from app.services.product_import import RowError
from app.services.sales_import import line_amounts, parse_line, parse_method, parse_sale_date


@pytest.mark.parametrize("raw, order, expected", [
    ("2026-11-28", "dmy", date(2026, 11, 28)),
    ("2026-11-28 14:05:31", "dmy", date(2026, 11, 28)),
    ("2026-11-28T14:05:31Z", "dmy", date(2026, 11, 28)),
    ("28/11/2026", "dmy", date(2026, 11, 28)),
    ("11/28/2026", "mdy", date(2026, 11, 28)),
    ("28-11-26", "dmy", date(2026, 11, 28)),
    ("28.11.2026 09:12", "dmy", date(2026, 11, 28)),
    ("46354", "dmy", date(2026, 11, 28)),          # Excel day number
    ("28 Nov 2026", "dmy", date(2026, 11, 28)),
])
def test_pos_dates(raw, order, expected):
    assert parse_sale_date(raw, order) == expected


def test_impossible_date_is_rejected():
    with pytest.raises(RowError):
        parse_sale_date("31/02/2026")


@pytest.mark.parametrize("raw, method", [
    ("Cash", "cash"), ("MoMo", "mobile_money"), ("MTN Mobile Money", "mobile_money"), ("Airtel money", "mobile_money"),
    ("VISA", "card"), ("Card", "card"), ("Bank transfer", "bank"), ("voucher", "other"), (None, "cash"),
])
def test_payment_methods(raw, method):
    assert parse_method(raw) == method


def _line(**kw):
    raw = {"row_number": 2, "date": "2026-11-28", "receipt": "R1", "product": "Sugar 1kg", **kw}
    return parse_line(raw, kw.pop("_exp", 2), date_order="dmy", default_method="cash")


def test_unit_price_and_discount():
    line = _line(quantity="3", unit_price="2.50", discount="0.50")
    assert line_amounts(line, 0, 2) == (750, 50)


def test_line_total_only_rounds_up_and_discounts_the_difference():
    # 3 for 10.00: unit 3.34, gross 10.02, discount 0.02, paid exactly 10.00
    line = _line(quantity="3", line_total="10.00")
    gross, disc = line_amounts(line, 0, 2)
    assert gross - disc == 1000 and gross == 1002


def test_whole_number_currency():
    line = parse_line({"row_number": 2, "date": "2026-11-28", "product": "Rice", "quantity": "3", "line_total": "1,000"},
                      0, date_order="dmy", default_method="cash")
    gross, disc = line_amounts(line, 0, 0)
    assert gross - disc == 100000 and gross % 100 == 0   # whole francs
    with pytest.raises(RowError):
        parse_line({"row_number": 2, "date": "2026-11-28", "product": "Rice", "unit_price": "333.50"}, 0, date_order="dmy", default_method="cash")


def test_weighed_item_becomes_one_unit_at_amount_charged():
    line = _line(quantity="0.75", unit_price="8.00")
    assert line.weighed and line.quantity == 1 and line.net_line_cents == 600


@pytest.mark.parametrize("fields", [
    {"quantity": "-1", "unit_price": "2.00"},
    {"quantity": "1", "line_total": "-2.00"},
    {"quantity": "1", "line_total": "(2.00)"},
    {"quantity": "1", "unit_price": "2.00", "type": "Return"},
    {"quantity": "1", "unit_price": "2.00", "type": "REFUND"},
])
def test_refund_lines_are_recognised(fields):
    line = _line(**fields)
    assert line.refund and line.quantity == 1
    assert line.receipt_key.endswith("|refund")


def test_sale_line_is_not_a_refund():
    line = _line(quantity="1", unit_price="2.00", type="Sale")
    assert not line.refund and not line.receipt_key.endswith("|refund")


def test_zero_quantity_is_rejected():
    with pytest.raises(RowError):
        _line(quantity="0", unit_price="2.00")


def test_rows_without_receipt_get_a_stable_key():
    a = parse_line({"row_number": 2, "date": "2026-11-28", "product": "Rice", "quantity": "4", "line_total": "20"}, 2, date_order="dmy", default_method="cash")
    b = parse_line({"row_number": 9, "date": "2026-11-28", "product": "rice", "quantity": "4", "line_total": "20"}, 2, date_order="dmy", default_method="cash")
    assert a.receipt_key == b.receipt_key  # same report uploaded again -> same key
