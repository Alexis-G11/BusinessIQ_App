# Load test: one supermarket, one year of sales (29 Nov 2026)

**Data:** 3,742 products, 43,756 receipts, 155,962 sale lines (52 weeks built from the Cityline POS week, busier in December, quieter in January–February), imported through the real `POST /api/v1/sales/import` in 104 batches of about 1,500 lines, exactly as the Upload sales screen sends them.

## Import
| | Time |
|---|---|
| Whole year, database next to the server | 1.1 min |
| Whole year, 100 ms between server and database (pessimistic) | about 12 min (7 s per batch) |
| One week (about 3,000 lines), 100 ms | about 15 s |

Every receipt was created once; the same files uploaded again add nothing.

## Pages with a full year of data
Wall time with the database next to the server, and with 100 ms between them. CPU time per request decides speed on small Render plans: Free has 0.1 CPU, Starter 0.5 CPU.

| Page | Nearby DB | 100 ms DB | CPU per request |
|---|---|---|---|
| Dashboard, last 30 days | 0.2 s | 2.4 s | 0.05 s |
| Dashboard, this year | 0.2 s | 2.4 s | 0.05 s |
| Dashboard, 365 days by month | 0.7 s | 1.5 s | 0.06 s |
| Stock alerts | 0.1 s | 1.2 s | 0.01 s |
| Income statement, year | 0.02 s | 1.5 s | 0.01 s |
| Balance sheet | 0.02 s | 0.6 s | 0.01 s |
| Cash flow, year | 0.04 s | 1.2 s | 0.02 s |
| Products / sales lists | 0.01 s | 0.7 s | 0.01 s |
| 7 heavy pages at the same time | 1.4 s | 2.4 s | |

## Memory
The API process uses about 115 MB after start and peaked at 127 MB serving all of the above (212 MB in the test process while it also held the whole year of test data). Render's 512 MB plans have plenty of room.

## What this means for hosting
- **Server:** Render Starter (0.5 CPU, 512 MB) is enough for many businesses of this size. Free works for testing; CPU time per page is small, the wait is mostly the trip to the database.
- **Region:** put Render in the same region as the Supabase database. That is the difference between the two columns above.
- **Database size:** a year of a supermarket this busy takes roughly 130–150 MB of database space. Supabase's free database is 500 MB, so it fits a few such businesses; the paid plan is needed for real customers.
