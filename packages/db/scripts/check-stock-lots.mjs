/*
 * Read-only: lists stores where the stock lots do not add up to the stock on
 * hand, and counts the mill transfers and direct feed sales that left feed on
 * the lots. Changes nothing.
 *
 *   node packages/db/scripts/check-stock-lots.mjs
 */
import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();
const round = (v) => Math.round(v * 100) / 100;

try {
  const [transfers, sales] = await Promise.all([
    prisma.feedInternalTransfer.aggregate({ where: { deletedAt: null }, _count: true, _sum: { quantityKg: true } }),
    prisma.feedExternalSale.aggregate({ where: { deletedAt: null }, _count: true, _sum: { quantityKg: true } })
  ]);
  console.log(`\nMill-to-farm transfers: ${transfers._count} (${round(Number(transfers._sum.quantityKg ?? 0))} kg)`);
  console.log(`Direct feed sales: ${sales._count} (${round(Number(sales._sum.quantityKg ?? 0))} kg)`);

  const items = await prisma.inventoryItem.findMany({
    where: { deletedAt: null },
    select: {
      quantityOnHand: true,
      product: { select: { name: true } },
      warehouse: { select: { name: true } },
      stockBatches: { where: { deletedAt: null }, select: { quantityRemaining: true } }
    }
  });
  const off = items
    .map((i) => {
      const lots = i.stockBatches.reduce((sum, b) => sum + Number(b.quantityRemaining), 0);
      return { store: i.warehouse.name, product: i.product.name, onHand: Number(i.quantityOnHand), lots, gap: lots - Number(i.quantityOnHand) };
    })
    .filter((i) => Math.abs(i.gap) > 0.01)
    .sort((a, b) => a.store.localeCompare(b.store) || a.product.localeCompare(b.product));

  console.log(`\n=== Lots that do not match stock on hand: ${off.length} ===`);
  for (const i of off) console.log(`  ${i.store} / ${i.product}: on hand ${round(i.onHand)}, lots ${round(i.lots)} (lots ${i.gap > 0 ? "over" : "under"} by ${round(Math.abs(i.gap))})`);
  console.log("");
} finally {
  await prisma.$disconnect();
}
