"""Check rows before anything is saved: the preview table the owner sees and fixes.

Every row comes back with:
- clean values (what will be saved, as text the owner can edit),
- issues: "error" (must be fixed or the row removed) or "warning" (fine to save),
- match: the existing product it updates, if any (by barcode, SKU, chosen product, or same name).

Saving goes through the normal import endpoint, which checks everything again.
"""
from __future__ import annotations

import re
import uuid
from decimal import Decimal

from sqlalchemy import func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.product import Product
from app.services.product_import import RowError, clean_text, normalize_row

_QTY_WITH_UNIT = re.compile(r"^\s*([\d.,\s]+)\s*([A-Za-z][A-Za-z ]{0,20})\s*$")
_THOUSANDS = re.compile(r"^\s*([\d]+(?:[.,]\d+)?)\s*([kKmM])\s*$")   # "45k" -> 45000, "1.2m" -> 1200000
_PRICE_TAIL = re.compile(r"\s*(each|per\s+\w+|/\s*\w+|a\s+piece|apiece)\s*$", re.I)
_PLURALS = {"bags": "bag", "cartons": "carton", "tins": "tin", "packs": "pack", "pieces": "piece", "bottles": "bottle",
            "boxes": "box", "loaves": "loaf", "kgs": "kg", "litres": "litre", "liters": "liter", "sachets": "sachet",
            "crates": "crate", "trays": "tray", "bars": "bar", "rolls": "roll", "pairs": "pair", "units": "unit", "pcs": "piece"}


def tidy(raw: dict) -> dict:
    """Small fixes people expect: "100 bags" -> 100 + unit bag; "27 each" -> 27."""
    r = {k: (clean_text(v) if isinstance(v, str) else v) for k, v in raw.items()}
    q = r.get("opening_stock")
    if isinstance(q, str):
        m = _QTY_WITH_UNIT.match(q)
        if m:
            r["opening_stock"] = m.group(1).strip()
            if not r.get("unit"):
                word = m.group(2).strip().lower()
                r["unit"] = _PLURALS.get(word, word)
    for f in ("cost_price", "selling_price"):
        v = r.get(f)
        if isinstance(v, str):
            v = _PRICE_TAIL.sub("", v).strip()
            m = _THOUSANDS.match(v)
            if m:
                n = Decimal(m.group(1).replace(",", ".")) * (1000 if m.group(2).lower() == "k" else 1_000_000)
                v = format(n.normalize(), "f")
            r[f] = v
    if isinstance(r.get("unit"), str):
        u = r["unit"].strip()
        r["unit"] = _PLURALS.get(u.lower(), u)
    return r


def _field_of(message: str) -> str | None:
    m = message.lower()
    for key, f in (("selling price", "selling_price"), ("cost price", "cost_price"), ("opening stock", "opening_stock"),
                   ("reorder", "reorder_level"), ("barcode", "barcode"), ("sku", "sku"), ("name", "name"),
                   ("unit", "unit"), ("category", "category")):
        if key in m:
            return f
    return None


def _friendly(message: str) -> str:
    out = message
    for a, b in (("cost price", "purchase price"), ("opening stock", "quantity")):
        out = re.sub(a, b, out, flags=re.I)
    return out[0].upper() + out[1:] if out else out


def _major(cents: int | None, exponent: int) -> str:
    if cents is None:
        return ""
    value = Decimal(cents) / 100
    return f"{value:.{exponent}f}" if exponent else str(int(value))


async def build_preview(db: AsyncSession, organization_id: uuid.UUID, exponent: int, raw_rows: list[dict]) -> dict:
    rows = []
    seen_name: dict[str, int] = {}
    seen_sku: dict[str, int] = {}
    seen_bar: dict[str, int] = {}

    tidied = [tidy(r) for r in raw_rows]
    names = {clean_text(r.get("name") or "").lower() for r in tidied if r.get("name")}
    skus = {clean_text(r.get("sku") or "").lower() for r in tidied if r.get("sku")}
    bars = {re.sub(r"[\s-]", "", clean_text(r.get("barcode") or "")) for r in tidied if r.get("barcode")}
    chosen = {r.get("product_id") for r in tidied if r.get("product_id")}

    by_name: dict[str, Product] = {}
    by_sku: dict[str, Product] = {}
    by_bar: dict[str, Product] = {}
    by_id: dict[str, Product] = {}
    conds = []
    if names:
        conds.append(func.lower(Product.name).in_(names))
    if skus:
        conds.append(func.lower(Product.sku).in_(skus))
    if bars:
        conds.append(Product.barcode.in_(bars))
    if chosen:
        conds.append(Product.id.in_([uuid.UUID(str(c)) for c in chosen]))
    if conds:
        for p in (await db.execute(select(Product).where(Product.organization_id == organization_id, or_(*conds)))).scalars():
            by_name.setdefault(p.name.lower(), p)
            if p.sku:
                by_sku[p.sku.lower()] = p
            if p.barcode:
                by_bar[p.barcode] = p
            by_id[str(p.id)] = p

    for i, (r, raw) in enumerate(zip(tidied, raw_rows), start=1):
        issues: list[dict] = []
        file_row = raw.get("file_row") or raw.get("row_number")   # the row in the owner's own file
        r["row_number"] = i
        try:
            row = normalize_row(r, exponent, require_price=False)
        except RowError as exc:
            msg = str(exc)
            issues.append({"field": _field_of(msg), "level": "error", "message": _friendly(msg)})
            row = None

        match, matched_by = None, None
        if r.get("product_id") and str(r["product_id"]) in by_id:
            match, matched_by = by_id[str(r["product_id"])], "chosen"
        elif row and row.barcode and row.barcode in by_bar:
            match, matched_by = by_bar[row.barcode], "barcode"
        elif row and row.sku and row.sku.lower() in by_sku:
            match, matched_by = by_sku[row.sku.lower()], "sku"
        elif row and row.name.lower() in by_name:
            match, matched_by = by_name[row.name.lower()], "name"

        if row:
            key = row.name.lower()
            if key in seen_name:
                issues.append({"field": "name", "level": "error",
                               "message": f"This product is in your list twice (also row {seen_name[key]}). Leave one out."})
            seen_name.setdefault(key, i)
            if row.sku:
                if row.sku.lower() in seen_sku:
                    issues.append({"field": "sku", "level": "error", "message": f"Same SKU as row {seen_sku[row.sku.lower()]}"})
                seen_sku.setdefault(row.sku.lower(), i)
                owner = by_sku.get(row.sku.lower())
                if owner and match and owner.id != match.id:
                    issues.append({"field": "sku", "level": "error", "message": f"SKU {row.sku} already belongs to “{owner.name}”"})
            if row.barcode:
                if row.barcode in seen_bar:
                    issues.append({"field": "barcode", "level": "error", "message": f"Same barcode as row {seen_bar[row.barcode]}"})
                seen_bar.setdefault(row.barcode, i)
                owner = by_bar.get(row.barcode)
                if owner and match and owner.id != match.id:
                    issues.append({"field": "barcode", "level": "error", "message": f"Barcode {row.barcode} already belongs to “{owner.name}”"})
            if match is None and row.selling_price_cents is None:
                issues.append({"field": "selling_price", "level": "error", "message": "Add the selling price"})
            if row.cost_price_cents is None and match is None:
                issues.append({"field": "cost_price", "level": "warning",
                               "message": "No purchase price: BusinessIQ can't work out the profit on this product"})
            if (row.cost_price_cents and row.selling_price_cents is not None
                    and row.selling_price_cents < row.cost_price_cents):
                issues.append({"field": "selling_price", "level": "warning", "message": "Sells for less than it costs"})
            if match is None and not row.opening_stock:
                issues.append({"field": "opening_stock", "level": "warning", "message": "No quantity: it starts with 0 in stock"})
            if match is not None and row.opening_stock:
                issues.append({"field": "opening_stock", "level": "warning",
                               "message": "Already in your products. This quantity is only used if it has no stock yet; otherwise add stock with Buy more or a stock count."})
        if r.get("source") == "ai":
            issues.append({"field": None, "level": "warning", "message": "Read by AI from unclear text. Check this row."})

        values = {
            "name": row.name if row else clean_text(r.get("name") or ""),
            "category": (row.category if row else r.get("category")) or "",
            "cost_price": _major(row.cost_price_cents, exponent) if row else clean_text(r.get("cost_price") or ""),
            "selling_price": _major(row.selling_price_cents, exponent) if row else clean_text(r.get("selling_price") or ""),
            "unit": (row.unit if row else r.get("unit")) or "",
            "opening_stock": (str(row.opening_stock) if row.opening_stock else "") if row else clean_text(r.get("opening_stock") or ""),
            "barcode": (row.barcode if row else r.get("barcode")) or "",
            "sku": (row.sku if row else r.get("sku")) or "",
            "reorder_level": (str(row.reorder_level) if row and row.reorder_level is not None else "") if row else clean_text(r.get("reorder_level") or ""),
            "description": (row.description if row else r.get("description")) or "",
        }
        # A product found by name: save updates it (sending its id), instead of making a second copy.
        product_id = str(match.id) if match is not None else None
        status = "error" if any(x["level"] == "error" for x in issues) else ("update" if match else "new")
        rows.append({
            "row_number": i,
            "file_row": file_row,
            "found": {f: clean_text(raw.get(f) or "") for f in ("name", "selling_price", "cost_price", "opening_stock",
                                                                  "barcode", "sku", "unit", "reorder_level") if raw.get(f)},
            "values": values,
            "source": r.get("source") or "file",
            "issues": issues,
            "status": status,
            "product_id": product_id,
            "match": {"name": match.name, "by": matched_by, "sku": match.sku} if match else None,
        })

    return {
        "rows": rows,
        "counts": {
            "new": sum(1 for r in rows if r["status"] == "new"),
            "update": sum(1 for r in rows if r["status"] == "update"),
            "error": sum(1 for r in rows if r["status"] == "error"),
            "warning": sum(1 for r in rows if r["status"] != "error" and any(x["level"] == "warning" for x in r["issues"])),
        },
    }
