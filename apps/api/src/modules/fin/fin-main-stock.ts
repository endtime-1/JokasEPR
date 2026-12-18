// What the stores hold right now, read from the main system. Finance does not keep
// its own copy of quantities, so these always match the Inventory page. Changes nothing.
import type { PrismaService } from "../prisma/prisma.service";
import { bookScope } from "./fin-book-scope";

export type MainStockRow = {
  productId: string; sku: string; name: string; group: string; store: string;
  quantity: number; shown: string;
  /** From the lots still in the store; empty when no cost was ever recorded. */
  unitCost: number | null; value: number | null;
};

const money = (n: number) => Math.round(n * 100) / 100;
const tidy = (n: number) => (Number.isInteger(n) ? n.toLocaleString("en-GH") : n.toLocaleString("en-GH", { maximumFractionDigits: 2 }));

type ProductUnit = { piecesPerUnit?: number | null; uom?: { symbol?: string | null; name?: string | null } | null };

/** Worded the way the Inventory page words it. */
export function quantityText(quantity: number, product: ProductUnit): string {
  const unit = product.uom?.symbol || product.uom?.name || "";
  const perUnit = product.piecesPerUnit ?? 1;
  if (perUnit > 1) return `${tidy(quantity)} ${(unit || "unit").toLowerCase()}${quantity === 1 ? "" : "s"} (${Math.round(quantity * perUnit).toLocaleString("en-GH")} pieces)`;
  if (unit && unit.toLowerCase() !== "kg") return `${tidy(quantity)} ${unit}`;
  return `${tidy(quantity)} kg (${tidy(quantity / 50)} bags)`;
}

export async function mainStock(prisma: PrismaService, bookId: string) {
  const scope = await bookScope(prisma, bookId);
  const items = await prisma.inventoryItem.findMany({
    where: { companyId: scope.companyId, ...scope.branch, deletedAt: null, quantityOnHand: { gt: 0 }, product: { deletedAt: null }, warehouse: { deletedAt: null } },
    select: {
      productId: true, quantityOnHand: true,
      warehouse: { select: { name: true } },
      product: { select: { sku: true, name: true, type: true, piecesPerUnit: true, uom: { select: { symbol: true, name: true } } } },
      stockBatches: { where: { deletedAt: null, quantityRemaining: { gt: 0 }, unitCost: { gt: 0 } }, select: { quantityRemaining: true, unitCost: true } },
    },
  });

  const perProduct = new Map<string, { quantity: number; product: ProductUnit }>();
  const rows: MainStockRow[] = items.map((item) => {
    const quantity = Number(item.quantityOnHand);
    const lots = item.stockBatches.reduce((a, l) => ({ q: a.q + Number(l.quantityRemaining), v: a.v + Number(l.quantityRemaining) * Number(l.unitCost) }), { q: 0, v: 0 });
    const unitCost = lots.q > 0 ? lots.v / lots.q : null;
    const total = perProduct.get(item.productId) ?? { quantity: 0, product: item.product };
    total.quantity += quantity;
    perProduct.set(item.productId, total);
    return {
      productId: item.productId, sku: item.product.sku, name: item.product.name, group: String(item.product.type).replace(/_/g, " ").toLowerCase(), store: item.warehouse.name,
      quantity, shown: quantityText(quantity, item.product),
      unitCost: unitCost === null ? null : money(unitCost), value: unitCost === null ? null : money(quantity * unitCost),
    };
  });
  rows.sort((a, b) => a.group.localeCompare(b.group) || a.name.localeCompare(b.name) || a.store.localeCompare(b.store));

  return {
    rows,
    /** Everything held of each product, across the stores. */
    totals: Object.fromEntries([...perProduct].map(([id, t]) => [id, quantityText(money(t.quantity), t.product)])),
    totalValue: money(rows.reduce((s, r) => s + (r.value ?? 0), 0)),
    withoutCost: rows.filter((r) => r.value === null).length,
  };
}
