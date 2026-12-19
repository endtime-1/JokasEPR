import { decryptField, decryptFields, encryptField, encryptFields, fieldEncryptionConfigured, isEncrypted, maskField, maskFields } from "./field-crypto";

const KEY = "a-long-random-key-for-tests-0123456789abcdef";
const original = process.env.FIELD_ENCRYPTION_KEY;
afterEach(() => { if (original === undefined) delete process.env.FIELD_ENCRYPTION_KEY; else process.env.FIELD_ENCRYPTION_KEY = original; });
const withKey = (k = KEY) => { process.env.FIELD_ENCRYPTION_KEY = k; };

describe("field-crypto with a key", () => {
  beforeEach(() => withKey());

  it("protects a value and reads it back exactly, including awkward text", () => {
    for (const v of ["GHA-123456789-0", "0123456789012", "ñ é 日本語 'quote' \"double\"", "x".repeat(40)]) {
      const stored = encryptField(v, "bankAccount")!;
      expect(isEncrypted(stored)).toBe(true);
      expect(stored).not.toContain(v);
      expect(decryptField(stored, "bankAccount")).toBe(v);
    }
  });

  it("makes a different result each time, so equal values cannot be spotted", () => {
    expect(encryptField("123456", "tinNumber")).not.toBe(encryptField("123456", "tinNumber"));
  });

  it("leaves nothing, empty and already-protected values alone", () => {
    expect(encryptField(null, "nationalId")).toBeNull();
    expect(encryptField(undefined, "nationalId")).toBeUndefined();
    expect(encryptField("", "nationalId")).toBe("");
    const once = encryptField("123", "nationalId")!;
    expect(encryptField(once, "nationalId")).toBe(once); // never protected twice
  });

  it("reads a value that was never protected as it is (so existing records keep working)", () => {
    expect(decryptField("GHA-000", "nationalId")).toBe("GHA-000");
    expect(decryptField(null, "nationalId")).toBeNull();
  });

  it("refuses a value that was changed, cut short, or made for another kind of field", () => {
    const stored = encryptField("1234567890", "bankAccount")!;
    const changed = stored.slice(0, -2) + (stored.endsWith("AA") ? "BB" : "AA");
    expect(() => decryptField(changed, "bankAccount")).toThrow(/changed, damaged/);
    expect(() => decryptField(stored.slice(0, 30), "bankAccount")).toThrow();
    expect(() => decryptField(stored, "nationalId")).toThrow(/changed, damaged|different key/); // moved to another field
  });

  it("cannot be read with a different key", () => {
    const stored = encryptField("1234567890", "bankAccount")!;
    withKey("a-completely-different-long-key-9876543210zyxw");
    expect(() => decryptField(stored, "bankAccount")).toThrow(/different key/);
  });

  it("shows only the last four characters when masked, whether protected or not", () => {
    expect(maskField(encryptField("0123456789", "bankAccount"), "bankAccount")).toBe("••••6789");
    expect(maskField("0123456789", "bankAccount")).toBe("••••6789");
    expect(maskField("123", "bankAccount")).toBe("••••");
    expect(maskField("GHA-123", "nationalId")).toBe("••••"); // seven characters: four would give away most of it
    expect(maskField("GHA-1234", "nationalId")).toBe("••••1234"); // eight: the end is shown
    expect(maskField(null, "bankAccount")).toBeNull();
    expect(maskField("", "bankAccount")).toBe("");
  });

  it("protects, reads and masks the named fields of a row, and touches nothing else", () => {
    const row = { id: "e1", fullName: "Kofi", nationalId: "GHA-1", bankAccount: "0123456789", bankName: "GCB", ssnitNumber: null, tinNumber: undefined };
    const protectedRow = encryptFields(row);
    expect(isEncrypted(protectedRow.nationalId)).toBe(true);
    expect(isEncrypted(protectedRow.bankAccount)).toBe(true);
    expect(protectedRow).toMatchObject({ id: "e1", fullName: "Kofi", bankName: "GCB", ssnitNumber: null });
    expect(decryptFields(protectedRow)).toEqual(row);
    expect(maskFields(protectedRow)).toMatchObject({ nationalId: "••••", bankAccount: "••••6789", bankName: "GCB" });
    expect(row.nationalId).toBe("GHA-1"); // the original was not changed
  });

  it("refuses a key that is too short", () => {
    withKey("short");
    expect(() => encryptField("x", "tinNumber")).toThrow(/too short/);
  });
});

describe("field-crypto without a key", () => {
  beforeEach(() => { delete process.env.FIELD_ENCRYPTION_KEY; });

  it("stores new values as they are (development and tests) and says it is not configured", () => {
    expect(fieldEncryptionConfigured()).toBe(false);
    expect(encryptField("0123456789", "bankAccount")).toBe("0123456789");
  });

  it("cannot read a protected value, and says why, rather than showing nonsense", () => {
    withKey();
    const stored = encryptField("0123456789", "bankAccount")!;
    delete process.env.FIELD_ENCRYPTION_KEY;
    expect(() => decryptField(stored, "bankAccount")).toThrow(/FIELD_ENCRYPTION_KEY is not set/);
    expect(maskField(stored, "bankAccount")).toBe("••••"); // a screen still works: it just shows that something is there
  });
});
