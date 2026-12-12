import { finSend } from "./fin-api";

export type PickedFile = { name: string; csv?: string; fileBase64?: string };

/** Reads a file the user picked: CSV as text, Excel as base64 for the server to open. */
export async function readPickedFile(file: File): Promise<PickedFile> {
  if (file.size > 3_000_000) throw new Error("That file is larger than 3 MB. Split it into smaller files.");
  if (/\.xlsx?$/i.test(file.name)) {
    if (/\.xls$/i.test(file.name)) throw new Error("Old .xls files are not supported. In Excel choose Save As, then .xlsx or .csv.");
    const bytes = new Uint8Array(await file.arrayBuffer());
    let bin = "";
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return { name: file.name, fileBase64: btoa(bin) };
  }
  return { name: file.name, csv: await file.text() };
}

/** Any picked file as clean CSV text (Excel opened, title rows above the header removed). */
export async function pickedToCsv(file: File): Promise<string> {
  const picked = await readPickedFile(file);
  const r = await finSend<{ csv: string }>("POST", "/import/convert", { csv: picked.csv, fileBase64: picked.fileBase64, fileName: picked.name });
  return r.data.csv;
}
