/*
 * Read-only: for each store whose stock lots do not add up to the stock on
 * hand, shows those lots and every stock movement behind them. Changes nothing.
 *
 *   node packages/db/scripts/show-stock-lots.mjs
 */
import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();
const day = (d) => d.toISOString().slice(0, 10);
const n = (v) => Math.round(Number(v ?? 0) * 100) / 100;
const gone = (row) => (row.deletedAt ? "  [deleted]" : "");

try {
  const items = await prisma.inventoryItem.findMany({
    where: { deletedAt: null },
    include: { product: { select: { name: true } }, warehouse: { select: { name: true } }, stockBatches: { orderBy: { createdAt: "asc" } } }
  });
  for (const item of items) {
    const lots = item.stockBatches.filter((b) => !b.deletedAt).reduce((sum, b) => sum + Number(b.quantityRemaining), 0);
    if (Math.abs(lots - Number(item.quantityOnHand)) <= 0.01) continue;
    console.log(`\n=== ${item.warehouse.name} / ${item.product.name}: on hand ${n(item.quantityOnHand)}, lots ${n(lots)} ===`);

    console.log("\nLots (received / still on the lot):");
    for (const b of item.stockBatches) console.log(`  ${day(b.createdAt)}  ${b.batchNumber}  ${n(b.quantityReceived)} / ${n(b.quantityRemaining)}  ${b.status}${gone(b)}`);

    const moves = await prisma.stockMovement.findMany({
      where: {
        companyId: item.companyId,
        OR: [
          { inventoryItemId: item.id },
          { productId: item.productId, OR: [{ warehouseId: item.warehouseId }, { fromWarehouseId: item.warehouseId }, { toWarehouseId: item.warehouseId }] }
        ]
      },
      orderBy: { createdAt: "asc" }
    });
    console.log(`\nMovements (${moves.length}): date entered, type, quantity, source, from a lot?`);
    for (const m of moves) {
      console.log(`  ${day(m.createdAt)}  ${m.movementType}  ${n(m.quantity)}  ${m.referenceType ?? "-"}  ${m.stockBatchId ? "lot" : "no lot"}  ${(m.notes ?? "").slice(0, 60)}${gone(m)}`);
    }
  }
  console.log("");
} finally {
  await prisma.$disconnect();
}
