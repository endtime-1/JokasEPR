import { amountInWords, integerInWords } from "./amount-in-words";

describe("amountInWords", () => {
  it("writes whole cedis and pesewas the way a receipt reads", () => {
    expect(amountInWords("1250.50", "GHS")).toBe("One thousand two hundred and fifty cedis and fifty pesewas only");
    expect(amountInWords(1, "GHS")).toBe("One cedi only");
    expect(amountInWords("0.01", "GHS")).toBe("Zero cedis and one pesewa only");
    expect(amountInWords("0", "GHS")).toBe("Zero cedis only");
    expect(amountInWords("100", "GHS")).toBe("One hundred cedis only");
    expect(amountInWords("21.21", "GHS")).toBe("Twenty-one cedis and twenty-one pesewas only");
  });

  it("puts 'and' only where a British reading has it", () => {
    expect(integerInWords(101)).toBe("one hundred and one");
    expect(integerInWords(1001)).toBe("one thousand and one");
    expect(integerInWords(1100)).toBe("one thousand one hundred");
    expect(integerInWords(2_000_000)).toBe("two million");
    expect(integerInWords(12_345_678)).toBe("twelve million three hundred and forty-five thousand six hundred and seventy-eight");
  });

  it("handles other currencies and unknown codes, and rounds to the minor unit", () => {
    expect(amountInWords("5.25", "USD")).toBe("Five dollars and twenty-five cents only");
    expect(amountInWords("2.00", "GBP")).toBe("Two pounds only");
    expect(amountInWords("3", "XYZ")).toBe("Three XYZ only");
    expect(amountInWords("10.005", "GHS")).toBe("Ten cedis and one pesewa only");
    expect(amountInWords("abc", "GHS")).toBe("");
  });
});
