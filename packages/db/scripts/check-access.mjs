/*
 * Read-only: lists every account that can sign in with its roles, and every
 * role added by hand. Changes nothing. Prints names and roles only.
 *
 *   node packages/db/scripts/check-access.mjs
 */
import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();
const day = (d) => (d ? d.toISOString().slice(0, 10) : "never");

try {
  const users = await prisma.user.findMany({
    where: { deletedAt: null, status: "ACTIVE" },
    select: { fullName: true, createdAt: true, lastLoginAt: true, userRoles: { select: { role: { select: { name: true } } } } },
    orderBy: { fullName: "asc" }
  });
  console.log(`\n=== Accounts that can sign in: ${users.length} ===`);
  for (const u of users) {
    console.log(`  ${u.fullName}  [${u.userRoles.map((r) => r.role.name).join(", ") || "no role"}]  created ${day(u.createdAt)}, last sign-in ${day(u.lastLoginAt)}`);
  }

  const roles = await prisma.role.findMany({
    where: { deletedAt: null, isSystem: false },
    select: { name: true, createdAt: true, _count: { select: { userRoles: true } } },
    orderBy: { createdAt: "asc" }
  });
  console.log(`\n=== Roles added by hand: ${roles.length} ===`);
  for (const r of roles) console.log(`  ${r.name}  created ${day(r.createdAt)}, held by ${r._count.userRoles}`);
  console.log("");
} finally {
  await prisma.$disconnect();
}
