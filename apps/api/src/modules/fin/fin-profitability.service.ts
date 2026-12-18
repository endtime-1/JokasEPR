import { BadRequestException, Injectable } from "@nestjs/common";
import { PrismaService } from "../prisma/prisma.service";
import { bookScope } from "./fin-book-scope";
import { dayString, parseDay } from "./fin-ledger.service";

/** Feed is sold in 50 kg bags but produced and stocked in kilograms (the same rule Sales uses to release stock). */
const BAG_KG = 50;
const money = (n: number) => Math.round(n * 100) / 100;

export type ProductRow = { product: string; sku: string; unit: string; sold: number; revenue: number; unitCost: number | null; cost: number | null; profit: number | null; marginPct: number | null };

/** One product's line. `costPerUnit` null means no production cost was recorded, so no profit is claimed. */
export function productRow(product: string, sku: string, unit: string, sold: number, revenue: number, costPerUnit: number | null): ProductRow {
  const cost = costPerUnit === null ? null : money(sold * costPerUnit);
  const profit = cost === null ? null : money(revenue - cost);
  return { product, sku, unit, sold: money(sold), revenue: money(revenue), unitCost: costPerUnit === null ? null : money(costPerUnit), cost, profit, marginPct: profit === null || revenue <= 0 ? null : Math.round((profit / revenue) * 1000) / 10 };
}

/**
 * What each product earned and what each flock has cost, from the farm and mill records. These are management figures:
 * they are not the ledger, and are only as complete as the production costs, flock costs and prices entered.
 */
@Injectable()
export class FinProfitabilityService {
  constructor(private readonly prisma: PrismaService) {}

  async products(bookId: string, q: { from?: string; to?: string }) {
    const to = q.to ? parseDay(q.to) : parseDay(new Date());
    const from = q.from ? parseDay(q.from) : new Date(Date.UTC(to.getUTCFullYear(), 0, 1));
    if (from.getTime() > to.getTime()) throw new BadRequestException("The start date is after the end date.");
    const end = new Date(to.getTime() + 86_400_000);
    const scope = await bookScope(this.prisma, bookId);
    const where = { companyId: scope.companyId, deletedAt: null, ...scope.branch };

    const [orders, eggs, soya, soyaCosts] = await Promise.all([
      this.prisma.salesOrder.findMany({
        where: { ...where, status: { in: ["APPROVED", "FULFILLED"] }, orderDate: { gte: from, lt: end } },
        select: { items: { select: { productId: true, quantity: true, lineTotal: true, product: { select: { name: true, sku: true, feedForm: true, _count: { select: { feedFormulaFinishedProducts: true } } } } } } }
      }),
      this.prisma.eggSale.findMany({ where: { ...where, saleDate: { gte: from, lt: end } }, select: { quantityCrates: true, totalAmount: true } }),
      this.prisma.soyaSalesLink.findMany({ where: { ...where, status: "POSTED", saleDate: { gte: from, lt: end } }, select: { totalAmount: true } }),
      this.prisma.soyaProductionCost.findMany({ where: { ...where, createdAt: { gte: from, lt: end } }, select: { rawBeanCost: true, laborCost: true, packagingCost: true, overheadCost: true } })
    ]);

    const sold = new Map<string, { name: string; sku: string; isFeed: boolean; qty: number; revenue: number }>();
    for (const o of orders) {
      for (const i of o.items) {
        const row = sold.get(i.productId) ?? { name: i.product.name, sku: i.product.sku, isFeed: !!i.product.feedForm || i.product._count.feedFormulaFinishedProducts > 0, qty: 0, revenue: 0 };
        row.qty += Number(i.quantity);
        row.revenue += Number(i.lineTotal);
        sold.set(i.productId, row);
      }
    }

    // Cost per kilogram: everything recorded for the product's batches in the year up to the end date, over what they produced.
    const yearBefore = new Date(end.getTime() - 366 * 86_400_000);
    const batches = await this.prisma.feedProductionBatch.findMany({
      where: { companyId: scope.companyId, deletedAt: null, finishedProductId: { in: [...sold.keys()] }, status: { notIn: ["PLANNED", "REJECTED"] }, productionDate: { gte: yearBefore, lt: end } },
      select: { finishedProductId: true, producedQuantityKg: true, costs: { where: { deletedAt: null }, select: { rawMaterialCost: true, laborCost: true, packagingCost: true, overheadCost: true } } }
    });
    const made = new Map<string, { kg: number; cost: number }>();
    for (const b of batches) {
      const cost = b.costs.reduce((n, c) => n + Number(c.rawMaterialCost) + Number(c.laborCost) + Number(c.packagingCost) + Number(c.overheadCost), 0);
      // A batch with no cost entered would make the feed look cheaper than it was, so it is left out of the average.
      if (cost <= 0) continue;
      const m = made.get(b.finishedProductId) ?? { kg: 0, cost: 0 };
      m.kg += Number(b.producedQuantityKg);
      m.cost += cost;
      made.set(b.finishedProductId, m);
    }

    const rows = [...sold.entries()].map(([id, s]) => {
      const m = made.get(id);
      const perUnit = s.isFeed && m && m.kg > 0 ? (m.cost / m.kg) * BAG_KG : null;
      return productRow(s.name, s.sku, s.isFeed ? "50 kg bag" : "unit", s.qty, s.revenue, perUnit);
    });
    rows.sort((a, b) => b.revenue - a.revenue);

    const costed = rows.filter((r) => r.cost !== null);
    const soyaRevenue = money(soya.reduce((n, s) => n + Number(s.totalAmount), 0));
    const soyaCost = money(soyaCosts.reduce((n, c) => n + Number(c.rawBeanCost) + Number(c.laborCost) + Number(c.packagingCost) + Number(c.overheadCost), 0));
    return {
      from: dayString(from),
      to: dayString(to),
      rows,
      totals: {
        revenue: money(rows.reduce((n, r) => n + r.revenue, 0)),
        costedRevenue: money(costed.reduce((n, r) => n + r.revenue, 0)),
        cost: money(costed.reduce((n, r) => n + (r.cost ?? 0), 0)),
        profit: money(costed.reduce((n, r) => n + (r.profit ?? 0), 0)),
        uncosted: rows.length - costed.length
      },
      // Oil and cake come out of the same beans, so soya is shown together rather than split by guesswork.
      soya: { revenue: soyaRevenue, cost: soyaCost, profit: money(soyaRevenue - soyaCost) },
      eggs: { crates: money(eggs.reduce((n, e) => n + Number(e.quantityCrates), 0)), revenue: money(eggs.reduce((n, e) => n + Number(e.totalAmount), 0)) }
    };
  }

  /** Each flock's costs to date, against its birds and eggs. */
  async flocks(bookId: string, q: { includeClosed?: boolean }) {
    const scope = await bookScope(this.prisma, bookId);
    const flocks = await this.prisma.flockBatch.findMany({
      where: { companyId: scope.companyId, deletedAt: null, ...scope.branch, ...(q.includeClosed ? {} : { actualCloseDate: null }) },
      select: { id: true, code: true, name: true, birdType: true, openingBirdCount: true, startDate: true, status: true },
      orderBy: { startDate: "desc" },
      take: 100
    });
    const ids = flocks.map((f) => f.id);
    const approved = { companyId: scope.companyId, deletedAt: null, status: "APPROVED" as const, flockBatchId: { in: ids } };
    const [costs, feed, eggs, deaths] = await Promise.all([
      this.prisma.poultryCostRecord.findMany({ where: approved, select: { flockBatchId: true, costType: true, amount: true } }),
      this.prisma.feedConsumptionRecord.findMany({ where: approved, select: { flockBatchId: true, quantityKg: true, costAmount: true } }),
      this.prisma.eggProductionRecord.findMany({ where: approved, select: { flockBatchId: true, goodEggs: true } }),
      this.prisma.mortalityRecord.findMany({ where: approved, select: { flockBatchId: true, birdCount: true } })
    ]);

    return flocks.map((f) => {
      const mine = <T extends { flockBatchId: string }>(list: T[]) => list.filter((x) => x.flockBatchId === f.id);
      const eaten = mine(feed);
      const feedKg = eaten.reduce((n, x) => n + Number(x.quantityKg), 0);
      const feedFromUse = eaten.reduce((n, x) => n + Number(x.costAmount ?? 0), 0);
      const byType: Record<string, number> = {};
      for (const c of mine(costs)) byType[c.costType] = (byType[c.costType] ?? 0) + Number(c.amount);
      // Feed may be costed on the daily consumption or as a cost record. Never both, or it would be counted twice.
      const feedCost = feedFromUse > 0 ? feedFromUse : (byType.FEED ?? 0);
      const chicks = byType.CHICK_PURCHASE ?? 0;
      const health = (byType.MEDICATION ?? 0) + (byType.VACCINATION ?? 0);
      const other = (byType.LABOR ?? 0) + (byType.UTILITIES ?? 0) + (byType.MAINTENANCE ?? 0) + (byType.OTHER ?? 0);
      const total = money(chicks + feedCost + health + other);
      const dead = mine(deaths).reduce((n, x) => n + x.birdCount, 0);
      const alive = Math.max(0, f.openingBirdCount - dead);
      const goodEggs = mine(eggs).reduce((n, x) => n + x.goodEggs, 0);
      return {
        id: f.id,
        code: f.code,
        name: f.name,
        birdType: f.birdType,
        status: f.status,
        startDate: dayString(f.startDate),
        openingBirds: f.openingBirdCount,
        deaths: dead,
        birdsLeft: alive,
        feedKg: money(feedKg),
        chicks: money(chicks),
        feed: money(feedCost),
        health: money(health),
        other: money(other),
        total,
        costPerBird: alive > 0 && total > 0 ? money(total / alive) : null,
        goodEggs,
        costPerCrate: goodEggs >= 30 && total > 0 ? money(total / (goodEggs / 30)) : null,
        missingFeedCost: feedKg > 0 && feedCost <= 0
      };
    });
  }
}
