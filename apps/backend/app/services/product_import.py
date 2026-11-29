"""Pure helpers for bulk product import (no database access, fully unit-tested).

The app parses CSV / Excel files in the browser and sends rows here in batches
of up to MAX_BATCH. Every value arrives as text exactly as typed in the file, so
this module is forgiving about formats ("1,500", "RWF 1 500", "12.50") but strict
about meaning (no negative prices, no fractions a currency cannot hold).
"""
import re
import unicodedata
from dataclasses import dataclass
from decimal import Decimal, InvalidOperation

MAX_BATCH = 2000
MAX_QUANTITY = 2_000_000_000
MAX_CENTS = 1_000_000_000_000_000

_SEPARATORS = re.compile(r"[\s,'_]")
_CURRENCY_EDGES = re.compile(r"^[A-Za-z$€£₦¥₹]{1,4}|[A-Za-z$€£₦¥₹]{1,4}$")
_PLAIN_NUMBER = re.compile(r"^-?(\d+(\.\d*)?|\.\d+)$")


_DECIMAL_COMMA = re.compile(r"^-?\d+,\d{1,2}$")       # 2,49  12,5
_EUROPEAN = re.compile(r"^-?\d{1,3}(\.\d{3})+,\d+$")    # 1.200,50  12.345.678,9


def _clean_number(raw: str) -> str:
    """Normalise a spreadsheet number to plain "1234.56".

    Handles thousands separators (1,200  1 200  1'200), a currency code or symbol
    at either end, and decimal commas as written in much of the world
    (2,49 -> 2.49; 1.200,50 -> 1200.50). A comma followed by exactly three digits
    (1,200) is a thousands separator.
    """
    text = _CURRENCY_EDGES.sub("", raw.strip()).strip()
    compact = re.sub(r"[\s\u00a0\u202f']", "", text)
    if _EUROPEAN.match(compact):
        return compact.replace(".", "").replace(",", ".")
    if _DECIMAL_COMMA.match(compact):
        return compact.replace(",", ".")
    return _SEPARATORS.sub("", compact)
_TRUE = {"1", "true", "yes", "y", "active"}
_FALSE = {"0", "false", "no", "n", "inactive", "archived"}


class RowError(ValueError):
    pass


@dataclass(frozen=True)
class ImportRow:
    row_number: int
    name: str
    sku: str | None
    barcode: str | None
    unit: str | None
    category: str | None
    description: str | None
    cost_price_cents: int | None
    selling_price_cents: int | None
    reorder_level: int | None
    opening_stock: int
    is_active: bool | None


_INVISIBLE = re.compile(r"[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202f\u2060\ufeff]")


def clean_text(value) -> str:
    """Normalise spreadsheet text: unicode NFKC, drop invisible characters,
    collapse runs of whitespace, strip Excel's leading apostrophe."""
    text = unicodedata.normalize("NFKC", str(value))
    text = _INVISIBLE.sub(" ", text)
    text = re.sub(r"\s+", " ", text).strip()
    if text.startswith("'"):
        text = text[1:].strip()
    return text


def _text(value, max_length: int, field: str) -> str | None:
    if value is None:
        return None
    text = clean_text(value)
    if not text:
        return None
    if len(text) > max_length:
        raise RowError(f"{field} is longer than {max_length} characters")
    return text


def _code(value, field: str) -> str | None:
    text = _text(value, 64, field)
    if text is None:
        return None
    if field == "barcode":
        text = text.replace(" ", "").replace("-", "")
    # Spreadsheets often turn barcodes into floats such as 6001234567890.0
    if re.fullmatch(r"\d+\.0+", text):
        text = text.split(".")[0]
    if re.fullmatch(r"\d+(\.\d+)?[eE]\+\d+", text):
        raise RowError(f"{field} looks like scientific notation; format the column as text in your spreadsheet")
    return text


def parse_amount_to_cents(value, exponent: int, field: str) -> int | None:
    """'1,500.50' -> 150050 (storage is always 1/100 of the major unit)."""
    if value is None:
        return None
    raw = clean_text(value)
    if raw == "":
        return None
    cleaned = _clean_number(raw)
    if not _PLAIN_NUMBER.match(cleaned):
        raise RowError(f"{field} '{raw}' is not a number")
    try:
        amount = Decimal(cleaned)
    except InvalidOperation as exc:
        raise RowError(f"{field} '{raw}' is not a number") from exc
    if amount < 0:
        raise RowError(f"{field} cannot be negative")
    quantum = Decimal(1).scaleb(-exponent)
    if amount != amount.quantize(quantum):
        places = "no decimals" if exponent == 0 else f"at most {exponent} decimal places"
        raise RowError(f"{field} '{raw}' must have {places} for this currency")
    cents = int(amount * 100)
    if cents > MAX_CENTS:
        raise RowError(f"{field} is too large")
    return cents


def parse_quantity(value, field: str) -> int | None:
    if value is None:
        return None
    raw = clean_text(value)
    if raw == "":
        return None
    cleaned = _clean_number(raw)
    if not _PLAIN_NUMBER.match(cleaned):
        raise RowError(f"{field} '{raw}' is not a whole number")
    try:
        amount = Decimal(cleaned)
    except InvalidOperation as exc:
        raise RowError(f"{field} '{raw}' is not a whole number") from exc
    if amount != amount.to_integral_value():
        raise RowError(f"{field} '{raw}' must be a whole number")
    quantity = int(amount)
    if quantity < 0:
        raise RowError(f"{field} cannot be negative")
    if quantity > MAX_QUANTITY:
        raise RowError(f"{field} is too large")
    return quantity


def parse_bool(value) -> bool | None:
    if value is None:
        return None
    text = str(value).strip().lower()
    if text == "":
        return None
    if text in _TRUE:
        return True
    if text in _FALSE:
        return False
    raise RowError(f"active '{value}' must be yes or no")


def normalize_row(raw: dict, exponent: int, *, require_price: bool) -> ImportRow:
    """Validate one incoming row. Raises RowError with a human message."""
    row_number = int(raw.get("row_number") or 0)
    name = _text(raw.get("name"), 200, "name")
    if not name:
        raise RowError("name is required")
    selling = parse_amount_to_cents(raw.get("selling_price"), exponent, "selling price")
    if require_price and selling is None:
        raise RowError("selling price is required for new products")
    return ImportRow(
        row_number=row_number,
        name=name,
        sku=_code(raw.get("sku"), "SKU"),
        barcode=_code(raw.get("barcode"), "barcode"),
        unit=_text(raw.get("unit"), 32, "unit"),
        category=_text(raw.get("category"), 80, "category"),
        description=_text(raw.get("description"), 1000, "description"),
        cost_price_cents=parse_amount_to_cents(raw.get("cost_price"), exponent, "cost price"),
        selling_price_cents=selling,
        reorder_level=parse_quantity(raw.get("reorder_level"), "reorder level"),
        opening_stock=parse_quantity(raw.get("opening_stock"), "opening stock") or 0,
        is_active=parse_bool(raw.get("active")),
    )


def find_in_batch_duplicates(rows: list[ImportRow]) -> dict[int, str]:
    """Row numbers whose SKU or barcode repeats an earlier row in the same batch."""
    seen_sku: dict[str, int] = {}
    seen_barcode: dict[str, int] = {}
    errors: dict[int, str] = {}
    for row in rows:
        if row.sku:
            key = row.sku.lower()
            if key in seen_sku:
                errors[row.row_number] = f"SKU {row.sku} repeats row {seen_sku[key]}"
                continue
        if row.barcode:
            if row.barcode in seen_barcode:
                errors[row.row_number] = f"barcode {row.barcode} repeats row {seen_barcode[row.barcode]}"
                continue
        if row.sku:
            seen_sku[row.sku.lower()] = row.row_number
        if row.barcode:
            seen_barcode[row.barcode] = row.row_number
    return errors


def opening_stock_value_cents(rows: list[tuple[int, int]]) -> int:
    """Sum of quantity x unit cost (cents) for opening stock."""
    return sum(quantity * cost for quantity, cost in rows)
