# Web design kit

One set of pieces for every screen. Colours, dark mode and print are tokens in `apps/web/app/globals.css`
(`--c-*`); never hard-code a colour. Shared pieces live in `apps/web/components/ui.tsx`.

| Need | Use | Notes |
| --- | --- | --- |
| Page title and actions | `PageHeader` | one per page |
| "Are you sure?" | `useConfirm()` | `await confirm({ title, message, confirmLabel, variant: "danger" })`. Never `window.confirm`. |
| Form in a pop-up | `Modal` | keeps keyboard focus inside, gives it back on close, Esc closes |
| Message after an action | `useToast()` | success / error / info / warning |
| Status chip | `StatusBadge` | colour comes from the status word |
| Nothing to show | `EmptyState` | say what to do next |
| Waiting for data | `Skeleton*`, `Spinner` | a page that is still loading shows `app/(shell)/loading.tsx` |
| A page crashed | `app/(shell)/error.tsx` | shows inside the shell, with a code to quote |
| Tables | `DataTable` | prefer it over a hand-made `<table>` |

## Where you are
- The browser tab and the header breadcrumb come from the sidebar list (`lib/crumbs.ts`), so a page needs no code
  for either. Finance sets its own tab title from its tabs.
- Add a page to the sidebar list and it gets a name, a breadcrumb and a title.
- A page that needs its own title: `useDocumentTitle("Invoice INV-001 · Finance")`.

## Keyboard
- First Tab on any page offers "Skip to content".
- Dialogs trap Tab; the safe button (Cancel for a delete) has the focus first.

## One exception
`report-workspace.tsx` still uses the browser's own prompt for "leave without saving": it has to answer
inside a click handler, before the page changes, which a dialog cannot do.
