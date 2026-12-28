type Cell = string | number | null | undefined;

/** Quotes where needed, and defuses text a spreadsheet would run as a formula. */
function cell(value: Cell): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "number") return String(value);
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[",\n\r]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

/** The byte-order mark makes Excel read the file as UTF-8. */
export const toCsv = (header: string[], rows: Cell[][]): string => `\uFEFF${[header, ...rows].map((r) => r.map(cell).join(",")).join("\r\n")}\r\n`;
