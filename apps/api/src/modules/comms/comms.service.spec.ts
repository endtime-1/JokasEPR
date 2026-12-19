import { BadRequestException } from "@nestjs/common";
import { CommsService } from "./comms.service";

function make(opts: { email?: boolean; sendOk?: boolean } = {}) {
  const created: any[] = [];
  const prisma: any = {
    company: { findUnique: async () => ({ name: "Akoko" }) },
    customer: { findFirst: async () => ({ name: "Ama" }), findMany: async () => [
      { id: "c1", name: "Ama", email: "ama@x.com", phone: null },
      { id: "c2", name: "Kofi", email: null, phone: "0244123456" },
      { id: "c3", name: "Yaw", email: "bad", phone: null }
    ] },
    invoice: { groupBy: async () => [{ customerId: "c1", _sum: { balanceDue: 50 } }] },
    messageLog: { create: async ({ data }: any) => { created.push(data); return data; } },
    messageCampaign: { findFirst: async () => ({ id: "k", status: "DRAFT", channel: "EMAIL", audience: "DEBTORS", groupId: null, body: "b", subject: "s" }), updateMany: async () => ({ count: 1 }), update: async () => ({}) }
  };
  const email: any = { isConfigured: opts.email ?? true, send: async () => opts.sendOk ?? true };
  const off: any = { isConfigured: false, send: async () => false };
  return { svc: new CommsService(prisma, email, off, off), created };
}
const user: any = { id: "u", companyId: "co" };

describe("CommsService", () => {
  it("sends an email, fills placeholders and logs it as SENT", async () => {
    const { svc, created } = make();
    await svc.send(user, { channel: "EMAIL", to: "a@b.com", subject: "Hi {{name}}", body: "Dear {{name}} from {{company}}", customerId: "c1" } as any);
    expect(created[0]).toMatchObject({ status: "SENT", subject: "Hi Ama", body: "Dear Ama from Akoko" });
  });
  it("logs FAILED with a plain reason when the channel is not set up", async () => {
    const { svc, created } = make();
    await svc.send(user, { channel: "SMS", to: "0244123456", body: "x" } as any);
    expect(created[0].status).toBe("FAILED");
    expect(created[0].error).toMatch(/not set up/);
    expect(created[0].toAddress).toBe("233244123456");
  });
  it("rejects a bad address and an email without subject", async () => {
    const { svc } = make();
    await expect(svc.send(user, { channel: "EMAIL", to: "nope", subject: "s", body: "b" } as any)).rejects.toBeInstanceOf(BadRequestException);
    await expect(svc.send(user, { channel: "EMAIL", to: "a@b.com", body: "b" } as any)).rejects.toBeInstanceOf(BadRequestException);
  });
  it("audience: debtors only; reachability counts missing contacts", async () => {
    const { svc } = make();
    expect(await svc.previewAudience(user, "EMAIL", "DEBTORS")).toMatchObject({ total: 1, reachable: 1 });
    expect(await svc.previewAudience(user, "EMAIL", "ALL_CUSTOMERS")).toMatchObject({ total: 3, reachable: 1, withoutContact: 2 });
    expect(await svc.previewAudience(user, "SMS", "ALL_CUSTOMERS")).toMatchObject({ reachable: 1 });
  });
});
