// Opens a dashboard in headless Chromium the way a person sees it and takes what the report needs: an image of
// every panel (repeated ones included), the row titles, the variables and the data behind table panels.
//
// Grafana 11.3 and later run dashboards on Scenes and expose the dashboard scene as window.__grafanaSceneContext
// (for its own image renderer) together with window.__grafanaRunningQueryCount. Rows are found through that
// scene (isCollapsed in 11 and 12, collapse in 13's layouts), panels through their data-viz-panel-key elements.
import { chromium } from 'playwright-core';

const READY_TIMEOUT = 90000;

export function launchBrowser() {
  // In the container Chromium runs as an unprivileged user without the kernel features its sandbox needs; it
  // only ever loads the customer's own Grafana.
  return chromium.launch({ headless: true, chromiumSandbox: !process.env.REPORTSHIFT_CONTAINER });
}

export function dashboardUrl(grafana, uid, { from, to, tz, vars = {}, kiosk = true } = {}) {
  const u = new URL(`/d/${encodeURIComponent(uid)}`, grafana.url.replace(/\/?$/, '/'));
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
  const context = await browser.newContext({ viewport: { width, height: 1000 }, deviceScaleFactor: scale, locale, colorScheme: 'light' });
  const origin = new URL(grafana.url).origin;
  await context.route('**/*', route => {
    const req = route.request();
    if (new URL(req.url()).origin !== origin) return route.continue();
    return route.continue({ headers: { ...req.headers(), authorization: `Bearer ${grafana.token}` } });
  });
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
  return { context, page };
}

// Runs inside the page: walks the dashboard scene.
function sceneProbe(action) {
  const scene = window.__grafanaSceneContext;
  if (!scene) return { scene: false };
  const all = [];
  const walk = (o, depth) => {
    if (!o || depth > 40) return;
    all.push(o);
    if (typeof o.forEachChild === 'function') o.forEachChild(c => walk(c, depth + 1));
  };
  walk(scene, 0);
  const dataOf = o => {
    for (let p = o, hops = 0; p && hops < 8; p = p.parent, hops++) if (p.state && p.state.$data) return p.state.$data;
    return null;
  };
  const panels = all.filter(o => o.state && typeof o.state.pluginId === 'string' && typeof o.state.key === 'string');
  if (action === 'expand') {
    let n = 0;
    for (const o of all) {
      const s = o.state || {};
      if ((s.isCollapsed === true || s.collapse === true) && typeof o.onCollapseToggle === 'function') { o.onCollapseToggle(); n++; }
    }
    return { scene: true, expanded: n };
  }
  if (action === 'status') {
    const pending = panels.filter(p => {
      const d = dataOf(p);
      const st = d && d.state && d.state.data && d.state.data.state;
      return d && (st === 'Loading' || st === 'NotStarted' || st == null) && document.querySelector(`[data-viz-panel-key="${p.state.key}"]`);
    }).length;
    const vars = ((scene.state.$variables && scene.state.$variables.state.variables) || []).filter(v => v.state.loading).length;
    return {
      scene: true, pending, vars,
      running: window.__grafanaRunningQueryCount || 0,
      dom: document.querySelectorAll('[data-viz-panel-key]').length,
      bars: document.querySelectorAll('[aria-label="Panel loading bar"]').length,
      fonts: document.fonts.status,
      height: Math.ceil(document.documentElement.scrollHeight),
    };
  }
  const variables = ((scene.state.$variables && scene.state.$variables.state.variables) || []).map(v => {
    const s = v.state;
    const list = x => (Array.isArray(x) ? x : x == null ? [] : [x]).map(String);
    return {
      name: s.name, label: s.label || '', type: s.type, hide: s.hide || 0, multi: !!s.isMulti, includeAll: !!s.includeAll,
      options: (s.options || []).map(o => ({ text: String(o.label ?? o.text ?? o.value), value: String(o.value) })),
      value: list(s.value), text: list(s.text),
    };
  });
  const time = scene.state.$timeRange ? { from: String(scene.state.$timeRange.state.from), to: String(scene.state.$timeRange.state.to) } : null;
  const titleOf = key => {
    const el = document.querySelector(`[data-viz-panel-key="${key}"]`);
    const head = el && el.querySelector('[data-testid^="data-testid Panel header "]');
    if (head) return head.getAttribute('data-testid').slice('data-testid Panel header '.length);
    const h = el && el.querySelector('h2');
    return h ? h.textContent.trim() : '';
  };
  const out = {
    scene: true, title: scene.state.title || '', uid: scene.state.uid || '', variables, time,
    panels: panels.map(p => ({ key: p.state.key, type: p.state.pluginId, title: titleOf(p.state.key) || String(p.state.title || '') })),
  };
  if (action !== 'data') return out;
  // Table data as the panel holds it after its transformations; columns the panel hides or renames through
  // field overrides are treated the same way here.
  const hiddenOrRenamed = (panel, name) => {
    const fc = panel.state.fieldConfig || {};
    let hidden = !!(fc.defaults && fc.defaults.custom && fc.defaults.custom.hidden);
    let rename = null;
    for (const o of fc.overrides || []) {
      const m = o.matcher || {};
      let hit = false;
      if (m.id === 'byName') hit = m.options === name;
      else if (m.id === 'byRegexp') { try { hit = new RegExp(m.options).test(name); } catch { hit = false; } }
      if (!hit) continue;
      for (const p of o.properties || []) {
        if (p.id === 'custom.hidden' || p.id === 'custom.hideFrom.viz') hidden = !!(p.value === true || (p.value && p.value.viz));
        if (p.id === 'displayName' && p.value) rename = String(p.value);
      }
    }
    return { hidden, rename };
  };
  out.tables = panels.filter(p => p.state.pluginId === 'table' && document.querySelector(`[data-viz-panel-key="${p.state.key}"]`)).map(p => {
    const d = dataOf(p);
    const series = (d && d.state.data && d.state.data.series) || [];
    return {
      key: p.state.key, title: titleOf(p.state.key) || String(p.state.title || 'Table'),
      // Rows below the panel's edge (a scroll area that overflows) or text cut off with an ellipsis: the PDF then
      // carries the full table as text. Hidden overflow alone is how table cells are laid out, not a sign of loss, and
      // Grafana 13 keeps an empty, invisible grid in each table for measuring rows.
      clipped: [...document.querySelectorAll(`[data-viz-panel-key="${p.state.key}"] *`)].some(n => {
        if (!n.textContent.trim() || !n.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false;
        const cs = getComputedStyle(n);
        if (/auto|scroll/.test(cs.overflowY) && n.scrollHeight > n.clientHeight + 4) return true;
        if (/auto|scroll/.test(cs.overflowX) && n.scrollWidth > n.clientWidth + 4) return true;
        return cs.textOverflow === 'ellipsis' && n.scrollWidth > n.clientWidth + 1;
      }),
      frames: series.map(f => ({
        name: f.name || f.refId || '',
        fields: f.fields.map(x => {
          const base = (x.config && x.config.displayName) || (x.state && x.state.displayName) || x.name;
          const { hidden, rename } = hiddenOrRenamed(p, x.name);
          return { name: rename || base, type: x.type, hidden, values: Array.from(x.values || []).map(v => (v instanceof Date ? v.getTime() : v)) };
        }),
      })),
    };
  });
  return out;
}

async function waitUntilReady(page, { expandRows, viewportWidth }) {
  const deadline = Date.now() + READY_TIMEOUT;
  await page.waitForFunction(() => !!window.__grafanaSceneContext || !!document.querySelector('[data-testid="data-testid Dashboard not found"], .page-not-found'), null, { timeout: 45000 });
  let st = await page.evaluate(sceneProbe, 'status');
  if (!st.scene) throw new Error('Grafana did not open the dashboard: it may not exist, the token may not see it, or this Grafana is older than 11.3.');
  let expandedRounds = 0;
  let stableSince = 0;
  let last = '';
  while (Date.now() < deadline) {
    st = await page.evaluate(sceneProbe, 'status');
    // Lazy-loaded panels only query once they are on screen, so the window grows with the dashboard.
    const want = Math.min(Math.max(st.height + 200, 1000), 16000);
    const vp = page.viewportSize();
    if (want > vp.height) { await page.setViewportSize({ width: viewportWidth, height: want }); stableSince = 0; }
    const busy = st.pending > 0 || st.vars > 0 || st.running > 0 || st.bars > 0 || st.fonts !== 'loaded';
    if (!busy && expandRows && expandedRounds < 4) {
      const { expanded } = await page.evaluate(sceneProbe, 'expand');
      expandedRounds++;
      if (expanded) { stableSince = 0; await page.waitForTimeout(250); continue; }
      expandedRounds = 4;
    }
    const sig = `${st.dom}|${st.height}|${busy}`;
    if (busy || sig !== last) { stableSince = 0; last = sig; }
    else if (!stableSince) stableSince = Date.now();
    else if (Date.now() - stableSince > 700) break;
    await page.waitForTimeout(150);
  }
  if (Date.now() >= deadline) throw new Error('The dashboard did not finish loading within 90 seconds.');
  // Long dashboards: visit every part once so the panels below the window render too.
  const total = await page.evaluate(() => document.documentElement.scrollHeight);
  for (let y = 0; y < total; y += 12000) {
    await page.evaluate(top => window.scrollTo(0, top), y);
    await page.waitForTimeout(100);
  }
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForFunction(() => (window.__grafanaRunningQueryCount || 0) === 0, null, { timeout: 30000 }).catch(() => {});
  await page.waitForTimeout(400); // canvas-drawn panels paint on the next frames
}

// What the window's editor needs: the title, the saved time range and the variables with their options. Panels
// need not finish loading for that, only the variables (query variables load their options from data sources).
export async function inspectDashboard(browser, grafana, uid, { vars = {} } = {}) {
  const { context, page } = await openPage(browser, grafana, { width: 1280, scale: 1 });
  try {
    await page.goto(dashboardUrl(grafana, uid, { vars }), { waitUntil: 'domcontentloaded', timeout: 45000 });
    await page.waitForFunction(() => !!window.__grafanaSceneContext || !!document.querySelector('[data-testid="data-testid Dashboard not found"], .page-not-found'), null, { timeout: 45000 });
    if (!(await page.evaluate(sceneProbe, 'status')).scene) throw new Error('Grafana did not open the dashboard: it may not exist, the token may not see it, or this Grafana is older than 11.3.');
    let quietSince = 0;
    for (const end = Date.now() + 30000; Date.now() < end;) {
      const { vars: loading } = await page.evaluate(sceneProbe, 'status');
      if (loading) quietSince = 0;
      else if (!quietSince) quietSince = Date.now();
      else if (Date.now() - quietSince > 400) break;
      await page.waitForTimeout(100);
    }
    return await page.evaluate(sceneProbe, 'info');
  } finally {
    await context.close();
  }
}

// Everything one PDF needs. Positions are CSS pixels from the top left of the dashboard grid.
export async function captureDashboard(browser, grafana, uid, { from, to, tz, vars = {}, width = 1280, expandRows = true, withData = false, locale } = {}) {
  const { context, page } = await openPage(browser, grafana, { width, locale });
  const warnings = [];
  try {
    await page.goto(dashboardUrl(grafana, uid, { from, to, tz, vars }), { waitUntil: 'domcontentloaded', timeout: 45000 });
    await waitUntilReady(page, { expandRows, viewportWidth: width });
    const info = await page.evaluate(sceneProbe, withData ? 'data' : 'info');
    const layout = await page.evaluate(() => {
      const abs = r => ({ x: r.left + window.scrollX, y: r.top + window.scrollY, w: r.width, h: r.height });
      const panels = [...document.querySelectorAll('[data-viz-panel-key]')]
        .map(el => ({ key: el.getAttribute('data-viz-panel-key'), ...abs(el.getBoundingClientRect()), error: !!el.querySelector('[data-testid*="Panel status error"], [data-testid="data-testid panel-status-error"]') }))
        .filter(p => p.w > 20 && p.h > 20);
      const rows = [...document.querySelectorAll('[data-testid^="data-testid dashboard-row-title"]')]
        .map(el => ({ title: el.textContent.trim(), ...abs(el.getBoundingClientRect()) }))
        .filter(r => r.h > 0);
      return { panels, rows };
    });
    if (!layout.panels.length) throw new Error('The dashboard has no panels to put in a report.');
    const left = Math.min(...layout.panels.map(p => p.x));
    const top = Math.min(...layout.panels.map(p => p.y), ...layout.rows.map(r => r.y));
    const right = Math.max(...layout.panels.map(p => p.x + p.w));
    const byKey = new Map(info.panels.map(p => [p.key, p]));
    const panels = [];
    for (const p of layout.panels) {
      const meta = byKey.get(p.key) || { title: '', type: '' };
      if (p.error) warnings.push(`Panel "${meta.title || p.key}" showed an error.`);
      const png = await page.locator(`[data-viz-panel-key="${p.key}"]`).first().screenshot({ type: 'png', animations: 'disabled', timeout: 30000 });
      panels.push({ key: p.key, title: meta.title, type: meta.type, x: p.x - left, y: p.y - top, w: p.w, h: p.h, png });
    }
    return {
      title: info.title, variables: info.variables, time: info.time,
      gridWidth: right - left,
      rows: layout.rows.map(r => ({ title: r.title, y: r.y - top, h: r.h })),
      panels, tables: info.tables || [], warnings,
    };
  } finally {
    await context.close();
  }
}
