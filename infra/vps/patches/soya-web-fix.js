// Fixes to the soya screens, applied by line pattern so they work on the server's copy even if it differs a little.
//   node infra/vps/patches/soya-web-fix.js apps/web/components/soya-processing-pages.tsx
// Changes nothing unless every part is found. Safe to run again.
const fs = require("fs");
const file = process.argv[2];
let s = fs.readFileSync(file, "utf8");
const crlf = s.includes("\r\n");
s = s.replace(/\r\n/g, "\n");

if (s.includes("soya-web-fix")) {
  console.log("ALREADY_APPLIED");
  process.exit(0);
}
const fail = (what) => {
  console.error(`NOT CHANGED: could not find ${what}.`);
  process.exit(1);
};
const swap = (from, to, what) => {
  if (!(typeof from === "string" ? s.includes(from) : from.test(s))) fail(what);
  s = s.replace(from, () => to);
};

// 1. A chosen delivery that is short is no longer refused: the server carries on into the oldest others.
s = s.replace(/\n    if \(chosen && chosen\.remainingKg != null && Number\(form\.beansUsedKg\)[^\n]*\n[^\n]*\n[^\n]*\n    }(?=\n)/, "");
s = s.replace(/\n    if \(chosenLot && Number\(form\.beansUsedKg\)[^\n]*\n[^\n]*\n[^\n]*\n    }(?=\n)/, "");
s = s.replace("Bean delivery (this run uses only this delivery)", "Bean delivery (used first; others follow, oldest first)");

// 2. A processing run cannot be saved twice by a double click or a retry.
const start = '    try {\n      await apiFetch("/soya-processing/batches", {\n        method: "POST",\n        body: JSON.stringify({\n          ...form,';
swap(
  start,
  '    // soya-web-fix: one save at a time, and the same key if it has to be retried.\n    if (formElement.dataset.busy) return;\n    formElement.dataset.busy = "1";\n    formElement.dataset.key = formElement.dataset.key || `soya-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;\n    try {\n      await apiFetch("/soya-processing/batches", {\n        method: "POST",\n        body: JSON.stringify({\n          ...form,\n          idempotencyKey: formElement.dataset.key,',
  "the processing save"
);
const batchAt = s.indexOf("// soya-web-fix: one save at a time");
const submitAt = s.lastIndexOf("  async function submit(event: FormEvent<HTMLFormElement>) {\n    event.preventDefault();\n", batchAt);
if (submitAt < 0) fail("the processing form");
const head = "  async function submit(event: FormEvent<HTMLFormElement>) {\n    event.preventDefault();\n";
s = s.slice(0, submitAt) + head + "    const formElement = event.currentTarget;\n" + s.slice(submitAt + head.length);
swap(
  /\n      await load\(\);\n    } catch \(err: any\) {\n      setSubmitError\(err\?\.message \?\? "Failed to save batch\."\);\n    }\n/,
  '\n      delete formElement.dataset.key;\n      await load();\n    } catch (err: any) {\n      setSubmitError(err?.message ?? "Failed to save batch.");\n    } finally {\n      delete formElement.dataset.busy;\n    }\n',
  "the end of the processing save"
);

// 3. The sale form offers only products that match the output type.
swap(
  'const outputProducts = useMemo(() => [...soyaProducts(options, "OIL"), ...soyaProducts(options, "CAKE")], [options]);',
  'const outputProducts = useMemo(() => soyaProducts(options, form.outputType === "OIL" ? "OIL" : "CAKE"), [options, form.outputType]);',
  "the sale product list"
);
swap(
  'onChange={(event) => setForm({ ...form, outputType: event.target.value })}><option>CAKE</option><option>OIL</option></select></FormField>\n          <FormField label="Customer">',
  'onChange={(event) => setForm({ ...form, outputType: event.target.value, productId: "" })}><option>CAKE</option><option>OIL</option></select></FormField>\n          <FormField label="Customer">',
  "the sale output type"
);

fs.writeFileSync(file, crlf ? s.replace(/\n/g, "\r\n") : s);
console.log("APPLIED");
