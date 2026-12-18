import { ForbiddenException } from "@nestjs/common";
import { PERMISSIONS } from "@jokas/shared";
import { mayApproveOwnWork, refuseOwnWork } from "./own-work";

const user = (over: Record<string, unknown> = {}) => ({ id: "u1", hasGlobalAccess: false, permissions: [] as string[], ...over }) as never;

describe("approving your own work", () => {
  it("is refused by default, even with an approval permission", () => {
    expect(mayApproveOwnWork(user({ permissions: [PERMISSIONS.INVENTORY_MANAGE] }))).toBe(false);
    expect(() => refuseOwnWork(user(), true, "your own leave")).toThrow(ForbiddenException);
  });

  it("is allowed for company-wide users and people given the permission", () => {
    expect(() => refuseOwnWork(user({ hasGlobalAccess: true }), true, "x")).not.toThrow();
    expect(() => refuseOwnWork(user({ permissions: [PERMISSIONS.APPROVE_OWN_WORK] }), true, "x")).not.toThrow();
  });

  it("never gets in the way of approving someone else's work", () => {
    expect(() => refuseOwnWork(user(), false, "x")).not.toThrow();
  });
});
