/**
 * The marking really triggers the logging inside a running Nest app: on a normal route, on a route that sends the file itself
 * (like a payslip), not on an unmarked route, and not on a refused one.
 */
import { Controller, ExecutionContext, ForbiddenException, Get, INestApplication, Injectable, CanActivate, Res } from "@nestjs/common";
import { APP_GUARD, APP_INTERCEPTOR } from "@nestjs/core";
import { Test } from "@nestjs/testing";
import { Response } from "express";
import request from "supertest";
import { LogView } from "../decorators/log-view.decorator";
import { PrismaService } from "../../modules/prisma/prisma.service";
import { SensitiveAccessInterceptor } from "./sensitive-access.interceptor";

@Controller("t")
class TestController {
  @Get("staff/:id")
  @LogView({ area: "HR", entityType: "Employee", what: "a staff record", idParam: "id", nameFrom: (b) => (b as { data?: { fullName?: string } })?.data?.fullName })
  staff() { return { data: { fullName: "Kofi Mensah" } }; }

  @Get("file/:id")
  @LogView({ area: "PAYROLL", entityType: "PayrollRecord", what: "a payslip", idParam: "id" })
  file(@Res() res: Response) { res.status(200).type("text/plain").send("PDF-BYTES"); }

  @Get("plain")
  plain() { return { data: 1 }; }

  @Get("denied/:id")
  @LogView({ area: "HR", entityType: "Employee", what: "a staff record", idParam: "id" })
  denied() { throw new ForbiddenException("no"); }
}

@Injectable()
class FakeSignIn implements CanActivate {
  canActivate(context: ExecutionContext) {
    context.switchToHttp().getRequest().user = { id: "u1", companyId: "c1" };
    return true;
  }
}

describe("sensitive access logging in a running app", () => {
  let app: INestApplication;
  const create = jest.fn().mockResolvedValue({});

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [TestController],
      providers: [
        { provide: PrismaService, useValue: { sensitiveAccessLog: { create } } },
        { provide: APP_GUARD, useClass: FakeSignIn },
        { provide: APP_INTERCEPTOR, useClass: SensitiveAccessInterceptor }
      ]
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
  });
  afterAll(async () => { await app.close(); });
  beforeEach(() => create.mockClear());

  it("logs a marked route, with whose record it was", async () => {
    await request(app.getHttpServer()).get("/t/staff/emp-7").expect(200);
    expect(create).toHaveBeenCalledTimes(1);
    expect(create.mock.calls[0][0].data).toMatchObject({ companyId: "c1", userId: "u1", area: "HR", action: "VIEW", entityId: "emp-7", summary: "Viewed a staff record: Kofi Mensah" });
  });

  it("logs a route that sends the file itself, and the person still gets the file", async () => {
    const res = await request(app.getHttpServer()).get("/t/file/pay-3").expect(200);
    expect(res.text).toBe("PDF-BYTES");
    expect(create).toHaveBeenCalledTimes(1);
    expect(create.mock.calls[0][0].data).toMatchObject({ area: "PAYROLL", entityId: "pay-3", summary: "Viewed a payslip" });
  });

  it("does not log an unmarked route, or one that was refused", async () => {
    await request(app.getHttpServer()).get("/t/plain").expect(200);
    await request(app.getHttpServer()).get("/t/denied/emp-9").expect(403);
    expect(create).not.toHaveBeenCalled();
  });
});
