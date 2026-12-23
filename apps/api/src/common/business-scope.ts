import { AsyncLocalStorage } from "async_hooks";

// The business a request is working in. A middleware gives every request an empty store; the business interceptor fills in
// the branches once it knows who is asking. The data layer reads it and narrows branch-bound records to those branches.
export type BusinessStore = { branchIds?: string[] };
export const businessContext = new AsyncLocalStorage<BusinessStore>();

/** A branch id that matches nothing: a business with no branches shows no branch-bound records rather than all of them. */
export const NO_BRANCH = "__no-branch__";

export function currentBranchScope(): string[] | undefined {
  return businessContext.getStore()?.branchIds;
}

/**
 * Records that belong to everyone in the company: people and their access, the product and customer lists, departments,
 * settings. Everything else with a branch is narrowed to the business. (A decision for the owner; see docs.)
 */
export const SHARED_MODELS: ReadonlySet<string> = new Set([
  "User", "UserBranchAccess", "Product", "Customer", "CustomerGroup", "CustomerCreditLimit",
  "Department", "DepartmentAssignment", "Market", "SystemSetting"
]);

/** Add "this branch is one of the business's branches" to a query's where, keeping the caller's own keys (companyId) on top. */
export function scopeWhere(where: Record<string, unknown> | undefined, branchIds: string[], column: string, nullable: boolean): Record<string, unknown> {
  const own = (where ?? {}) as Record<string, unknown>;
  const inList = { [column]: { in: branchIds } };
  const cond = nullable ? { OR: [inList, { [column]: null }] } : inList;
  const and = Array.isArray(own.AND) ? own.AND : own.AND ? [own.AND] : [];
  return { ...own, AND: [...and, cond] };
}

/**
 * Run a lookup without the business narrowing. For the few places where work really does cross from one business to the
 * other, such as eggs sent from Jokas to Akoko: the receiving side must be able to see the transfer and its own warehouse.
 */
export function acrossBusinesses<T>(fn: () => Promise<T>): Promise<T> {
  return businessContext.run({}, fn);
}
