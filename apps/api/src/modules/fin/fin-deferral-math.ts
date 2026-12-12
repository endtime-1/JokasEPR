/**
 * Prepayment schedules in whole pesewas. A prepayment of A spread over m months releases A/m a month, one release at the end of
 * each month starting with the month of the start date; the last release takes the odd pesewas so the total is exactly A.
 */

export type Installment = { period: string; entryDate: string; amount: number };

function lastDayOf(year: number, month0: number): string {
  const d = new Date(Date.UTC(year, month0 + 1, 0));
  return d.toISOString().slice(0, 10);
}

export function buildSchedule(totalPesewas: number, months: number, startDate: string): Installment[] {
  if (!Number.isInteger(totalPesewas) || totalPesewas <= 0) throw new Error("The amount must be more than zero.");
  if (!Number.isInteger(months) || months < 1 || months > 120) throw new Error("Months must be a whole number from 1 to 120.");
  const [y, m] = startDate.split("-").map(Number);
  const each = Math.floor(totalPesewas / months);
  const out: Installment[] = [];
  let released = 0;
  for (let i = 0; i < months; i++) {
    const idx = m - 1 + i;
    const year = y + Math.floor(idx / 12);
    const month0 = idx % 12;
    const amount = i === months - 1 ? totalPesewas - released : each;
    released += amount;
    out.push({ period: `${year}-${String(month0 + 1).padStart(2, "0")}`, entryDate: lastDayOf(year, month0), amount });
  }
  return out;
}
