// Простое чтение и запись CSV: кавычки, переносы внутри ячеек, разделитель «,» или «;».
export function readCsv(text) {
  text = text.replace(/^\uFEFF/, '');
  const first = text.slice(0, text.search(/[\r\n]|$/)).replace(/"[^"]*"/g, '');
  const sep = [',', ';', '\t'].reduce((a, b) => (first.split(b).length > first.split(a).length ? b : a));
  const rows = [];
  let row = [], cell = '', quoted = false;
  const endRow = () => { row.push(cell); cell = ''; if (row.some((c) => c.trim())) rows.push(row); row = []; };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c !== '"') cell += c;
      else if (text[i + 1] === '"') { cell += '"'; i++; } else quoted = false;
    } else if (c === '"' && !cell) quoted = true;
    else if (c === sep) { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; endRow(); }
    else cell += c;
  }
  if (cell || row.length) endRow();
  return { rows, sep };
}
// BOM нужен, чтобы Excel правильно показал русские буквы
export const writeCsv = (rows) => '\uFEFF' + rows.map((r) => r.map((c) => (/[",;\t\r\n]/.test(c = String(c ?? '')) ? `"${c.replace(/"/g, '""')}"` : c)).join(',')).join('\r\n') + '\r\n';
