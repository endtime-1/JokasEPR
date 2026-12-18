// Builds the finance safety triggers for a test or CI database.
//
// Why this exists: the migration history cannot build a database from nothing (the first migration is
// written for PostgreSQL), so tests build their tables with `prisma db push` and then apply the safety
// triggers with this script. It reads every DROP TRIGGER / CREATE TRIGGER out of the finance
// migrations, in order, and prints one SQL script the mysql / mariadb client can run:
//
//     node scripts/fin-test-db.js | mysql -h127.0.0.1 -uroot -p... ci
const fs = require("fs");
const path = require("path");

const dir = path.join(__dirname, "..", "packages", "db", "prisma", "migrations");
const names = fs.readdirSync(dir).filter((n) => /^\d{14}_/.test(n)).sort();
let out = "DELIMITER $$\n";
for (const n of names) {
  const f = path.join(dir, n, "migration.sql");
  if (!fs.existsSync(f)) continue;
  const s = fs.readFileSync(f, "utf8").replace(/\r\n/g, "\n");
  if (!/TRIGGER/i.test(s)) continue;
  const re = /(DROP TRIGGER[^;]*;)|(CREATE TRIGGER[\s\S]*?\nEND;)/gi;
  let m;
  while ((m = re.exec(s))) out += (m[1] ? m[1].replace(/;$/, "") : m[2].replace(/END;$/, "END")) + "$$\n";
}
out += "DELIMITER ;\n";
process.stdout.write(out);
