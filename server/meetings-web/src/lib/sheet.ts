/** CSV for copy/paste of spreadsheets (RFC 4180 quoting). */
export const toCsv = (rows: string[][]) =>
  rows.map((r) => r.map((c) => (/[",\n]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c)).join(',')).join('\n');

/** Pads ragged rows so every row has as many cells as the widest one. */
export const square = (rows: string[][]) => {
  const w = Math.max(1, ...rows.map((r) => r.length));
  return rows.map((r) => [...r, ...Array(w - r.length).fill('')]);
};
