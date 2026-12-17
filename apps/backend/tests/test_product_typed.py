from app.services.product_reader import read_typed


def names(res):
    return [r["name"] for r in res.rows]


def test_one_per_line_with_commas():
    res = read_typed("Rice 25kg, 32000, 10 bags\nCooking oil 5L, 9500, 12, 8000\nSugar 1kg, 1500")
    assert names(res) == ["Rice 25kg", "Cooking oil 5L", "Sugar 1kg"]
    assert res.rows[0]["selling_price"] == "32000" and res.rows[0]["opening_stock"] == "10 bags"
    assert res.rows[1]["cost_price"] == "8000"
    assert "opening_stock" not in res.rows[2]


def test_thousands_separator_kept_together():
    res = read_typed("Rice 25kg, 32,000, 10\nMilk, 1,500, 2,000")
    assert res.rows[0]["selling_price"] == "32000" and res.rows[0]["opening_stock"] == "10"
    assert res.rows[1]["selling_price"] == "1500" and res.rows[1]["opening_stock"] == "2000"


def test_without_commas_numbers_at_the_end():
    res = read_typed("Sugar 1kg 1500 50\nSoap Omo 500g 1200\n- Bread 800 20 600")
    assert res.rows[0] == {**res.rows[0], "name": "Sugar 1kg", "selling_price": "1500", "opening_stock": "50"}
    assert res.rows[1]["name"] == "Soap Omo 500g" and res.rows[1]["selling_price"] == "1200"
    assert res.rows[2]["name"] == "Bread" and res.rows[2]["cost_price"] == "600"


def test_name_only_still_listed_so_preview_asks_for_price():
    res = read_typed("Matches\n\n")
    assert res.rows == [{"name": "Matches", "row_number": 1, "source": "typed"}]


def test_labelled_blocks_and_headings_still_work():
    res = read_typed("Name: Rice\nPrice: 1500\nQty: 20\n\nName: Beans\nPrice: 900\n")
    assert names(res) == ["Rice", "Beans"]
    res = read_typed("Product, Price, Qty\nRice, 1500, 20\nBeans, 900, 5")
    assert names(res) == ["Rice", "Beans"] and res.rows[1]["opening_stock"] == "5"


def test_comment_lines_and_empty():
    assert read_typed("# my list\n\n").rows == []
    assert names(read_typed("// shop\nTea, 300")) == ["Tea"]


def test_the_official_template_keeps_stock_on_hand():
    # BusinessIQ's own template calls the column "Stock on hand"; it used to be dropped.
    from pathlib import Path
    from app.services.product_reader import read_upload
    t = Path(__file__).resolve().parents[2] / "frontend/public/templates/businessiq-products-template.xlsx"
    rows = read_upload(t.name, t.read_bytes()).rows
    assert rows[0]["opening_stock"] == "40" and rows[0]["reorder_level"] == "10"
