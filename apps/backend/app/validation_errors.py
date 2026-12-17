"""Turn FastAPI's list of field errors into one plain sentence people can read.

Without this, a rejected form sends a list of objects, and screens showed "[object Object]"."""
from fastapi import Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse

LABELS = {
    "password": "Password", "email": "Email", "full_name": "Full name", "phone_number": "Phone number",
    "name": "Name", "amount_cents": "Amount", "quantity": "Quantity", "selling_price_cents": "Selling price",
    "cost_price_cents": "Buying price", "business_name": "Business name", "currency": "Currency",
    "description": "Description", "due_date": "Due date", "incurred_at": "Date", "sale_date": "Date",
}


def _label(loc: tuple) -> str:
    parts = [p for p in loc if p not in ("body", "query", "path", "header") and not isinstance(p, int)]
    key = str(parts[-1]) if parts else ""
    return LABELS.get(key, key.replace("_", " ").capitalize() or "A field")


def plain_message(err: dict) -> str:
    field, kind, ctx = _label(tuple(err.get("loc", ()))), err.get("type", ""), err.get("ctx") or {}
    msg = str(err.get("msg", "")).removeprefix("Value error, ").removeprefix("Assertion failed, ")
    if kind == "missing":
        return f"{field} is required."
    if kind == "string_too_short":
        return f"{field} must be at least {ctx.get('min_length', '')} characters.".replace("  ", " ")
    if kind == "string_too_long":
        return f"{field} can be at most {ctx.get('max_length', '')} characters."
    if kind.startswith("value_error") and "email" in field.lower():
        return "Enter a valid email address."
    if kind == "value_error":
        return msg[:1].upper() + msg[1:] + ("" if msg.endswith(".") else ".")
    if kind in ("greater_than_equal", "greater_than"):
        return f"{field} is too small."
    if kind in ("less_than_equal", "less_than"):
        return f"{field} is too large."
    return f"{field}: {msg}"


async def validation_error_handler(request: Request, exc: RequestValidationError) -> JSONResponse:
    errors = exc.errors()
    detail = " ".join(dict.fromkeys(plain_message(e) for e in errors[:3])) or "Check the form and try again."
    safe = [{"loc": list(e.get("loc", ())), "msg": e.get("msg"), "type": e.get("type")} for e in errors]
    return JSONResponse(status_code=422, content={"detail": detail, "errors": safe})
