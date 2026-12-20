import { NO_BRANCH, scopeWhere } from "../../common/business-scope";
import { BookLite, branchesOfBook, canEnter, effectiveBranches } from "./business-access";
import { BusinessScopeInterceptor } from "./business-scope.interceptor";
import { businessContext } from "../../common/business-scope";

const jokas: BookLite = { id: "j", name: "Jokas Farms", isDefault: false, branchIds: ["farm"], userIds: [] };
const akoko: BookLite = { id: "a", name: "Akoko Solutions", isDefault: true, branchIds: [], userIds: ["ceo"] };
const all = [akoko, jokas];
const everyBranch = ["hq", "farm", "unclaimed"];

describe("which branches a business covers", () => {
  it("a named business has its own branches; the default one takes every branch nobody claimed", () => {
    expect(branchesOfBook(jokas, all, everyBranch)).toEqual(["farm"]);
    expect(branchesOfBook(akoko, all, everyBranch)).toEqual(["hq", "unclaimed"]);
  });
});

describe("who may enter and what they see", () => {
  const owner = { id: "o", hasGlobalAccess: true, branchIds: [] };
  const ceo = { id: "ceo", hasGlobalAccess: false, branchIds: ["hq"] };
  const labourer = { id: "w", hasGlobalAccess: false, branchIds: ["farm"] };
  const hqStaff = { id: "h", hasGlobalAccess: false, branchIds: ["hq"] };
  it("owners enter every business", () => {
    expect(canEnter(owner, jokas, ["farm"])).toBe(true);
    expect(canEnter(owner, akoko, ["hq"])).toBe(true);
  });
  it("a person named on a business enters it even if their own branch is elsewhere, and sees all of it", () => {
    expect(canEnter(ceo, akoko, ["hq", "unclaimed"])).toBe(true);
    expect(effectiveBranches(ceo, akoko, ["hq", "unclaimed"])).toEqual(["hq", "unclaimed"]);
  });
  it("staff only enter the business whose branches they work in, and see only those branches", () => {
    expect(canEnter(labourer, jokas, ["farm"])).toBe(true);
    expect(canEnter(labourer, akoko, ["hq", "unclaimed"])).toBe(false);
    expect(canEnter(hqStaff, jokas, ["farm"])).toBe(false);
    expect(effectiveBranches(labourer, jokas, ["farm"])).toEqual(["farm"]);
  });
  it("a business nobody can see anything in matches nothing, never everything", () => {
    expect(effectiveBranches(labourer, { ...jokas, userIds: [] }, [])).toEqual([NO_BRANCH]);
  });
});

describe("scopeWhere", () => {
  it("keeps the caller's own keys on top and ANDs the business in", () => {
    const w = scopeWhere({ companyId: "c", AND: [{ x: 1 }] }, ["b1"], "branchId", false);
    expect(w.companyId).toBe("c");
    expect(w.AND).toEqual([{ x: 1 }, { branchId: { in: ["b1"] } }]);
  });
  it("lets records with no branch through when the column is optional", () => {
    expect(scopeWhere(undefined, ["b1"], "branchId", true).AND).toEqual([{ OR: [{ branchId: { in: ["b1"] } }, { branchId: null }] }]);
  });
});

describe("BusinessScopeInterceptor", () => {
  const make = (resolve: jest.Mock) => new BusinessScopeInterceptor({ resolve } as never);
  const ctx = (cls: string, headers: Record<string, string>, user: unknown = { id: "u", companyId: "c" }) => {
    const req: any = { user, headers };
    return { req, context: { getClass: () => ({ name: cls }), getType: () => "http", switchToHttp: () => ({ getRequest: () => req }) } as never };
  };
  it("fills the request's business store and tags the user", async () => {
    const i = make(jest.fn().mockResolvedValue({ id: "j", name: "Jokas Farms", branchIds: ["farm"] }));
    const { req, context } = ctx("PoultryController", { "x-business": "j" });
    await businessContext.run({}, async () => {
      await i.intercept(context, { handle: () => null } as never);
      expect(businessContext.getStore()?.branchIds).toEqual(["farm"]);
    });
    expect(req.user.businessName).toBe("Jokas Farms");
  });
  it("does nothing when no business is chosen, and leaves finance and sign-in alone", async () => {
    const resolve = jest.fn().mockResolvedValue(null);
    const i = make(resolve);
    await businessContext.run({}, async () => {
      await i.intercept(ctx("PoultryController", {}).context, { handle: () => null } as never);
      expect(businessContext.getStore()?.branchIds).toBeUndefined();
    });
    resolve.mockClear();
    await i.intercept(ctx("FinSalesController", { "x-business": "j" }).context, { handle: () => null } as never);
    await i.intercept(ctx("AuthController", { "x-business": "j" }).context, { handle: () => null } as never);
    await i.intercept(ctx("BusinessesController", { "x-business": "j" }).context, { handle: () => null } as never);
    expect(resolve).not.toHaveBeenCalled();
  });
});
