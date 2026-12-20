import { NO_BRANCH } from "../../common/business-scope";

export type BookLite = { id: string; name: string; isDefault: boolean; branchIds: string[]; userIds: string[] };
export type WhoLite = { id: string; hasGlobalAccess: boolean; branchIds: string[] };

/**
 * The branches a business covers. A business takes the branches given to it; the default business also takes every branch
 * nobody has claimed (the same rule the finance books use, so the two always agree).
 */
export function branchesOfBook(book: BookLite, all: BookLite[], everyBranchId: string[]): string[] {
  if (!book.isDefault) return book.branchIds;
  const claimed = new Set(all.filter((b) => b.id !== book.id).flatMap((b) => b.branchIds));
  return everyBranchId.filter((id) => !claimed.has(id));
}

/** Owners go anywhere. Named people go in. Staff go into the business whose branches they work in. */
export function canEnter(who: WhoLite, book: BookLite, branches: string[]): boolean {
  if (who.hasGlobalAccess) return true;
  if (book.userIds.includes(who.id)) return true;
  if (who.branchIds.length) return branches.some((b) => who.branchIds.includes(b));
  return book.userIds.length === 0;
}

/** What this person sees inside the business: all of it for owners and named people, otherwise only their own branches in it. */
export function effectiveBranches(who: WhoLite, book: BookLite, branches: string[]): string[] {
  const named = who.hasGlobalAccess || book.userIds.includes(who.id);
  const ids = named || !who.branchIds.length ? branches : branches.filter((b) => who.branchIds.includes(b));
  return ids.length ? ids : [NO_BRANCH];
}
