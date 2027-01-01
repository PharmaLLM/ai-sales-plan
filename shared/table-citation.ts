export function tableCitationAddress(filename: string, text: string, start: number, end: number) {
  const csv = /\.csv$/i.test(filename) && text.startsWith("[[CSV]]\n");
  const workbook = /\.xlsx$/i.test(filename) && text.startsWith('[[工作表 "');
  if ((!csv && !workbook) || !Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end <= start || end > text.length) return [];
  const ranges = new Map<string, { sheet: string; first: string; last: string }>();
  let sheet = csv ? "CSV" : "";
  let offset = 0;
  for (const line of text.split("\n")) {
    if (offset >= end) break;
    const header = workbook && line.match(/^\[\[工作表 "((?:\\.|[^"\\])*)"\]\]$/u);
    if (header) {
      try { sheet = JSON.parse(`"${header[1]}"`); } catch { sheet = ""; }
    } else if (sheet && offset + line.length > start) {
      const cell = line.match(/^\[\[([A-Z]{1,3}[1-9]\d{0,6})\]\] /)?.[1];
      if (cell) {
        const range = ranges.get(sheet);
        if (range) range.last = cell;
        else ranges.set(sheet, { sheet, first: cell, last: cell });
      }
    }
    offset += line.length + 1;
  }
  return [...ranges.values()];
}
