/**
 * The whole finance portal exercised for two companies (real MySQL/MariaDB with all fin migrations applied):
 *   FIN_TEST_DATABASE_URL=mysql://root:pw@127.0.0.1:3398/fintest npx jest --runInBand src/modules/fin/fin-simulate
 */
import { randomUUID } from "crypto";
import { PrismaClient } from "@prisma/client";
import { runSimulation } from "./fin-simulate";

const URL = process.env.FIN_TEST_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

maybe("finance v2 full simulation (real database)", () => {
  let prisma: PrismaClient;
  beforeAll(async () => {
    prisma = new PrismaClient({ datasources: { db: { url: URL } } });
    await prisma.$connect();
  });
  afterAll(async () => {
    await prisma.$disconnect();
  });

  it("runs every function for two companies and the books still agree", async () => {
    const books = [
      { id: randomUUID(), name: "Akoko Solutions" },
      { id: randomUUID(), name: "Jokas" }
    ];
    // Stand-in for HR's employees (the test database holds only the finance tables).
    const employee = { findMany: async () => [{ id: randomUUID(), code: "E1", fullName: "Test Worker", basicSalary: "1500.00", bankName: null, bankAccount: null }] };
    const db = new Proxy(prisma, { get: (t, k) => (k === "employee" ? employee : (t as never)[k as never]) });
    const results = await runSimulation(db, books);
    const failed = results.filter((r) => !r.ok).map((r) => `${r.company}: ${r.step}: ${r.detail}`);
    expect(failed).toEqual([]);
    expect(results.length).toBeGreaterThan(60);
  });
});
