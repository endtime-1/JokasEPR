import { fillTemplate, normalizePhone, placeholdersIn, smsSegments, textToHtml, validEmail } from "./comms-render";

describe("comms-render", () => {
  it("fills known placeholders and blanks unknown ones", () => {
    expect(fillTemplate("Dear {{name}}, {{ amount }} due. {{nope}}", { name: "Ama", amount: "10.00" })).toBe("Dear Ama, 10.00 due. ");
  });
  it("lists placeholders once", () => {
    expect(placeholdersIn("{{a}} {{b}} {{a}}").sort()).toEqual(["a", "b"]);
  });
  it("escapes html in the body", () => {
    expect(textToHtml("<b>hi</b>\nx")).toContain("&lt;b&gt;hi&lt;/b&gt;<br>x");
  });
  it("normalises Ghana phone numbers", () => {
    expect(normalizePhone("0244 123 456")).toBe("233244123456");
    expect(normalizePhone("+233 24 412 3456")).toBe("233244123456");
    expect(normalizePhone("00233244123456")).toBe("233244123456");
    expect(normalizePhone("abc")).toBeNull();
    expect(normalizePhone("123")).toBeNull();
  });
  it("checks emails and sms length", () => {
    expect(validEmail("a@b.co")).toBe(true);
    expect(validEmail("a@b")).toBe(false);
    expect(smsSegments("x".repeat(161))).toBe(2);
  });
});
