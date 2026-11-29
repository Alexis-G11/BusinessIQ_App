"""Build the product import template served at /templates/businessiq-products-template.xlsx.

Run from the repo root:  python3 scripts/build_import_template.py
"""
from openpyxl import Workbook
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.worksheet.datavalidation import DataValidation

OUT = "apps/frontend/public/templates/businessiq-products-template.xlsx"
COLUMNS = [
    # header, required, width, what to put, example
    ("Product name", "Required", 34, "The name customers and staff know it by. Include size or pack so similar items are easy to tell apart.", "Golden Rice 5kg"),
    ("Selling price", "Required", 14, "Price the customer pays for one unit. Numbers only, no currency sign. Use a dot for decimals.", "8.60"),
    ("Cost price", "Recommended", 13, "What you pay your supplier for one unit. Without it, profit can't be worked out for this product.", "7.10"),
    ("Stock on hand", "Recommended", 14, "Whole units you have right now. Only used when the product is new; to change stock later use Inventory.", "40"),
    ("Barcode", "Optional", 17, "The EAN/UPC number printed under the bars. Keep this column as Text so Excel doesn't turn it into 6.0E+12.", "6001234567890"),
    ("SKU", "Optional", 13, "Your own item code. Must be unique. Re-importing a file updates products with the same barcode or SKU.", "RIC-5KG"),
    ("Reorder level", "Optional", 14, "You get a low-stock alert when stock falls to this number.", "10"),
    ("Unit", "Optional", 10, "How you sell it: piece, kg, litre, box, bottle, pack…", "bag"),
    ("Category", "Optional", 20, "Used for the category ranking on your dashboard. New categories are created automatically.", "Rice, Pasta & Grains"),
    ("Description", "Optional", 30, "Any notes for your team.", "Long grain, imported"),
    ("Active", "Optional", 9, "yes or no. Leave empty for yes.", "yes"),
]
EXAMPLES = [
    ["Golden Rice 5kg", "8.60", "7.10", 40, "6001234567890", "RIC-5KG", 10, "bag", "Rice, Pasta & Grains", "", "yes"],
    ["Sunbright Sunflower oil 1L", "2.95", "2.45", 60, "6009876543210", "OIL-1L", 12, "bottle", "Cooking Oils & Fats", "", "yes"],
    ["Fresh milk 500ml", "0.85", "0.68", 120, "", "MLK-500", 30, "piece", "Dairy & Eggs", "Keep refrigerated", "yes"],
    ["Bananas (per kg)", "1.50", "0.95", 25, "", "FRU-BAN", 8, "kg", "Fresh Produce", "", "yes"],
]
GREEN = PatternFill("solid", fgColor="0E7A3E")
MINT = PatternFill("solid", fgColor="E8F5EC")

wb = Workbook()
ws = wb.active
ws.title = "Products"
for col, (header, need, width, _, _) in enumerate(COLUMNS, start=1):
    c = ws.cell(row=1, column=col, value=header)
    c.font = Font(bold=True, color="FFFFFF")
    c.fill = GREEN
    c.alignment = Alignment(vertical="center")
    ws.column_dimensions[c.column_letter].width = width
ws.row_dimensions[1].height = 22
for r, row in enumerate(EXAMPLES, start=2):
    for col, value in enumerate(row, start=1):
        ws.cell(row=r, column=col, value=value if value != "" else None)
# Text format for code columns (barcodes, SKUs) and prices kept as typed
for letter in ("B", "C", "E", "F"):
    for r in range(2, 5001):
        ws[f"{letter}{r}"].number_format = "@"
active = DataValidation(type="list", formula1='"yes,no"', allow_blank=True)
ws.add_data_validation(active)
active.add("K2:K5000")
ws.freeze_panes = "A2"

guide = wb.create_sheet("How to fill")
guide.column_dimensions["A"].width = 18
guide.column_dimensions["B"].width = 14
guide.column_dimensions["C"].width = 90
guide.column_dimensions["D"].width = 22
guide["A1"] = "BusinessIQ product import"
guide["A1"].font = Font(bold=True, size=14)
guide["A2"] = "Fill the Products sheet (one product per row), then go to Products → Import and upload this file. Delete the example rows first."
for col, title in enumerate(["Column", "Needed?", "What to put", "Example"], start=1):
    c = guide.cell(row=4, column=col, value=title)
    c.font = Font(bold=True, color="FFFFFF")
    c.fill = GREEN
for r, (header, need, _, what, example) in enumerate(COLUMNS, start=5):
    guide.cell(row=r, column=1, value=header).font = Font(bold=True)
    n = guide.cell(row=r, column=2, value=need)
    if need == "Required":
        n.fill = MINT
        n.font = Font(bold=True, color="0E7A3E")
    guide.cell(row=r, column=3, value=what).alignment = Alignment(wrap_text=True, vertical="top")
    guide.cell(row=r, column=4, value=example)
tips = [
    "Tips",
    "• The first row must be the column names. Other names work too (Price, Qty, Item code, EAN…); you can match them on the import screen.",
    "• Prices use your business currency. Don't type currency signs; 1,250.50 and 1250.5 are both fine.",
    "• Up to 2,000 products upload per batch automatically; files with hundreds of thousands of rows are fine (save as CSV for the fastest upload).",
    "• Rows with a problem are skipped and listed so you can download them, fix them and upload just those rows again.",
    "• Uploading the same file twice doesn't create duplicates: matching barcode or SKU updates the existing product.",
]
start = 5 + len(COLUMNS) + 1
for i, t in enumerate(tips):
    c = guide.cell(row=start + i, column=1, value=t)
    if i == 0:
        c.font = Font(bold=True)
wb.save(OUT)
print("wrote", OUT)
