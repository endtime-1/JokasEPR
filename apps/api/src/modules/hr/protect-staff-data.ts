/**
 * Converts the staff personal numbers that are already stored as plain text (national ID, bank account, SSNIT, TIN, and the bank
 * account copied onto pay-run lines) into protected values. See common/field-crypto.ts.
 *
 *   node dist/modules/hr/protect-staff-data.js                               PREVIEW: shows what would change, changes nothing
 *   node dist/modules/hr/protect-staff-data.js --apply --confirm-backup      does it
 *   node dist/modules/hr/protect-staff-data.js --reverse --apply --confirm-backup   the way back: turns protected values into plain text again
 *
 * Safe by design:
 *   - It needs FIELD_ENCRYPTION_KEY, and does nothing without it.
 *   - Every value is converted, read back and compared with the original BEFORE it is saved; one that does not match stops the run.
 *   - A row is only changed if nobody edited it since it was read (compare-and-set), so it can run while people work.
 *   - Safe to run again: values that are already protected, empty, or missing are left alone.
 *   - It checks everything again at the end and says so if anything is not as it should be.
 * Take a database backup first and keep the key somewhere safe and separate: without it, protected values cannot be recovered.
 */
import { PrismaClient } from "@prisma/client";
import { decryptField, encryptField, fieldEncryptionConfigured, isEncrypted, maskField, STAFF_SENSITIVE_FIELDS } from "../../common/field-crypto";

type Db = Pick<PrismaClient, "employee" | "finPayLine">;
type Target = { table: "Employee" | "FinPayLine"; fields: readonly string[] };
const TARGETS: Target[] = [
  { table: "Employee", fields: STAFF_SENSITIVE_FIELDS },
  { table: "FinPayLine", fields: ["bankAccount"] }
];
const BATCH = 200;

export type ProtectReport = {
  applied: boolean;
  /** True when going the other way (protected -> plain). */
  reversed: boolean;
  /** Per table: rows with at least one plain value, values converted, rows skipped because someone edited them meanwhile. */
  tables: Record<string, { rowsToConvert: number; valuesConverted: number; changedMeanwhile: number }>;
  /** After applying: values that are neither empty nor protected, or that do not read back. Both should be 0. */
  problems: number;
  /** A few examples, masked: never a full value. */
  samples: string[];
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const delegate = (db: Db, table: Target["table"]): any => (table === "Employee" ? db.employee : db.finPayLine);

export async function protectStaffData(db: Db, options: { apply: boolean; reverse?: boolean }): Promise<ProtectReport> {
  if (!fieldEncryptionConfigured()) throw new Error("FIELD_ENCRYPTION_KEY is not set: nothing can be protected or un-protected without it.");
  const reverse = options.reverse === true;
  const report: ProtectReport = { applied: options.apply, reversed: reverse, tables: {}, problems: 0, samples: [] };

  for (const target of TARGETS) {
    const stats = (report.tables[target.table] = { rowsToConvert: 0, valuesConverted: 0, changedMeanwhile: 0 });
    const select = { id: true, ...Object.fromEntries(target.fields.map((f) => [f, true])) };
    let cursor: string | undefined;
    for (;;) {
      const rows = (await delegate(db, target.table).findMany({ select, orderBy: { id: "asc" }, take: BATCH, ...(cursor ? { skip: 1, cursor: { id: cursor } } : {}) })) as Record<string, unknown>[];
      if (rows.length === 0) break;
      cursor = rows[rows.length - 1]!.id as string;
      for (const row of rows) {
        const changes: Record<string, string> = {};
        for (const f of target.fields) {
          const current = row[f];
          if (typeof current !== "string" || current === "") continue;
          if (reverse) {
            // The way back: only protected values are touched; each must be readable, or the run stops.
            if (!isEncrypted(current)) continue;
            changes[f] = decryptField(current, f) as string;
            if (report.samples.length < 5) report.samples.push(`${target.table}.${f}: ${maskField(current, f)}`);
            continue;
          }
          if (isEncrypted(current)) continue;
          const protectedValue = encryptField(current, f) as string;
          // Prove it reads back before it is ever saved.
          if (decryptField(protectedValue, f) !== current) throw new Error(`${target.table} ${String(row.id)} ${f}: the protected value did not read back as the original. Nothing further was changed.`);
          changes[f] = protectedValue;
          if (report.samples.length < 5) report.samples.push(`${target.table}.${f}: ${maskField(current, f)}`);
        }
        const names = Object.keys(changes);
        if (names.length === 0) continue;
        stats.rowsToConvert += 1;
        if (!options.apply) continue;
        // Compare-and-set: only if every value is still what was read.
        const where: Record<string, unknown> = { id: row.id };
        for (const f of names) where[f] = row[f];
        const done = (await delegate(db, target.table).updateMany({ where, data: changes })) as { count: number };
        if (done.count === 1) stats.valuesConverted += names.length;
        else stats.changedMeanwhile += 1;
      }
    }
  }

  if (options.apply) report.problems = reverse ? await verifyPlain(db) : await verify(db);
  return report;
}

/** Counts values that are not empty and not protected, or that do not read back. */
export async function verify(db: Db): Promise<number> {
  let problems = 0;
  for (const target of TARGETS) {
    const select = { id: true, ...Object.fromEntries(target.fields.map((f) => [f, true])) };
    let cursor: string | undefined;
    for (;;) {
      const rows = (await delegate(db, target.table).findMany({ select, orderBy: { id: "asc" }, take: BATCH, ...(cursor ? { skip: 1, cursor: { id: cursor } } : {}) })) as Record<string, unknown>[];
      if (rows.length === 0) break;
      cursor = rows[rows.length - 1]!.id as string;
      for (const row of rows) {
        for (const f of target.fields) {
          const v = row[f];
          if (typeof v !== "string" || v === "") continue;
          if (!isEncrypted(v)) { problems += 1; continue; }
          try { decryptField(v, f); } catch { problems += 1; }
        }
      }
    }
  }
  return problems;
}

/** After going back: counts values that are still protected. */
export async function verifyPlain(db: Db): Promise<number> {
  let still = 0;
  for (const target of TARGETS) {
    const select = { id: true, ...Object.fromEntries(target.fields.map((f) => [f, true])) };
    let cursor: string | undefined;
    for (;;) {
      const rows = (await delegate(db, target.table).findMany({ select, orderBy: { id: "asc" }, take: BATCH, ...(cursor ? { skip: 1, cursor: { id: cursor } } : {}) })) as Record<string, unknown>[];
      if (rows.length === 0) break;
      cursor = rows[rows.length - 1]!.id as string;
      for (const row of rows) for (const f of target.fields) if (isEncrypted(row[f])) still += 1;
    }
  }
  return still;
}

async function main() {
  const args = process.argv.slice(2);
  const apply = args.includes("--apply");
  const reverse = args.includes("--reverse");
  if (apply && !args.includes("--confirm-backup")) {
    console.error("Refusing to change anything: add --confirm-backup to say a database backup has been taken (and the key is kept safe, separately).");
    process.exit(2);
  }
  const prisma = new PrismaClient();
  try {
    const report = await protectStaffData(prisma, { apply, reverse });
    const what = reverse ? "UN-PROTECT (the way back)" : "PROTECT";
    console.log(apply ? `APPLIED: ${what}` : `PREVIEW ONLY: ${what} (nothing was changed; add --apply --confirm-backup to do it)`);
    for (const [table, s] of Object.entries(report.tables)) {
      console.log(`  ${table.padEnd(11)} rows to convert: ${String(s.rowsToConvert).padStart(5)}${apply ? `   values converted: ${s.valuesConverted}   edited meanwhile (run again): ${s.changedMeanwhile}` : ""}`);
    }
    if (report.samples.length) console.log("  examples (masked): " + report.samples.join(" | "));
    if (apply) {
      console.log(report.problems === 0 ? (reverse ? "VERIFIED: no value is protected any more." : "VERIFIED: every value is protected and reads back.") : `PROBLEM: ${report.problems} value(s) are not protected or do not read back. Run it again, and if it persists, stop and ask.`);
      process.exitCode = report.problems === 0 ? 0 : 1;
    }
  } finally {
    await prisma.$disconnect();
  }
}

if (require.main === module) {
  main().catch((error) => { console.error(error instanceof Error ? error.message : error); process.exit(1); });
}
