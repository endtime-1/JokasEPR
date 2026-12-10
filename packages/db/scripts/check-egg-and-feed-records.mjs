/*
 * Read-only: lists past records affected by two faults.
 *   1. Egg count corrections that moved eggs as if they were crates.
 *   2. Direct feed sales written on the sales order in kg instead of 50 kg bags, and any returns against them.
 * Changes nothing.
 *
 *   node packages/db/scripts/check-egg-and-feed-records.mjs
 */
import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();
const day = (d) => d.toISOString().slice(0, 10);
const n = (v) => Number(v ?? 0);

async function eggs() {
  const moves = await prisma.stockMovement.findMany({
    where: { notes: "Egg quantity correction", deletedAt: null },
    orderBy: { movementDate: "asc" },
    select: { movementDate: true, movementType: true, quantity: true, product: { select: { name: true, piecesPerUnit: true } }, warehouse: { select: { name: true } }, company: { select: { name: true } } }
  });
  const affected = moves.filter((m) => (m.product.piecesPerUnit || 1) > 1);
  console.log(`\n=== 1. Egg count corrections: ${affected.length} ===`);
  let net = 0;
  for (const m of affected) {
    const per = m.product.piecesPerUnit;
    const moved = n(m.quantity) * (m.movementType === "ADJUSTMENT_OUT" ? -1 : 1);
    const wrongBy = Math.round((moved - moved / per) * 100) / 100;
    net += wrongBy;
    console.log(`  ${day(m.movementDate)}  ${m.company.name} / ${m.warehouse?.name ?? "?"}  moved ${moved} crates, should have moved ${Math.round((moved / per) * 100) / 100}  (off by ${wrongBy})`);
  }
  if (affected.length) console.log(`  Net effect on egg stock: ${Math.round(net * 100) / 100} crates (plus means stock shows too high).`);
}

async function feed() {
  const sales = await prisma.feedExternalSale.findMany({
    where: { salesOrderId: { not: null } },
    select: { salesOrderId: true, productId: true, quantityKg: true, createdAt: true, customerName: true }
  });
  const found = [];
  for (const s of sales) {
    const item = await prisma.salesOrderItem.findFirst({ where: { salesOrderId: s.salesOrderId, productId: s.productId }, select: { quantity: true } });
    // A line still equal to the kilograms sold was written in kg (a corrected line is kg / 50).
    if (!item || Math.abs(n(item.quantity) - n(s.quantityKg)) > 0.001) continue;
    const order = await prisma.salesOrder.findUnique({ where: { id: s.salesOrderId }, select: { orderNumber: true } });
    const returns = await prisma.salesReturn.findMany({ where: { salesOrderId: s.salesOrderId, productId: s.productId }, select: { quantity: true, status: true } });
    found.push({ ...s, orderNumber: order?.orderNumber, returns });
  }
  console.log(`\n=== 2. Direct feed sales written in kg: ${found.length} ===`);
  for (const f of found) {
    console.log(`  ${day(f.createdAt)}  ${f.orderNumber}  ${f.customerName ?? ""}  ${n(f.quantityKg)} kg (reads as ${n(f.quantityKg)} bags)`);
    for (const r of f.returns) console.log(`      RETURN of ${n(r.quantity)} (${r.status}): if approved, 50 times this many kg went back into stock`);
  }
  console.log("");
}

try {
  await eggs();
  await feed();
} finally {
  await prisma.$disconnect();
}
