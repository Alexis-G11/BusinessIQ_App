"""Read a product list from whatever file the owner has: Excel, Word, PDF, Notepad or CSV.

Rules first:
- Tables (Excel sheets, Word tables, CSV, tab/semicolon/pipe-separated text) are read by
  their column headings ("Selling price", "Price", "Qty", "Unit"...).
- Labelled text, as typed in Notepad, is read record by record:

      PRODUCT 1
      Name: White Rice
      Selling Price: 27

  "Key: value", "Key - value" and "Key = value" all work; a new record starts at a
  "PRODUCT n" line, a blank line after a complete record, or when a name repeats.

What the rules cannot read is passed to AI when the server has it (ai_read), and those
rows are marked so the owner checks them. Nothing here saves anything: the owner sees
every row in a preview first.
"""
from __future__ import annotations

import csv
import io
import logging
import contextvars
import difflib
import re
import zipfile
from dataclasses import dataclass, field

from app.services.product_import import clean_text

logger = logging.getLogger(__name__)

MAX_FILE_BYTES = 10 * 1024 * 1024
MAX_ROWS = 5000
FIELDS = ("name", "category", "cost_price", "selling_price", "unit", "opening_stock", "barcode", "sku",
          "reorder_level", "description", "active")

# Headings and labels people use, by field (compared without spaces, case or punctuation).
_SYNONYMS = {
    "name": ["name", "productname", "product", "item", "itemname", "goods", "article", "productdescription", "itemdescription"],
    "category": ["category", "productcategory", "type", "group", "department", "section", "class"],
    "cost_price": ["purchaseprice", "cost", "costprice", "buyingprice", "buyprice", "unitcost", "purchase", "costperunit",
                   "wholesaleprice", "purchasecost", "boughtat", "buyingcost"],
    "selling_price": ["sellingprice", "price", "saleprice", "retailprice", "sellprice", "unitprice", "salesprice",
                      "priceperunit", "soldat", "sellingcost"],
    "unit": ["unit", "uom", "unitofmeasure", "unitofmeasurement", "measure", "measurement", "units"],
    "opening_stock": ["quantity", "qty", "quantityinstock", "stock", "instock", "openingstock", "qtyinstock",
                      "stockonhand", "quantityonhand", "currentstock", "qtyavail", "qtyavailable", "availablestock", "stockleft",
                      "stockquantity", "quantityavailable", "available", "onhand", "stocklevel", "count", "qtyonhand"],
    "barcode": ["barcode", "ean", "upc", "barcodenumber", "gtin", "ean13"],
    "sku": ["sku", "itemcode", "productcode", "code", "skucode", "productid", "itemno", "itemnumber", "ref", "reference"],
    "reorder_level": ["reorderlevel", "reorder", "minimum", "minstock", "minimumstock", "reorderpoint", "alertlevel", "lowstock"],
    "description": ["description", "details", "notes", "note", "remarks"],
    "active": ["active", "isactive", "enabled", "inuse"],
}
_LOOKUP = {syn: f for f, syns in _SYNONYMS.items() for syn in syns}
# "Product description" is a name when there is no other name column; handled in _map_headings.


def _key(s: str) -> str:
    return re.sub(r"[^a-z0-9]", "", clean_text(s).lower())


def field_for(label: str) -> str | None:
    k = _key(label)
    if not k:
        return None
    if k in _LOOKUP:
        return _LOOKUP[k]
    # "Selling Price (RWF)", "Quantity in stock (bags)"
    k2 = _key(re.sub(r"\(.*?\)", "", label))
    if k2 in _LOOKUP:
        return _LOOKUP[k2]
    # Small spelling mistakes: "Sellng price", "Quantitty", "Barcod"
    close = difflib.get_close_matches(k2 or k, [s for s in _LOOKUP if len(s) >= 5], n=1, cutoff=0.86)
    return _LOOKUP[close[0]] if close else None


FIELD_LABELS = {"name": "Product name", "category": "Category", "cost_price": "Cost price", "selling_price": "Selling price",
                "unit": "Unit", "opening_stock": "Stock on hand", "barcode": "Barcode", "sku": "SKU",
                "reorder_level": "Reorder level", "description": "Description", "active": "Active"}


def guess_field(label: str) -> str | None:
    """For a heading that was NOT understood: the column it most likely meant, to suggest a new name."""
    k = _key(re.sub(r"\(.*?\)", "", label)) or _key(label)
    if not k:
        return None
    for syn, f in sorted(_LOOKUP.items(), key=lambda x: -len(x[0])):   # "Total stock left" contains "stock"
        if len(syn) >= 4 and syn in k:
            return f
    close = difflib.get_close_matches(k, list(_LOOKUP), n=1, cutoff=0.6)
    return _LOOKUP[close[0]] if close else None


# Filled by read_table while one file is read, so read_upload can report which columns were used.
_COLUMNS: contextvars.ContextVar[dict | None] = contextvars.ContextVar("product_columns", default=None)


@dataclass
class ReadResult:
    rows: list[dict] = field(default_factory=list)       # raw text values by field, plus row_number and source
    columns: dict = field(default_factory=lambda: {"understood": [], "ignored": []})  # headings, for the file check
    unreadable: list[str] = field(default_factory=list)  # text the rules could not place
    notes: list[str] = field(default_factory=list)
    kind: str = ""


# ---------------------------------------------------------------- tables

def _map_headings(cells: list) -> dict[int, str] | None:
    mapping: dict[int, str] = {}
    for i, c in enumerate(cells):
        f = field_for(str(c or ""))
        if f and f not in mapping.values():
            mapping[i] = f
    if "description" in mapping.values() and "name" not in mapping.values():
        for i, f in list(mapping.items()):
            if f == "description":
                mapping[i] = "name"
    if "name" in mapping.values() and len(mapping) >= 2:
        return mapping
    return None


def read_table(rows: list[list], start_row_number: int = 1) -> tuple[list[dict], bool]:
    """Find the heading row in the first 15 rows, then read every row under it."""
    for h, cells in enumerate(rows[:40]):
        mapping = _map_headings(cells)
        if mapping is None:
            continue
        report = _COLUMNS.get()
        if report is not None:
            for i, c in enumerate(cells):
                heading = clean_text(c) if c is not None else ""
                if not heading:
                    continue
                if i in mapping:
                    report["understood"].append({"heading": heading, "field": mapping[i], "index": i})
                elif heading not in report["ignored"]:
                    report["ignored"].append(heading)
        out = []
        for offset, cells in enumerate(rows[h + 1:], start=h + 2):
            rec = {}
            for i, f in mapping.items():
                if i < len(cells) and cells[i] is not None and clean_text(cells[i]) != "":
                    rec[f] = _cell(cells[i])
            if rec.get("name"):
                rec["row_number"] = start_row_number + offset - 1
                rec["source"] = "file"
                out.append(rec)
        return out, True
    # No heading row was recognised: remember the first row that looks like headings, to explain why.
    report = _COLUMNS.get()
    if report is not None and not report["understood"] and not report.get("headings_not_found"):
        for cells in rows[:15]:
            texts = [clean_text(c) for c in cells if c is not None and clean_text(c)]
            if len(texts) >= 2 and sum(not re.fullmatch(r"[\d.,\s]+", t) for t in texts) >= 2:
                report["headings_not_found"] = texts[:12]
                break
    return [], False


def _cell(v) -> str:
    if isinstance(v, float) and v.is_integer():
        return str(int(v))
    return clean_text(v)


# ---------------------------------------------------------------- labelled text (Notepad)

_PRODUCT_HEADING = re.compile(r"^\s*(product|item|no\.?|#)?\s*#?\s*\d+\s*[:.)\-]?\s*$", re.I)
_LABELLED = re.compile(r"^\s*([A-Za-z][A-Za-z ()/._-]{0,40}?)\s*[:=]\s*(.*?)\s*$|^\s*([A-Za-z][A-Za-z ()/._]{0,40}?)\s+[-–]\s+(.+?)\s*$")
_BULLET = re.compile(r"^\s*([-*•●▪]|\d+[.)])\s+")


def read_labelled(text: str) -> tuple[list[dict], list[str]]:
    rows: list[dict] = []
    leftover: list[str] = []
    cur: dict = {}
    line_no_of: dict = {}

    def close():
        nonlocal cur
        if cur.get("name"):
            cur["row_number"] = len(rows) + 1
            cur["source"] = "file"
            rows.append(cur)
        elif cur:
            leftover.append("; ".join(f"{k}: {v}" for k, v in cur.items()))
        cur = {}

    for raw in text.splitlines():
        line = raw.strip()
        if not line:
            if cur.get("name") and len(cur) >= 2:
                close()
            continue
        if _PRODUCT_HEADING.match(line):
            close()
            continue
        m = _LABELLED.match(_BULLET.sub("", line))
        if m:
            label, value = (m.group(1), m.group(2)) if m.group(1) else (m.group(3), m.group(4))
            f = field_for(label)
            if f:
                if f in cur:  # the same label again: a new product has started
                    close()
                if value:
                    cur[f] = clean_text(value)
                continue
        leftover.append(line)
    close()
    return rows, leftover


# ---------------------------------------------------------------- delimited text

def read_delimited(text: str) -> tuple[list[dict], bool]:
    lines = [l for l in text.splitlines() if l.strip()]
    if len(lines) < 2:
        return [], False
    sample = "\n".join(lines[:20])
    for delim in ("\t", ";", "|", ","):
        counts = [l.count(delim) for l in lines[:20]]
        if min(counts) >= 1 and max(counts) - min(counts) <= 1:
            parsed = list(csv.reader(io.StringIO("\n".join(lines)), delimiter=delim))
            rows, ok = read_table([[c.strip() for c in r] for r in parsed])
            if ok:
                return rows, True
    return read_aligned(text)


_CHUNK = re.compile(r"\S+(?: \S+)*")  # words separated by single spaces; 2+ spaces split columns


def read_aligned(text: str) -> tuple[list[dict], bool]:
    """Columns lined up with spaces (PDF text, Notepad): each value belongs to the heading
    it sits under, so a missing value in the middle doesn't shift the others.
    The table ends at two empty lines in a row."""
    lines = text.split("\n")
    seen = 0
    for h, line in enumerate(lines):
        if not line.strip():
            continue
        seen += 1
        if seen > 40:
            break
        chunks = [(m.start(), m.group()) for m in _CHUNK.finditer(line)]
        mapping = _map_headings([c for _, c in chunks])
        if mapping is None:
            continue
        starts = [chunks[i][0] for i in sorted(mapping)]
        fields = [mapping[i] for i in sorted(mapping)]
        out, blanks = [], 0
        for n, row in enumerate(lines[h + 1:], start=h + 2):
            if not row.strip():
                blanks += 1
                if blanks >= 2 and out:
                    break
                continue
            blanks = 0
            rec = {}
            for pos, val in ((m.start(), m.group()) for m in _CHUNK.finditer(row)):
                col = 0
                for i, s in enumerate(starts):
                    if pos >= s - 3:
                        col = i
                f = fields[col]
                rec[f] = f"{rec[f]} {val}" if f in rec else val
            if rec.get("name") and len(rec) >= 2:
                rec["row_number"] = n
                rec["source"] = "file"
                out.append(rec)
        if out:
            return out, True
    return [], False


def read_text(text: str) -> ReadResult:
    text = text.replace("\r\n", "\n").replace("\r", "\n")
    # Lines starting with # or // are instructions (as in the Notepad template).
    text = "\n".join("" if l.lstrip().startswith(("#", "//")) else l for l in text.split("\n"))
    res = ReadResult(kind="text")
    rows, ok = read_delimited(text)
    if ok:
        res.rows = rows
        return res
    rows, leftover = read_labelled(text)
    res.rows = rows
    # Lines that are only headings or chatter are not worth reporting.
    res.unreadable = [l for l in leftover if len(l) > 2 and not re.fullmatch(r"[=\-_*#.\s]+", l)]
    return res


# ---------------------------------------------------------------- typed in BusinessIQ

_THOUSANDS = re.compile(r"(?<=\d),(?=\d{3}(?!\d))")
_NUMBER = re.compile(r"^\d[\d.]*$")
MAX_TYPED_CHARS = 500_000


def _typed_line(line: str) -> dict | None:
    """One product per line: name, selling price, quantity, buying price.
    "Rice 25kg, 32000, 10 bags" or, without commas, "Sugar 1kg 1500 50"."""
    line = _BULLET.sub("", line).strip()
    if not line:
        return None
    if "," in line or ";" in line or "\t" in line:
        parts = [p.strip() for p in re.split(r"[,;\t]", _THOUSANDS.sub("", line))]
    else:
        # No commas: the plain numbers at the end are the price, quantity and buying price.
        words = line.split()
        tail: list[str] = []
        while len(words) > 1 and len(tail) < 3 and _NUMBER.match(words[-1].replace(",", "")):
            tail.insert(0, words.pop().replace(",", ""))
        parts = [" ".join(words), *tail]
    rec: dict = {"name": clean_text(parts[0])}
    for f, v in zip(("selling_price", "opening_stock", "cost_price", "category"), parts[1:]):
        if v:
            rec[f] = clean_text(v)
    return rec if rec["name"] else None


def read_typed(text: str) -> ReadResult:
    """A list typed into the box in BusinessIQ. One product per line is the way the example
    shows; "Name: ... / Price: ..." blocks and pasted tables with headings work too."""
    text = text[:MAX_TYPED_CHARS].replace("\r\n", "\n").replace("\r", "\n")
    text = "\n".join("" if l.lstrip().startswith(("#", "//")) else l for l in text.split("\n"))
    lines = [l for l in text.split("\n") if l.strip()]
    res = ReadResult(kind="typed")
    if not lines:
        return res
    def is_label(l: str) -> bool:
        m = _LABELLED.match(_BULLET.sub("", l))
        return bool(m and field_for(m.group(1) or m.group(3) or ""))

    labelled = sum(1 for l in lines if is_label(l))
    if labelled >= max(2, len(lines) // 2):
        return read_text(text)
    first = re.split(r"[,;\t|]| {2,}", lines[0])
    if len(first) >= 2 and _map_headings([c.strip() for c in first]) is not None:
        rows, ok = read_delimited("\n".join(lines))
        if ok:
            res.rows = rows
            return res
    for n, l in enumerate(lines, start=1):
        rec = _typed_line(l)
        if rec:
            rec["row_number"] = n
            rec["source"] = "typed"
            res.rows.append(rec)
        if len(res.rows) >= MAX_ROWS:
            res.notes.append(f"Only the first {MAX_ROWS:,} products were read. Add the rest in a second list.")
            break
    return res


# ---------------------------------------------------------------- files

def _decode(data: bytes) -> str:
    for enc in ("utf-8-sig", "utf-16", "cp1252", "latin-1"):
        try:
            text = data.decode(enc)
            if enc == "utf-16" and not (data[:2] in (b"\xff\xfe", b"\xfe\xff")):
                continue
            return text
        except UnicodeDecodeError:
            continue
    return data.decode("utf-8", errors="replace")


def read_xlsx(data: bytes) -> ReadResult:
    from openpyxl import load_workbook

    res = ReadResult(kind="excel")
    wb = load_workbook(io.BytesIO(data), read_only=True, data_only=True)
    for ws in wb.worksheets:
        grid = []
        for i, r in enumerate(ws.iter_rows(values_only=True)):
            if i > MAX_ROWS + 20:
                break
            grid.append(list(r))
        rows, ok = read_table(grid)
        if ok and rows:
            res.rows.extend(rows)
            if len(wb.worksheets) > 1:
                res.notes.append(f"Read the sheet “{ws.title}”.")
            break
        # A sheet with labelled records in one column (Name: ..., Price: ...)
        text = "\n".join(" ".join(str(c) for c in r if c is not None) for r in grid)
        lrows, leftover = read_labelled(text)
        if lrows:
            res.rows.extend(lrows)
            break
    if not res.rows:
        res.unreadable = ["Could not find column headings such as Name, Selling price and Quantity in this workbook."]
    wb.close()
    return res


def read_docx(data: bytes) -> ReadResult:
    import docx

    res = ReadResult(kind="word")
    d = docx.Document(io.BytesIO(data))
    for t in d.tables:
        grid = [[c.text for c in row.cells] for row in t.rows]
        rows, ok = read_table(grid)
        if ok:
            res.rows.extend(rows)
    paragraphs = "\n".join(p.text for p in d.paragraphs)
    if paragraphs.strip() and not res.rows:  # paragraphs around a product table are instructions
        sub = read_text(paragraphs)
        # Paragraphs around a table are usually instructions; only keep real records.
        res.rows.extend(sub.rows)
        if not res.rows:
            res.unreadable = sub.unreadable
    _renumber(res.rows)
    return res


def pdf_text(data: bytes) -> str:
    from pypdf import PdfReader

    reader = PdfReader(io.BytesIO(data))
    parts = []
    for page in reader.pages[:60]:
        try:
            parts.append(page.extract_text(extraction_mode="layout") or "")
        except Exception:
            parts.append(page.extract_text() or "")
    return "\n".join(parts)


def read_pdf(data: bytes) -> ReadResult:
    text = pdf_text(data)
    res = read_text(text)
    res.kind = "pdf"
    if not text.strip():
        res.unreadable = ["__scanned_pdf__"]
    return res


def _renumber(rows: list[dict]) -> None:
    for i, r in enumerate(rows, start=1):
        r.setdefault("file_row", r.get("row_number"))   # where it is in the owner's file, for "fix row 14"
        r["row_number"] = i


def read_upload(filename: str, data: bytes) -> ReadResult:
    token = _COLUMNS.set({"understood": [], "ignored": []})
    try:
        res = _read_upload(filename, data)
        res.columns = _COLUMNS.get() or res.columns
        return res
    finally:
        _COLUMNS.reset(token)


def _read_upload(filename: str, data: bytes) -> ReadResult:
    name = (filename or "").lower()
    if len(data) > MAX_FILE_BYTES:
        raise ValueError("This file is larger than 10 MB. Split the list into smaller files.")
    if name.endswith(".xls"):
        raise ValueError("This is an old Excel file (.xls). In Excel choose File → Save As → Excel Workbook (.xlsx), then upload that.")
    if name.endswith(".doc"):
        raise ValueError("This is an old Word file (.doc). In Word choose File → Save As → Word Document (.docx), then upload that.")
    try:
        if name.endswith(".xlsx") or data[:2] == b"PK" and _zip_has(data, "xl/"):
            res = read_xlsx(data)
        elif name.endswith(".docx") or data[:2] == b"PK" and _zip_has(data, "word/"):
            res = read_docx(data)
        elif name.endswith(".pdf") or data[:5] == b"%PDF-":
            res = read_pdf(data)
        elif name.endswith((".txt", ".csv", ".tsv", ".text")) or not data[:4].startswith(b"PK"):
            res = read_text(_decode(data))
            res.kind = "csv" if name.endswith(".csv") else "text"
        else:
            raise ValueError("BusinessIQ reads Excel (.xlsx), Word (.docx), PDF and Notepad (.txt) files.")
    except ValueError:
        raise
    except Exception as exc:
        logger.info("Could not read upload %s: %s", filename, exc)
        raise ValueError("This file could not be opened. Check that it is not damaged or password-protected, and try again.") from exc
    _renumber(res.rows)
    if len(res.rows) > MAX_ROWS:
        res.notes.append(f"Only the first {MAX_ROWS:,} products were read. Upload the rest in a second file.")
        res.rows = res.rows[:MAX_ROWS]
    return res


def _zip_has(data: bytes, prefix: str) -> bool:
    try:
        with zipfile.ZipFile(io.BytesIO(data)) as z:
            return any(n.startswith(prefix) for n in z.namelist()[:50])
    except zipfile.BadZipFile:
        return False


# ---------------------------------------------------------------- AI, for what the rules could not read

AI_SCHEMA = {
    "type": "object",
    "properties": {
        "products": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "name": {"type": "string"},
                    "category": {"type": "string"},
                    "cost_price": {"type": "string", "description": "Purchase price for one, as written. Empty if not given."},
                    "selling_price": {"type": "string", "description": "Selling price for one, as written. Empty if not given."},
                    "unit": {"type": "string"},
                    "opening_stock": {"type": "string", "description": "Quantity in stock, digits only. Empty if not given."},
                    "barcode": {"type": "string"},
                    "sku": {"type": "string"},
                },
                "required": ["name"],
            },
        },
        "problems": {"type": "array", "items": {"type": "string"}, "description": "Parts you could not read, in plain words."},
    },
    "required": ["products"],
}

AI_PROMPT = (
    "You read a shop's product list and return each product as structured data. "
    "Copy names, prices and quantities exactly as written; never invent a price, quantity, barcode or category that is "
    "not in the text. Prices are for ONE unit: if a line gives a total for several units, divide only when the text "
    "makes that clear, otherwise leave the price empty. Leave a field empty when it is not given. Skip headings, "
    "instructions and totals. If something looks like a product but you cannot read it, describe it in problems."
)


async def ai_read(text: str | None = None, pdf: bytes | None = None) -> tuple[list[dict], list[str]]:
    from app.services import ai_gemini

    parts: list[dict] = []
    if pdf is not None:
        import base64
        parts.append({"inlineData": {"mimeType": "application/pdf", "data": base64.b64encode(pdf).decode()}})
        parts.append({"text": "This PDF is a product list. Read every product in it."})
    if text:
        parts.append({"text": text[:40_000]})
    out = await ai_gemini.gemini_json(AI_PROMPT, parts, AI_SCHEMA, max_tokens=8192)
    rows = []
    for p in (out.get("products") or [])[:MAX_ROWS]:
        rec = {f: clean_text(p.get(f)) for f in FIELDS if p.get(f) not in (None, "")}
        if rec.get("name"):
            rec["source"] = "ai"
            rows.append(rec)
    return rows, [clean_text(x) for x in (out.get("problems") or []) if x][:20]
