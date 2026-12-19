import { ExecutionContext } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { lastValueFrom, of, throwError } from "rxjs";
import { LogViewMeta } from "../decorators/log-view.decorator";
import { REPEAT_WINDOW_MS, SensitiveAccessInterceptor, accessSummary } from "./sensitive-access.interceptor";

const staffRecord: LogViewMeta = { area: "HR", entityType: "Employee", what: "a staff record", idParam: "id", nameFrom: (b) => (b as { data?: { fullName?: string } })?.data?.fullName };
const staffList: LogViewMeta = { area: "HR", entityType: "Employee", what: "the staff list", action: "LIST" };

function setup(meta: LogViewMeta | undefined) {
  const create = jest.fn().mockResolvedValue({});
  const prisma = { sensitiveAccessLog: { create } };
  const reflector = { get: jest.fn().mockReturnValue(meta) } as unknown as Reflector;
  const interceptor = new SensitiveAccessInterceptor(reflector, prisma as never);
  const context = (user: unknown, params: Record<string, string> = {}) =>
    ({ getHandler: () => undefined, switchToHttp: () => ({ getRequest: () => ({ user, params, ip: "10.0.0.5", headers: { "user-agent": "jest-agent" } }) }) }) as unknown as ExecutionContext;
  const run = (ctx: ExecutionContext, body: unknown = { data: { fullName: "Kofi Mensah" } }) => lastValueFrom(interceptor.intercept(ctx, { handle: () => of(body) }));
  return { create, interceptor, context, run };
}

const user = { id: "u1", companyId: "c1" };

describe("SensitiveAccessInterceptor", () => {
  it("writes who looked, at what, from where, after a request that worked", async () => {
    const t = setup(staffRecord);
    const body = { data: { fullName: "Kofi Mensah" } };
    expect(await t.run(t.context(user, { id: "emp-1" }), body)).toBe(body); // the person still gets what they asked for
    expect(t.create).toHaveBeenCalledTimes(1);
    expect(t.create.mock.calls[0][0].data).toEqual({
      companyId: "c1", userId: "u1", area: "HR", action: "VIEW", entityType: "Employee", entityId: "emp-1",
      summary: "Viewed a staff record: Kofi Mensah", ipAddress: "10.0.0.5", userAgent: "jest-agent"
    });
  });

  it("writes nothing for a route that is not marked, and nothing when nobody is signed in", async () => {
    const plain = setup(undefined);
    await plain.run(plain.context(user));
    expect(plain.create).not.toHaveBeenCalled();
    const anon = setup(staffRecord);
    await anon.run(anon.context(undefined, { id: "x" }));
    expect(anon.create).not.toHaveBeenCalled();
  });

  it("writes nothing when the request failed: nothing was shown", async () => {
    const t = setup(staffRecord);
    await expect(lastValueFrom(t.interceptor.intercept(t.context(user, { id: "emp-1" }), { handle: () => throwError(() => new Error("403")) }))).rejects.toThrow("403");
    expect(t.create).not.toHaveBeenCalled();
  });

  it("records the same person opening the same thing once within the window, but another record, another person, or later, again", async () => {
    const t = setup(staffRecord);
    const now = jest.spyOn(Date, "now").mockReturnValue(1_000_000);
    await t.run(t.context(user, { id: "emp-1" }));
    await t.run(t.context(user, { id: "emp-1" })); // a refresh a minute later: the same view
    expect(t.create).toHaveBeenCalledTimes(1);
    await t.run(t.context(user, { id: "emp-2" })); // a different record
    await t.run(t.context({ id: "u2", companyId: "c1" }, { id: "emp-1" })); // a different person
    expect(t.create).toHaveBeenCalledTimes(3);
    now.mockReturnValue(1_000_000 + REPEAT_WINDOW_MS + 1);
    await t.run(t.context(user, { id: "emp-1" })); // much later
    expect(t.create).toHaveBeenCalledTimes(4);
    now.mockRestore();
  });

  it("never stops someone reading because the log could not be written", async () => {
    const t = setup(staffList);
    t.create.mockRejectedValue(new Error("db down"));
    await expect(t.run(t.context(user), { data: [] })).resolves.toEqual({ data: [] });
    await new Promise((r) => setImmediate(r)); // let the rejected write settle: it must not surface as an error
    t.create.mockImplementation(() => { throw new Error("sync failure"); });
    await expect(t.run(t.context({ id: "u9", companyId: "c1" }), { data: [] })).resolves.toEqual({ data: [] });
  });

  it("a name that cannot be read from the response does not stop the line being written", async () => {
    const t = setup({ ...staffRecord, nameFrom: () => { throw new Error("odd body"); } });
    await t.run(t.context(user, { id: "emp-1" }), "not an object");
    expect(t.create.mock.calls[0][0].data.summary).toBe("Viewed a staff record");
  });
});

describe("accessSummary", () => {
  it("says viewed or downloaded, what, and whose", () => {
    expect(accessSummary(staffRecord, "Kofi Mensah")).toBe("Viewed a staff record: Kofi Mensah");
    expect(accessSummary({ area: "PAYROLL", entityType: "PayrollRecord", what: "the bank payment file", action: "EXPORT" })).toBe("Downloaded the bank payment file");
    expect(accessSummary(staffList)).toBe("Viewed the staff list");
  });
  it("keeps a very long name within the column", () => {
    expect(accessSummary(staffRecord, "x".repeat(500)).length).toBe(300);
  });
});
