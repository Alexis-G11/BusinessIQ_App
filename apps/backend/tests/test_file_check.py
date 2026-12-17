import io

import openpyxl

from app.services.file_check import file_check
from app.services.product_reader import field_for, read_upload


def _file(rows):
    wb = openpyxl.Workbook()
    ws = wb.active
    for r in rows:
        ws.append(r)
    b = io.BytesIO()
    wb.save(b)
    return read_upload("list.xlsx", b.getvalue())


def test_close_spellings_and_common_headings_are_understood():
    for h, f in [("Sellng price", "selling_price"), ("Stock on hand", "opening_stock"), ("Qty avail", "opening_stock"),
                 ("Quantity in stock (bags)", "opening_stock"), ("Active", "active")]:
        assert field_for(h) == f, h


def test_a_clean_file_has_nothing_to_report():
    r = _file([["Product name", "Selling price", "Cost price", "Stock on hand"], ["Sofa set", "90000", "70000", "3"]])
    assert r.rows[0]["opening_stock"] == "3" and file_check(r) == []


def test_left_out_and_missing_columns_are_explained():
    r = _file([["Product name", "Selling price", "Stock remaining in shop", "Colour"], ["Sofa set", "90000", "3", "brown"]])
    msgs = " ".join(m["message"] for m in file_check(r))
    assert "Stock remaining in shop" in msgs and "rename it “Stock on hand”" in msgs   # data would be lost: say how to fix
    assert "“Colour” isn't used" in msgs and "No cost price column" in msgs


def test_no_heading_row_says_which_headings_to_rename():
    r = _file([["Item", "Amount we sell for", "Total stock left"], ["Sofa set", "90000", "3"]])
    m = file_check(r)
    assert m[0]["level"] == "error" and "“Total stock left” → “Stock on hand”" in m[0]["message"]
