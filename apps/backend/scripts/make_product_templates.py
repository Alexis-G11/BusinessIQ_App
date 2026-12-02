"""Make the four product-list templates owners can download (Excel, Word, PDF, Notepad).

Run from apps/backend:  python scripts/make_product_templates.py ../frontend/public/templates
Needs openpyxl, python-docx and reportlab (reportlab only for this script).
"""
import sys
from pathlib import Path

SAMPLES = [
    # name, category, purchase, selling, unit, quantity, barcode
    ("White Rice 25kg", "Groceries", "20", "27", "Bag", "100", ""),
    ("Cooking Oil 5L", "Groceries", "15", "20", "Carton", "50", ""),
    ("Sardines in tomato sauce", "Canned Food", "1", "1.50", "Tin", "200", "6001234567890"),
    ("Biscuits", "Snacks", "2", "3", "Pack", "100", ""),
]
HEAD = ["Name", "Category", "Purchase price", "Selling price", "Unit", "Quantity in stock", "Barcode", "SKU"]

GUIDE = [
    ("Name", "Required", "What you call the product, e.g. White Rice 25kg. Use a different name for each size."),
    ("Selling price", "Required", "The price you sell ONE unit for. Numbers only, e.g. 27 or 1.50. No currency sign."),
    ("Purchase price", "Recommended", "What you pay the supplier for ONE unit. Needed to work out your profit."),
    ("Quantity in stock", "Recommended", "How many you have now, as a whole number, e.g. 100. Leave empty for 0."),
    ("Unit", "Optional", "How you count it: bag, carton, tin, pack, bottle, piece, kg."),
    ("Category", "Optional", "A group, e.g. Groceries, Drinks, Snacks. New categories are created for you."),
    ("Barcode", "Optional", "The number under the barcode lines, if the product has one."),
    ("SKU", "Optional", "Your own product code. Leave empty and BusinessIQ makes one for you."),
]
TIPS = [
    "Write one product per line (or one product per block in Notepad).",
    "Write prices for ONE unit, not for the whole stock.",
    "Products you already have are recognised and updated; their stock is not added twice. To add stock, use Purchases.",
    "After you upload, BusinessIQ shows every product so you can check and fix it before anything is saved.",
]


def make_txt(out: Path):
    lines = [
        "# BUSINESSIQ PRODUCT LIST",
        "# Type your products like the examples below, then save this file and upload it to BusinessIQ.",
        "# Lines starting with # are instructions: you can leave them or delete them.",
        "#",
        "# Only Name and Selling Price are required. Leave out anything you don't know.",
        "# Write prices for ONE unit, as plain numbers (27 or 1.50), with no currency sign.",
        "# Leave one empty line between products.",
        "",
    ]
    for i, (n, c, cost, sell, unit, qty, bar) in enumerate(SAMPLES, start=1):
        lines += [f"PRODUCT {i}", f"Name: {n}", f"Category: {c}", f"Purchase Price: {cost}", f"Selling Price: {sell}",
                  f"Unit: {unit}", f"Quantity in Stock: {qty}"]
        if bar:
            lines.append(f"Barcode: {bar}")
        lines.append("")
    lines += [f"PRODUCT {len(SAMPLES) + 1}", "Name: ", "Category: ", "Purchase Price: ", "Selling Price: ", "Unit: ",
              "Quantity in Stock: ", ""]
    # Windows line endings so it opens cleanly in Notepad.
    (out / "businessiq-products-notepad.txt").write_bytes("\r\n".join(lines).encode("utf-8"))


def make_xlsx(out: Path):
    from openpyxl import Workbook
    from openpyxl.styles import Alignment, Font, PatternFill
    from openpyxl.worksheet.datavalidation import DataValidation

    wb = Workbook()
    ws = wb.active
    ws.title = "Products"
    ws.append(HEAD)
    for n, c, cost, sell, unit, qty, bar in SAMPLES:
        ws.append([n, c, float(cost), float(sell), unit, int(qty), bar or None, None])
    fill = PatternFill("solid", fgColor="0E7A3E")
    for cell in ws[1]:
        cell.font = Font(bold=True, color="FFFFFF")
        cell.fill = fill
        cell.alignment = Alignment(vertical="center")
    for col, width in zip("ABCDEFGH", (30, 16, 15, 14, 11, 18, 18, 12)):
        ws.column_dimensions[col].width = width
    for row in ws.iter_rows(min_row=2, max_row=1000, min_col=7, max_col=8):
        for cell in row:
            cell.number_format = "@"  # barcodes and codes stay as text
    ws.freeze_panes = "A2"
    dv = DataValidation(type="decimal", operator="greaterThanOrEqual", formula1="0", allow_blank=True,
                        error="Type a number, e.g. 27 or 1.50", errorTitle="Price")
    ws.add_data_validation(dv)
    dv.add("C2:D1000")
    q = DataValidation(type="whole", operator="greaterThanOrEqual", formula1="0", allow_blank=True,
                       error="Type a whole number, e.g. 100", errorTitle="Quantity")
    ws.add_data_validation(q)
    q.add("F2:F1000")

    g = wb.create_sheet("How to fill this in")
    g.append(["How to fill in the Products sheet"])
    g["A1"].font = Font(bold=True, size=14)
    g.append([])
    g.append(["Column", "Needed?", "What to type"])
    for cell in g[3]:
        cell.font = Font(bold=True)
    for row in GUIDE:
        g.append(list(row))
    g.append([])
    g.append(["Tips"])
    g[g.max_row][0].font = Font(bold=True)
    for tip in TIPS:
        g.append([f"• {tip}"])
    g.append(["• Replace the example products with your own, or delete them."])
    g.column_dimensions["A"].width = 22
    g.column_dimensions["B"].width = 14
    g.column_dimensions["C"].width = 90
    wb.save(out / "businessiq-products-excel.xlsx")


def make_docx(out: Path):
    import docx
    from docx.enum.table import WD_TABLE_ALIGNMENT
    from docx.shared import Pt, RGBColor

    d = docx.Document()
    h = d.add_heading("BusinessIQ product list", level=1)
    h.runs[0].font.color.rgb = RGBColor(0x0E, 0x7A, 0x3E)
    d.add_paragraph(
        "Fill in the table below with your products, one product per row, then save this file and upload it to "
        "BusinessIQ. Replace the example products with your own. Add rows with Tab in the last cell, or right-click "
        "→ Insert → Rows Below.")
    d.add_paragraph("Only the name and the selling price are required. Write prices for ONE unit, as plain numbers (27 or 1.50).")
    t = d.add_table(rows=1, cols=len(HEAD))
    t.style = "Table Grid"
    t.alignment = WD_TABLE_ALIGNMENT.CENTER
    for i, head in enumerate(HEAD):
        cell = t.rows[0].cells[i]
        cell.text = head
        cell.paragraphs[0].runs[0].font.bold = True
    for n, c, cost, sell, unit, qty, bar in SAMPLES + [("", "", "", "", "", "", "")] * 6:
        cells = t.add_row().cells
        for i, v in enumerate((n, c, cost, sell, unit, qty, bar, "")):
            cells[i].text = v
    for row in t.rows:
        for cell in row.cells:
            for p in cell.paragraphs:
                for r in p.runs:
                    r.font.size = Pt(9)
    d.add_heading("What to type in each column", level=2)
    g = d.add_table(rows=1, cols=3)
    g.style = "Light List Accent 1"
    for i, head in enumerate(("Column", "Needed?", "What to type")):
        g.rows[0].cells[i].text = head
    for row in GUIDE:
        cells = g.add_row().cells
        for i, v in enumerate(row):
            cells[i].text = v
    d.add_heading("Tips", level=2)
    for tip in TIPS:
        d.add_paragraph(tip, style="List Bullet")
    d.save(out / "businessiq-products-word.docx")


def make_pdf(out: Path):
    from reportlab.lib import colors
    from reportlab.lib.pagesizes import A4, landscape
    from reportlab.lib.styles import getSampleStyleSheet
    from reportlab.lib.units import mm
    from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle

    styles = getSampleStyleSheet()
    doc = SimpleDocTemplate(str(out / "businessiq-products-sample.pdf"), pagesize=landscape(A4),
                            leftMargin=15 * mm, rightMargin=15 * mm, topMargin=15 * mm, bottomMargin=15 * mm,
                            title="BusinessIQ product list (sample)")
    green = colors.HexColor("#0E7A3E")
    story = [Paragraph("<font color='#0E7A3E'><b>BusinessIQ product list (sample)</b></font>", styles["Title"]),
             Paragraph("A PDF made from Word or Excel works best. Keep the table headings as they are, "
                       "one product per row. Only Name and Selling price are required.", styles["Normal"]),
             Spacer(1, 8)]
    data = [HEAD] + [[n, c, cost, sell, unit, qty, bar, ""] for n, c, cost, sell, unit, qty, bar in SAMPLES]
    t = Table(data, colWidths=[62 * mm, 30 * mm, 28 * mm, 26 * mm, 20 * mm, 32 * mm, 34 * mm, 20 * mm])
    t.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, 0), green), ("TEXTCOLOR", (0, 0), (-1, 0), colors.white),
        ("FONTNAME", (0, 0), (-1, 0), "Helvetica-Bold"), ("FONTSIZE", (0, 0), (-1, -1), 9),
        ("GRID", (0, 0), (-1, -1), 0.5, colors.HexColor("#CBD5E1")),
        ("ROWBACKGROUNDS", (0, 1), (-1, -1), [colors.white, colors.HexColor("#F1F5F9")]),
        ("VALIGN", (0, 0), (-1, -1), "MIDDLE"), ("TOPPADDING", (0, 0), (-1, -1), 5), ("BOTTOMPADDING", (0, 0), (-1, -1), 5),
    ]))
    story += [t, Spacer(1, 12), Paragraph("<b>What to type in each column</b>", styles["Heading3"])]
    g = Table([["Column", "Needed?", "What to type"]] + [list(r) for r in GUIDE], colWidths=[35 * mm, 28 * mm, 190 * mm])
    g.setStyle(TableStyle([("FONTNAME", (0, 0), (-1, 0), "Helvetica-Bold"), ("FONTSIZE", (0, 0), (-1, -1), 8.5),
                           ("LINEBELOW", (0, 0), (-1, 0), 0.8, green), ("VALIGN", (0, 0), (-1, -1), "TOP")]))
    story += [g, Spacer(1, 8)] + [Paragraph(f"• {tip}", styles["Normal"]) for tip in TIPS]
    doc.build(story)


if __name__ == "__main__":
    out = Path(sys.argv[1] if len(sys.argv) > 1 else "templates")
    out.mkdir(parents=True, exist_ok=True)

    make_xlsx(out)
    make_docx(out)
    make_pdf(out)
    print("written to", out)
