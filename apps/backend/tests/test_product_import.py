import pytest

from app.services.product_import import (
    RowError,
    find_in_batch_duplicates,
    normalize_row,
    opening_stock_value_cents,
    parse_amount_to_cents,
    parse_quantity,
)


@pytest.mark.parametrize(
    "raw,exponent,expected",
    [
        ("1500", 0, 150000),
        ("1,500", 0, 150000),
        ("RWF 1 500", 0, 150000),
        ("12.50", 2, 1250),
        ("$12.5", 2, 1250),
        ("0", 2, 0),
        ("", 2, None),
        (None, 2, None),
    ],
)
def test_amounts_are_parsed_forgivingly(raw, exponent, expected):
    assert parse_amount_to_cents(raw, exponent, "price") == expected


@pytest.mark.parametrize("raw", ["-5", "abc", "1e5", "1.2.3", "12x4"])
def test_bad_amounts_are_rejected(raw):
    with pytest.raises(RowError):
        parse_amount_to_cents(raw, 2, "price")


def test_amount_precision_follows_currency():
    with pytest.raises(RowError, match="no decimals"):
        parse_amount_to_cents("1500.50", 0, "price")
    with pytest.raises(RowError, match="2 decimal"):
        parse_amount_to_cents("1.234", 2, "price")


def test_quantities_must_be_whole_and_non_negative():
    assert parse_quantity("1,200", "stock") == 1200
    assert parse_quantity("3.0", "stock") == 3
    with pytest.raises(RowError):
        parse_quantity("2.5", "stock")
    with pytest.raises(RowError):
        parse_quantity("-1", "stock")


def test_normalize_row_cleans_spreadsheet_barcodes():
    row = normalize_row(
        {"row_number": 2, "name": " Sugar 1kg ", "barcode": "6001234567890.0", "selling_price": "1,800",
         "cost_price": "1500", "opening_stock": "40", "active": "yes"},
        0,
        require_price=True,
    )
    assert row.name == "Sugar 1kg"
    assert row.barcode == "6001234567890"
    assert row.selling_price_cents == 180000
    assert row.cost_price_cents == 150000
    assert row.opening_stock == 40
    assert row.is_active is True


def test_scientific_notation_barcode_is_explained():
    with pytest.raises(RowError, match="scientific notation"):
        normalize_row({"name": "X", "barcode": "6.00123E+12", "selling_price": "1"}, 2, require_price=True)


def test_new_products_need_a_name_and_price():
    with pytest.raises(RowError, match="name"):
        normalize_row({"selling_price": "1"}, 2, require_price=True)
    with pytest.raises(RowError, match="selling price"):
        normalize_row({"name": "Rice"}, 2, require_price=True)
    assert normalize_row({"name": "Rice"}, 2, require_price=False).selling_price_cents is None


def test_in_batch_duplicates_are_flagged_after_first_occurrence():
    rows = [
        normalize_row({"row_number": 2, "name": "A", "sku": "S1", "selling_price": "1"}, 2, require_price=True),
        normalize_row({"row_number": 3, "name": "B", "sku": "s1", "selling_price": "1"}, 2, require_price=True),
        normalize_row({"row_number": 4, "name": "C", "barcode": "99", "selling_price": "1"}, 2, require_price=True),
        normalize_row({"row_number": 5, "name": "D", "barcode": "99", "selling_price": "1"}, 2, require_price=True),
    ]
    errors = find_in_batch_duplicates(rows)
    assert set(errors) == {3, 5}
    assert "row 2" in errors[3]


def test_opening_stock_value():
    assert opening_stock_value_cents([(10, 150), (0, 999), (3, 100)]) == 1800


def test_spreadsheet_text_is_cleaned():
    row = normalize_row(
        {"row_number": 2, "name": "  Fresh Milk ​ 1L\t", "barcode": "'600 1234-567890", "sku": " SKU  01 ",
         "selling_price": " 1,250.00", "category": " Dairy\n"},
        2,
        require_price=True,
    )
    assert row.name == "Fresh Milk 1L"
    assert row.barcode == "6001234567890"
    assert row.sku == "SKU 01"
    assert row.selling_price_cents == 125000
    assert row.category == "Dairy"


@pytest.mark.parametrize(
    "raw, exponent, cents",
    [
        ("2,49", 2, 249),            # decimal comma: 2.49, never 249.00
        ("12,5", 2, 1250),
        ("1.200,50", 2, 120050),     # European thousands + decimal comma
        ("12.345.678,9", 2, 1234567890),
        ("1,200", 0, 120000),        # comma + 3 digits = thousands
        ("1,200.50", 2, 120050),
        ("RWF 1 200", 0, 120000),
        ("€ 3,99", 2, 399),
        ("1'250.00", 2, 125000),
    ],
)
def test_world_number_formats(raw, exponent, cents):
    assert parse_amount_to_cents(raw, exponent, "price") == cents


def test_decimal_comma_rejected_for_whole_number_currency():
    with pytest.raises(RowError):
        parse_amount_to_cents("2,49", 0, "price")
