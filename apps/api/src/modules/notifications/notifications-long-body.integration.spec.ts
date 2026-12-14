/**
 * A reminder that lists several items must save (real database with the full schema and the notification_text_columns migration):
 *   SOYA_TEST_DATABASE_URL=mysql://root:pw@127.0.0.1:3399/soya npx jest --runInBand src/modules/notifications/notifications-long-body
 */
import { randomUUID } from "crypto";
import { PrismaClient } from "@prisma/client";
import { MAX_NOTIFICATION_BODY, NotificationsService } from "./notifications.service";

const URL = process.env.SOYA_TEST_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

maybe("notifications: long messages (real database)", () => {
  let prisma: PrismaClient;
  let service: NotificationsService;

  beforeAll(async () => {
    prisma = new PrismaClient({ datasources: { db: { url: URL } } });
    await prisma.$connect();
    service = new NotificationsService(prisma as never, {} as never, {} as never, {} as never);
  });
  afterAll(async () => {
    await prisma.$disconnect();
  });

  async function person() {
    const company = await prisma.company.create({ data: { name: `Notif ${randomUUID().slice(0, 6)}` } });
    const user = await prisma.user.create({ data: { companyId: company.id, email: `n${randomUUID().slice(0, 8)}@t.local`, fullName: "Manager", passwordHash: "x" } });
    return { companyId: company.id, userId: user.id };
  }

  it("saves the daily document renewal reminder: ten documents, one per line, far more than 191 characters", async () => {
    const { companyId, userId } = await person();
    const lines = Array.from({ length: 10 }, (_, i) => `Feed mill grinder number ${i + 1} — Insurance certificate (expires 2026-12-${10 + i})`);
    const body = `12 document(s) expiring within 30 days or overdue:\n${lines.join("\n")}\n…and 2 more`;
    expect(body.length).toBeGreaterThan(600);
    await service.send({ companyId, userId, type: "DOCUMENT_EXPIRY_ALERT", title: "Document Renewal Due", body, entityType: "AssetDocument" } as never);
    const saved = await prisma.notification.findFirst({ where: { companyId, userId } });
    expect(saved?.body).toBe(body);
  });

  it("cuts an absurdly long message down instead of failing, keeping the start", async () => {
    const { companyId, userId } = await person();
    await service.send({ companyId, userId, type: "DOCUMENT_EXPIRY_ALERT", title: "T".repeat(900), body: "B".repeat(20_000) } as never);
    const saved = await prisma.notification.findFirst({ where: { companyId, userId } });
    expect(saved!.body.length).toBe(MAX_NOTIFICATION_BODY);
    expect(saved!.body.endsWith("…")).toBe(true);
    expect(saved!.body.startsWith("BBBB")).toBe(true);
    expect(saved!.title.length).toBe(300);
  });
});
