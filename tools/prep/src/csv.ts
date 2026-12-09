// Minimal RFC 4180 CSV reader/writer. Handles quotes, escaped quotes, commas
// and newlines inside quotes, CRLF, and a leading UTF-8 BOM (Excel).

export function parseCsv(text: string): string[][] {
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else inQuotes = false;
      } else field += ch;
    } else if (ch === '"' && field === "") inQuotes = true;
    else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else field += ch;
  }
  if (inQuotes) throw new Error("CSV: unterminated quoted field");
  if (field !== "" || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  // Drop fully empty lines.
  return rows.filter((r) => r.some((f) => f.trim() !== ""));
}

/** Header key normalization: "Route Mile" → "routemile". */
export function headerKey(h: string): string {
  return h.toLowerCase().replace(/[^a-z0-9]/g, "");
}

/** Parses a CSV with a header row into records keyed by normalized header. */
export function readTable(text: string): Array<Record<string, string>> {
  const [header, ...rows] = parseCsv(text);
  if (!header) return [];
  const keys = header.map(headerKey);
  return rows.map((r) => {
    const rec: Record<string, string> = {};
    keys.forEach((k, i) => {
      if (k) rec[k] = (r[i] ?? "").trim();
    });
    return rec;
  });
}

function quote(v: string): string {
  return /[",\r\n]/.test(v) || /^\s|\s$/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}

/** Writes CSV with CRLF line endings and a UTF-8 BOM so Excel reads accents correctly. */
export function toCsv(header: string[], rows: Array<Record<string, string | number | null | undefined>>): string {
  const lines = [header.map(quote).join(",")];
  for (const r of rows) lines.push(header.map((h) => quote(r[h] == null ? "" : String(r[h]))).join(","));
  return "﻿" + lines.join("\r\n") + "\r\n";
}
