// Opens a dashboard in headless Chromium the way a person sees it and takes what the report needs: an image of
// every panel (repeated ones included), the titles of rows and tabs, the variables and the data behind table panels.
//
// Grafana 11.3 and later run dashboards on Scenes and expose the dashboard scene as window.__grafanaSceneContext
// (for its own image renderer) together with window.__grafanaRunningQueryCount. Rows are found through that
// scene (isCollapsed in 11 and 12, collapse in 13's layouts), panels through their data-viz-panel-key elements.
// Grafana 13's dashboards can have tabs, and only the open tab is on the page: captureRegion opens them in turn.
import { chromium } from 'playwright-core';
import { grafanaClient } from './grafana.mjs';

const READY_TIMEOUT = 90000;
const PICTURE_TIMEOUT = 10000; // for a map tile or an image that a panel loads by itself
const WINDOW_HEIGHT = 1000; // what every dashboard and every tab starts with
const MAX_HEIGHT = 4000; // a panel's picture takes longer the taller the window is
const TAB_TITLE = 40; // the space a tab's title takes above its panels

export function launchBrowser() {
  // In the container Chromium runs as an unprivileged user without the kernel features its sandbox needs; it
  // only ever loads the customer's own Grafana.
  return chromium.launch({ headless: true, chromiumSandbox: !process.env.REPORTSHIFT_CONTAINER });
}

export function dashboardUrl(grafana, uid, { from, to, tz, vars = {}, kiosk = true } = {}) {
  const u = new URL(`d/${encodeURIComponent(uid)}`, grafana.url.replace(/\/?$/, '/'));
  if (grafana.orgId) u.searchParams.set('orgId', String(grafana.orgId));
  if (from != null) u.searchParams.set('from', String(from));
  if (to != null) u.searchParams.set('to', String(to));
  if (tz) u.searchParams.set('timezone', tz);
  u.searchParams.set('theme', 'light');
  for (const [name, value] of Object.entries(vars)) {
    for (const v of Array.isArray(value) ? value : [value]) u.searchParams.append(`var-${name}`, String(v));
  }
  let s = u.toString();
  if (kiosk) s += '&kiosk';
  return s;
}

// The token goes only to Grafana's own origin: requests the dashboard makes elsewhere (map tiles, plugin CDNs)
// never see it.
async function openPage(browser, grafana, { width, scale = 2, locale = 'en-US' }) {
  const context = await browser.newContext({ viewport: { width, height: WINDOW_HEIGHT }, deviceScaleFactor: scale, locale, colorScheme: 'light', ignoreHTTPSErrors: !!grafana.allowInvalidCert });
  const origin = new URL(grafana.url).origin;
  await context.route('**/*', route => {
    const req = route.request();
    if (new URL(req.url()).origin !== origin) return route.continue();
    return route.continue({ headers: { ...req.headers(), authorization: `Bearer ${grafana.token}` } });
  });
  // Map tiles and images come outside Grafana's queries, so no panel tells that it still waits for them.
  const pictures = new Map();
  context.on('request', req => {
    const { origin: from, pathname } = new URL(req.url());
    if (req.resourceType() !== 'eventsource' && !(from === origin && /\/apis?\//.test(pathname))) pictures.set(req, Date.now());
  });
  for (const end of ['requestfinished', 'requestfailed']) context.on(end, req => pictures.delete(req));
  const picturesComing = () => [...pictures.values()].some(since => Date.now() - since < PICTURE_TIMEOUT);
  const page = await context.newPage();
  await page.addInitScript(() => {
    const style = () => {
      const s = document.createElement('style');
      // Kiosk mode's "Powered by" footer floats over the last panels; hover-only panel menus stay hidden.
      s.textContent = '[data-testid="public-dashboard-footer"]{display:none!important}';
      document.documentElement.appendChild(s);
    };
    if (document.documentElement) style(); else document.addEventListener('DOMContentLoaded', style);
  });
  return { context, page, picturesComing };
}

// Runs inside the page: reads the dashboard scene, or changes what it shows. Of a tab bar only the open tab is on the
// page, so every walk through the scene enters that tab alone.
function sceneProbe({ action, bar = null, tab = 0, withData = false }) {
  const scene = window.__grafanaSceneContext;
  if (!scene) return { scene: false };
  const hasTabs = o => !!o.state && Array.isArray(o.state.tabs);
  const isTabBar = o => hasTabs(o) && typeof o.getCurrentTab === 'function' && typeof o.switchToTab === 'function';
  const walk = (o, visit, depth = 0) => {
    if (!o || depth > 60 || visit(o) === false) return;
    if (isTabBar(o)) { walk(o.getCurrentTab(), visit, depth + 1); return; }
    // A repeated tab carries its copies, which its tab bar lists as tabs of their own.
    const copies = (o.state && o.state.repeatedTabs) || [];
    if (typeof o.forEachChild === 'function') o.forEachChild(c => { if (!copies.includes(c)) walk(c, visit, depth + 1); });
  };
  const all = [];
  walk(scene, o => { all.push(o); });
  const variablesOf = o => (o.state && o.state.$variables && o.state.$variables.state.variables) || [];
  const elements = [...document.querySelectorAll('[data-viz-panel-key]')];
  // The panel object that drew an element, taken from React's own record on it. The key alone will not do: in Grafana 13
  // the copies of a repeated row can hold panels with the same key.
  const isPanel = o => !!o && !!o.state && typeof o.state.pluginId === 'string';
  const panelOf = el => {
    let fiber = el[Object.keys(el).find(k => k.startsWith('__reactFiber$'))];
    for (let hops = 0; fiber && hops < 40; fiber = fiber.return, hops++) {
      const model = fiber.memoizedProps && fiber.memoizedProps.model;
      if (isPanel(model)) return model;
    }
    const same = all.filter(o => isPanel(o) && o.state.key === el.getAttribute('data-viz-panel-key'));
    return same.length === 1 ? same[0] : null;
  };
  const dataOf = o => {
    for (let p = o, hops = 0; p && hops < 8; p = p.parent, hops++) if (p.state && p.state.$data) return p.state.$data;
    return null;
  };

  // A dashboard set to refresh itself would go on asking for its data while the report is being taken.
  if (action === 'stopRefresh') {
    for (const o of all) if (o.state && o.state.refresh && typeof o.onIntervalChanged === 'function') o.onIntervalChanged('');
    return { scene: true };
  }
  if (action === 'expand') {
    let n = 0;
    for (const o of all) {
      const s = o.state || {};
      if ((s.isCollapsed === true || s.collapse === true) && typeof o.onCollapseToggle === 'function') { o.onCollapseToggle(); n++; }
    }
    return { scene: true, expanded: n };
  }
  if (action === 'status') {
    const pending = elements.filter(el => {
      // A panel outside the window has not asked for its data yet: it is waited for once it comes into view.
      const at = el.getBoundingClientRect();
      if (at.bottom <= 0 || at.top >= window.innerHeight) return false;
      const d = dataOf(panelOf(el));
      const st = d && d.state.data && d.state.data.state;
      return d && (st === 'Loading' || st === 'NotStarted' || st == null);
    }).length;
    return {
      scene: true, pending, vars: all.flatMap(variablesOf).filter(v => v.state.loading).length,
      running: window.__grafanaRunningQueryCount || 0,
      dom: elements.length,
      tabs: document.querySelectorAll('[role="tab"]').length,
      bars: document.querySelectorAll('[aria-label="Panel loading bar"]').length,
      fonts: document.fonts.status,
      height: Math.ceil(document.documentElement.scrollHeight),
    };
  }
  if (action === 'info') {
    const variables = variablesOf(scene).map(v => {
      const s = v.state;
      const list = x => (Array.isArray(x) ? x : x == null ? [] : [x]).map(String);
      return {
        name: s.name, label: s.label || '', type: s.type, hide: s.hide || 0, multi: !!s.isMulti, includeAll: !!s.includeAll,
        options: (s.options || []).map(o => ({ text: String(o.label ?? o.text ?? o.value), value: String(o.value) })),
        value: list(s.value), text: list(s.text),
      };
    });
    const time = scene.state.$timeRange ? { from: String(scene.state.$timeRange.state.from), to: String(scene.state.$timeRange.state.to) } : null;
    return { scene: true, title: scene.state.title || '', uid: scene.state.uid || '', variables, time };
  }

  // The tab bars met so far stay in the page; outside it they go by their place in this list.
  const bars = (window.__reportshiftTabBars ||= []);
  const tabsOf = o => (typeof o.getTabsIncludingRepeats === 'function' ? o.getTabsIncludingRepeats() : o.state.tabs);
  const buttonOf = t => t && t.containerRef && t.containerRef.current;
  // The element around the open tab's panels. Copies of a repeated row hold tab bars with the same keys, so the search
  // starts at the tab's own button and goes up until it reaches what holds both.
  const contentOf = o => {
    const open = o.getCurrentTab();
    for (let el = buttonOf(open); el; el = el.parentElement) {
      const content = el.querySelector(`[data-dashboard-drop-target-key="${CSS.escape(open.state.key)}"]`);
      if (content) return content;
    }
    return null;
  };
  if (action === 'openTab') {
    const o = bars[bar];
    o.switchToTab(tabsOf(o)[tab]);
    return o.getCurrentTab() === tabsOf(o)[tab];
  }
  if (action === 'tabOpen') return !!contentOf(bars[bar]);

  // action 'region': the panels, row titles and tab bars on the page, of the whole dashboard or of one open tab, without
  // what lies inside the tab bars found there.
  const box = bar == null ? document.documentElement : contentOf(bars[bar]);
  const inner = [];
  let unopened = 0;
  walk(bar == null ? scene : bars[bar].getCurrentTab(), o => {
    if (!hasTabs(o)) return true;
    const content = isTabBar(o) ? contentOf(o) : null;
    if (content) inner.push({ o, el: content.parentElement });
    else if (tabsOf(o).length) unopened++;
    return !isTabBar(o);
  });
  const own = el => box.contains(el) && !inner.some(i => i.el.contains(el));
  const place = el => { const r = el.getBoundingClientRect(); return { x: r.left + window.scrollX, y: r.top + window.scrollY, w: r.width, h: r.height }; };
  const titleOf = el => {
    const head = el.querySelector('[data-testid^="data-testid Panel header "]');
    if (head) return head.getAttribute('data-testid').slice('data-testid Panel header '.length);
    const h = el.querySelector('h2');
    return h ? h.textContent.trim() : '';
  };
  // What a cell shows: the value with its unit and decimals, or the text it is mapped to ("Up" for 1).
  const textOf = (field, value) => {
    if (typeof field.display !== 'function' || (value && typeof value === 'object' && !(value instanceof Date))) return null;
    const { prefix, text, suffix } = field.display(value);
    return `${prefix || ''}${text}${suffix || ''}`;
  };
  // The columns the panel's saved order goes by, as [values, direction]; what has no value counts as the lowest.
  const orderOf = (panel, fields) => ((panel.state.options || {}).sortBy || []).flatMap(({ displayName, desc }) => {
    const field = fields.find(f => f.name === displayName);
    return field ? [[field.values, desc ? -1 : 1]] : [];
  });
  const compare = (a, b) => {
    if (a == null || b == null) return (a != null) - (b != null);
    return typeof a === 'string' && typeof b === 'string' ? a.localeCompare(b, undefined, { sensitivity: 'base' }) : (a > b) - (a < b);
  };
  // A table with the panel's field settings and transformations applied, its rows in the panel's order.
  const tableOf = (panel, el) => {
    const d = dataOf(panel);
    const raw = d && d.state.data;
    const series = (raw && (typeof panel.applyFieldConfig === 'function' ? panel.applyFieldConfig(raw) : raw).series) || [];
    return {
      key: panel.state.key, title: titleOf(el) || String(panel.state.title || 'Table'),
      // Rows below the panel's edge (a scroll area that overflows) or text cut off with an ellipsis: the PDF then
      // carries the full table as text. Hidden overflow alone is how table cells are laid out, not a sign of loss, and
      // Grafana 13 keeps an empty, invisible grid in each table for measuring rows.
      clipped: [...el.querySelectorAll('*')].some(n => {
        if (!n.textContent.trim() || !n.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false;
        const cs = getComputedStyle(n);
        if (/auto|scroll/.test(cs.overflowY) && n.scrollHeight > n.clientHeight + 4) return true;
        if (/auto|scroll/.test(cs.overflowX) && n.scrollWidth > n.clientWidth + 4) return true;
        return cs.textOverflow === 'ellipsis' && n.scrollWidth > n.clientWidth + 1;
      }),
      frames: series.map(f => {
        const fields = f.fields.map(x => {
          const { displayName, custom = {} } = x.config || {};
          const values = Array.from(x.values || []);
          return {
            name: (x.state && x.state.displayName) || displayName || x.name, type: x.type,
            hidden: !!(custom.hidden || (custom.hideFrom && custom.hideFrom.viz)),
            values: values.map(v => (v instanceof Date ? v.getTime() : v)), texts: values.map(v => textOf(x, v)),
          };
        });
        const order = orderOf(panel, fields);
        if (order.length) {
          const rows = Array.from({ length: f.length }, (_, i) => i).sort((a, b) => {
            for (const [values, direction] of order) { const c = compare(values[a], values[b]); if (c) return c * direction; }
            return a - b;
          });
          for (const x of fields) { x.values = rows.map(i => x.values[i]); x.texts = rows.map(i => x.texts[i]); }
        }
        return { name: f.name || f.refId || '', fields };
      }),
    };
  };
  const panels = elements.filter(own).map(el => ({ el, at: place(el) })).filter(({ at }) => at.w > 20 && at.h > 20).map(({ el, at }) => {
    const panel = panelOf(el);
    const type = panel ? panel.state.pluginId : '';
    const mark = (window.__reportshiftMarks = (window.__reportshiftMarks || 0) + 1);
    el.setAttribute('data-reportshift', mark);
    return {
      mark, key: el.getAttribute('data-viz-panel-key'), title: titleOf(el) || (panel ? String(panel.state.title || '') : ''), type, ...at,
      error: !!el.querySelector('[data-testid*="Panel status error"], [data-testid="data-testid panel-status-error"]'),
      table: withData && type === 'table' ? tableOf(panel, el) : null,
    };
  });
  // How many rows something lies in, within this region: the report sets deeper titles smaller.
  const rowAround = el => el && el.closest('.dashboard-row-wrapper');
  const depthOf = el => { let n = 0; for (let w = rowAround(el); w && box.contains(w); w = rowAround(w.parentElement)) n++; return n; };
  const rows = [...document.querySelectorAll('[data-testid^="data-testid dashboard-row-title"]')].filter(own)
    .map(el => ({ title: el.textContent.trim(), depth: Math.max(0, depthOf(el) - 1), ...place(el) }))
    .filter(r => r.h > 0);
  const labelOf = t => {
    const button = buttonOf(t);
    return (button && (button.querySelector('[role="tab"]') || button).textContent.trim()) || String(t.state.title || '');
  };
  // A tab that the dashboard's own rules hide is not in its tab bar, so it stays out of the report too.
  const isShown = t => !(t.state.conditionalRendering && t.state.conditionalRendering.state.result === false);
  return {
    scene: true, panels, rows, unopened,
    bars: inner.map(({ o, el }) => ({
      bar: bars.push(o) - 1, depth: depthOf(el), ...place(el),
      tabs: tabsOf(o).map((t, index) => ({ index, title: labelOf(t), open: t === o.getCurrentTab(), shown: isShown(t) })).filter(t => t.shown),
    })).sort((a, b) => a.y - b.y),
  };
}

// Waits until every panel on the page has its data and its pictures and nothing has changed for 700 ms.
async function waitUntilReady({ page, width, expandRows, picturesComing }) {
  let expandedRounds = expandRows ? 0 : 4;
  const settle = async () => {
    const deadline = Date.now() + READY_TIMEOUT;
    let stableSince = 0;
    let last = '';
    while (Date.now() < deadline) {
      const st = await page.evaluate(sceneProbe, { action: 'status' });
      // Panels below the window query only once they come into view, so the window grows to the dashboard's height. Only
      // an overflowing page counts: a grid set to fill the screen would otherwise grow along with the window.
      const height = page.viewportSize().height;
      if (st.height > height && height < MAX_HEIGHT) { await page.setViewportSize({ width, height: Math.min(st.height, MAX_HEIGHT) }); stableSince = 0; }
      const busy = st.pending > 0 || st.vars > 0 || st.running > 0 || st.bars > 0 || st.fonts !== 'loaded' || picturesComing();
      if (!busy && expandedRounds < 4) {
        const { expanded } = await page.evaluate(sceneProbe, { action: 'expand' });
        expandedRounds = expanded ? expandedRounds + 1 : 4;
        if (expanded) { stableSince = 0; await page.waitForTimeout(250); continue; }
      }
      const sig = `${st.dom}|${st.tabs}|${st.height}|${busy}`;
      if (busy || sig !== last) { stableSince = 0; last = sig; }
      else if (!stableSince) stableSince = Date.now();
      else if (Date.now() - stableSince > 700) return;
      await page.waitForTimeout(150);
    }
    throw new Error('The dashboard did not finish loading within 90 seconds.');
  };
  await settle();
  // A dashboard longer than the largest window: the panels below it load as they are scrolled into view.
  const total = await page.evaluate(() => document.documentElement.scrollHeight);
  if (total > MAX_HEIGHT) {
    for (let y = MAX_HEIGHT / 2; y < total; y += MAX_HEIGHT / 2) {
      await page.evaluate(top => window.scrollTo(0, top), y);
      await page.waitForTimeout(100);
      await settle();
    }
    await page.evaluate(() => window.scrollTo(0, 0));
  }
  await page.waitForTimeout(400); // canvas-drawn panels paint on the next frames
}

async function openDashboard(page, grafana, uid, options) {
  const url = dashboardUrl(grafana, uid, options);
  const answered = () => !!window.__grafanaSceneContext || !!document.querySelector('[data-testid="data-testid Dashboard not found"], .page-not-found');
  // A load that goes wrong, for example because one of Grafana's files did not arrive, gets a second try. So does one
  // that Grafana 11 refuses: for a minute it lists a new dashboard to the token, but does not open it.
  for (const timeout of [30000, 60000]) {
    const refused = page.waitForResponse(r => r.status() === 403 && r.url().includes('/api/dashboards/uid/'), { timeout }).then(() => true, () => false);
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout });
    const opened = page.waitForFunction(answered, null, { timeout, polling: 100 }).then(() => 'opened', () => 'stuck');
    const outcome = await Promise.race([opened, refused.then(yes => (yes ? 'refused' : opened))]);
    if (outcome === 'opened') break;
    if (outcome === 'refused') await grafanaClient(grafana).waitUntilAllowed(uid);
  }
  if ((await page.evaluate(sceneProbe, { action: 'stopRefresh' })).scene) return;
  const shown = await page.evaluate(() => document.body.innerText.replace(/\s+/g, ' ').trim().slice(0, 200));
  throw new Error(`Grafana did not open the dashboard: it may not exist, the token may not see it, or this Grafana is older than 11.3.${shown ? ` The page says: "${shown}"` : ''}`);
}

// What the window's editor needs: the title, the saved time range and the variables with their options. Panels
// need not finish loading for that, only the variables (query variables load their options from data sources).
export async function inspectDashboard(browser, grafana, uid, { vars = {} } = {}) {
  const { context, page } = await openPage(browser, grafana, { width: 1280, scale: 1 });
  try {
    await openDashboard(page, grafana, uid, { vars });
    let quietSince = 0;
    for (const end = Date.now() + 30000; Date.now() < end;) {
      const { vars: loading } = await page.evaluate(sceneProbe, { action: 'status' });
      if (loading) quietSince = 0;
      else if (!quietSince) quietSince = Date.now();
      else if (Date.now() - quietSince > 400) break;
      await page.waitForTimeout(100);
    }
    return await page.evaluate(sceneProbe, { action: 'info' });
  } finally {
    await context.close();
  }
}

async function openTab(ctx, bar, tab) {
  const { page, width } = ctx;
  // Back to the first height: a grid that fills the screen would otherwise fill the window the last tab needed.
  await page.setViewportSize({ width, height: WINDOW_HEIGHT });
  if (!(await page.evaluate(sceneProbe, { action: 'openTab', bar, tab }))) return false;
  await page.waitForFunction(sceneProbe, { action: 'tabOpen', bar }, { timeout: 30000, polling: 100 });
  await waitUntilReady(ctx);
  return true;
}

// Takes one region of the dashboard, the whole of it or an open tab: its own panels first, then the tabs of every tab bar
// in it, one under another in the bar's place. In the result y counts from the region's top and x from the page's edge.
async function captureRegion(ctx, bar = null, level = 0) {
  const { page, warnings } = ctx;
  const region = await page.evaluate(sceneProbe, { action: 'region', bar, withData: ctx.withData });
  if (region.unopened) warnings.push('This dashboard has tabs that ReportShift could not open: only the panels on the page are in the report.');
  const top = Math.min(...[...region.panels, ...region.rows, ...region.bars].map(i => i.y));
  const rows = region.rows.map(r => ({ title: r.title, level: level + r.depth, y: r.y - top, h: r.h }));
  const panels = [];
  for (const { mark, error, ...p } of region.panels) {
    if (error) warnings.push(`Panel "${p.title || p.key}" showed an error.`);
    const png = await page.locator(`[data-reportshift="${mark}"]`).screenshot({ type: 'png', animations: 'disabled', timeout: 30000 });
    panels.push({ ...p, y: p.y - top, png });
  }
  const own = [...rows, ...panels].map(item => ({ item, y: item.y }));
  let shift = 0;
  for (const b of region.bars) {
    const start = b.y - top + shift;
    let y = start;
    let open = b.tabs.find(t => t.open)?.index;
    for (const t of b.tabs) {
      if (t.index !== open && !(await openTab(ctx, b.bar, t.index))) {
        warnings.push(`The tab "${t.title}" is not in the report: Grafana opens another tab with the same title. Rename one of them.`);
        continue;
      }
      open = t.index;
      const inside = await captureRegion(ctx, b.bar, level + b.depth + 1);
      if (!inside.panels.length && !inside.rows.length) continue;
      rows.push({ title: t.title, level: level + b.depth, y, h: TAB_TITLE });
      for (const i of [...inside.rows, ...inside.panels]) i.y += y + TAB_TITLE;
      rows.push(...inside.rows);
      panels.push(...inside.panels);
      y += TAB_TITLE + inside.height;
    }
    // What lies under the bar moves by as much as the tabs together are taller than the one that was open.
    const taller = y - start - b.h;
    for (const o of own) if (o.y > b.y - top) o.item.y += taller;
    shift += taller;
  }
  return { rows, panels, height: Math.max(0, ...[...rows, ...panels].map(i => i.y + i.h)) };
}

// Everything one PDF needs. Positions are CSS pixels from the top left of the dashboard grid.
export async function captureDashboard(browser, grafana, uid, { from, to, tz, vars = {}, width = 1280, expandRows = true, withData = false, locale } = {}) {
  const { context, page, picturesComing } = await openPage(browser, grafana, { width, locale });
  const warnings = [];
  const ctx = { page, width, expandRows, withData, warnings, picturesComing };
  try {
    await openDashboard(page, grafana, uid, { from, to, tz, vars });
    await waitUntilReady(ctx);
    const info = await page.evaluate(sceneProbe, { action: 'info' });
    const { rows, panels } = await captureRegion(ctx);
    if (!panels.length) throw new Error('The dashboard has no panels to put in a report.');
    rows.sort((a, b) => a.y - b.y);
    panels.sort((a, b) => a.y - b.y || a.x - b.x);
    const left = Math.min(...panels.map(p => p.x));
    const right = Math.max(...panels.map(p => p.x + p.w));
    // Copies of a repeated row or tab can hold tables with the same title: the title above tells them apart.
    const tables = panels.filter(p => p.table).map(p => ({ ...p.table, section: rows.findLast(r => r.y <= p.y)?.title }));
    const titles = tables.map(t => t.title);
    return {
      title: info.title, variables: info.variables, time: info.time,
      gridWidth: right - left, rows,
      panels: panels.map(({ table, ...p }) => ({ ...p, x: p.x - left })),
      tables: tables.map(({ section, ...t }) => (section && titles.filter(x => x === t.title).length > 1 ? { ...t, title: `${section} \u00b7 ${t.title}` } : t)),
      warnings,
    };
  } finally {
    await context.close();
  }
}
