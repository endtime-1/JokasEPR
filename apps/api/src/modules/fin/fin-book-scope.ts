import { PrismaService } from "../prisma/prisma.service";

/**
 * Which real company and branches a set of books reads from. A book takes the branches assigned to it; the default book
 * also takes every branch nobody has claimed. An id with no book row is a plain company (books not set up yet).
 */
export async function bookScope(prisma: PrismaService, bookId: string) {
  const book = await prisma.finBook.findUnique({ where: { id: bookId } });
  if (!book) return { companyId: bookId, branch: {} as { branchId?: { in: string[] } | { notIn: string[] } }, isDefault: true, otherBranchIds: [] as string[] };
  const links = await prisma.finBookBranch.findMany({ where: { companyId: book.companyId }, select: { bookId: true, branchId: true } });
  const mine = links.filter((l) => l.bookId === bookId).map((l) => l.branchId);
  const others = links.filter((l) => l.bookId !== bookId).map((l) => l.branchId);
  const branch: { branchId?: { in: string[] } | { notIn: string[] } } = book.isDefault ? (others.length ? { branchId: { notIn: others } } : {}) : { branchId: { in: mine } };
  return { companyId: book.companyId, branch, isDefault: book.isDefault, otherBranchIds: others };
}
