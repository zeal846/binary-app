/**
 * CSV helpers — used by the operator console's downloadable audit-log export.
 *
 * Serialization is RFC-4180-style: fields containing a quote, comma or
 * line-break are quoted, and embedded quotes are doubled. A UTF-8 BOM is
 * prepended so Excel/Google Sheets open the file with correct characters.
 */

/** Escape a single CSV field. */
export function csvField(value: unknown): string {
  const text = value === null || value === undefined ? "" : String(value);
  if (/[",\r\n]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

/** Serialize rows (array of objects) to a CSV string with a header row. */
export function toCsv(
  rows: Array<Record<string, unknown>>,
  columns?: string[],
): string {
  if (rows.length === 0 && (!columns || columns.length === 0)) return "";
  const keys = columns ?? Object.keys(rows[0] ?? {});
  const lines = [keys.map(csvField).join(",")];
  for (const row of rows) {
    lines.push(keys.map((key) => csvField(row[key])).join(","));
  }
  return lines.join("\r\n");
}

/** Trigger a browser download of a CSV string (UTF-8 BOM included). */
export function downloadCsvFile(filename: string, csv: string): void {
  const blob = new Blob(["\uFEFF", csv], {
    type: "text/csv;charset=utf-8;",
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

/** `binary-ai-audit-log-2026-08-18-0115.csv` — safe everywhere, no colons. */
export function csvTimestamp(date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
    `-${pad(date.getHours())}${pad(date.getMinutes())}`
  );
}
