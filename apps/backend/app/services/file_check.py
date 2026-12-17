"""A plain report on an uploaded product file: which columns were used, which were left out and why,
which important columns are missing, and what to change in the document."""
from app.services.product_reader import FIELD_LABELS, ReadResult, guess_field


def file_check(res: ReadResult, counts: dict | None = None) -> list[dict]:
    """Messages for the owner, most serious first. level: error (blocks), warning (data lost), info."""
    out: list[dict] = []
    cols = res.columns or {}
    used = {c["field"] for c in cols.get("understood", [])}
    table = bool(cols.get("understood"))

    for heading in cols.get("ignored", []):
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
