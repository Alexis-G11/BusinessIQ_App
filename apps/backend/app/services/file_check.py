"""A plain report on an uploaded product file: which columns were used, which were left out and why,
which important columns are missing, and what to change in the document."""
import re

from app.services.product_reader import FIELD_LABELS, ReadResult, guess_field


QUIET_COLUMNS = {"what to fix", "row in your file"}   # added by BusinessIQ's own "to fix" copy


def file_check(res: ReadResult, counts: dict | None = None) -> list[dict]:
    """Messages for the owner, most serious first. level: error (blocks), warning (data lost), info."""
    out: list[dict] = []
    cols = res.columns or {}
    used = {c["field"] for c in cols.get("understood", [])}
    table = bool(cols.get("understood"))

    for heading in cols.get("ignored", []):
        if heading.strip().lower() in QUIET_COLUMNS:
            continue
        f = guess_field(heading)
        if f and f not in used:
            out.append({"level": "warning", "message":
                        f"The column “{heading}” wasn't understood, so it was left out. "
                        f"If it holds the {FIELD_LABELS[f].lower()}, rename it “{FIELD_LABELS[f]}” and upload again."})
        elif f:
            out.append({"level": "info", "message":
                        f"The column “{heading}” was left out because “{FIELD_LABELS[f]}” is already read from another column."})
        else:
            out.append({"level": "info", "message":
                        f"The column “{heading}” isn't used by BusinessIQ, so it was left out. That's fine if you don't need it."})

    found = cols.get("headings_not_found")
    if found and not table:
        hints = []
        for h in found:
            f = guess_field(h)
            if f:
                hints.append(f"“{h}” → “{FIELD_LABELS[f]}”")
        out.append({"level": "error", "message":
                    ("BusinessIQ couldn't find the heading row, so no products could be read from it. " if not res.rows else "BusinessIQ couldn't find the heading row, so it read the products as best it could. Check them below. ") +
                    
                    f"Your headings: {', '.join(found[:8])}. Use the template headings: “Product name”, “Selling price”, "
                    "“Cost price”, “Stock on hand”." + (f" For example rename {', '.join(hints[:4])}." if hints else "")})

    if table:
        if "selling_price" not in used:
            out.append({"level": "error", "message":
                        "No selling price column was found. Add a column named “Selling price”, or type the prices in the list below."})
        if "opening_stock" not in used:
            out.append({"level": "warning", "message":
                        "No stock column was found, so every product will start with 0 in stock and show as out of stock. "
                        "Add a column named “Stock on hand” with how many you have."})
        if "cost_price" not in used:
            out.append({"level": "info", "message":
                        "No cost price column was found. Without what you paid, BusinessIQ can't work out your profit. "
                        "Add a column named “Cost price” if you can."})

    counts = counts or {}
    if counts.get("error"):
        n = counts["error"]
        out.append({"level": "error", "message":
                    f"{n:,} product{' has' if n == 1 else 's have'} a problem (for example no selling price, or a price that isn't a number). "
                    "They are marked in red below: fix them there, or fix the file and upload again."})
    order = {"error": 0, "warning": 1, "info": 2}
    return sorted(out, key=lambda m: order[m["level"]])


def _letter(i: int) -> str:
    s = ""
    i += 1
    while i:
        i, r = divmod(i - 1, 26)
        s = chr(65 + r) + s
    return s


_PLAIN_NUMBER = re.compile(r"^\s*\d[\d,\s]*(\.\d+)?\s*$")


def _how_to_fix(field: str | None, message: str, found: str, heading: str) -> str:
    m = message.lower()
    col = f"“{heading}”"
    if "twice" in m:
        return "Delete one of the two rows, or change the name so they are different products (e.g. add the size)."
    if "same sku" in m or "sku" in m and "belongs" in m:
        return f"Give it its own code in {col}, or leave {col} empty and BusinessIQ will make one."
    if "barcode" in m and ("belongs" in m or "same" in m):
        return f"Check the barcode in {col} against the product's label. If you're not sure, leave the cell empty."
    if "add the selling price" in m:
        return f"Type the price you sell it for in {col}, numbers only, for example 12500."
    if "less than it costs" in m:
        return "The selling price is lower than the cost price. Check both and fix whichever one is wrong."
    if field in ("selling_price", "cost_price", "opening_stock", "reorder_level") and found and not _PLAIN_NUMBER.match(found):
        example = "12500" if "price" in (field or "") else "24"
        return (f"“{found}” isn't a plain number. Type numbers only in {col}, for example {example}: "
                "no letters, currency signs or words like 'k' (write 12500, not 12.5k).")
    if "no purchase price" in m:
        return f"Add what you paid for one item in {col}, so BusinessIQ can work out your profit."
    if "no quantity" in m:
        return f"Add how many you have now in {col}. If you leave it empty, it starts at 0."
    if "already in your products" in m:
        return "Nothing to change. This product is already in BusinessIQ."
    if "read by ai" in m:
        return "Check this row against your file: it was hard to read, so the AI filled it in."
    return message


def fix_list(res: ReadResult, preview_rows: list[dict], limit: int = 500) -> list[dict]:
    return sorted(_fix_list(res, preview_rows, limit), key=lambda f: (f["row"] is None, f["row"] or 0))


def _fix_list(res: ReadResult, preview_rows: list[dict], limit: int = 500) -> list[dict]:
    """One line per thing to change in the owner's own file: where (row, column), what was found, and what to do."""
    where = {c["field"]: (_letter(c["index"]) if res.kind in ("excel", "word") and "index" in c else None, c["heading"])
             for c in (res.columns or {}).get("understood", [])}
    out: list[dict] = []
    for r in preview_rows:
        for issue in r.get("issues", []):
            if issue["level"] == "info" or "already in your products" in issue["message"].lower():
                continue
            f = issue.get("field")
            letter, heading = where.get(f, (None, FIELD_LABELS.get(f, "")))
            found = (r.get("found") or {}).get(f, "") if f else ""
            out.append({
                "level": issue["level"], "row": r.get("file_row"), "column": letter, "heading": heading or None,
                "product": (r.get("values") or {}).get("name") or (r.get("found") or {}).get("name") or "",
                "found": found, "problem": issue["message"],
                "fix": _how_to_fix(f, issue["message"], found, heading or FIELD_LABELS.get(f, "the right column")),
            })
            if len(out) >= limit:
                return out
    out.sort(key=lambda x: (x["level"] != "error", x["row"] or 0))
    return out
