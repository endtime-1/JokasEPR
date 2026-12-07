import { FinLiveService } from "./fin-live.service";

/** Main-system tables are stand-ins: this checks which company each record falls to, the totals, and a safe re-import. */
const rows = (list: unknown[]) => ({ findMany: jest.fn().mockResolvedValue(list) });
const at = (d: string) => new Date(`${d}T00:00:00.000Z`);

function build(contactsThere: unknown[] = []) {
  const prisma = {
    // The owner company "c" keeps the default books; Esaso belongs to the "jokas" books.
    finBook: { findUnique: jest.fn(({ where }: { where: { id: string } }) => Promise.resolve({ id: where.id, companyId: "c", isDefault: where.id === "c" })) },
    finBookBranch: rows([{ bookId: "jokas", branchId: "esaso" }]),
    customer: rows([
      { id: "k1", code: "C1", name: "Ama", phone: "1", branchId: "head" },
      { id: "k2", code: "C2", name: "Kofi", phone: "2", branchId: "esaso" }
    ]),
    invoice: rows([
      { invoiceNumber: "I1", invoiceDate: at("2020-01-01"), dueDate: at("2020-02-01"), balanceDue: "100", customerId: "k1", branchId: "head" },
      { invoiceNumber: "I2", invoiceDate: at("2020-01-02"), dueDate: null, balanceDue: "50", customerId: "k1", branchId: "head" },
      { invoiceNumber: "I3", invoiceDate: at("2020-01-03"), dueDate: null, balanceDue: "70", customerId: "k2", branchId: "esaso" }
    ]),
    supplier: rows([{ id: "s1", code: "S1", name: "Maize Co", phone: null }]),
    supplierInvoice: rows([{ invoiceNumber: "B1", invoiceDate: at("2020-01-01"), dueDate: null, balanceDue: "400", supplierId: "s1", createdById: "u-esaso", status: "APPROVED" }]),
    user: rows([{ id: "u-esaso", branchId: "esaso" }]),
    finContact: rows(contactsThere)
  };
  const contacts = { create: jest.fn().mockResolvedValue({}) };
  return { live: new FinLiveService(prisma as never, contacts as never), contacts };
}

describe("live view of the main system", () => {
  it("splits debtors and creditors by company and totals them", async () => {
    const akoko = await build().live.overview("c");
    expect(akoko.debtors).toMatchObject({ total: 150, overdue: 100 });
    expect(akoko.debtors.rows.map((r) => r.name)).toEqual(["Ama"]);
    expect(akoko.creditors.total).toBe(0);
    expect(akoko.customers.map((c) => c.name)).toEqual(["Ama"]);
    const jokas = await build().live.overview("jokas");
    expect(jokas.debtors.total).toBe(70);
    expect(jokas.creditors.total).toBe(400);
    expect(jokas.customers.map((c) => c.name)).toEqual(["Kofi"]);
  });

  it("imports only the contacts that are not there yet", async () => {
    const { live, contacts } = build([{ externalRef: "CUST:k1", name: "Ama", isCustomer: true, isSupplier: false }]);
    expect(await live.importContacts("c", "u", {})).toEqual({ added: 1, failed: [] });
    expect(contacts.create).toHaveBeenCalledWith("c", "u", expect.objectContaining({ name: "Maize Co", isSupplier: true, externalRef: "SUPP:s1" }), {});
  });
});
