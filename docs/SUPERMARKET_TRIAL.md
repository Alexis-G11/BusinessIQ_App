# One-month trial: running a supermarket on BusinessIQ

Use this to test the platform the way a real owner would before you show it to anyone.

## 1. Create the business

Sign in, and the business setup screen opens. Enter:

| Field | Value |
|---|---|
| Business name | Cityline Supermarket |
| Registered name | Cityline Retail Ltd |
| Industry | Retail |
| Size | 10–49 people |
| Country | your country |
| Currency | **RWF** with `Cityline-Supermarket-products-RWF.xlsx` (whole-franc prices), or **USD** with `Cityline-Supermarket-products.xlsx` (prices with cents). The file must match the business currency. |
| Timezone | your local timezone (the "day" for daily sales follows it) |
| Business phone / email | your own |
| Address | 12 Market Street, City Centre |
| Tax ID | leave empty, or any test value |

**About the business:** Cityline Supermarket is a mid-sized city-centre supermarket open 7 days a week, 7:00–22:00. It has 14 staff, 4 tills and about 3,700 products across 21 departments: fresh produce, bakery, dairy, meat and fish, groceries, drinks, household, personal care, baby and pet care. It serves walk-in shoppers and a few business accounts (a hotel, a school canteen and a restaurant) that buy on credit and pay monthly. Most stock comes from one wholesale distributor on 7-day credit. Monthly costs: rent about $4,500, wages about $3,800 a week, power and water about $960 twice a month, and delivery transport.

## 2. Import the products

1. Products → Import → **Choose file** → the file that matches your currency.
2. Check the column matching (all nine columns are recognised automatically) → Import.
3. Expect 3,742 products imported, 0 errors, in a few seconds.
4. Import the same file a second time: it should say 0 new and 3,742 updated, with no duplicates.

The opening stock is recorded in your books as inventory at cost: RWF 1,270,251,640 with the RWF file, or $870,079.40 with the USD file (Balance sheet → Inventory; Owner's capital on the other side).

## 3. Set up once

- Suppliers: add **Metro Wholesale Distributors**.
- Customers: add **Hilltop Hotel**, **Sunrise School canteen**, **Grace Restaurant**.
- Expense categories: Rent, Salaries, Electricity & water, Transport.

## 4. Every day (10–15 minutes)

- Record 20–40 sales at the point of sale: search by name or scan/type a barcode (barcodes start with `210`). Mix cash, mobile money and card.
- Once or twice a week, sell to a business customer **on credit** (no payment).
- Give a discount on one or two big baskets.
- Watch the dashboard update within a few seconds of each sale.

## 5. Every week

- **Monday:** pay the distributor part of what you owe (Payables → pay supplier).
- **Wednesday:** open Stock alerts and buy what is low (Purchases → new purchase on credit from Metro Wholesale).
- **Friday:** record wages ($3,800, paid by bank) and a delivery cost.
- Ask the AI assistant questions such as: "What were my best-selling products this week?", "Which products will run out soon?", "How much does Hilltop Hotel owe?"

## 6. Every month

- On the 1st: record rent ($4,500).
- On the 10th and 25th: record power and water ($960).
- When a business customer pays, record the payment against their account.

## 7. What to check (each should be exactly right)

| Check | Where | Expected |
|---|---|---|
| Revenue matches the books | Dashboard vs Reports → Income statement, same dates | identical to the cent |
| Categories add up | Top categories bars | sum equals Revenue |
| Category filter | pick a category in the header | KPI revenue equals that category's bar |
| Cash | Cash and bank card | equals cash + bank on the balance sheet |
| Stock | after selling 3 of a product | stock on hand drops by 3; low-stock alert appears at the reorder level |
| Credit | sale on credit | appears in "Customers owe you" and receivables aging |
| Balance sheet | Reports → Balance sheet | "Balanced" every day |
| Forecast | after 14 days of sales | 14-day revenue forecast with a likely range appears |

Write down anything that looks wrong, slow or confusing: that list is the most valuable result of the trial.

## Storage on the Supabase free plan

The product file is 193 KB. 3,742 products plus a month of daily trading (around 1,000 sales) uses only a few megabytes of the 500 MB free database.
