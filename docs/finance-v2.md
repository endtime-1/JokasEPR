# Finance v2 ("fin")

A self-contained set of books inside the ERP. Own tables (`fin_*`), own ledger, own audit log, own settings, own menu (`/fin`, API prefix `fin`). It does not read or write any other module. The older Finance module (`/finance`) is untouched and keeps working.

## What is in it

| Piece | Where |
|---|---|
| Tables + immutability triggers | `packages/db/prisma/migrations/20261120000000_fin_foundation`, `..0100_fin_immutability_triggers`, `..0200_fin_contacts_tax`, `..0300_fin_tax_triggers`, `..0400_fin_sales`, `..0500_fin_sales_triggers` (each has a `down.sql`) |
| API | `apps/api/src/modules/fin/` |
| Web | `apps/web/app/fin/`, `apps/web/components/fin/` |
| Permissions | `packages/shared/src/permissions.ts` (`FIN_PERMISSIONS`), synced to roles in `permission-sync.service.ts` |

## Contacts and tax

- **Contacts** (`/fin/contacts`): customers and suppliers in `fin_contacts`, separate from the ERP customer/supplier tables. Codes `CUS-0001` / `SUP-0001` come from the numbering settings. Phones are normalised to `+233...`. Possible duplicates (same name, phone or TIN) are warned about and only created when confirmed. Contacts are deactivated, never deleted.
- **CSV import**: preview first (nothing saved), then all-or-nothing import in one transaction. Rows match an existing contact by code, external reference, or name + phone; blank cells never erase data. Every import is logged in `fin_import_batches`. Export writes the same columns, so a file round-trips.
- **Tax** (`/fin/settings/tax`): `fin_tax_codes` + append-only `fin_tax_rates` with effective dates. A new company only has a 0% "No tax" code; no rate is assumed or hard-coded. New rates must start after the latest one. `FinTaxService.resolve()` and `fin-tax-math.ts` (BigInt, half-up per line) are what sales and purchases will use.
- `main.ts` now allows JSON request bodies up to 3 MB (was 100 KB) so a 5,000-row CSV can be sent.

## Sales (`/fin/sales`)

Quotes, invoices, receipts, customer deposits, credit notes, recurring invoices and customer statements. Built with the finance module's own contacts and tax codes. **Not yet built: items and stock**, so lines are free text with an income account, and COGS, the insufficient-stock block and its override permission are not there yet (invoice and quote lines carry an unlinked `itemId` column reserved for that step).

- **Posting** (all through `FinLedgerService.post()`, one transaction per document):
  - Invoice issued: Dr Receivables; Cr Sales (per line's income account, else the "Sales revenue" role); Cr Tax payable.
  - Receipt: Dr cash/bank/MoMo; Cr Receivables. Deposit: Dr cash/bank; Cr Customer deposits (a liability). Applying a deposit: Dr Customer deposits; Cr Receivables.
  - Credit note: Dr Sales, Dr Tax payable; Cr Receivables for the part that reduces the invoice, Cr Customer deposits for any excess on an already-paid invoice.
  - Void invoice / receipt / credit note / deposit: an exact reversing entry. An invoice cannot be voided while a payment or credit note is against it (void those first).
- **Statuses**: invoice stored as DRAFT / SENT / VOID with a payment status; the customer-facing status (draft, sent, partially paid, paid, overdue, void) is derived. Numbers are assigned when issued, so drafts never leave gaps.
- **Tax** comes from the tax settings: the rate in force on the document date is copied onto each line, so a later rate change never alters an existing document. The "VAT and Levies Payable" account is inactive in the template and must be switched on before the first taxed invoice.
- **Immutability in the database** (migration `..0500`): an issued invoice and its lines cannot be edited or deleted, the balance always equals total - paid - credited, receipts/deposits/credit notes can only be voided.
- **Sharing**: PDF (pdfkit), a public no-login link `/p/invoice/<id>.<HMAC>` (derived from a server secret, nothing stored; regenerate or switch off per invoice), WhatsApp (`wa.me`) link, email with the PDF attached (uses the existing SMTP settings), customer statement as PDF and its own public link. Set `FIN_LINK_SECRET` (falls back to `JWT_ACCESS_SECRET`).
- **Scheduled jobs** (Ghana time, single API process, all idempotent; `FIN_JOBS_DISABLED=1` switches them off): 05:30 expire quotes, 06:00 create due recurring invoices, 09:00 overdue reminders by email at 1, 7 and 14 days (one per step per invoice, ever; earlier missed steps are recorded as skipped). SMS/WhatsApp can be added later by registering another `ReminderChannel`.
- Existing files touched for the public pages: `apps/web/middleware.ts` (`/p/` is public) and `apps/web/components/auth-context.tsx` (no redirect to login from `/p/` pages).

## Banking and payments (`/fin/banking`)

Payment accounts, money received and paid, transfers, online invoice payments and bank reconciliation. All of it posts through `FinLedgerService.post()`.

- **Payment accounts**: cash, bank, mobile money (MTN / Telecel / AT) and "payment provider" (money Paystack holds for you). Each is linked to one ledger account (existing, or created under "Cash and Bank" from code 1121). The balance shown is read from the ledger, never stored. Switching off needs a zero balance.
- **Receive payment** (Sales > Receipts): one or many invoices, partial payments, or no invoice at all. Money above the invoices becomes customer credit (a Customer Deposit, linked to the receipt; voiding the receipt voids unused credit or refuses if it was used).
- **Make payment**: Dr the account you charge, Cr the payment account. **Transfers**: Dr destination, Dr charge account (default role "Bank and transfer charges"), Cr source. Both can only be voided (exact reversal).
- **Online payments**: Paystack first, behind a provider interface (Hubtel can be added by registering another provider). "Pay now" appears on the public invoice page only when the provider key is set. The webhook (`/api/v1/fin/webhooks/paystack`) checks the signature over the raw body, then asks the provider to verify the payment (the webhook alone is never trusted). Posting is idempotent: a locked row plus a PAID state the database refuses to change, so repeats or simultaneous deliveries create one receipt. Amount or currency mismatch, or a missing clearing/fee account, parks it as "Needs review"; fix and press "Check again". Posting: Dr Online payments clearing (net), Dr Payment provider fees, Cr Receivables. Move the provider's payout to the bank with a transfer.
- **Reconciliation** (Banking > Reconcile): import a CSV or Excel statement (map the columns once; duplicate lines are skipped, so overlapping files are safe), auto-match by amount, date (3-day window) and reference or document number (only when the best candidate is clearly better than the rest), match or unmatch by hand, create a transaction from an unmatched line (bank charge, interest), ignore lines, and a report: statement balance against the books with timing differences, difference must be zero to mark reconciled. Reconciled matches are locked until reopened (reopenings are kept in an append-only history). A matched entry that is voided later shows up as not yet in the books.
- **Receipts**: PDF, public link `/p/receipt/<id>.<HMAC>`, WhatsApp link and email.
- **Server settings**: `ONLINE_PAYMENT_PROVIDER=paystack`, `PAYSTACK_SECRET_KEY`, `FIN_LINK_SECRET` (see `.env.example`). On an existing chart, switch on account 2180 and make sure the roles `payment_clearing`, `provider_fees` and `bank_charges` are assigned (Accounting > Chart of Accounts).
- New migrations: `20261120000600_fin_banking` and `..0700_fin_banking_triggers` (the second needs the TRIGGER privilege, same as before). New dependency: `exceljs`. `main.ts` now keeps the raw request body (needed to verify webhook signatures).

## Links to other modules (`Settings > Integrations`, `Sales > From other modules`)

Optional links that let finance pick up work from other modules. **Every link is OFF by default**, and a link only ever creates **drafts**: a finance user reviews, edits and posts them (the link code never calls the posting service; a test proves it).

- **Finance pulls, nothing else changes.** A 5-minute job (and a "Sync now" button) reads newly approved Sales orders through one read-only adapter (`fin-integration-source.ts`). No Sales, Procurement or storefront code was changed, and a finance problem can never block an order. `FIN_JOBS_DISABLED=1` switches the job off.
- **Link 1, available:** Sales order approved (status APPROVED or FULFILLED, by `stockApprovedAt`) -> DRAFT invoice. Lines copy the order as ordered (qty and price per bag, not per kg). The start line is the moment the link is switched on, every time: orders approved before it, or while it was off, are never imported. Options: default tax code, default income account, "create the finance customer automatically".
- **Link 2, not available yet:** goods received -> draft bill needs the Purchases part of Finance v2.
- **Matching with external_ref.** The draft carries `externalRef = "SO:<order id>"` (unique per company in the database, so one order can only ever make one draft, even with two runs at once) plus the order label and the order's total. Customers match through the contact's `externalRef = "CUST:<customer id>"`. An unmatched customer parks the order as "Needs a customer match" until finance matches it (or auto-create is on). The source reference of an invoice cannot be changed afterwards (trigger).
- **When the order changes:** a still-draft invoice whose order is cancelled is flagged "Order cancelled" (never deleted); a posted invoice is never touched; a draft finance discarded is not made again. If the draft total differs from the order total (order-level discount, tax) the list says "Check this draft".
- New migrations: `20261120000800_fin_integrations` (adds `externalRef`, `sourceLabel`, `sourceTotal` to `fin_invoices`, plus `fin_integration_settings` and `fin_integration_log`) and `..0900_fin_integrations_triggers`. Both have `down.sql`. Tested on MariaDB 10.11 (the production engine).

## Items and stock (`/fin/items`)

The finance module's own product list and stock (tables `fin_items`, `fin_stock_movements`); it does not read the ERP's products or inventory.

- **Items**: SKU, name, barcode, goods or service, unit, category, selling price (tax-inclusive by default, or "plus tax"), tax code, optional income / cost-of-goods / inventory accounts, reorder level. A service never tracks stock. SKUs and barcodes are unique per company.
- **Stock**: every change is one append-only movement (database triggers refuse edits and deletes; the only allowed change is linking a movement once to its journal entry). Cost method is **weighted average**; the last unit out takes whatever value is left, so rounding never strands a pesewa. Quantities are to 3 decimals, money to the pesewa. Stock cannot go below zero unless a supervisor allows it (the shortfall is then costed at zero).
- **Adjustments** (stock counts, damage): by counted quantity or by change; the difference posts Dr/Cr Inventory against the "Stock adjustment gain / loss" account. **Opening stock** posts Dr Inventory, Cr Opening Balance Equity (one entry per CSV import).
- **CSV import / export**: preview first, per-row problems listed, nothing imported unless every row is fine or "skip bad rows" is chosen; existing SKUs are updated without touching their stock.
- **Stock valuation** report as at any date, with a tie-out against the Inventory accounts in the ledger.
- Permissions: `fin.items.view / create / post (adjust stock) / import`.

## Point of sale (`/fin/pos`)

A till for walk-in sales, using finance items and stock.

- **Selling**: search by name or SKU or scan a barcode (the scanner just types into the search box and presses Enter); quantity, line and overall discounts, extra charges (delivery), optional customer (walk-in by default). Keyboard: F2 search, F9 pay, Esc clear. Big touch targets for tablets. The till prices the cart on the server (`/fin/pos/quote`), so the total and change it shows are exactly what will be posted.
- **Prices include tax** (the tax is split out of the shelf price). A line marked "plus tax" has tax added on top. An overall discount is shared across lines to the pesewa so each line's tax is right.
- **Payment**: cash, MoMo or card, in any combination (split payments). Cash can be handed over in excess; the change is the excess. MoMo and card pay the exact amount. Each method posts to its own payment account (the till's cash drawer; the MoMo and card accounts set under POS > Settings).
- **A completed sale** is one transaction: stock out at average cost, and ONE balanced ledger entry (Dr payment accounts; Cr Sales; Cr Tax payable; Dr Cost of goods sold; Cr Inventory). Pressing Pay twice or retrying after a bad connection can never make two sales (client key); two tills racing for the last unit: exactly one wins.
- **Tills**: named tills, each with its own cash-drawer payment account. A cashier opens a session with a float (optionally moved from a "float source" account such as the safe) and closes it with a **cash count**. Expected cash = float + cash taken (net of change) - cash refunded; the variance is posted to **Cash Over / Short** (a shortage is an expense, an overage a credit). A closed session is final (trigger).
- **Refunds** from a past receipt (whole or part): reverses sales, tax and cost in proportion (the last unit takes whatever is left), puts stock back at what it cost (or not, for damaged goods), and pays the customer back from the open till or the MoMo/card account.
- **Receipts**: printable 80 mm layout (print dialog or PDF), a public no-login link `/p/pos/<id>.<HMAC>` and a WhatsApp message.
- **Reports** (`/fin/pos/reports`): sales by day, cashier, item and payment method, net of refunds, with custom dates and CSV export. Totals tie to the ledger.
- **Who can do what**: `fin.pos.post` rings up sales; `fin.pos.create` opens and closes a till; `fin.pos.void` does refunds; `fin.pos.approve` is the **supervisor**: a different price, a discount above the limit, a refund above the limit, selling below zero stock, and POS settings. A "POS Cashier" role (view, create, post) is added by the permission sync.
- Settings and limits: POS > Settings (MoMo and card accounts, float source, discount limit, refund approval limit, receipt header and footer). A chart made before this change needs the account **6730 Cash Over / Short** (role `cash_over_short`) and the number sequences POS_REFUND and POS_SESSION (created automatically).
- Migrations: `..1000_fin_items_stock`, `..1100_fin_items_stock_triggers`, `..1200_fin_pos`, `..1300_fin_pos_triggers` (each with `down.sql`). Tested on MariaDB 10.11.

## Opening balances (`/fin/accounting/opening`)

A wizard for the day before the new books start (for a 1 January start, balances as at 31 December). Every step posts type `OPENING` through the one ledger door, balanced against account 3900 Opening Balance Equity. It has no tables of its own: the posted entries and the opening invoices are the state, so a retry can never book twice.

- **Cash, bank, mobile money:** one entry per payment account (`FIN_OPENING_CASH`, source id = the account). Negative = overdraft. A reversed entry can be booked again (source id `<id>#2`).
- **Customers:** one invoice per customer with `externalRef = OPENING:<contactId>` (`#2`, `#3` after a void; the database forbids changing an invoice's reference). Issuing it posts Dr Receivable, Cr Opening Balance Equity, never income or tax. Customer statements and ageing start right.
- **Stock:** comes through Items (import with opening quantities and costs, dated the balance date). The wizard only shows the total.
- **Everything else:** free-form debit/credit lines (fixed assets, accumulated depreciation, loans, capital...), one entry (`FIN_OPENING_OTHER`, idempotent by a key made by the screen); equity takes the other side. Receivable, payable, customer credit, inventory and cash/bank accounts are refused (they have their own detail).
- **Suppliers:** one opening bill per supplier (Purchases).
- All opening entries must share one balance date. Needs `fin.accounting.settings` to post, `fin.accounting.view` to look.
- Closing the books through the balance date is allowed only once that day has ended (existing rule).

## Purchases (`/fin/purchases`)

Supplier bills and payments to suppliers. Everything posts through the one ledger; posted bills and payments are never edited or deleted, only voided (an exact reversing entry).

- **Bills.** Draft, edit, delete while a draft; **Post** numbers it (BILL-...) and books `Dr expense or stock, Dr tax claimed back, Cr Accounts payable`. Each bill also keeps the supplier's own invoice number; the same number entered twice for one supplier shows a warning, never a block.
- **Tax.** The tax code's "recoverable" flag decides it: claimable tax is debited to the VAT account (2180, which must be switched on, a bill refuses to post otherwise and says so); any other tax is added to the cost.
- **Stock.** A line with a stock item puts the goods into stock (weighted average) at the line's cost in the same transaction. **Void** takes the stock back out at exactly that value (not the current average) and is refused if some of it has already been used.
- **Paying.** `Purchases > Payments`: pick a supplier, type the amount against each open bill (part-payments allowed), pick the cash/bank/mobile money account. `Dr Accounts payable, Cr the money account`. A payment must be fully allocated to bills (no advances yet). Voiding a payment puts its bills back to unpaid.
- **Aged payables.** What is owed to each supplier, by how late it is (counted from the due date).
- **Opening supplier balances.** Step 3 of the Opening Balances wizard books one opening bill per supplier (`externalRef OPENING:<contact id>`, corrections `#2`, `#3`): `Dr Opening Balance Equity, Cr Accounts payable`, no expense.
- **Database.** Migrations `20261206000000_fin_purchases` (4 tables) and `20261206000100_fin_purchases_triggers` (9 triggers; posted bills and payments are immutable, balance must equal total - paid - debited). Each has a down.sql.
- **Expenses** (`Purchases > Expenses`). Something paid for at once from cash, bank or mobile money: `Dr expense (plus tax that cannot be claimed), Dr VAT account (tax claimed back), Cr the money account`. Up to the **approval limit** (default GHS 500, changed on the Expenses screen by someone with `fin.purchases.approve`) it posts straight away. Above it, it waits PENDING (nothing in the books) until a **different** person with `fin.purchases.approve` approves it, or rejects it with a reason. A waiting or rejected expense can be deleted; a posted one can only be voided (reversing entry).
- **Debit notes** (open a posted bill > Debit note). A credit from the supplier against one bill: goods sent back (by quantity) or a price cut (by amount, not allowed on stock lines). `Dr Accounts payable, Cr stock or the expense the bill used, Cr VAT account for claimed-back tax`. Stock goes out at the cost it came in at on that bill, not today's average, and the last return takes the exact remainder so nothing is lost to rounding. It cannot exceed what the bill still owes (void a payment first if it was paid). Voiding a note reverses everything and puts the stock back at the same value; a bill with a debit note cannot be voided until the note is.
- **Attachments.** PDF, PNG or JPG, up to 5 MB, at most 5 per bill, expense or debit note, kept in the database (so the normal backup carries them). The type is checked from the file contents, never the name. Opening one downloads it through the signed-in session.
- **Database (slice 2).** Migrations `20261207000000_fin_purchases_2` (5 tables: fin_purchase_settings, fin_expenses, fin_debit_notes, fin_debit_note_lines, fin_attachments) and `20261207000100_fin_purchases_2_triggers` (6 triggers: posted expenses and all debit notes are immutable, only voidable). Each has a down.sql. Uploads need MariaDB `max_allowed_packet` of at least 8 MB.
- **Not built yet:** purchase orders, bills from goods receipts (the integration switch still waits for these).

## Reports (`/fin/reports`)

All read-only, built straight from the ledger (no figure is stored, so they can never drift from the books). Permission `fin.reports.view`; the general ledger needs `fin.reports.export`. Every report has Print and Export CSV.

- **Profit and loss.** Any period, optionally beside a second period. Grouped under the chart's own top-level headings. A heading whose code starts with 5 counts as cost of sales (so gross profit is shown); other expense headings are operating expenses. Year-end closing entries are left out, so a closed year still shows its profit.
- **Balance sheet.** Any date. Assets, liabilities and equity grouped under their headings. Profit that has not been rolled into retained earnings is shown on two lines (earlier years, current year) so the sheet always balances; it shows a "Balanced" badge or the difference.
- **Cash flow.** Direct method: cash means the cash box, banks, mobile money and the online-payments clearing account. Each line is the other side of money that moved, sorted into operating, investing (fixed-asset accounts, headings starting 16) and financing (equity, and liabilities under headings starting 22). Moves between cash accounts are ignored. It shows whether opening cash plus the net change equals closing cash.
- **Aged receivables.** Open invoices by customer and by days past due (not yet due, 1-30, 31-60, 61-90, over 90). Uses today's date. (Aged payables is on the Bills page.)
- **VAT and levies.** Read from the account with the role "VAT / levies payable": output tax from sales less credit notes, input tax from bills, expenses and debit notes, voids counted with the document they undo, the amount payable for the period, and the account's opening and closing balance. If no such account exists it says so; if it is switched off it warns. This is a working summary for the accountant, not a filed return, and it does not split by tax code.
- **General ledger.** Every posted line in a period for export (stops at 20,000 lines and says so).
- **Dashboard** (finance home): cash by account, receivables and payables with the overdue part, this month and this financial year, and a six-month revenue/expense chart.
- Tests: `fin-financial-reports.integration.spec.ts` builds one small company and checks every report against figures worked out by hand, plus two-company separation.

## Year-end close (`Accounting > Year-end Close`)

- A finished financial year (it ends the day before the next one starts, per the fiscal year set in Settings) can be closed from the day after it ends. Closing posts one **CLOSING** journal entry dated the last day of the year: every revenue and expense account is cleared to zero and the net profit (or loss) goes to the account with the role "Retained earnings". Optionally the books are also locked through that date. Needs `fin.accounting.settings`.
- Nothing is deleted. The profit and loss for a closed year still shows its profit (closing entries, and their reversals, are left out of it), and the balance sheet shows the profit as retained earnings. The next year starts from zero.
- **Reopen** reverses the closing entry (unlock the period first if it was locked), after which the year's accounts hold its figures again. Closing again afterwards picks up any correction. Each close uses its own key (`YYYY-MM-DD#n`), so a reopen and re-close works.
- A year with no revenue or expenses cannot be closed; a year that has not finished cannot be closed; a year already closed cannot be closed twice.
- **Numbering fix.** Journal and document numbers restart each year. A document dated in an earlier year than the counter has reached (for example the last journal of December, posted in January) now continues that year's own numbers from what was actually issued, instead of restarting at 1 and colliding. The current year's counter is left alone.

## Petty cash and other income (`/fin/banking`)

- **Petty cash** is a cash account with one screen: balance, top up (a transfer from bank, cash or MoMo), record spending (a normal expense paid from the box, so the approval limit applies), and its history.
- **Other income** is money received that pays no invoice: `Dr money account, Cr the chosen income account`. A double click posts once. Correct by reversing.
- Expense categories from the old finance are the expense accounts of the chart: add one under Accounting > Chart of Accounts.
- No database change.

## Approval inbox (`/fin/inbox`)

- Money recorded elsewhere waits here until the accountant decides: sales payments, old-finance and mobile customer payments, procurement and old-finance supplier payments, approved supplier invoices, approved old-finance expenses (procurement's automatic "PRC-" expense copies are skipped). Sales orders still arrive as draft invoices through Settings > Integrations.
- Only records dated from the company's go-live date, filed by branch (records with no branch follow the branch of whoever entered them; otherwise the default books). An item can be moved to another company.
- **Accept** goes through the normal finance services: customer receipt (against an invoice, or kept as credit), cash sale to income, payment of a finance bill, expense, or a DRAFT supplier bill. **Reject** and **Already recorded** post nothing and can be brought back. Needs `fin.accounting.post`.
- Each source record can only ever be in the inbox once (database rule). Same kind, amount and day is flagged as a possible duplicate. A record cancelled at its source is withdrawn, or flagged if already accepted (reverse it by hand). A sales payment for a sale that is already a finance invoice cannot be recorded again as income.
- It checks for new items every 5 minutes, when opened, and on "Check for new".
- **Feed and product sales** (main sales invoices) are taken with one click (or all at once): an issued finance invoice crediting egg, layer feed, other feed, soya or general sales. A later sales payment attaches to it automatically (and is refused until the sale is accepted).
- **Accept selected** works for sales, customer payments and egg/soya cash sales together (sales posted first); one money account is chosen once. In bulk a payment must find its invoice, otherwise it is left for individual review.
- Every pending item has its own **Reject**; sales are ticked and accepted individually or together, each reporting its own result with a link to the record made.
- **Products and ingredients** are copied into finance Items (no stock tracking; purchases post to Purchases), and with customers and suppliers refreshed every 5 minutes for set-up companies, so bill and invoice lines are picked from a list.
- **Before go-live** the page shows a read-only preview of the last 30 days. The older "From other modules" order link should stay off; the inbox replaces it.
- **Egg and soya sales** come in as sales: take each as money received (income) or, if sold on credit, as a draft invoice. A sale and a customer payment of the same amount on the same day are flagged as a possible duplicate.
- **Maintenance and flock costs** come in as expenses: completed maintenance costs except spare parts, and approved flock costs except feed, medication and vaccination (those are stock already paid for). The accountant checks each was not already paid through a bill, petty cash or payroll.
- **Not fed on purpose:** feed production costs (a calculation, for profitability, not money). Not yet fed: payroll from HR.

## Budgets and purchase orders

- **Budgets** (`Reports > Budgets`): a yearly figure per income or expense account, spread evenly by month; actual (from the ledger) against budget up to any month. Setting needs `fin.accounting.settings`.
- **Purchase orders** (`Purchases > Purchase orders`): draft, approved by a different person, then "make the bill" (a draft bill, checked and posted as usual) or cancelled. An order posts nothing. The main app's Procurement has its own purchase orders: use one or the other for a purchase.
- Database: `fin_budgets`, `fin_purchase_orders` (migration `20261213000000_fin_budgets_po`).

## Combined report (`Reports > Combined`)

- Each company the reader may open, side by side, added up for the mother company: profit and loss lines, cash, assets, liabilities, equity.
- Dealings between the companies are taken out (their sales and purchases, and what one owes the other). A contact counts as "the other company" when it shares a distinctive word of that company's name; the list is shown and each can be unticked. If the two sides do not agree, the difference is shown.
- Management view, not statutory consolidation.

## Fixed assets (`Accounting > Fixed Assets`)

- Register of buildings, machines, vehicles and equipment (codes FA-0001). An asset either posts its purchase now (`Dr asset, Cr money account`) or is marked already in the books (opening balance, bill or journal), with any depreciation already charged.
- **Straight-line** depreciation, one entry per month (`Dr depreciation, Cr accumulated depreciation`), previewed first; earlier months must be charged first; only the latest month can be undone; one charge per asset per month (database rule).
- **Sell or scrap** removes cost and depreciation, records the money and posts the gain (other income) or loss (general expenses); can be undone.
- Not included: reducing-balance method, revaluation. Rates and lives are for the accountant to decide.
- Database: `fin_assets`, `fin_asset_depreciations` (migration `20261212000000_fin_assets`).

## Working inside an account

- **Chart of Accounts** shows every account's balance; click one to open it: balance, every transaction with a running balance, date filter, CSV and print.
- From a cash, bank or MoMo account: **Spend**, **Receive**, **Transfer** (a money account not yet set up, such as Petty Cash, has a one-time "Start using this account"). From an expense account: **Record expense**. From an income account: **Record income**. All use the normal expense, other-income and transfer rules (approval limit, reversal only).

## Navigation

- Section pages are tabs under the header; **Go to page** (Ctrl+K) jumps anywhere; phones have a bottom bar (Home, Inbox, Debtors, Reports, Menu); one menu section is open at a time and each page opens at the top.
- The finance home shows live debtors, creditors and the approval-inbox count. The main app's finance dashboard goes to it, and the main menu now lists "Finance" (new) before "Finance (Old)".

## Live view and profitability

- **Live: Debtors & Creditors** (`/fin/live`): customers, suppliers, who owes us (open main-system sales invoices) and whom we owe (supplier invoices with a balance), per company by branch. Read straight from the main system; nothing is posted, so nothing has to be cleared at go-live. **Bring into Contacts** copies customers and suppliers into the finance contact list (safe to repeat).
- **Product profit** and **Flock costs** (Reports): management views from sales orders, production costs and flock records (feed in 50 kg bags; feed never counted twice), not the ledger.

## Retiring the old finance (in progress)

- QuickBooks is switched off (the module is not loaded, so no endpoints or jobs; its tables and records are kept). The mobile app is suspended and gets no further finance work.
- Income typed by hand in the old finance reaches the approval inbox (the copies sales makes of its own payments do not).
- Once the owner names people for the default books, only they (and owners) can open them.
- Still to do: profitability reports, point the main app's finance figures at these books, stop sales/procurement/HR posting to the old ledger, hide the old finance menu at go-live.

## Payroll (`/fin/payroll`)

- Per company. Employees and basic salaries are read from HR (branches decide the company; staff with no branch go to the default books) and never changed there.
- **Rates** (yearly PAYE bands, employee and employer SSNIT %, charged on basic or gross) are dated, entered by someone with `fin.payroll.approve`, and never overwritten. The screen starts from HR's 2024 figures, which are NOT confirmed current.
- **Pay run:** DRAFT (edit basic, allowances, overtime, deductions; leave people out; last month's allowances and deductions carry over), then APPROVED by a different person (posts Dr salaries, Dr employer SSNIT 6220, Cr PAYE payable, Cr SSNIT payable, Cr 1220 for deductions, Cr salaries payable), then PAID from a bank, cash or MoMo account. PAYE and SSNIT are recorded as sent separately. Void reverses everything and frees the month.
- One run per company per month, and one person is paid once per month across companies (database rule). Months before the go-live date are refused.
- Bank file (CSV) and printable payslips. Not included: overtime from attendance, tier 2/3 split reporting, loan balances, emailing payslips.
- HR's own payroll still posts to the OLD finance ledger; do not run the same month in both.
- Database: `fin_pay_rates`, `fin_pay_runs`, `fin_pay_lines` (migration `20261210000000_fin_payroll`).

## Separate books per company (`Settings > Companies`)

- One login, several sets of books. Each has its own chart, bank accounts, numbering, reports, year-end, setup checklist and Paystack key. A switcher at the top of the finance menu chooses which is open (per browser tab).
- **How it works:** a book's id is what every `fin_*` table stores as `companyId`. The first (default) book uses the company's own id, so records made before books existed already belong to it. The browser sends `x-fin-book`; `FinBookInterceptor` checks access and swaps the id for that request (finance controllers only, never the old finance or other modules).
- **Branches decide where activity goes.** Each branch belongs to at most one book; the default book also takes every branch nobody has claimed. The sales-order link takes only its book's branches, and an order one book has taken is never taken by another, even if the branch moves.
- **Access:** only the owner creates books, assigns branches and gives staff access. Owners open all books; other staff open the default book and the ones they were given (they still need finance permissions).
- Database: `fin_books`, `fin_book_branches`, `fin_book_users` (migration `20261209000000_fin_books`).
- Not built yet: dealings between companies, and a combined group report.

## Companies and setup (`/fin/setup`)

- **One set of books per company.** Every finance record carries its company; numbers, codes, settings, bank accounts and ledgers never cross. Two companies can use the same account codes and the same document numbers. `fin-setup.integration.spec.ts` proves this with two companies side by side. Separate books under one company are described above.
- **Setup checklist** (`Finance > banner > Continue setup`). Required: business details, chart of accounts, at least one cash/bank/MoMo account, and the **go-live date**. Optional: opening balances and closing old periods. "Mark setup complete" is refused until the required steps are done, and after it the go-live date is fixed. Companies that already had a chart when this was added are treated as set up. Database: `fin_settings` gains `goLiveDate`, `setupCompletedAt`, `setupCompletedById` (migration `20261208000000_fin_setup`).
- **Starting charts.** Poultry and feed (about 90 accounts), General business (the same without the poultry accounts) and Essentials only (just the accounts the ledger posts to). Loaded into an empty chart only, chosen on the chart page.
- **Own online payment account.** Settings > Online payments (Paystack): each company pastes its own secret key (stored encrypted, AES-256-GCM, never shown again; only the last 4 characters are). Each company gets its own webhook address `/api/v1/fin/webhooks/paystack/<token>`, checked against that company's key only. A company with no key of its own keeps using the server-wide `PAYSTACK_SECRET_KEY`, so nothing changes until a company connects. The encryption key comes from `FIN_SECRETS_KEY`, else `FIN_LINK_SECRET`, else `JWT_ACCESS_SECRET`; if that secret changes, companies re-enter their key. Database: `fin_provider_settings` (migration `20261208000100_fin_provider_settings`).
- **Point of sale is switched off.** The business does not sell over a counter, so the POS menu is gone and its pages redirect to the finance home. The API and tables stay (past entries refer to them) and can be removed later.

## Rules it enforces

- One posting door: `FinLedgerService.post()`. Balanced inside a database transaction (2+ lines, debits = credits to the pesewa, active posting accounts, open period).
- Posted entries are never edited or deleted. Corrections are reversing entries. The database triggers refuse it even if the app is bypassed.
- Money is DECIMAL(15,2) and is handled in whole pesewas in code, never floats.
- Accounts are found by **role** (`receivable`, `cogs`, ...), never by hard-coded code.
- Same-source posting is idempotent: `(sourceModule, sourceId)` is unique.
- Every change is written to `fin_audit_logs` (append-only) in the same transaction as the change.

## Permissions

`fin.<area>.<action>`. Areas: dashboard, sales, purchases, banking, pos, payroll, accounting, reports, items, contacts, settings. Owner-level roles get all of them; Accountant and Finance Officer get all; Auditor gets view + export.

## Tests

```
# unit + pure tests
npx jest src/modules/fin
# integration tests (real MySQL with the fin migrations applied; includes the trigger tests)
FIN_TEST_DATABASE_URL=mysql://user:pw@host:3306/db npx jest --runInBand src/modules/fin
```

## Deploying (VPS)

1. Backup first: `bash /opt/jokas/app/infra/vps/backup.sh`
2. Put the changed files in place, then run the normal deploy (it applies migrations): `sudo -iu deploy bash -lc 'cd /opt/jokas/app && ALLOW_DIRTY_DEPLOY=1 bash infra/vps/deploy.sh'`
3. The triggers migration needs the TRIGGER privilege (and `log_bin_trust_function_creators=1` if binary logging is on). If it fails, the tables are already created and the app still enforces every rule in code; ask for the privilege and apply that one migration again.
4. Open `/fin` as an owner-level user, then Settings, then Accounting > Chart of Accounts > "Use the poultry & feed template".

## Undo

Run the `down.sql` files newest first (triggers, then foundation). This deletes all `fin_*` data. The permissions are harmless to leave in place.
