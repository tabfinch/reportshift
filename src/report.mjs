// Lays a captured dashboard out on PDF pages: a cover with the period, filters and contents, then the panels in
// the dashboard's own arrangement. Panels that sit side by side stay together and no panel is cut by a page break.
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { strings, fill } from './i18n.mjs';
import { formatTime } from './tables.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const MM = 96 / 25.4;
const PAPER = { A4: [210, 297], Letter: [215.9, 279.4] };

const LATIN = 'U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD';
const POLISH = 'U+0104-0107, U+0118-0119, U+0141-0144, U+015A-015B, U+0179-017C';
let fontFaces;
// Inter as static instances, inlined: Chromium prints variable fonts as Type 3 fonts, which are larger and blur
// in some PDF readers.
function fonts() {
  fontFaces ||= [400, 560, 650].flatMap(weight => [['latin', LATIN], ['polish', POLISH]].map(([subset, range]) => {
    const data = readFileSync(join(HERE, '..', 'vendor', 'inter', `inter-${subset}-${weight}.woff`)).toString('base64');
    return `@font-face{font-family:Inter;font-style:normal;font-weight:${weight};src:url(data:font/woff;base64,${data}) format("woff");unicode-range:${range}}`;
  })).join('\n');
  return fontFaces;
}

const esc = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

// The accent is the customer's brand colour. It always draws the cover's bar, but prints the period as text only
// when it reads on white (4.5:1, WCAG AA); a light brand colour leaves the period in ink.
export function readableOnWhite(hex) {
  const channel = i => {
    const v = parseInt(hex.slice(i, i + 2), 16) / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  const luminance = 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
  return 1.05 / (luminance + 0.05) >= 4.5;
}

export function pageSize(paper = 'A4', orientation = 'landscape') {
  const [w, h] = PAPER[paper] || PAPER.A4;
  return orientation === 'portrait' ? { w, h } : { w: h, h: w };
}

// The width to render the dashboard at, so that its text prints at a readable size on the chosen page.
export function renderWidth(paper, orientation) {
  return orientation === 'portrait' ? 1000 : 1280;
}

const PAD = { side: 13 * MM, top: 11 * MM, bottom: 11 * MM };
const HEADER = 34;
const FOOTER = 26;
// A title's space, by its level: a row's or a tab's title, then those of what lies inside it.
const headingSpace = level => (level ? 30 : 38);
const CONTENTS_MAX = 16;
const APPENDIX_ROWS = 5000; // of one table, about 200 pages

// Groups the dashboard into horizontal bands that can be moved to the next page as a whole.
function bands(capture) {
  const items = [
    ...capture.panels.map(p => ({ kind: 'panel', top: p.y, bottom: p.y + p.h, panel: p })),
    ...capture.rows.map(r => ({ kind: 'row', top: r.y, bottom: r.y + Math.max(r.h, 24), title: r.title, level: r.level || 0 })),
  ].sort((a, b) => a.top - b.top || (a.kind === 'row' ? -1 : 1));
  const out = [];
  for (const it of items) {
    const last = out.at(-1);
    if (last && it.kind === 'panel' && last.kind === 'panels' && it.top < last.bottom - 2) {
      last.items.push(it.panel);
      last.bottom = Math.max(last.bottom, it.bottom);
    } else if (it.kind === 'row') {
      out.push(it);
    } else {
      out.push({ kind: 'panels', top: it.top, bottom: it.bottom, items: [it.panel] });
    }
  }
  return out;
}

export function paginate(capture, { paper = 'A4', orientation = 'landscape' } = {}) {
  const size = pageSize(paper, orientation);
  const contentW = size.w * MM - 2 * PAD.side;
  const contentH = size.h * MM - PAD.top - PAD.bottom - HEADER - FOOTER;
  const scale = Math.min(1, contentW / capture.gridWidth);
  const pages = [];
  let page = null;
  let cursor = 0;
  let prevBottom = 0;
  const newPage = () => { page = { blocks: [] }; pages.push(page); cursor = 0; };
  const addHeading = ({ title, level }) => {
    const before = page.blocks.at(-1);
    if (before && !(before.kind === 'heading' && before.level < level)) cursor += 10;
    page.blocks.push({ kind: 'heading', title, level, top: cursor });
    cursor += headingSpace(level);
  };
  // A title never stays alone at the bottom of a page: the title right above what comes next, and the titles that one
  // lies under, go on to the new page with it.
  const breakPage = level => {
    const carried = [];
    while (page.blocks.at(-1)?.kind === 'heading' && page.blocks.at(-1).level < level) {
      carried.unshift(page.blocks.pop());
      level = carried[0].level;
    }
    newPage();
    carried.forEach(addHeading);
  };
  newPage();
  for (const b of bands(capture)) {
    if (b.kind === 'row') {
      if (page.blocks.length && cursor + headingSpace(b.level) + 60 > contentH) breakPage(b.level);
      addHeading(b);
      prevBottom = b.bottom;
      continue;
    }
    const raw = b.bottom - b.top;
    let s = scale;
    let h = raw * s;
    const gap = page.blocks.length && page.blocks.at(-1).kind !== 'heading' ? Math.min(14, Math.max(6, (b.top - prevBottom) * s)) : 0;
    if (page.blocks.length && cursor + gap + h > contentH) breakPage(Infinity);
    if (h > contentH - cursor) { s = (contentH - cursor) / raw; h = raw * s; } // taller than a page: shrink to fit
    const top = cursor + (page.blocks.length && page.blocks.at(-1).kind !== 'heading' ? gap : 0);
    const offsetX = (contentW - capture.gridWidth * s) / 2;
    page.blocks.push({
      kind: 'panels', top, height: h,
      items: b.items.map(p => ({ ...p, left: offsetX + p.x * s, top: top + (p.y - b.top) * s, width: p.w * s, height: p.h * s })),
    });
    cursor = top + h;
    prevBottom = b.bottom;
  }
  return { size, contentW, contentH, pages: pages.filter(p => p.blocks.length) };
}

function contents(layout, t, firstPage) {
  let entries = [];
  layout.pages.forEach((p, i) => {
    for (const b of p.blocks) {
      if (b.kind === 'heading') entries.push({ title: b.title, level: b.level, page: i + firstPage });
    }
  });
  if (!entries.length || layout.pages[0].blocks[0]?.kind !== 'heading') entries.unshift({ title: t.overview, level: 0, page: firstPage });
  if (entries.length < 3) {
    // Few sections: list the panels instead, which says more about what is inside.
    const panels = [];
    const seen = new Set();
    layout.pages.forEach((p, i) => p.blocks.forEach(b => b.kind === 'panels' && b.items.forEach(it => {
      const title = it.title || '';
      if (title && !seen.has(title)) { seen.add(title); panels.push({ title, level: 0, page: i + firstPage }); }
    })));
    if (panels.length) entries = panels;
  }
  // The cover has room for a list this long: the titles inside other titles give way first.
  for (let level = 3; level && entries.length > CONTENTS_MAX; level--) entries = entries.filter(e => e.level < level);
  return entries.length > CONTENTS_MAX ? [...entries.slice(0, CONTENTS_MAX - 1), { title: `+ ${entries.length - CONTENTS_MAX + 1}`, level: 0, page: null }] : entries;
}

// meta: { title, dashboard, folder, period, timeZone, generated, preparedFor, filters: [{label, text}],
//         company, logo (data URL), accent, footer, lang, madeWith }
function cell(v, kind, tz, nf) {
  if (v == null || (typeof v === 'number' && !Number.isFinite(v))) return '';
  if (kind === 'time' && typeof v === 'number') return formatTime(v, tz);
  if (kind === 'number' && typeof v === 'number') return nf.format(v);
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
}

// Full table panels as text, paged in the browser by paginateInPage (a panel shows only the rows that fit). A table with
// more rows than anybody reads on paper is cut, and its title says so.
function appendixHtml(tables, tz, lang) {
  const nf = new Intl.NumberFormat(lang || 'en-US', { maximumFractionDigits: 4 });
  const t = strings(lang);
  const titleOf = ({ title, rows }) => (rows.length > APPENDIX_ROWS ? `${title} · ${fill(t.firstRows, { shown: nf.format(APPENDIX_ROWS), total: nf.format(rows.length) })}` : title);
  const html = ({ title, columns, rows, texts }) => {
    const td = (text, kind) => `<td${kind === 'number' ? ' class="n"' : text.length < 25 ? ' class="s"' : ''}>${esc(text)}</td>`;
    return `<div class="appx" data-title="${esc(titleOf({ title, rows }))}"><table class="data tidy"><thead><tr>${
      columns.map(c => `<th${c.kind === 'number' ? ' class="n"' : ''}>${esc(c.name)}</th>`).join('')}</tr></thead><tbody>${
      rows.slice(0, APPENDIX_ROWS).map((r, n) => `<tr>${r.map((v, i) => td(texts?.[n]?.[i] ?? cell(v, columns[i].kind, tz, nf), columns[i].kind)).join('')}</tr>`).join('')
    }</tbody></table></div>`;
  };
  return `<div id="appendix-src">${tables.map(html).join('')}</div>`;
}

export function reportHtml(capture, meta, { paper = 'A4', orientation = 'landscape', cover = true, appendix = [], tz = 'UTC' } = {}) {
  const t = strings(meta.lang);
  const layout = paginate(capture, { paper, orientation });
  const first = cover ? 2 : 1;
  const total = layout.pages.length + (cover ? 1 : 0);
  const accent = /^#[0-9a-f]{6}$/i.test(meta.accent || '') ? meta.accent : '#2B4C6F';
  const accentText = readableOnWhite(accent) ? accent : '#1A1F26';
  const brand = meta.logo
    ? `<img class="logo" src="${meta.logo}" alt="${esc(meta.company)}">`
    : meta.company ? `<span class="company">${esc(meta.company)}</span>` : '';
  const footer = n => `<footer><span>${esc(meta.footer || (meta.preparedFor ? `${t.preparedFor} ${meta.preparedFor}` : meta.company || ''))}</span>`
    + (meta.madeWith ? `<span class="made">${esc(t.madeWith)}</span>` : '')
    + `<span class="num">${esc(fill(t.page, { n, total }))}</span></footer>`;
  const details = [
    meta.preparedFor ? [t.preparedFor, meta.preparedFor] : null,
    [t.dashboard, meta.folder ? `${meta.folder} / ${meta.dashboard}` : meta.dashboard],
    meta.filters && meta.filters.length ? [t.filters, meta.filters.map(f => `${f.label}: ${f.text}`).join(' · ')] : null,
    [t.timeZone, meta.timeZone],
    [t.generated, meta.generated],
  ].filter(Boolean);
  const coverHtml = cover ? `
  <section class="page cover ${orientation}">
    <div class="band"></div>
    <div class="cover-top">${brand}</div>
    <div class="cover-body">
      <div class="lead">
        <h1>${esc(meta.title)}</h1>
        <p class="period">${esc(meta.period)}</p>
        <dl>${details.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('')}</dl>
      </div>
      <div class="toc">
        <h2>${esc(t.contents)}</h2>
        <ol>${contents(layout, t, first).map(e => `<li${e.level ? ` class="l${Math.min(e.level, 2)}"` : ''}><span>${esc(e.title)}</span><span class="pg">${e.page ?? ''}</span></li>`).join('')}${appendix.length ? `<li data-toc="appendix"><span>${esc(t.tableData)}</span><span class="pg"></span></li>` : ''}</ol>
      </div>
    </div>
    ${footer(1)}
  </section>` : '';
  const pageHeader = `<header><span class="h-title">${esc(meta.title)}<span class="h-period">${esc(meta.period)}</span></span>${meta.logo ? `<img class="h-logo" src="${meta.logo}" alt="">` : meta.company ? `<span class="h-company">${esc(meta.company)}</span>` : ''}</header>`;
  const pagesHtml = layout.pages.map((p, i) => `
  <section class="page">
    ${pageHeader}
    <div class="content">
      ${p.blocks.map(b => b.kind === 'heading'
        ? `<h${b.level ? 4 : 3} class="sec${b.level ? ` l${Math.min(b.level, 2)}` : ''}" style="top:${b.top}px">${esc(b.title)}</h${b.level ? 4 : 3}>`
        : b.items.map(it => `<img class="panel" style="left:${it.left.toFixed(2)}px;top:${it.top.toFixed(2)}px;width:${it.width.toFixed(2)}px;height:${it.height.toFixed(2)}px" src="data:image/png;base64,${it.png.toString('base64')}" alt="${esc(it.title)}">`).join('')).join('')}
    </div>
    ${footer(i + first)}
  </section>`).join('');
  const W = layout.size.w;
  const H = layout.size.h;
  return `<!doctype html><html lang="${esc((meta.lang || 'en-US').slice(0, 2))}"><head><meta charset="utf-8"><title>${esc(meta.title)}</title><style>
${fonts()}
@page{size:${W}mm ${H}mm;margin:0}
*{box-sizing:border-box;margin:0;padding:0}
html,body{background:#fff}
body{font-family:Inter,"Noto Sans","DejaVu Sans",Arial,sans-serif;color:#1A1F26;font-size:11px;line-height:1.45;-webkit-print-color-adjust:exact;print-color-adjust:exact}
.page{position:relative;width:${W}mm;height:${H}mm;padding:${PAD.top}px ${PAD.side}px ${PAD.bottom}px;overflow:hidden;page-break-after:always;break-after:page}
section.page:last-of-type{page-break-after:auto;break-after:auto}
header{height:${HEADER}px;display:flex;align-items:flex-start;justify-content:space-between;border-bottom:1px solid #DCDFE4;padding-top:2px}
.h-title{font-weight:560;font-size:10px;color:#1A1F26}
.h-period{font-weight:400;color:#5B6470;margin-left:10px}
.h-logo{max-height:18px;max-width:140px;object-fit:contain}
.h-company{font-weight:560;font-size:10px;color:#5B6470}
.content{position:relative;overflow:hidden;margin-top:12px;height:calc(100% - ${HEADER + FOOTER + 12}px)}
.content .sec{position:absolute;left:0;right:0;display:flex;align-items:center;gap:12px;font-size:14px;font-weight:650;letter-spacing:-0.005em;color:#1A1F26;height:${headingSpace(0) - 10}px}
.content .sec::after{content:"";flex:1;height:1px;background:#DCDFE4}
.content .sec.l1,.content .sec.l2{font-size:12px;font-weight:560;height:${headingSpace(1) - 10}px}
.content .sec.l1::after,.content .sec.l2::after{content:none}
.content .sec.l2{color:#5B6470}
.content .sec.flow{position:static;margin-bottom:10px}
.panel{position:absolute;display:block}
footer{position:absolute;left:${PAD.side}px;right:${PAD.side}px;bottom:${PAD.bottom - 4}px;height:${FOOTER - 8}px;display:flex;align-items:flex-end;justify-content:space-between;gap:16px;font-size:9px;color:#5B6470}
footer .num{min-width:90px;text-align:right}
.cover{padding-top:0}
.cover .band{height:6px;margin:0 -${PAD.side}px;background:${accent}}
.cover-top{height:96px;display:flex;align-items:center}
.cover-top .logo{max-height:44px;max-width:240px;object-fit:contain}
.cover-top .company{font-size:14px;font-weight:650;color:#1A1F26}
.cover-body{display:grid;grid-template-columns:${orientation === 'portrait' ? '1fr' : '1.45fr 1fr'};gap:${orientation === 'portrait' ? 40 : 64}px;margin-top:${orientation === 'portrait' ? 70 : 36}px}
.cover h1{font-size:${orientation === 'portrait' ? 30 : 34}px;line-height:1.14;font-weight:650;letter-spacing:-0.018em;color:#1A1F26;max-width:640px}
.cover .period{margin-top:14px;font-size:17px;font-weight:560;color:${accentText}}
.cover dl{display:grid;grid-template-columns:auto 1fr;column-gap:22px;row-gap:9px;margin-top:40px;font-size:11.5px}
.cover dt{color:#5B6470}
.cover dd{color:#1A1F26}
.toc h2{font-size:11.5px;font-weight:560;color:#5B6470;padding-bottom:8px;border-bottom:1px solid #DCDFE4}
.toc ol{list-style:none}
.toc li{display:flex;justify-content:space-between;gap:16px;padding:7px 0;border-bottom:1px solid #EEF0F2;font-size:11.5px}
.toc .l1 span:first-child{padding-left:14px}
.toc .l2 span:first-child{padding-left:28px}
.toc .pg{color:#5B6470;min-width:24px;text-align:right;font-variant-numeric:tabular-nums}
.appx-title{font-size:11.5px;font-weight:650;color:#1A1F26;margin:18px 0 6px}
.appx-title:first-child,.sec.flow+.appx-title{margin-top:0}
table.data{width:100%;border-collapse:collapse;font-size:10px;line-height:1.35}
table.data.fixed{table-layout:fixed}
table.data.tidy .n,table.data.tidy .s{white-space:nowrap}
table.data th{font-weight:560;text-align:left;color:#5B6470;border-bottom:1px solid #C9CED5;padding:5px 8px 5px 0}
table.data td{padding:4px 8px 4px 0;border-bottom:1px solid #EEF0F2;vertical-align:top;overflow-wrap:anywhere}
table.data .n{text-align:right;font-variant-numeric:tabular-nums}
table.data .n:not(:last-child){padding-right:20px}
#appendix-src{position:absolute;left:-10000px;top:0;width:${layout.contentW}px}
</style></head><body>${coverHtml}${pagesHtml}${appendix.length ? `<template id="page-tpl"><section class="page">${pageHeader}<div class="content"></div>${footer(0)}</section></template>${appendixHtml(appendix, tz, meta.lang)}` : ''}</body></html>`;
}

// Prints the report HTML in an existing browser.
// Runs in the report page: pours appendix rows into pages until each is full, repeating the column headings, then
// numbers every page.
export function paginateInPage({ pageLabel, continued, tableData }) {
  const src = document.getElementById('appendix-src');
  const tpl = document.getElementById('page-tpl');
  if (src && tpl) {
    let box = null;
    let firstPage = null;
    const open = () => {
      const page = tpl.content.firstElementChild.cloneNode(true);
      document.body.insertBefore(page, tpl);
      box = page.querySelector('.content');
      if (!firstPage) {
        // The contents list "Table data": its first page carries the same heading as the dashboard's sections.
        const heading = document.createElement('h3');
        heading.className = 'sec flow';
        heading.textContent = tableData;
        box.append(heading);
        firstPage = page;
      }
    };
    open();
    const pageHeight = box.clientHeight;
    // The tables lie beside the pages, as wide as a page. Their columns' widths and rows' places are read once and kept on
    // every page, so that a table of thousands of rows is cut into pages without laying it out again for each row.
    const tables = [...src.querySelectorAll('.appx')].map(t => {
      const rows = [...t.querySelectorAll('tbody tr')];
      // Dates, numbers and names stay on one line, unless the table has too many columns for that.
      const table = t.querySelector('table');
      if (table.offsetWidth > src.offsetWidth + 1) table.classList.remove('tidy');
      // A cell that would not fit on a page of its own ends with an ellipsis.
      const tallest = pageHeight - 120;
      for (const row of rows.filter(r => r.offsetHeight > tallest)) {
        for (const td of row.cells) {
          const range = document.createRange();
          range.selectNodeContents(td);
          const { height } = range.getBoundingClientRect();
          if (height > tallest) td.textContent = `${td.textContent.slice(0, Math.floor(td.textContent.length * tallest / height))}…`;
        }
      }
      return {
        title: t.dataset.title, look: `${table.className} fixed`, head: t.querySelector('thead'), rows,
        widths: [...t.querySelectorAll('th')].map(th => th.getBoundingClientRect().width),
        places: rows.map(r => r.getBoundingClientRect()).map(({ top, bottom }) => ({ top, bottom })),
      };
    });
    src.remove();
    const start = ({ title, look, head, widths }, more) => {
      const h = document.createElement('h3');
      h.className = 'appx-title';
      h.textContent = more ? title + ' (' + continued + ')' : title;
      const table = document.createElement('table');
      table.className = look;
      const columns = document.createElement('colgroup');
      for (const w of widths) { const col = document.createElement('col'); col.style.width = w + 'px'; columns.append(col); }
      const body = document.createElement('tbody');
      table.append(columns, head.cloneNode(true), body);
      box.append(h, table);
      return { h, table, body, room: pageHeight - (table.getBoundingClientRect().bottom - box.getBoundingClientRect().top) };
    };
    for (const t of tables) {
      let cur = start(t, false);
      let from = 0;
      t.rows.forEach((row, i) => {
        if (t.places[i].bottom - t.places[from].top > cur.room && (i > from || !i)) {
          // A title and column headings with no row under them move to the next page with the first row.
          if (!i) { cur.h.remove(); cur.table.remove(); }
          open();
          cur = start(t, i > 0);
          from = i;
        }
        cur.body.append(row);
      });
    }
    const toc = document.querySelector('[data-toc="appendix"] .pg');
    if (toc && firstPage) toc.textContent = String([...document.querySelectorAll('.page')].indexOf(firstPage) + 1);
  }
  const pages = [...document.querySelectorAll('.page')];
  pages.forEach((p, i) => { const n = p.querySelector('.num'); if (n) n.textContent = pageLabel.replace('{n}', i + 1).replace('{total}', pages.length); });
  return pages.length;
}

export async function preparePage(page, html, lang) {
  const t = strings(lang);
  await page.route('**/*', route => (route.request().url().startsWith('data:') || route.request().url() === 'about:blank' ? route.continue() : route.abort()));
  await page.setContent(html, { waitUntil: 'load' });
  await page.evaluate(() => document.fonts.ready);
  return page.evaluate(paginateInPage, { pageLabel: t.page, continued: t.continued, tableData: t.tableData });
}

export async function printPdf(browser, html, lang) {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await preparePage(page, html, lang);
    return await page.pdf({ preferCSSPageSize: true, printBackground: true });
  } finally {
    await context.close();
  }
}
