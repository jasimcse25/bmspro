/**
 * Minimal CSV parser for the IO "validate a file" action (lib, Phase 2).
 *
 * The backend `/io-points/validate` endpoint takes JSON rows, not a file,
 * so the browser parses the selected CSV into rows first. This parser
 * handles the CSV the backend itself writes/reads: quoted fields
 * (including embedded commas, doubled quotes and newlines), CRLF and LF
 * line endings, and a UTF-8 BOM. It is deliberately small — it is not a
 * general CSV library. Empty trailing lines are dropped; the header row
 * becomes the object keys (trimmed, lower-cased as written).
 */

export function parseCsv(text: string): Record<string, string>[] {
  const clean = text.replace(/^\uFEFF/, "");
  const rows: string[][] = [];
  let field = "";
  let row: string[] = [];
  let inQuotes = false;
  let i = 0;
  while (i < clean.length) {
    const ch = clean[i] as string;
    if (inQuotes) {
      if (ch === '"') {
        if (clean[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        inQuotes = false;
        i += 1;
        continue;
      }
      field += ch;
      i += 1;
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
      i += 1;
      continue;
    }
    if (ch === ",") {
      row.push(field);
      field = "";
      i += 1;
      continue;
    }
    if (ch === "\r") {
      // CRLF or lone CR: end of row.
      if (clean[i + 1] === "\n") i += 1;
      row.push(field);
      field = "";
      rows.push(row);
      row = [];
      i += 1;
      continue;
    }
    if (ch === "\n") {
      row.push(field);
      field = "";
      rows.push(row);
      row = [];
      i += 1;
      continue;
    }
    field += ch;
    i += 1;
  }
  // Last row without a trailing newline.
  if (field !== "" || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  const nonEmpty = rows.filter((r) => r.some((c) => c.trim() !== ""));
  if (nonEmpty.length === 0) return [];
  const header = (nonEmpty[0] as string[]).map((h) => h.trim());
  return nonEmpty.slice(1).map((r) => {
    const obj: Record<string, string> = {};
    header.forEach((key, idx) => {
      obj[key] = (r[idx] ?? "").trim();
    });
    return obj;
  });
}
