# Enterprise review of the modules (19 December 2026)

Goal: a platform complete enough that Akoko / Jokas needs **no outside tools** for daily work: not for emailing customers, not for documents, not for spreadsheets, not for chasing approvals.

Method: read each module's routes, database models, screens and tests, and ran 17 capability checks across all modules. Strengths are counted as strengths; gaps are only listed where the code shows the ability is absent. Effort is a rough size: **S** days, **M** a week or two, **L** several weeks. Confirm each point with the people who use that module before building.

## 1. Verdict

The **operational and financial core is strong**: 11 farm and business modules, about 40,000 lines in them plus a 21,000-line Finance ledger, 12 automatic alert detectors, daily reminder jobs, audit logs, role and branch access. What is thin is the **layer that sits across all of them**. HR and Finance have documents, emails and attachments; the other modules mostly do not. So the biggest gains are not inside any one module: they are **shared services built once and then used by every module**.

## 2. What is already strong

- **Poultry**: houses and pens, batches, daily records, bird recount, feed store, health, vaccination, medication, transfers, costs, reports; mortality %, lay % and feed conversion; alerts for mortality and egg-production drops; vaccination-due and withdrawal-period reminders.
- **Feed mill**: formulas with versions and costing, production orders and batches, ingredients, quality checks, packaging, transfers, external sales, a predictive module.
- **Soya**: intakes, batches, quality checks, sales, transfers, oil and cake stock, yield analysis and yield-anomaly alerts.
- **Marketing / market planning**: markets, weekly targets, marketer plan-versus-actual ledger and scorecard, production plans, MRP, recommendations.
- **HR**: the most complete module (132 routes): employees, payroll, attendance, leave, recruitment with public job pages, performance, training, discipline, grievances, letters, ID cards with QR attendance, org chart.
- **Maintenance**: machines, equipment, preventive schedules, breakdowns, downtime, costs, spare parts, documents, machine-maintenance prediction.
- **Procurement**: requests, orders, goods received, invoices, payments, supplier performance and price history.
- **Quality**: checks, templates, corrective actions, lab reports, approved and rejected batches.
- **Inventory**: items, locations, transfers with discrepancy handling, adjustments, reservations, expiry alerts, reorder levels, stock card, valuation, QR labels.
- **Sales**: orders, quotes, customers and groups, price lists, returns, invoices, delivery notes, receipts, statements, debtors, field visits with check-in.
- **Platform**: audit trail that cannot be edited, searchable records (Ctrl+K), approvals with a no-self-approval rule, in-app notifications.

## 3. The shared gaps (build once, benefit everywhere)

| # | Gap | Evidence | Why it matters | Effort |
|---|---|---|---|---|
| A | **Communication hub**: message templates, send from any record, a log of what was sent, status, opt-out, bulk and scheduled sending | Email, SMS and WhatsApp services exist, but only Finance and HR use them. No template, campaign or message-log tables. Sales, Procurement, Marketing, Quality send nothing. | This is "emailing customers without an outside tool": order confirmations, quotes, statements, supplier purchase orders, delivery notices, reminders, promotions. | L |
| B | **Document engine** for every module | PDF documents exist only in HR, Sales and Finance. None for purchase orders, goods-received notes, stock transfer notes, certificates of analysis, production batch sheets, egg-sale receipts, maintenance work orders. | Suppliers, auditors and customers expect real documents on letterhead. The shared letterhead design already exists. | M |
| C | **Attachments on every record** | Procurement 0, Quality 0, Egg sales 0, Marketing 0; Maintenance, Soya, Feed, Inventory, Poultry about 1 each. | Supplier invoices, delivery notes, lab reports, photos of damage: today these live in WhatsApp and Drive. | M |
| D | **Bulk import and export wizard** | No operational module can import a file; only Finance can. | Loading customers, suppliers, products, staff, opening stock, price lists means typing them. | M |
| E | **One approvals queue**, with limits by amount | Approvals are scattered per module; the only generic screen is HR's workflow setup. | People need one place: "what is waiting for me". Limits by amount are a standard control. | M |
| F | **Comments and activity timeline on records**, with mentions | No comment or discussion model exists. | Replaces WhatsApp groups for "why was this changed" and "please check this order". | M |
| G | **Scheduled and emailed reports**: owner's daily digest, weekly module reports | No scheduled report anywhere. | Owners who are away still see the numbers. | M |
| H | **Traceability and recall**: batch to customer | Sales lines and invoices do not point to a production batch; only the feed mill's own external sales do. Egg sales do not point to a flock. | For feed and eggs, "which customers got batch X" is a food-safety and trust requirement. | L |
| I | **Stocktake sessions**: count sheets, variance review, approval | The inventory module's own note still says "Planned". | Every store needs periodic counts. | M |
| J | **Open integrations**: public API keys, webhooks, e-invoicing for GRA | Only Finance integrations and QuickBooks. | Needed when something outside must talk to the system. | L |
| K | **Guided help and onboarding** | No in-app help. | New staff learn from people, not the system. | S to M |
| L | **Customer and supplier self-service** | A finance portal link exists for statements; ordering exists only on the public shop. | Customers could place orders, see statements and pay; suppliers could confirm purchase orders. | L |

## 4. Module by module

For each: what is missing against enterprise standard, the top upgrades, and priority.

### Egg sales (priority: high, because it is used every day)
- **Today:** one screen; a sale holds a free-text buyer name, crates, price and total. No payment status, no customer link, no grade.
- **Missing:** link to real customers, payment method and credit, egg grade and size pricing, daily cash reconciliation, returns and breakages, receipts, link to the flock the eggs came from.
- **Top upgrades:** (1) customer link and payment status; (2) daily reconciliation; (3) grading and price table.  **Effort M.**

### Poultry
- **Missing:** vaccination and medication **programmes by bird age** (schedules created automatically for a new batch), biosecurity and visitor log, egg grading and packing, performance against breed standards as charts, cost per egg and per bird, disease diagnosis linked to lab results, environment readings (temperature, humidity), traceability to egg sales.
- **Top upgrades:** (1) programme templates; (2) cost per egg and per bird; (3) breed-standard comparison.  **Effort M.**

### Feed production
- **Missing:** **nutrient matrix and least-cost formulation** (only a protein percentage exists), ingredient lot tracking into the finished batch (Inventory has stock batches; whether feed production consumes them by lot is to confirm), batch sheet document, production scheduling against capacity, wastage and yield variance report, link between mill downtime and Maintenance.
- **Top upgrades:** (1) nutrient requirements and formulation helper; (2) ingredient lot to finished batch to customer traceability; (3) batch sheet PDF.  **Effort L.**

### Soya processing
- **Missing:** payment settlement per intake (intake keeps only a free-text supplier name, cost and moisture: no supplier link or payment status) with moisture and impurity deductions, a price table by grade, full mass-balance reconciliation (input, outputs, loss), by-product tracking, certificate of analysis, traceability to customers.
- **Top upgrades:** (1) intake settlement linked to payables; (2) mass balance; (3) certificate of analysis.  **Effort M.**

### Marketing and market planning
- **Today:** planning, targets, markets, ledger, scorecard, MRP.
- **Missing:** **campaigns and promotions** (none exist), a pipeline for leads (the shop's contact and retailer forms exist but there is no follow-up workflow), customer segments, loyalty and credit programmes, **marketer commission and incentives** (none), promotional price rules with approval.
- **Top upgrades:** (1) leads pipeline and campaigns (needs the communication hub); (2) commission and incentives; (3) promotions.  **Effort L.**

### HR
- **Today:** most mature module.
- **Missing:** two payroll systems side by side (the older HR payroll and the newer Finance payroll): one should be retired; staff loans and advances with automatic deduction; employee document vault with expiry alerts; offboarding checklist (onboarding exists); full employee self-service page.
- **Top upgrades:** (1) unify payroll; (2) staff advances; (3) document vault.  **Effort M.**

### Maintenance
- **Missing:** work-order lifecycle (request, approve, assign, parts used, cost posted), schedules based on running hours as well as days, automatic work orders from schedules, contractor management, checklists, QR scan on a machine to report a fault (the QR module exists), reliability measures (time between failures, time to repair), (spare parts already draw from Inventory products and warehouses, so only the link to a work order is missing).
- **Top upgrades:** (1) work orders from schedules; (2) parts cost posted to the work order; (3) reliability dashboard.  **Effort M.**

### Procurement
- **Today:** request, order, goods received, invoice, payment, supplier performance.
- **Missing:** **purchase order as a PDF emailed to the supplier** (none), **requests for quotation and comparison** (none), contracts and blanket orders, approval limits by amount, supplier attachments (none), automatic requests from reorder levels (low-stock alerts exist and requests are created from sales shortages and market planning, but not from reorder levels; to confirm), supplier portal, landed cost.
- **Top upgrades:** (1) PO document and email; (2) quotation comparison; (3) reorder-level requests.  **Effort M.**

### Quality
- **Today:** strong on corrective actions.
- **Missing:** certificate of analysis and inspection report documents, file attachments for lab reports, trend charts with control limits, supplier quality scorecards feeding Procurement, an inspection and audit calendar (food-safety style), sampling and retention samples, recall support.
- **Top upgrades:** (1) certificates and report PDFs; (2) trend charts; (3) inspection calendar.  **Effort M.**

### Inventory
- **Missing:** **stocktake**, barcode scanning for receiving and issuing (a scanner component already exists for ID cards), automatic replenishment, lot and genealogy views, pick lists by location.
- **Top upgrades:** (1) stocktake sessions; (2) scanning; (3) replenishment.  **Effort M.**

### Sales
- **Today:** full order-to-cash documents.
- **Missing:** **sending any of them by email or WhatsApp from the sales module** (none), proof of delivery (signature or photo), delivery and route planning, customer self-service orders and statements, per-rep targets and commission, recurring orders, online quote acceptance.
- **Top upgrades:** (1) send documents (needs the communication hub); (2) proof of delivery; (3) customer portal.  **Effort M to L.**

## 5. Recommended order

1. **Foundations (unlock everything else):** A communication hub, B document engine, C attachments, D import wizard.
2. **Daily quality of work:** egg-sales upgrade, I stocktake, E unified approvals with limits, F comments and timeline, G scheduled reports.
3. **Depth by module:** procurement documents and quotations, maintenance work orders, quality certificates, poultry programmes, feed formulation, marketing campaigns and commission.
4. **Reach:** H traceability and recall, L customer and supplier portals, J API and e-invoicing, K help.

## 6. Outside tools this removes

| Today's outside tool | Replaced by |
|---|---|
| Email marketing and bulk SMS tools | Communication hub, campaigns |
| WhatsApp for sending documents | Communication hub, document engine |
| Excel for loading lists | Import wizard |
| Word and Excel for purchase orders, certificates | Document engine |
| Google Drive and WhatsApp for scans and photos | Attachments |
| WhatsApp groups for approvals and questions | Unified approvals, comments |
| Spreadsheets for stock counts | Stocktake |
| Emailed Excel reports | Scheduled reports |

## 7. Questions for the owner

1. Which channels do customers actually use: email, WhatsApp, SMS? Are an email account and an SMS or WhatsApp provider set up today?
2. Which two modules cause the most outside-tool work right now?
3. Roughly how many customers, suppliers, products and staff would be imported?
4. Should customers be able to order and pay online, or only receive documents?
