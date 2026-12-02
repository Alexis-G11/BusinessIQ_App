"""Reading product lists from Notepad text, tables and the downloadable templates."""
from pathlib import Path

import pytest

from app.services.product_preview import tidy
from app.services.product_reader import field_for, read_text, read_upload

TEMPLATES = Path(__file__).resolve().parents[2] / "frontend" / "public" / "templates"

OWNER_EXAMPLE = """PRODUCT 1
Name: White Rice
Category: Groceries
Purchase Price: 20
Selling Price: 27
Unit: Bag
Quantity in Stock: 100

PRODUCT 2
Name: Cooking Oil
Category: Groceries
Purchase Price: 15
Selling Price: 20
Unit: Carton
Quantity in Stock: 50
"""


def test_owners_notepad_example():
    r = read_text(OWNER_EXAMPLE)
    assert [x["name"] for x in r.rows] == ["White Rice", "Cooking Oil"]
    assert r.rows[0] | {} == {**r.rows[0], "cost_price": "20", "selling_price": "27", "unit": "Bag", "opening_stock": "100"}
    assert r.unreadable == []


def test_labelled_without_blank_lines_or_headings_and_other_separators():
    r = read_text("Name: Sugar\nPrice = 1500\nQty - 20\nName: Salt\nPrice: 300\nStock: 40\n")
    assert [(x["name"], x["selling_price"], x["opening_stock"]) for x in r.rows] == [("Sugar", "1500", "20"), ("Salt", "300", "40")]


def test_instruction_lines_are_skipped():
    r = read_text("# Type your products below\n# Only Name and Selling Price are required\n\nName: Soap\nSelling Price: 500\n")
    assert len(r.rows) == 1 and r.unreadable == []


@pytest.mark.parametrize("text", [
    "Item\tPrice\tQty\nSoap\t500\t30\nBread\t1,200\t10\n",
    "Item;Price;Qty\nSoap;500;30\nBread;1,200;10\n",
    "Item,Price,Qty\nSoap,500,30\nBread,\"1,200\",10\n",
    "Item | Price | Qty\nSoap | 500 | 30\nBread | 1,200 | 10\n",
])
def test_delimited_lists(text):
    r = read_text(text)
    assert [(x["name"], x["selling_price"], x["opening_stock"]) for x in r.rows] == [("Soap", "500", "30"), ("Bread", "1,200", "10")]


def test_aligned_columns_keep_their_place_when_a_value_is_missing():
    r = read_text("Name            Category     Price    Qty\nMilk 1L                      1200     40\nEggs tray       Dairy        4500     12\n")
    assert r.rows[0] == {"name": "Milk 1L", "selling_price": "1200", "opening_stock": "40", "row_number": 2, "source": "file"}
    assert r.rows[1]["category"] == "Dairy"


def test_free_sentences_go_to_the_ai_fallback_not_into_products():
    r = read_text("I have 20 bags of sugar at 1500 each and soap 500\n")
    assert r.rows == [] and r.unreadable


def test_heading_words():
    assert field_for("Selling Price (RWF)") == "selling_price"
    assert field_for("Quantity in stock") == "opening_stock"
    assert field_for("Buying price") == "cost_price"
    assert field_for("Item") == "name"
    assert field_for("Colour") is None


def test_tidy_quantities_and_prices():
    assert tidy({"name": "Rice", "opening_stock": "100 bags"}) == {"name": "Rice", "opening_stock": "100", "unit": "bag"}
    assert tidy({"name": "Rice", "selling_price": "27 each", "cost_price": "20 per bag"})["selling_price"] == "27"
    assert tidy({"name": "Rice", "unit": "Cartons"})["unit"] == "carton"


@pytest.mark.parametrize("name", ["businessiq-products-excel.xlsx",
                                  "businessiq-products-word.docx", "businessiq-products-sample.pdf"])
def test_every_template_reads_back_exactly(name):
    r = read_upload(name, (TEMPLATES / name).read_bytes())
    assert [x["name"] for x in r.rows] == ["White Rice 25kg", "Cooking Oil 5L", "Sardines in tomato sauce", "Biscuits"]
    sardines = r.rows[2]
    assert sardines["category"] == "Canned Food" and float(sardines["selling_price"]) == 1.5
    assert sardines["opening_stock"] == "200" and sardines["barcode"] == "6001234567890"
    assert r.unreadable == []


def test_old_formats_and_damaged_files_get_a_plain_message():
    with pytest.raises(ValueError, match="old Excel"):
        read_upload("list.xls", b"\xd0\xcf\x11\xe0")
    with pytest.raises(ValueError, match="old Word"):
        read_upload("list.doc", b"\xd0\xcf\x11\xe0")
    with pytest.raises(ValueError, match="could not be opened"):
        read_upload("list.xlsx", b"PK\x03\x04broken")
