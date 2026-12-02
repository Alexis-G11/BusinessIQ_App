"""Report documents (all five statements), Excel downloads and drill-down to the ledger lines."""
import io
import re
from datetime import date
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import StreamingResponse
from sqlalchemy.ext.asyncio import AsyncSession

from app.database import get_db
from app.models.organization import Organization
from app.permissions import OrgContext, require_permission
from app.routers.analytics import business_today
from app.services import statements as S

router = APIRouter(prefix="/api/v1/reports", tags=["reports"])
Kind = Literal["income", "balance", "cash", "sales", "expenses"]
MAX_DAYS = 3700


def _period(from_date: date, to_date: date, cmp_from: date | None, cmp_to: date | None):
    if from_date > to_date:
        raise HTTPException(422, "The start date must not be after the end date.")
    if (to_date - from_date).days > MAX_DAYS:
        raise HTTPException(422, "Choose a period of up to 10 years.")
    cmp = None
    if cmp_from and cmp_to:
        if cmp_from > cmp_to:
            raise HTTPException(422, "The comparison start date must not be after its end date.")
        cmp = (cmp_from, cmp_to)
    return cmp


async def _doc(kind, from_date, to_date, cmp_from, cmp_to, label, ctx, db):
    cmp = _period(from_date, to_date, cmp_from, cmp_to)
    org = await db.get(Organization, ctx.organization_id)
    today = await business_today(db, ctx.organization_id)
    return await S.build(db, org, kind, from_date, to_date, cmp, today, label or f"{from_date} to {to_date}")


@router.get("/doc/{kind}")
async def report_doc(
    kind: Kind,
    from_date: date = Query(alias="from"), to_date: date = Query(alias="to"),
    cmp_from: date | None = None, cmp_to: date | None = None, label: str | None = Query(default=None, max_length=80),
    ctx: OrgContext = Depends(require_permission("reports.view")), db: AsyncSession = Depends(get_db),
):
    return await _doc(kind, from_date, to_date, cmp_from, cmp_to, label, ctx, db)


@router.get("/activity")
async def activity(
    code: str = Query(max_length=10), from_date: date = Query(alias="from"), to_date: date = Query(alias="to"),
    ctx: OrgContext = Depends(require_permission("reports.view")), db: AsyncSession = Depends(get_db),
):
    """The posted transactions behind one line of a statement."""
    _period(from_date, to_date, None, None)
    return await S.account_activity(db, ctx.organization_id, code, from_date, to_date)


# ---------------------------------------------------------------- Excel

def _sheet(wb, doc: dict, title: str):
    from openpyxl.styles import Alignment, Border, Font, PatternFill, Side

    ws = wb.create_sheet(re.sub(r"[\[\]:*?/\\]", "", title)[:31])
    green = "15803D"
    num = "#,##0" if doc["exponent"] == 0 else "#,##0.00"
    cmp = doc.get("compare")
    ws.column_dimensions["A"].width = 52
    for col in "BCDEFGH":
        ws.column_dimensions[col].width = 18
    r = 1
    ws.cell(r, 1, doc["business"]["name"]).font = Font(bold=True, size=14, color=green); r += 1
    ws.cell(r, 1, doc["title"].upper()).font = Font(bold=True, size=12); r += 1
    period = doc["period"]
    ws.cell(r, 1, (f"As at {period['to']}" if doc["key"] == "balance" else f"For the period {period['from']} to {period['to']}")
            + f" · {doc['currency']} · {doc['basis']}"); r += 1
    ws.cell(r, 1, ("Provisional: figures for today may still change" if doc["provisional"] else "Final") +
            f" · Generated {doc['generated_at'][:16].replace('T', ' ')} UTC").font = Font(italic=True, color="667085"); r += 2
    thin = Side(style="thin", color="D0D5DD")
    head = ["", "This period"] + (["Previous period", "Change", "Change %"] if cmp else [])
    for s in doc["sections"]:
        ws.cell(r, 1, s["title"].upper()).font = Font(bold=True, color=green)
        r += 1
        if "table" in s:
            for i, h in enumerate(s["columns"]):
                c = ws.cell(r, i + 1, h)
                c.font = Font(bold=True)
                c.fill = PatternFill("solid", fgColor="F2F4F7")
            r += 1
            for line in s["table"]:
                for i, v in enumerate(line):
                    c = ws.cell(r, i + 1, v)
                    if isinstance(v, float):
                        c.number_format = num
                r += 1
            r += 1
            continue
        for i, h in enumerate(head):
            if h:
                c = ws.cell(r, i + 1, h)
                c.font = Font(bold=True, color="667085")
                c.alignment = Alignment(horizontal="right")
        r += 1
        for line in s["rows"]:
            label = ("    " * line["indent"]) + line["label"]
            ws.cell(r, 1, label)
            kind = line["kind"]
            fmt = '0.0"%"' if kind == "pct" else ("#,##0" if kind == "count" else num)
            if line["amount"] is not None:
                ws.cell(r, 2, line["amount"]).number_format = fmt
            elif kind == "note" and line.get("note"):
                ws.cell(r, 2, line["note"]).font = Font(italic=True, color="667085")
            if cmp and line["prev"] is not None:
                ws.cell(r, 3, line["prev"]).number_format = fmt
                if line["amount"] is not None:
                    ws.cell(r, 4, round(line["amount"] - line["prev"], 2)).number_format = fmt
                    if line["prev"] > 0 and kind not in ("pct",):
                        ws.cell(r, 5, round((line["amount"] - line["prev"]) / line["prev"] * 100, 1)).number_format = '0.0"%"'
            if kind in ("subtotal", "total", "heading"):
                for col in range(1, 6 if cmp else 3):
                    ws.cell(r, col).font = Font(bold=True)
                    if kind == "total":
                        ws.cell(r, col).border = Border(top=thin, bottom=Side(style="double", color="101828"))
                    elif kind == "subtotal":
                        ws.cell(r, col).border = Border(top=thin)
            r += 1
        r += 1
    for n in doc.get("notes", []):
        ws.cell(r, 1, n).font = Font(italic=True, color="667085")
        r += 1
    ws.freeze_panes = "A6"
    ws.sheet_view.showGridLines = False
    ws.print_options.horizontalCentered = True
    ws.page_setup.orientation = "portrait"
    ws.page_setup.fitToWidth = 1
    return ws


def _xlsx_response(docs: list[dict], filename: str):
    from openpyxl import Workbook

    wb = Workbook()
    wb.remove(wb.active)
    names = {"income": "Income statement", "balance": "Balance sheet", "cash": "Cash flow", "sales": "Sales", "expenses": "Expenses"}
    for d in docs:
        _sheet(wb, d, names[d["key"]])
    buf = io.BytesIO()
    wb.save(buf)
    buf.seek(0)
    return StreamingResponse(buf, media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                             headers={"Content-Disposition": f'attachment; filename="{filename}"'})


@router.get("/xlsx/{kind}")
async def report_xlsx(
    kind: Kind | Literal["all"],
    from_date: date = Query(alias="from"), to_date: date = Query(alias="to"),
    cmp_from: date | None = None, cmp_to: date | None = None, label: str | None = Query(default=None, max_length=80),
    ctx: OrgContext = Depends(require_permission("reports.view")), db: AsyncSession = Depends(get_db),
):
    kinds = ["income", "balance", "cash", "sales", "expenses"] if kind == "all" else [kind]
    docs = [await _doc(k, from_date, to_date, cmp_from, cmp_to, label, ctx, db) for k in kinds]
    return _xlsx_response(docs, f"businessiq-{kind}-{from_date}-to-{to_date}.xlsx")
