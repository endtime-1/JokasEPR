# Two businesses in one system: plan and architecture (20 December 2026)

**Status: Phase 1 is built (branch ui-kit-28) and stays OFF until the owner switches it on. Phases 2 and 3 are not built.** See section 9. It answers the owner's question: the poultry farm runs under Jokas, and the feed mill, soya, feed sales and egg sales run under Akoko Solutions (assumed from the voice note; please confirm the exact name). Each should keep its own finances, and after sign-in you should see the apps of the business you work in.

## 1. How the system works today

- Everything belongs to one **company**. 249 tables carry a company id. A person belongs to exactly one company.
- Inside the company there are **branches**. Farms, production sites, warehouses and staff hang under branches, and many screens already limit what a person sees by branch.
- **Finance already has "books"**: separate sets of accounts under one company. Each book is given a set of branches, has its own settings (legal name, currency) and its own list of allowed users. This is the closest thing to "each business has its own finances", and it exists and works today.
- Login already asks for the company when the same email exists in more than one. After sign-in each person goes to their own start page.

So the system is **one company that can be split by branch**, with finance already splittable. That matters for the choice below.

**Confirmed by the owner (20 December):** the same management team runs both companies; each company has its own workers and its own titles; HR already separates the workers of the two companies (headquarters staff = Akoko, farm staff = Jokas); Finance already has a separate set of books for each. The system therefore already has the pieces. What is missing is one clear "business" that ties them together, plus the picker and the app launcher.

## 2. The three ways to do it

| | A. Businesses inside one company | B. Fully separate companies | C. Group login over separate companies |
|---|---|---|---|
| Idea | Each business is a named group of branches, with its own identity and finances | Two completely separate tenants, as if two customers of the system | B, plus one login that can enter both |
| Existing data | Stays where it is | Must be **moved** from one company to another | Same as B |
| Risk to real data | Low | **High.** 249 tables to rewrite, and posted ledger entries cannot be changed by design | High |
| Shared customers and items | Yes, one list | No, duplicated | Duplicated |
| Eggs from Jokas sold by Akoko, feed from Akoko eaten by Jokas | Simple: both sides in one place | Needs inter-company documents anyway | Same |
| Effort | Medium | Very large | Very large |
| Right when | The two businesses share people, customers, and the owner needs to see both | They must be fully isolated, or you will sell the system to outsiders | Later, if the system is sold to other groups |

**Recommendation: A now.** It gives each business its own books, letterhead, numbering, staff and screens, shows an app launcher per business, and moves no live data. If the system is later sold as a service, a business can be turned into its own company with a one-off export. Nothing in A blocks that.

## 3. What the owner would see

```
Sign in (one login per person)
   |
   v
Choose business            <- skipped if the person works in only one
 [ Jokas Farms ]  [ Akoko Solutions ]
   |
   v
App launcher for that business (only the apps and permissions the person has)
 Jokas Farms:   Poultry · Health · Inventory · HR · Maintenance · Finance
 Akoko:         Feed · Soya · Egg sales · Sales · Procurement · Quality · HR · Finance
   |
   v
Inside any app: the business name sits at the top, with a switcher
```

- One person, one login, one two-step code, even if they work in both businesses. Separate "Jokas account" and "Akoko account" logins for the same person would double the shared-login problem the Controls review already warns about.
- The owner and accountant can also open a **Both businesses** view: totals side by side, with trading between the two removed so nothing is counted twice.

## 4. Architecture for A

1. **Business** (new): name, legal name, tax number, address, phone, email, logo and letterhead, currency, document number prefixes (for example INV-JF-, INV-AK-), default bank and mobile-money accounts. It is the same grouping of branches that a finance book uses, so one setting drives both and they can never disagree.
2. **Who may enter which business:** a list of people per business, built from the branch access that already exists. The owner sees all.
3. **Active business** is chosen after sign-in and is carried in the session. **The server applies it to every query**, so a screen cannot forget to filter. This reuses the branch limits already in place and adds one central check.
4. **Everything that is printed or numbered follows the business:** invoices, receipts, purchase orders, PDFs, emails sent from Communications (sender name and signature), payslips, reports.
5. **People: two kinds, matching how the owner runs things.**
   - **Company staff** (farm managers, supervisors, labourers; headquarters staff, mill and soya staff). Each has one employing business, taken from the branch they are already filed under in HR (headquarters = Akoko, the farm side = Jokas). Payroll, social security, tax and the payslip letterhead follow that business. They only see their own business.
   - **Shared management** (CEO, managers, accountants). Their login is given access to both businesses. This is the branch access the system already has: a person can be allowed into the branches of both. They choose a business after sign-in and can switch at any time, and the Both-businesses view is available to them.
   - Every action is recorded with the business it was done in, so the audit trail shows which hat a manager was wearing.
   - Each shared manager is **paid by one business** (their employer on paper). If their cost should be shared, the shared-cost split in section 5 charges part of it to the other business. This is an owner decision, listed below.
   - Roles are per person, not per business: a person can be Accountant in both, or Manager in one and read-only in the other.
6. **Shared by default:** customers, suppliers and the product catalogue, because the same buyers purchase eggs and feed. The documents and books are separate. This can be switched to separate lists per business if the owner prefers.

## 5. Trading between the two businesses

Two real cases: Jokas eggs sold through Akoko, and Akoko feed fed to Jokas birds. Each needs a **price between them**, because each business must show its own profit.

- Each business appears in the other's books as a customer and a supplier ("related party").
- One entry records both sides: Akoko books the sale, Jokas books the purchase. The balance owed is tracked and can be settled by a payment.
- A reconciliation screen shows what each says is owed, and the Both-businesses view removes these entries.
- Shared costs (a vehicle, a person, rent) can be split by a percentage the owner sets.

## 6. Phases

| Phase | What | Effort |
|---|---|---|
| 0 | Look at how the live branches, farms, sites and warehouses are split today; confirm with the owner which belongs to which business (no code) | small |
| 1 | Business profile, access list, choose-business page, app launcher, top-bar switcher, server-side filter, per-business letterhead and numbering | medium |
| 2 | Trading between the businesses with a transfer price, reconciliation, shared cost split | medium to large |
| 3 | Both-businesses view for the owner | medium |
| 4 | Optional, only for selling to outsiders: turn a business into its own company | large |

Phase 1 alone delivers what the owner described. The launcher and switcher can be shown to the owner early.

## 7. Risks and how they are handled

- **Wrong business on a record:** history is assigned by branch, so Phase 0 must confirm the existing branches already separate the two businesses. Where a branch mixes both, it is split by hand before go-live.
- **Seeing the other business's data:** enforced on the server, with a test for each module, and the business is written into the audit trail.
- **Numbering:** each business keeps its own sequence from a chosen start date. Old numbers are not changed.
- **Posted accounting entries cannot be moved.** That is why A leaves them where they are.
- **Cut-over date:** the split of finance books by branch already works for history; a clear start date is still agreed with the accountant.

## 8. Questions for the owner

1. Is the exact name "Akoko Solutions"? What are the exact legal names, tax numbers and addresses for the letterheads?
2. Are the two businesses separate registrations with separate bank accounts and tax filings? (If yes, A with separate books is right. If they must be audited as completely separate entities, tell us and we will reconsider B.)
3. Which people manage both (the owner said: CEO, managers, accountants)? Which business pays each of them? Does anyone below management, such as a driver or storekeeper, also work for both?
4. Eggs: when a crate is collected, does Jokas sell it to Akoko, at what price? Feed: does Jokas buy its feed from Akoko, at what price?
5. Staff: is each employee paid by one business only? Who pays people who work for both?
6. Shared customers and suppliers, or a separate list for each business?
7. Shared costs (vehicles, rent, electricity, managers): are they split, and how?
8. Should the owner see one combined dashboard as well as each business on its own?

## 9. Phase 1 as built

**What the owner does (Settings > Separate businesses, owner only)**
1. Make sure the two businesses exist under Finance > Settings > Companies, each with its branches and its people. That is the single place that says which branches and which people belong to which business. A person named on both works in both. The company with no names is the "main" one and takes every branch nobody else claimed.
2. Switch "Separate businesses" on. Until then nothing changes for anybody.
3. For each business, tick which apps it shows (default: all). This only hides apps from the launcher and menu; each person still only sees what their role allows.

**What people see once it is on**
- People who can work in more than one business: after sign-in, a "Which business?" page, then the app launcher for that business. A switcher at the top changes business at any time, and a grid button returns to the launcher. The owner also has "All businesses".
- People who belong to one business: no extra page. They are limited to that business automatically.

**What "limited to a business" means on the server**
- One central rule in the data layer: lists, counts and reports of branch-bound records (poultry, feed, soya, egg sales, inventory, sales documents, maintenance, quality, HR staff, alerts, the audit trail and so on) are narrowed to the branches of the business. It applies to every screen at once, including ones that never had branch limits.
- Shared by default, as agreed: customers, customer groups, products, people and their access, departments, markets and settings.
- Finance keeps its own books switch. A business and a set of books are the same records, so they always agree.
- The choice only ever narrows. A missing, old or wrong choice falls back to what the person may enter, so nobody is locked out and nobody sees more than before.
- Email sent from Communications, and documents emailed from lists, go out under the name of the business the person is working in.

**Known limits of Phase 1 (planned, not hidden)**
- Letterhead artwork on printed documents is still the one company design. Per-business letterhead, logo and number prefixes come next.
- Reads inside multi-step database transactions are not narrowed (they are almost all writes).
- Writes are not blocked: forms only offer the branches of the chosen business, but the server does not yet refuse a write to the other business.
- The business is not yet stamped on each audit entry; the entry's branch tells it.
- Trading between the businesses (Phase 2) and the Both-businesses totals (Phase 3) are not built.
