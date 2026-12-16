import { HRService } from "./hr.service";

/** The payslip renders as a real PDF on the shared design. The renderer uses no service state, so it is called directly. */
const render = (row: unknown) => (HRService.prototype as unknown as { renderPayslipPdf: (r: unknown, b: unknown) => Promise<{ pdf: Buffer; filename: string }> }).renderPayslipPdf.call({}, row, { name: "Akoko Solutions", legalName: null, address: null, logoUrl: null });
const pages = (pdf: Buffer) => (pdf.toString("latin1").match(/\/Type \/Page(?!s)/g) ?? []).length;

const row = {
  reference: "PAY-2026-11-0034", employeeName: "Ama Serwaa", employeeCode: "E-0042", period: "2026-11", paymentDate: new Date("2026-11-30"), paymentMethod: "BANK_TRANSFER",
  basicSalary: 3500, overtimePay: 250, allowances: 300, grossPay: 4050, ssnit: 222.75, taxDeduction: 480.1, deductions: 50, netPay: 3297.15, employerSsnit: 526.5, pensionTier2: 202.5,
  employee: { ssnitNumber: "C123456789", tinNumber: "P0012345678", bankName: "GCB Bank", bankAccount: "1234567890" }
};

describe("payslip PDF", () => {
  it("renders a one-page payslip with earnings, deductions, employer contributions and net pay", async () => {
    const r = await render(row);
    expect(r.filename).toBe("payslip-PAY-2026-11-0034.pdf");
    expect(r.pdf.subarray(0, 5).toString()).toBe("%PDF-");
    expect(pages(r.pdf)).toBe(1);
  });

  it("copes with an employee who has no bank, tax or employer details, and no payment date", async () => {
    const r = await render({ ...row, paymentDate: null, paymentMethod: null, overtimePay: 0, allowances: 0, deductions: 0, employerSsnit: 0, pensionTier2: 0, employee: null });
    expect(pages(r.pdf)).toBe(1);
  });
});
