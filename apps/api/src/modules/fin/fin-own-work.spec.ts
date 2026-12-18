import { ownWorkRefusal } from "./fin-own-work";

const base = { limitPesewas: 100_000, amountPesewas: 50_000, mayApproveOwn: false, what: "this item" };

describe("ownWorkRefusal", () => {
  it("FLAG allows it (the owner's review lists it)", () => {
    expect(ownWorkRefusal({ ...base, policy: "FLAG" })).toBeNull();
    expect(ownWorkRefusal({ ...base, policy: "FLAG", amountPesewas: 99_999_900 })).toBeNull();
  });

  it("NEVER refuses, and says what to do", () => {
    const msg = ownWorkRefusal({ ...base, policy: "NEVER" })!;
    expect(msg).toMatch(/a different person has to do this/);
    expect(msg).toMatch(/Own Work Approver/);
  });

  it("LIMIT allows up to and including the limit, and refuses above it, naming both amounts", () => {
    expect(ownWorkRefusal({ ...base, policy: "LIMIT", amountPesewas: 100_000 })).toBeNull();
    const msg = ownWorkRefusal({ ...base, policy: "LIMIT", amountPesewas: 100_001 })!;
    expect(msg).toMatch(/only up to 1000\.00/);
    expect(msg).toMatch(/this is 1000\.01/);
  });

  it("a limit of nothing means nothing may be approved by its own author", () => {
    expect(ownWorkRefusal({ ...base, policy: "LIMIT", limitPesewas: 0, amountPesewas: 1 })).not.toBeNull();
  });

  it("someone who may approve their own work is never held back, whatever the company chose", () => {
    for (const policy of ["FLAG", "LIMIT", "NEVER"]) expect(ownWorkRefusal({ ...base, policy, mayApproveOwn: true, amountPesewas: 99_999_900 })).toBeNull();
  });

  it("an unknown value behaves like the default (allowed), so a bad row cannot lock people out", () => {
    expect(ownWorkRefusal({ ...base, policy: "SOMETHING" })).toBeNull();
  });
});
