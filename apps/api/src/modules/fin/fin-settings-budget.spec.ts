import "reflect-metadata";
import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";
import { UpdateFinSettingsDto } from "./dto/fin.dto";

const check = async (budgetWarnPercent: unknown) => (await validate(plainToInstance(UpdateFinSettingsDto, { budgetWarnPercent }))).length;

describe("budget warning level in finance settings", () => {
  it("accepts a whole number from 50 to 100, and leaving it out", async () => {
    for (const ok of [50, 75, 90, 100]) expect(await check(ok)).toBe(0);
    expect((await validate(plainToInstance(UpdateFinSettingsDto, {}))).length).toBe(0);
  });

  it("refuses anything below 50, above 100, with decimals or that is not a number", async () => {
    for (const bad of [49, 0, -10, 101, 250, 82.5, "90", "abc"]) expect(await check(bad)).toBeGreaterThan(0);
  });
});
