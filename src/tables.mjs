// Table panels to spreadsheet files. A table is { title, columns: [{ name, kind }], rows: [[…]], texts: [[…]] }, where
// kind is time (epoch milliseconds), number, bool or text, and texts are the cells as the panel shows them, for the PDF. Times are written in the report's time zone, as the PDF shows them.
import { zip } from './zip.mjs';
import { partsIn, offsetAt } from './tz.mjs';

const pad = n => String(n).padStart(2, '0');

export function formatTime(ms, tz) {
  const p = partsIn(ms, tz);
  return `${p.year}-${pad(p.month)}-${pad(p.day)} ${pad(p.hour)}:${pad(p.minute)}:${pad(p.second)}`;
}

// ---- CSV ----------------------------------------------------------------------------------------------------
function csvCell(v, sep) {
  const s = String(v);
  return s.includes(sep) || /["\r\n]/.test(s) || /^\s|\s$/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

function plain(v, kind, tz) {
  if (v == null || (typeof v === 'number' && !Number.isFinite(v))) return '';
  if (kind === 'time') return formatTime(v, tz);
  if (kind === 'bool') return v ? 'true' : 'false';
  if (typeof v === 'object') return JSON.stringify(v);
  return v;
}

// Excel runs a text such as =HYPERLINK(…) or -none in a CSV file as a formula, and a ticket's title can come from
// anybody. An apostrophe in front keeps it a text; a dash alone and a negative number stay as they are.
const noFormula = v => (typeof v === 'string' && /^[=+\-@]/.test(v) && !/^-[\d.,]*$/.test(v) ? "'" + v : v);

// UTF-8 with a byte-order mark, so Excel opens accented names correctly on a double click. Semicolon is the
// separator Excel expects in much of Europe.
export function toCsv(table, { tz = 'UTC', separator = ',' } = {}) {
  const cell = v => csvCell(noFormula(v), separator);
  const lines = [table.columns.map(c => cell(c.name)).join(separator)];
  for (const row of table.rows) lines.push(row.map((v, i) => cell(plain(v, table.columns[i].kind, tz))).join(separator));
  return '﻿' + lines.join('\r\n') + '\r\n';
}

// ---- XLSX ---------------------------------------------------------------------------------------------------
const xml = s => String(s)
  .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f￾￿]/g, '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function colName(i) {
  let s = '';
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}

// Sheet names: at most 31 characters, none of []:*?/\ and unique within the workbook.
export function sheetNames(titles) {
  const used = new Set();
  return titles.map(t => {
    const base = (String(t || 'Table').replace(/[[\]:*?/\\]/g, ' ').replace(/\s+/g, ' ').trim() || 'Table').slice(0, 31);
    let name = base;
    for (let n = 2; used.has(name.toLowerCase()); n++) name = base.slice(0, 31 - String(n).length - 1) + ' ' + n;
    used.add(name.toLowerCase());
    return name;
  });
}

function sheetXml(table, tz) {
  const widths = table.columns.map(c => Math.min(60, Math.max(8, c.name.length + 2)));
  const rows = [];
  rows.push(`<row r="1">${table.columns.map((c, i) => `<c r="${colName(i)}1" t="inlineStr" s="1"><is><t xml:space="preserve">${xml(c.name)}</t></is></c>`).join('')}</row>`);
  table.rows.forEach((row, ri) => {
    const r = ri + 2;
    const cells = row.map((v, i) => {
      const ref = colName(i) + r;
      const kind = table.columns[i].kind;
      if (v == null || (typeof v === 'number' && !Number.isFinite(v))) return '';
      if (kind === 'time' && typeof v === 'number') {
        widths[i] = Math.max(widths[i], 20);
        return `<c r="${ref}" s="2"><v>${(v + offsetAt(v, tz)) / 864e5 + 25569}</v></c>`;
      }
      if (kind === 'number' && typeof v === 'number') return `<c r="${ref}"><v>${v}</v></c>`;
      if (kind === 'bool' && typeof v === 'boolean') return `<c r="${ref}" t="b"><v>${v ? 1 : 0}</v></c>`;
      const s = typeof v === 'object' ? JSON.stringify(v) : String(v);
      widths[i] = Math.min(60, Math.max(widths[i], s.length + 2));
      return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${xml(s)}</t></is></c>`;
    }).join('');
    rows.push(`<row r="${r}">${cells}</row>`);
  });
  const last = colName(Math.max(0, table.columns.length - 1)) + (table.rows.length + 1);
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
    + '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
    + `<dimension ref="A1:${last}"/>`
    + '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>'
    + '<sheetFormatPr defaultRowHeight="15"/>'
    + `<cols>${widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols>`
    + `<sheetData>${rows.join('')}</sheetData>`
    + (table.columns.length ? `<autoFilter ref="A1:${last}"/>` : '')
    + '</worksheet>';
}

const STYLES = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
  + '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
  + '<numFmts count="1"><numFmt numFmtId="164" formatCode="yyyy-mm-dd hh:mm:ss"/></numFmts>'
  + '<fonts count="2"><font><sz val="11"/><name val="Calibri"/><family val="2"/></font><font><b/><sz val="11"/><name val="Calibri"/><family val="2"/></font></fonts>'
  + '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>'
  + '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>'
  + '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'
  + '<cellXfs count="3"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>'
  + '<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>'
  + '<xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs>'
  + '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>'
  + '</styleSheet>';

// One workbook, one sheet per table, with a frozen header row and filters on it.
export function toXlsx(tables, { tz = 'UTC', title = '' } = {}) {
  const names = sheetNames(tables.map(t => t.title));
  const files = [
    {
      name: '[Content_Types].xml',
      data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
        + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>'
        + '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
        + '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>'
        + '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>'
        + tables.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')
        + '</Types>',
    },
    {
      name: '_rels/.rels',
      data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>'
        + '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>'
        + '</Relationships>',
    },
    {
      name: 'docProps/core.xml',
      data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">'
        + `<dc:title>${xml(title)}</dc:title><dc:creator>ReportShift</dc:creator>`
        + `<dcterms:created xsi:type="dcterms:W3CDTF">${new Date().toISOString().replace(/\.\d+Z$/, 'Z')}</dcterms:created>`
        + '</cp:coreProperties>',
    },
    {
      name: 'xl/workbook.xml',
      data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
        + `<sheets>${names.map((n, i) => `<sheet name="${xml(n)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets>`
        + `<definedNames>${tables.map((t, i) => t.columns.length ? `<definedName name="_xlnm._FilterDatabase" localSheetId="${i}" hidden="1">'${xml(names[i].replace(/'/g, "''"))}'!$A$1:$${colName(t.columns.length - 1)}$${t.rows.length + 1}</definedName>` : '').join('')}</definedNames>`
        + '</workbook>',
    },
    {
      name: 'xl/_rels/workbook.xml.rels',
      data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        + tables.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')
        + `<Relationship Id="rId${tables.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>`
        + '</Relationships>',
    },
    { name: 'xl/styles.xml', data: STYLES },
    ...tables.map((t, i) => ({ name: `xl/worksheets/sheet${i + 1}.xml`, data: sheetXml(t, tz) })),
  ];
  return zip(files);
}

// Data frames read from a Grafana panel to tables: one per frame, hidden columns left out, header names as the
// panel shows them.
export function framesToTables(panel) {
  const frames = panel.frames || [];
  return frames.filter(f => f.fields.length).map((f, i) => {
    const cols = f.fields.filter(x => !x.hidden);
    const n = Math.max(0, ...cols.map(c => c.values.length));
    const each = list => Array.from({ length: n }, (_, r) => cols.map(c => c[list]?.[r] ?? null));
    return {
      title: frames.length > 1 ? `${panel.title} (${f.name || i + 1})` : panel.title,
      columns: cols.map(c => ({ name: c.name, kind: c.type === 'time' ? 'time' : c.type === 'number' ? 'number' : c.type === 'boolean' ? 'bool' : 'text' })),
      rows: each('values'), texts: each('texts'),
    };
  });
}
