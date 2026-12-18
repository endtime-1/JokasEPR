import { base32Decode, base32Encode, codeAtStep, generateRecoveryCodes, hashRecoveryCode, otpauthUrl, verifyCode } from "./totp";

// RFC 6238 test secret: ASCII "12345678901234567890"
const SECRET = base32Encode(Buffer.from("12345678901234567890"));

describe("totp", () => {
  it("round-trips base32", () => {
    const bytes = Buffer.from([0, 1, 2, 250, 251, 252, 253, 254, 255]);
    expect(base32Decode(base32Encode(bytes))).toEqual(bytes);
    expect(base32Decode("gezd gnbv-gy3t qojq====")).toEqual(Buffer.from("1234567890"));
    expect(() => base32Decode("not valid!")).toThrow();
  });
  it("matches the RFC 6238 test vectors (last six digits)", () => {
    expect(codeAtStep(SECRET, Math.floor(59 / 30))).toBe("287082");
    expect(codeAtStep(SECRET, Math.floor(1111111109 / 30))).toBe("081804");
    expect(codeAtStep(SECRET, Math.floor(1234567890 / 30))).toBe("005924");
    expect(codeAtStep(SECRET, Math.floor(2000000000 / 30))).toBe("279037");
  });
  it("accepts the current step and one either side, and nothing further away", () => {
    const now = 1111111109 * 1000;
    const step = Math.floor(1111111109 / 30);
    expect(verifyCode(SECRET, "081804", now)).toBe(step);
    expect(verifyCode(SECRET, "08 1804", now)).toBe(step);
    expect(verifyCode(SECRET, codeAtStep(SECRET, step - 1), now)).toBe(step - 1);
    expect(verifyCode(SECRET, codeAtStep(SECRET, step + 1), now)).toBe(step + 1);
    expect(verifyCode(SECRET, codeAtStep(SECRET, step - 2), now)).toBeNull();
    expect(verifyCode(SECRET, "12345", now)).toBeNull();
    expect(verifyCode(SECRET, "abcdef", now)).toBeNull();
  });
  it("refuses a step that was already used", () => {
    const now = 1111111109 * 1000;
    const step = Math.floor(1111111109 / 30);
    expect(verifyCode(SECRET, "081804", now, step)).toBeNull();
    expect(verifyCode(SECRET, "081804", now, step - 1)).toBe(step);
  });
  it("builds the link authenticator apps scan", () => {
    const url = otpauthUrl("ABC234", "ama@example.com", "Akoko ERP");
    expect(url).toBe("otpauth://totp/Akoko%20ERP%3Aama%40example.com?secret=ABC234&issuer=Akoko%20ERP&algorithm=SHA1&digits=6&period=30");
  });
  it("makes distinct recovery codes whose hash ignores case and dashes", () => {
    const codes = generateRecoveryCodes();
    expect(new Set(codes).size).toBe(8);
    expect(codes[0]).toMatch(/^[a-z2-9]{5}-[a-z2-9]{5}$/);
    expect(hashRecoveryCode(codes[0])).toBe(hashRecoveryCode(codes[0].toUpperCase().replace("-", " ")));
    expect(hashRecoveryCode(codes[0])).not.toBe(hashRecoveryCode(codes[1]));
  });
});
