# From one customer's ERP to a multi-industry ERP: plan for review

Status: draft for review, 2026-12-23. Nothing in this document is built yet.
Audience: the product owner / lead developer who will decide whether to go, in what order, and with what team.

How to read it: sections 1 to 3 say where the system is and what "all industries" really means. Sections 4 to 8 are the target design, one layer at a time. Section 9 is the phased roadmap with exit criteria. Sections 10 to 14 are team, cost, risk, and the decisions needed from you. Every claim about the current system comes from the code and earlier reviews; where I could not verify something it says **(to confirm)**.

---

## 1. Honest framing

"An ERP for almost all industries" has been attempted by a few very large companies (SAP, Oracle, Odoo, ERPNext, Dynamics) with hundreds of engineers and 10 to 30 years. It cannot be done as "build every industry's features". It can be done as:

1. A **strong horizontal core** (finance, inventory, sales, purchasing, HR, CRM, documents, approvals, reports) that every industry needs and that is configurable without code.
2. A **customisation layer** (custom fields, custom statuses, workflows, forms, reports, templates) so a customer can shape the core to their trade without a developer.
3. **Industry packs**: small, separately shipped bundles of extra screens, rules and templates for one trade (agriculture, manufacturing, retail, wholesale and distribution, construction, services, healthcare, education, hospitality, logistics...). Each pack is a few months of work, not years, because the core does the heavy lifting.
4. A **platform** around it: onboarding, plans and billing, integrations, security, scale, support.

This is how Odoo (apps), ERPNext (domains + DocTypes) and Business Central (extensions) work. The plan below follows that shape, and it deliberately avoids a rewrite: your live customer keeps running throughout.

**Recommendation up front:** do not promise "all industries". Promise "the core plus three packs" first (Agriculture, Trading/Distribution, Light Manufacturing), prove the model with two or three paying outside customers, and only then widen. Section 9 is organised that way.

## 2. Where the system stands today

### 2.1 What exists (the asset)

- **Size:** NestJS API with about 40 modules, a Next.js web app, a storefront, a retired phone app, 275 database models, 128 migrations, MariaDB 10.11 in production.
- **Horizontal modules already built:** Finance v2 (books, ledger with immutable posted entries, bank, bills, claims, assets, payroll groundwork, approvals inbox, audit trail), Inventory (warehouses, batches/lots, FIFO, transfers, adjustments, reservations), Sales (quotes, orders, invoices, payments, delivery notes), Procurement (requests, POs, GRNs, supplier invoices), HR (staff, attendance, ID cards, branch scoping), Maintenance, Quality, Communications hub (email now; SMS/WhatsApp planned), Document engine (PDF + email), Marketing ledger, Search, Alerts, AI assistant and decision support, Audit, Notifications, QR labels.
- **Vertical modules (agriculture):** Poultry (flocks, houses, pens, mortality, eggs, health), Feed production, Soya processing, Egg sales, Market planning.
- **Platform pieces already in place:** a company key (`companyId`) on essentially every table, roles and permissions with branch/farm/warehouse scoping, two-factor sign-in, lockout and throttling, an audit service, a separate-businesses layer (a business = a Finance book; apps per business), per-company settings in `SystemSetting`, tokenised design with dark mode, a CI pipeline, and a tested deploy routine with automatic pre-migration database dumps.
- **Design principle already agreed:** rates, taxes and limits are per-company settings, not code (memory note "SaaS: configurable rules").

### 2.2 What stands in the way (the gaps, with evidence)

| # | Gap | Evidence | Impact on multi-industry |
|---|-----|----------|--------------------------|
| G1 | **Single-tenant operation.** One company is live; there is no tenant signup, no tenant provisioning, no plan/billing, no per-tenant limits. The `companyId` column exists everywhere but cross-tenant isolation has not been proven by tests at scale. | Company model has name/legal/tax/timezone only; no plan, country, currency, locale. | Cannot onboard a second customer safely. |
| G2 | **Ghana and GHS baked in.** Currency defaults to "GHS" in many models; "GHS" appears in about 97 source files; Ghana-specific tax/payroll thinking in places. | schema.prisma has `@default("GHS")` on many tables. | Blocks any non-Ghana customer. |
| G3 | **No translation layer.** All text is hard-coded English. | No i18n library in the web app. | Blocks French/Portuguese/Arabic/Swahili markets. |
| G4 | **Industry logic is welded into the core.** Poultry/feed/soya are first-class top-level modules and menu entries; the dashboard, AI assistant and alerts assume a farm. | modules list, navigation, executive dashboard. | A hardware shop would see poultry screens. |
| G5 | **No customisation layer.** Fields, statuses, forms, print layouts and reports are fixed in code. | No custom-field or form-builder tables. | Every customer's quirk becomes a code change. |
| G6 | **Two sets of books.** Legacy Revenue/Expense/Payment and Fin v2 ledger bridged by an inbox; dashboard and AI read the legacy side. | System review 2026-12-18. | A multi-tenant product needs one financial truth. |
| G7 | **Operations and scale.** One 4 GB VPS runs API, web, shop and database; builds happen on the production box; backups on the same machine; no error tracking, uptime checks or metrics. | System review. | Not acceptable for paying outside customers. |
| G8 | **Test depth.** About 455 finance tests are skipped in CI (need a database); web has no tests; no end-to-end tests. | System review. | Regressions will hit several customers at once. |
| G9 | **Missing generic domains** needed by other industries: generic manufacturing (BOM, work orders, routings, MRP), POS/retail, projects and timesheets, service/field work, subscriptions/recurring billing, advanced warehouse (bins, pick/pack, barcodes at scale), e-commerce depth, fleet, contracts, helpdesk. | Not found in modules list. Note: POS was explicitly ruled out for the current customer. | Defines pack scope. |
| G10 | **Release hygiene.** Production followed a server tree patched in place for a long time; now stabilised on the branch chain `ui-kit-N` but there is no versioning, changelog, or release channel. | Trunk release memory note. | Needed before many customers. |
| G11 | **Mixed UI quality.** Finance has the modern look; the rest has just been unified (2026-12). Big per-module files, 130 hand-rolled fetches, no shared data layer. | System review. | Slows every new pack. |
| G12 | **Compliance posture.** Security basics are good (CSP, HSTS, rotating refresh tokens, 2FA, lockout) but there is no formal data-protection programme (Ghana Data Protection Act, GDPR for EU customers), no data-residency options, no export/erase tooling per tenant. | Staff data protection doc is internal only. | Enterprise buyers ask for it. |

## 3. What "all industries" means in practice

Industries cluster by what they need from the core. Build in clusters, not one by one.

| Cluster | Examples | Core need beyond today's core | Pack |
|---|---|---|---|
| A. Agriculture & food | poultry, crops, livestock, feed, food processing | what you have today | **Agriculture pack** (extract existing modules) |
| B. Trading, wholesale, distribution | distributors, importers, FMCG, pharmacies (non-clinical), agro-dealers | price lists, multi-warehouse, routes, credit control, van sales, barcode, batch/expiry | **Trading & Distribution pack** |
| C. Manufacturing (light/discrete/process) | packaging, bakeries, furniture, water, feed, cosmetics | BOM, work orders, routings, costing, MRP, quality checks | **Manufacturing pack** (generalises feed/soya) |
| D. Retail & restaurants | shops, supermarkets, cafes | POS, shifts, tills, loyalty, offline sale | **Retail/POS pack** |
| E. Services & projects | agencies, consultancies, contractors, schools of trade | projects, timesheets, milestones, recurring billing, resource planning | **Services & Projects pack** |
| F. Construction & real estate | builders, property managers | BoQ, subcontracts, retention, progress billing, leases, rent roll | **Construction/Property pack** |
| G. Health & education | clinics, pharmacies, schools | patients/students, appointments, fees, records (high compliance) | **later, via partners or separate vertical** |
| H. Logistics & transport | haulage, fleet, courier | vehicles, trips, driver pay, fuel, maintenance, tracking | **Fleet/Logistics pack** (maintenance module is a start) |
| I. Hospitality | hotels, lodges | rooms, bookings, housekeeping, folio billing | **later** |
| J. Non-profit & public | NGOs, associations | grants/funds, donor tracking, fund accounting | **later** |

Recommended order after the core hardening: **A (extract), B, C**, then **D or E depending on who your first paying outside customers are**. G, I, J are best served by partners or a later program. The point is the market tells you; plan the platform so any pack can be added without touching the core.

## 4. Target architecture

### 4.1 The layers

```
                Industry packs (Agriculture, Trading, Manufacturing, Retail, Services...)
                    screens + rules + templates + sample data + dashboards
                ------------------------------------------------------------------
                Customisation layer (custom fields, statuses, workflows, forms,
                    print templates, report builder, automation rules)
                ------------------------------------------------------------------
                Horizontal core (Finance, Inventory, Sales, Purchasing, HR, CRM,
                    Documents, Approvals, Comms, Search, Audit, Notifications)
                ------------------------------------------------------------------
                Platform (tenants, plans, billing, identity, API/webhooks,
                    import/export, localisation, observability, security)
                ------------------------------------------------------------------
                Infrastructure (containers, database, queue, storage, CDN, backups)
```

Rule of dependency: a layer may use the ones below, never above. Today the core knows about poultry (e.g. dashboard, AI assistant, alerts); that coupling is removed by moving those parts behind the pack interface (4.4).

### 4.2 Tenancy

Options:

| Option | Description | For | Against |
|---|---|---|---|
| T1 Shared database, shared schema, `companyId` row isolation (today) | all tenants in one DB | cheapest, simplest ops, fits up to a few hundred small tenants | one noisy tenant affects others; a bug can leak data; harder per-tenant restore |
| T2 Shared server, **schema/database per tenant** | one DB (or database) per tenant on the same server | strong isolation, easy per-tenant backup/restore, easy to move a big tenant | migrations must run N times; connection pooling work |
| T3 Dedicated stack per tenant | separate server per customer | strongest isolation, good for enterprise/data-residency | highest cost and ops load |

**Recommendation:** keep T1 for small tenants (it is what exists) but harden it (4.2.1), and design the code so T2/T3 are a deployment choice, not a rewrite: a single `TenantContext` resolved per request, a connection-per-tenant resolver behind `PrismaService`, and migrations runnable per tenant. Offer T2/T3 as a paid tier later.

**4.2.1 Hardening T1 (must do before the second customer):**
- Tenant guard test suite: for every model with `companyId`, an automated test that proves a user of company A cannot read, update or delete company B's row via every list/detail/write endpoint. Generate it from the Prisma schema so new models are covered automatically. (The existing `installTenantGuard` in `PrismaService` is the base to extend.)
- A **provisioning service**: create company, default branch, roles, permission sync, chart of accounts from the chosen template, numbering sequences, sample or empty data, first admin invite.
- Per-tenant **limits and flags** (users, storage, API calls, enabled packs) enforced in one place.
- Tenant-aware **rate limiting**, **job queue** partitioning and **file storage prefixes**.
- Super-admin "platform console" (separate from tenant admin) to view tenants, plans, health, impersonate with audit, suspend, export, delete.

### 4.3 Metadata and the customisation layer (the biggest build)

Goal: a customer can change the system's shape without a developer, and the change survives upgrades.

Components, in build order:
1. **Custom fields** on core records (customer, product, sales order, purchase order, employee, asset, batch...). Types: text, number, date, select, multi-select, checkbox, file, link to another record. Stored in a `custom_field_definition` table and a typed JSON `custom` column (or a side table) on the record. Shown in forms, tables, filters, exports, documents, API.
2. **Configurable statuses and workflows**: per record type, a state machine (states, allowed transitions, who may transition, approval steps, conditions on amount or field, notifications). Replaces hard-coded status enums over time; the existing approvals inbox and "approve own work limit" become workflow settings.
3. **Form and list layout configuration**: show/hide/reorder fields, required rules, defaults, per role.
4. **Print and document templates**: the document engine already builds PDFs; add a template editor per document type, per business, with letterhead, fields, language. (Planned already in the multi-business plan.)
5. **Report builder and saved views**: pick a record type, columns, filters, grouping, chart; save, share, schedule by email (enterprise-review item G).
6. **Automation rules**: "when X happens, do Y" (send email, create task, change field, call webhook) with a safe, limited action list.
7. **Custom record types ("DocTypes")**: last and optional: let a customer define a new simple record (name, fields, list, form, permissions). Powerful, but only after 1 to 6 are solid. Used by packs as well.

Technical notes:
- Keep core tables relational and typed. Custom data goes in JSON columns validated against the definitions; index specific custom fields on request.
- A single **metadata service** returns, for a tenant and record type, its fields, layout and workflow; the web uses it to render forms generically while hand-built screens keep working.
- Backwards compatibility: the metadata layer is additive; with no customisation configured, behaviour is identical to today.

### 4.4 Industry packs (module registry)

A **pack** is a folder in the monorepo with a manifest:

```
packs/agriculture/
  pack.json        { id, name, version, requires: [core >= x], permissions, menu, settings, dashboards }
  api/             NestJS module(s) (poultry, feed, soya, egg-sales, market-planning)
  web/             pages, nav groups, widgets
  db/              migrations owned by the pack (table prefix per pack)
  templates/       chart of accounts add-ons, roles, sample data, document templates, report definitions
```

Mechanics:
- A **module registry** in the core reads installed packs at startup and mounts their API modules, menu entries, dashboard widgets, alert generators, AI tools and search sources.
- **Per-tenant enablement**: a `tenant_pack` table (pack id, version, enabled, config). Navigation, permissions, search, dashboard and AI show only enabled packs. Today the launcher already filters apps per business; this generalises it.
- **Extension points** the core offers to packs: menu groups, dashboard cards, record-page tabs/panels, custom fields shipped with the pack, workflow templates, document templates, alert rules, AI assistant tools, import templates.
- **Pack migrations** are namespaced and applied only for tenants with the pack (T1: tables exist for all, rows only for enabled tenants; T2: migrations run only on those tenants' databases).
- **Industry templates**: "Create company -> choose industry -> pick template" installs the right packs, chart of accounts, roles, units of measure, tax setup, numbering, sample products and a starter dashboard.

First extraction (de-risk the pattern on code you own): move Poultry, Feed production, Soya, Egg sales and Market planning behind the pack interface **without changing behaviour** for your live company, which is auto-enrolled in the Agriculture pack. If the existing customer notices anything, the extraction failed.

### 4.5 Generic engines to build in the core (so packs stay small)

| Engine | Why it unlocks industries | Reuses |
|---|---|---|
| **Production engine** (BOM, routings, work orders, backflush, yield/loss, costing, MRP-lite) | manufacturing, food processing, feed, soya become configurations | feed/soya logic is the prototype; keep their specialised screens as agriculture shortcuts |
| **Batch/lot and serial tracking with expiry and recall** | pharma, FMCG, food, electronics | existing StockBatch, add serial, expiry, traceability queries (review item H) |
| **Price lists, discounts, promotions, customer groups, credit control** | trading, retail, distribution | customer credit limits exist |
| **Pricing and tax engine** (tax groups, inclusive/exclusive, withholding, region rules) | every country | per-company tax settings (partly exist) |
| **POS** (till, shifts, offline-first, receipts, cash-up, returns) | retail, restaurants | sales and inventory; **note: you decided "no POS" for the current customer; this is only for new markets** |
| **Projects and timesheets** | services, construction | HR, finance cost centres |
| **Recurring billing and subscriptions** | services, SaaS-like clients | recurring bills in Fin |
| **Service and field work (tickets, visits, SLA)** | maintenance, repair, utilities | maintenance and quality modules |
| **Advanced warehouse (bins, putaway, pick/pack, barcode/scanner, cycle count)** | distribution, e-commerce | stocktake item (review item I), QR module |
| **Contracts and rent/lease schedules** | property, services | documents |
| **Fleet and trips** | logistics | maintenance, QR, GPS later |
| **Approvals engine** (one queue, rules by amount/type) | all | approvals inbox, review item E |

Build the engine once; each pack configures it.

### 4.6 Finance as a single truth

Before multi-tenant scale, resolve G6: Finance v2 becomes the only ledger; the legacy Revenue/Expense/Payment tables become reporting views fed from Fin v2 or are retired. The executive dashboard and AI read the ledger and the operational facts, never a second set of financial numbers. This is a prerequisite for credible financial reports for outside customers. (Aligned with the earlier finding "two truths".) Provide per-country **chart-of-accounts templates**, **tax templates**, fiscal-year and period controls, multi-currency with revaluation, and the intercompany/consolidation work already sketched in the multi-business plan (Phases 2 and 3).

### 4.7 Localisation and internationalisation

1. **Money:** company base currency from settings; multi-currency documents with rate tables; per-currency decimals and rounding; remove every `GHS` literal (97 files) and every `@default("GHS")` by moving to company settings. Add a lint/CI check that fails on new hard-coded currency codes.
2. **Language:** add an i18n framework to the web (message catalogues, ICU plurals, date/number formats via `Intl`), extract strings page by page starting with the shell, login, launcher and the most-used screens; API error messages carry codes the web translates; PDF/email templates per language. RTL support when Arabic is requested.
3. **Time and calendar:** per-tenant timezone (exists on Company), week start, fiscal year.
4. **Tax and statutory packs per country**: VAT/GST/sales tax tables, withholding, e-invoicing (Ghana GRA, Kenya eTIMS, Nigeria, South Africa, EU), payroll statutory rules (PAYE, pensions) as downloadable, versioned **country packs** with effective dates. Ghana pack = what you have; others added on demand. This follows the rule already agreed: Ghana figures are an optional preset, not code.
5. **Address, phone and ID formats** per country; units of measure sets (metric/imperial).

### 4.8 Integration and openness

- **Public REST API** with API keys and OAuth, scoped per tenant and permission, versioned (`/v1`), rate-limited, with an OpenAPI spec and a sandbox tenant.
- **Webhooks** for core events (order created, invoice posted, stock below reorder, payment received) with retries and signing.
- **Import/export wizard** (CSV/Excel) for every master and opening-balance record with dry-run validation; migration helpers from QuickBooks, Excel, Odoo, Sage (review item D).
- **Connectors**: payments (Paystack, Flutterwave, Stripe, mobile money), banking feeds, SMS (Hubtel/mNotify/Arkesel, Twilio), WhatsApp Business, e-commerce (Shopify/WooCommerce), accounting exports, email (SMTP/Graph/Gmail), e-signature.
- **Storefront / customer portal**: parked by the owner for now; becomes a pack ("Online ordering") later.

### 4.9 Security, privacy and compliance (enterprise buyers)

- Tenant isolation tests (4.2.1) as a release gate.
- SSO (Google, Microsoft, SAML/OIDC), enforced 2FA policy per tenant, session management, IP allow-lists, password policy per tenant.
- Field-level encryption for sensitive HR/finance data (staff-number encryption is documented but unscheduled), key management per tenant for enterprise tier.
- Audit trail already exists; add tamper-evident export and retention policy per tenant.
- Data protection tooling: per-tenant export of all data, deletion on request, consent records, data-processing agreement, region choice (EU, Africa, US) for storage.
- External penetration test before general availability; dependency and container scanning in CI; secrets management (no secrets on disk in plain text).
- Targets: Ghana Data Protection Act and GDPR readiness first; SOC 2 / ISO 27001 as a later business decision.

### 4.10 Infrastructure and operations (G7)

Minimum before outside customers:
1. **Separate build from production**: build in CI, deploy artefacts (containers or release tarballs) to servers. Never compile on the live box (this caused the 2026-12-14 freeze).
2. **Separate environments**: dev, staging (with a copy of production-like data, masked), production.
3. **Database**: managed or replicated MariaDB/MySQL with point-in-time recovery, daily encrypted off-site backups, restore drills monthly; read replica for reports; connection pooling. Decision point: stay on MariaDB (works today; Prisma uses the MySQL provider) or move to PostgreSQL (better JSON, row-level security, partitioning, ecosystem). **To decide**; moving costs a migration project, so decide before tenant count grows.
4. **Queue and workers** (Redis + BullMQ or similar) for email/SMS, PDF generation, imports, scheduled reports, webhooks, long recalculations; today these run inside the API process.
5. **Object storage** (S3-compatible) for attachments, documents, backups; antivirus scan on upload.
6. **Observability**: error tracking (Sentry), metrics (Prometheus/Grafana or hosted), uptime checks, structured logs with tenant id, audit of slow queries, alerting to a pager/WhatsApp.
7. **Horizontal scale path**: stateless API containers behind a load balancer, sticky nothing; cache layer; CDN for the web app; autoscaling later.
8. **Disaster recovery targets**: RPO 15 minutes, RTO 4 hours for paid tiers; documented and rehearsed.
9. **CI/CD**: every merge runs lint, types, unit tests, **database-backed integration tests in CI** (G8, using a service container), migration dry-run on a copy, build, and end-to-end smoke tests; releases are tagged and have a changelog; feature flags allow dark launches.

### 4.11 Product and UX layer

- One design system (the finance look now applied to all content areas), extracted into a package, documented, with components covering forms, tables, filters, detail pages, empty/loading/error states, charts.
- A **generic list/detail/form renderer** driven by the metadata service (4.3) so new record types need no bespoke pages.
- Global search across all record types (exists in Finance; extend), command palette, saved views, bulk actions, keyboard shortcuts.
- In-app help, guided onboarding checklist per industry template, sample data toggle, contextual tips (review item K).
- Responsive web for phones (the native phone app is retired; a PWA with offline capture for the field entry screens is a possible later pack).
- Accessibility pass (WCAG 2.1 AA) before enterprise sales.

## 5. Data model changes (summary)

New or changed tables, grouped:
- **Platform:** `tenant` (extend Company: country, base currency, locale, plan, status, region, limits), `tenant_pack`, `plan`, `subscription`, `usage_meter`, `api_key`, `webhook_endpoint`, `webhook_delivery`, `platform_admin`.
- **Metadata:** `custom_field_definition`, `custom_field_value` or a `custom` JSON column per core table, `workflow_definition`, `workflow_state`, `workflow_transition`, `form_layout`, `document_template`, `saved_view`, `report_definition`, `automation_rule`, `custom_doctype` (late).
- **Localisation:** `currency`, `exchange_rate`, `tax_code`, `tax_rule`, `country_pack_install`, `translation_override`.
- **Production engine:** `bom`, `bom_line`, `routing`, `work_order`, `work_order_operation`, `production_output`, `scrap`.
- **Retail:** `pos_terminal`, `pos_shift`, `pos_sale`, `pos_payment`, `loyalty_account`.
- **Projects:** `project`, `task`, `timesheet`, `milestone`.
- **Other engines:** `price_list`, `promotion`, `serial_number`, `service_ticket`, `contract`, `lease_schedule`, `vehicle`, `trip`.

Migration discipline: additive only; every new column has a default that reproduces today's behaviour; old columns removed only after two releases; every migration tested on a restored copy of production before release (already part of the deploy routine).

## 6. Code organisation

Move from "modules in one API app" to a **modular monolith with enforced boundaries** (not microservices; the team is small):

```
apps/api            thin host: wires core + installed packs
packages/core-*     finance, inventory, sales, purchasing, hr, crm, documents, comms ...
packs/*             industry packs (own API modules, web pages, migrations, templates)
packages/platform   tenancy, plans, identity, metadata, registry, jobs
packages/ui         design system
packages/shared     types, permissions, constants
```

Enforce with lint rules (no import from a pack into core; no import across packs except via published events/interfaces) and an architecture test in CI. Domain events (in-process now, queue-backed later) are the only coupling from core to packs: for example "sale posted" is consumed by Agriculture's egg-stock rules, not called directly.

Frontend: split the giant per-module files (HR 4,300 lines; Poultry 3,400) into feature folders using the shared data layer (query cache) and the generic renderers. Do this opportunistically when a module is touched, never as a separate big-bang refactor.

## 7. Packaging, pricing and go-to-market (plan inputs, not decisions)

- **Editions:** Starter (core: finance, sales, inventory, purchasing), Growth (adds HR, CRM, approvals, reports, one pack), Business (all packs, workflows, API, SSO), Enterprise (dedicated stack, SLA, audit exports, data residency).
- **Pricing axes:** per active user (full vs read-only/field users), per enabled pack, per company/business, storage and API volume; annual discount.
- **Services:** onboarding package, data migration service, training, customisation hours, local support in the customer's time zone.
- **Channels:** direct to agribusiness in West Africa first (your credibility), then accountants and implementation partners who bring clients; a partner programme (certified implementers, revenue share) is how coverage across industries is reached without building every pack yourself.
- **Proof points:** the current customer as a referenceable case; two to three design-partner customers per new pack at discounted price in exchange for feedback.

## 8. Quality strategy

1. Test pyramid: unit tests for pure logic (kept), **database integration tests in CI** for services (un-skip the ~455 skipped finance tests), API contract tests from the OpenAPI spec, web component tests for the design system, and a small set of **end-to-end flows** (Playwright) per pack: sign up, create customer, sell, invoice, receive payment, post to ledger, report.
2. Tenant-isolation tests generated from the schema (4.2.1).
3. Migration tests: apply every migration from an empty DB and from a restored production snapshot.
4. Performance tests: synthetic tenant with 1M stock movements, 200k invoices, 50 concurrent users; targets on list pages (p95 < 500 ms), reports (< 5 s, else queued).
5. Upgrade safety: each release is canaried on staging copies of real tenants' data and on the internal tenant first, with feature flags and one-click rollback (deploy script already takes a pre-migration dump).
6. Never run the finance simulator or restore snapshots on live books (standing rule).

## 9. Roadmap

Time estimates assume a team of 4 to 6 engineers (see section 10). They are planning ranges, not promises, and the first two phases carry most of the uncertainty.

### Phase 0 (4 to 6 weeks): Foundations that cost little and protect everything

Exit criteria: you could safely onboard a pilot tenant on staging.
- Move builds off the production server; staging environment; CI runs database-backed tests; un-skip finance tests.
- Off-site encrypted backups, restore drill, error tracking, uptime checks, log rotation.
- Release tagging, changelog, feature-flag mechanism.
- Decide database engine (MariaDB vs PostgreSQL) and write the decision down.
- Tenant-isolation test generator (4.2.1) and first fixes it finds.
- Currency/locale into company settings; CI check against new hard-coded currency codes (the removal of the existing 97 files is Phase 1).
- Architecture decision records for: tenancy model, pack format, metadata format.

### Phase 1 (3 to 4 months): Core hardening and de-localisation

Exit criteria: a non-Ghana test company with a different currency, tax set and language runs a full sell-and-buy cycle with correct books.
- Finance v2 as the single ledger; legacy tables become views; dashboard and AI read the ledger.
- Remove `GHS` literals; multi-currency documents and revaluation; tax engine and a second country pack (pick the first target market).
- i18n framework; extract shell, login, launcher, sales, inventory, finance; first translation (French or the language of the first target market).
- Provisioning service, plans/limits, platform console (v1), invite flow, tenant-level security settings.
- Attachments on records, import wizard, unified approvals, comments/timeline, scheduled reports (enterprise-review items C to G), because every industry needs them.
- Public API v1 (read) and webhooks (basic).

### Phase 2 (3 to 4 months): Customisation layer and the pack framework

Exit criteria: the Agriculture pack is installed through the registry for your live company with zero behaviour change, and a pilot tenant without agriculture sees none of its screens.
- Metadata service; custom fields on the top ten record types; workflows/statuses configuration; print template editor; saved views; report builder v1; automation rules v1.
- Module registry and `tenant_pack`; industry templates ("create company" wizard).
- Extract Poultry, Feed, Soya, Egg sales, Market planning into `packs/agriculture` behind the interface (no behavioural change; verified by running the existing test suite and a read-only comparison of key reports before/after on production data).
- Decouple dashboard, alerts, AI assistant and search from agriculture via extension points.

### Phase 3 (4 to 6 months): First two new packs and the generic engines they need

Choose based on pilot customers; default proposal:
- **Trading & Distribution pack:** price lists, promotions, credit control, delivery routes, batch/expiry, barcode scanning, van-sales capture, customer statements, agent commissions. Needs: price/tax engine, advanced warehouse basics, batch/serial/expiry.
- **Manufacturing pack:** BOM, work orders, routings, costing, MRP-lite, quality checks, scrap/yield. Needs: production engine (generalising feed and soya), which the agriculture pack then reuses.
- Each with: industry template, sample data, dashboards, role presets, documents, import templates, end-to-end tests, user guide, two design-partner customers.

### Phase 4 (3 to 4 months): Scale and enterprise readiness

- Job queue and workers; object storage; read replica; horizontal API scaling; per-tenant DB option (T2) if needed.
- SSO, SAML/OIDC, IP allow-lists, tenant-level policy, tamper-evident audit export, data export/erase tooling, region options.
- Penetration test, WCAG audit, load test and fixes, DR drill, status page, support tooling (impersonation with audit, tenant health view).
- Billing integration (plans, metering, invoices to customers, dunning).

### Phase 5 (ongoing, in waves of 2 to 3 months each): More packs and ecosystem

- Retail/POS pack (offline-first), Services & Projects pack, Construction/Property pack, Fleet/Logistics pack, then others by demand.
- Partner programme, marketplace for third-party packs and templates, certification, public developer documentation, SDKs.
- Country packs (tax, payroll, e-invoicing) as demand arrives.
- Health, education, hospitality: only with a domain partner.

### Visual summary

```
Phase 0 Foundations         |====|
Phase 1 Core + localise          |==========|
Phase 2 Metadata + packs                    |==========|
Phase 3 Two new packs                                  |==============|
Phase 4 Scale + enterprise                                            |==========|
Phase 5 More packs + ecosystem                                                   |-------->
        month                 0    2    4    6    8    10   12   14   16   18   20+
```

Phases overlap in practice (for example i18n extraction continues through Phase 3); the figure shows the dependency order, not parallel work.

## 10. Team, cost and effort (planning inputs)

Suggested team at full speed: 1 product owner (you), 1 tech lead/architect, 3 to 4 full-stack engineers (NestJS/Next/Prisma), 1 engineer focused on platform/DevOps, 1 QA/automation engineer, 1 designer (part-time), plus a domain consultant per pack (agri exists; trading, manufacturing needed), a technical writer (part-time), and support/implementation staff once customers arrive.

Rough effort, in person-months, to reach the end of each phase: Phase 0: 6 to 8. Phase 1: 24 to 30. Phase 2: 24 to 30. Phase 3: 36 to 48. Phase 4: 24 to 30. Phase 5: about 12 to 20 per pack. Total to a credible multi-industry product with three packs and enterprise readiness: **about 115 to 150 person-months**, so roughly 18 to 24 months with 6 people. Fewer people means proportionally longer, not shorter; the critical path (metadata, registry, ledger unification) does not parallelise well past 4 engineers.

Infrastructure running cost before revenue (staging + production + backups + monitoring + queue + storage) is modest compared with people, in the order of low thousands of dollars per month at pilot scale (estimate, to confirm with a quote). Security testing, legal (terms, DPA), and country-specific compliance work are additional.

Using AI-assisted development, as is done in this project, can shorten implementation but not decision-making, review, testing, support, or customer discovery; keep estimates conservative.

## 11. Risks and mitigations

| Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|
| Scope explosion ("all industries") | high | high | clusters, packs, design partners; say no to a pack without a paying pilot |
| Breaking the live customer while refactoring | medium | very high | strangler approach; extraction verified by before/after comparisons on production data; feature flags; every release deployable and rollback-able; keep the existing deploy routine and pre-migration dumps |
| Tenant data leak | low to medium | catastrophic | generated isolation tests as a release gate; penetration test; query-level guard; audit and alerts |
| Customisation layer becomes a second programming language | medium | high | limited action list, validated JSON, versioned definitions, upgrade tests; resist arbitrary scripting until later (sandboxed, if ever) |
| Performance with JSON custom fields and big tenants | medium | medium | index requested fields, report queue, read replica, load tests per phase |
| Database engine regret | medium | high | decide in Phase 0, with a spike on Prisma + the chosen engine |
| Localisation depth (tax/e-invoicing differ endlessly) | high | medium | country packs only on demand with a paying customer; partner with local accountants |
| Small team context switching between support and building | high | high | separate support rotation; written runbooks; paid support tiers |
| Selling before the product is ready | medium | high | pilots with design partners, written scope, no custom code in core for one customer |
| Founder/owner bandwidth and the existing customer's needs | high | medium | the existing business keeps first call (earlier decision: "perfect the current customer first"); define a release cadence so both fit |

## 12. How this protects the current customer

- The live company becomes tenant #1 on the Agriculture pack with identical behaviour at every step; each phase has a "no visible change for tenant #1" test.
- No big-bang cutover: everything ships as small branches through the existing deploy routine.
- The separate-businesses (Jokas/Akoko) layer stays; it is the seed of the multi-company and consolidation features that other customers also need.
- Feature flags default to today's behaviour.

## 13. Open decisions (I need answers to finalise)

1. **Ambition and timeline:** is the goal a product to sell to outside customers within 12 months (then limit to Phases 0 to 3 with Agriculture + Trading), or a long-term platform (then the full plan)?
2. **First target markets and countries** (Ghana and West Africa first? East Africa? Francophone?). This decides the language, tax and payment connectors in Phase 1.
3. **First two new industries**: Trading/Distribution and Manufacturing are my defaults; do you already have prospects in other trades?
4. **Database engine:** keep MariaDB or move to PostgreSQL.
5. **Hosting:** stay on a VPS provider with containers, or move to a cloud (AWS/Azure/GCP) with managed database and storage; data-residency needs.
6. **Business model:** subscription per user/pack, one-time licence plus support, or both; who owns the data; refund and SLA terms.
7. **Team:** who builds; whether to hire, contract or partner for domain packs; whether AI-assisted development remains the main method and who reviews.
8. **Open source or closed:** an open-core model (like ERPNext/Odoo) helps adoption and trust but changes the business model.
9. **Customer self-service / online ordering:** remains parked?
10. **What happens to the retired phone app and QuickBooks code** (about 31k lines combined): delete or archive to reduce surface area.

## 14. Immediate next steps if you approve the direction

1. You answer section 13, at least items 1 to 5.
2. I produce the three decision records (tenancy, pack format, metadata format) with prototypes of each in a throw-away branch.
3. Phase 0 starts with the least risky, highest value items: build off production, CI integration tests, off-site backups, error tracking, tenant-isolation test generator.
4. In parallel, a one-week discovery with two prospective customers from a non-agriculture industry to confirm which pack comes first.

---

### Appendix A: Capability matrix (core vs pack)

| Capability | Core | Agriculture | Trading | Manufacturing | Retail | Services | Construction |
|---|---|---|---|---|---|---|---|
| Ledger, banking, tax, assets | yes | | | | | | |
| Customers, quotes, orders, invoices | yes | | extended | | POS | recurring | progress billing |
| Purchasing, GRN, supplier invoices | yes | | | | | | subcontracts |
| Inventory, lots, transfers | yes | feed/eggs | batch/expiry, routes | BOM stock | tills | | site stores |
| HR, attendance, payroll | yes | farm shifts | commissions | shop-floor | shifts | timesheets | site crews |
| Production | engine | flocks, feed, soya | | BOM, work orders | | | |
| Maintenance, quality | yes | | | inspection plans | | tickets/SLA | snags |
| Projects | | | | | | yes | BoQ |
| POS | | | | | yes | | |
| Contracts/leases | | | | | | | yes |
| Fleet/trips | | | delivery | | | | plant |

### Appendix B: What exists today versus what the plan needs (quick audit list)

Already usable as-is for other industries: Finance v2, Inventory, Sales, Procurement, HR, Communications, Documents, Search, Audit, Notifications, Approvals inbox, Quality, Maintenance, QR, Marketing ledger.
Needs de-agrification: executive dashboard, alerts, AI assistant, launcher groups, default roles, sample data, onboarding.
Needs rebuilding or generalising: production (feed/soya to generic engine), statuses and approvals (enum to workflow), documents (templates editable), reports (fixed to configurable).
Missing entirely: tenant onboarding/billing, i18n, custom fields/workflows/forms, public API/webhooks, POS, projects/timesheets, advanced warehouse, SSO.
