import { acrossBusinesses, businessContext, currentBranchScope } from "./business-scope";

describe("acrossBusinesses", () => {
  it("lifts the business narrowing for the lookup only", async () => {
    await businessContext.run({ branchIds: ["b1"] }, async () => {
      expect(currentBranchScope()).toEqual(["b1"]);
      const inside = await acrossBusinesses(async () => currentBranchScope());
      expect(inside).toBeUndefined();
      expect(currentBranchScope()).toEqual(["b1"]);
    });
  });
});
