import { validateEnvironment } from "./env.validation";

const base = { DATABASE_URL: "mysql://x", JWT_ACCESS_SECRET: "a".repeat(32), JWT_REFRESH_SECRET: "b".repeat(32), NODE_ENV: "development" };

describe("validateEnvironment: field encryption key", () => {
  it("is optional", () => {
    expect(() => validateEnvironment({ ...base })).not.toThrow();
  });
  it("accepts a long key and passes it through", () => {
    expect(validateEnvironment({ ...base, FIELD_ENCRYPTION_KEY: "k".repeat(48) }).FIELD_ENCRYPTION_KEY).toHaveLength(48);
  });
  it("refuses a short key, with the command to make a good one", () => {
    expect(() => validateEnvironment({ ...base, FIELD_ENCRYPTION_KEY: "short" })).toThrow(/openssl rand -base64 48/);
  });
  it("warns in production when there is no key, but does not stop the server", () => {
    const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
    expect(() => validateEnvironment({ ...base, NODE_ENV: "production", WEB_ORIGIN: "https://x.test" })).not.toThrow();
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/FIELD_ENCRYPTION_KEY is not set/));
    warn.mockRestore();
  });
});
