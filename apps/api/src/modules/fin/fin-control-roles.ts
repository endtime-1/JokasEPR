/** Accounts that have their own detail ledger (customers, suppliers, stock, cash accounts). Their balance comes in through that detail, so the control total can never drift from it. */
const CONTROL_ROLES = new Set(["receivable", "payable", "customer_credit", "opening_equity"]);
export function isControlRole(role: string | null | undefined): boolean {
  return !!role && (CONTROL_ROLES.has(role) || role === "inventory" || role.startsWith("inventory_"));
}
