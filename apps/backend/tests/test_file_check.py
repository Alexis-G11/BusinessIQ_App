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


def test_fix_list_says_row_column_found_and_what_to_do():
    from app.services.file_check import fix_list

    res = _file([["My shop products"], [], ["Product name", "Selling price", "Stock"],
                                               ["Sofa set", "45k", "3"], ["Bed frame", "30000", "two"]])
    rows = [
        {"file_row": 4, "values": {"name": "Sofa set"}, "found": {"selling_price": "45k"},
         "issues": [{"field": "selling_price", "level": "error", "message": "Selling price must be a number."}]},
        {"file_row": 5, "values": {"name": "Bed frame"}, "found": {"opening_stock": "two"},
         "issues": [{"field": "opening_stock", "level": "warning", "message": "Stock must be a whole number."}]},
    ]
    fixes = fix_list(res, rows)
    assert [(f["row"], f["column"], f["found"]) for f in fixes] == [(4, "B", "45k"), (5, "C", "two")]
    assert all(f["fix"] for f in fixes)


def test_fix_file_marks_problem_cells_in_red_and_reads_back_cleanly():
    import asyncio

    from app.routers.products import FixFileIn, product_fix_file

    rows = [{"file_row": 4, "values": {"name": "Sofa set", "selling_price": ""}, "found": {"selling_price": "45k"},
             "issues": [{"field": "selling_price", "level": "error", "message": "Selling price must be a number."}]},
            {"file_row": 5, "values": {"name": "Bed frame", "selling_price": "30000"}, "found": {}, "issues": []}]
    r = asyncio.run(product_fix_file(FixFileIn(rows=rows, file_name="shop.xlsx"), ctx=None))
    assert r.headers["x-problems"] == "1"
    assert 'shop - to fix.xlsx' in r.headers["content-disposition"]
    wb = openpyxl.load_workbook(io.BytesIO(r.body))
    ws = wb["Products"]
    assert ws["A2"].value == "Sofa set" and ws["B2"].value == "45k" and ws["L2"].value == 4
    assert ws["B2"].fill.fgColor.rgb.endswith("FDE2E1") and ws["B2"].comment is not None
    assert "number" in ws["K2"].value.lower()
    assert ws["K3"].value is None and ws["B3"].value == "30000"
    assert "How to fix" in wb.sheetnames
    # After fixing, the same file uploads with no complaints about the two helper columns.
    ws["B2"] = "45000"
    buf = io.BytesIO(); wb.save(buf)
    back = read_upload("shop - to fix.xlsx", buf.getvalue())
    assert [x.get("selling_price") for x in back.rows][:2] == ["45000", "30000"]
    assert not [m for m in file_check(back) if "what to fix" in str(m).lower()]
