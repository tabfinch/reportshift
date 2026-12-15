// ReportShift's window: signs in, then shows Reports, History or Settings according to the part of the address
// after the #, so the browser's Back button and bookmarks work.
import { h, isAbort, put } from './js/dom.js';
import { api, whenSignedOut } from './js/api.js';
import { onOverview } from './js/state.js';
import { renderSetup, renderSignIn } from './js/auth.js';
import { renderReports } from './js/reports.js';
import { renderEditor } from './js/editor.js';
import { renderHistory } from './js/history.js';
import { renderSettings } from './js/settings.js';
import { button, confirmDialog, notice, pageHeader } from './js/ui.js';

const app = document.getElementById('app');
let version = '';
let main = null;
let navLinks = [];
let planLink = null;
let page = null; // the page on screen: { key, controller, guard, onRoute }
let currentHash = '';
let restoring = false;
let flashText = null;

function parseHash() {
  const [path, qs = ''] = location.hash.replace(/^#/, '').split('?');
  const parts = path.split('/').filter(Boolean).map(decodeURIComponent);
  return { parts: parts.length ? parts : ['reports'], query: new URLSearchParams(qs) };
}

function routeOf({ parts, query }) {
  const [top, sub] = parts;
  if (top === 'reports' && !sub) return { key: 'reports', nav: 'reports', title: 'Reports', render: (m, c) => renderReports(m, c) };
  if (top === 'reports' && sub === 'new') return { key: 'editor', nav: 'reports', title: 'New report', render: (m, c) => renderEditor(m, c, { from: query.get('from') }) };
  if (top === 'reports') return { key: 'editor', nav: 'reports', title: 'Report', render: (m, c) => renderEditor(m, c, { id: sub }) };
  if (top === 'history') return { key: 'history', nav: 'history', title: 'History', render: (m, c) => renderHistory(m, c, query) };
  if (top === 'settings') return { key: 'settings', nav: 'settings', title: 'Settings', render: (m, c) => renderSettings(m, c, sub) };
  return {
    key: 'missing', nav: null, title: 'Page not found',
    render: m => put(m, pageHeader('Page not found'), h('p', {}, 'There is nothing at this address. ', h('a', { href: '#/reports' }, 'Go to the reports'))),
  };
}

function markNav(key) {
  for (const a of navLinks) { if (a.dataset.key === key) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); }
}

async function leaveAllowed() {
  if (!page?.guard?.()) return true;
  return confirmDialog({
    title: 'Leave without saving?',
    text: 'Your changes to this report are not saved yet.',
    confirm: 'Leave without saving',
    danger: true,
  });
}

function shell() {
  navLinks = [['reports', 'Reports'], ['history', 'History'], ['settings', 'Settings']].map(([key, label]) => h('a', { href: `#/${key}`, 'data-key': key }, label));
  planLink = h('a', { class: 'plan', href: '#/settings/licence' });
  const signOut = button('Sign out', { kind: 'quiet' });
  signOut.addEventListener('click', async () => {
    if (!(await leaveAllowed())) return;
    try { await api('POST', 'logout'); } catch { /* the session is gone either way */ }
    showSignIn();
  });
  main = h('main', { id: 'main', class: 'main', tabindex: '-1' });
  put(app, 
    h('header', { class: 'topbar' }, h('div', { class: 'topbar-inner' },
      h('a', { class: 'wordmark', href: '#/reports' }, h('img', { src: 'favicon.svg', alt: '', width: '20', height: '20' }), 'ReportShift'),
      h('nav', { class: 'topnav', 'aria-label': 'Main' }, h('ul', {}, navLinks.map(a => h('li', {}, a)))),
      h('div', { class: 'topbar-end' }, planLink, signOut))),
    main);
  app.removeAttribute('aria-busy');
}

async function route() {
  if (restoring) { restoring = false; return; }
  if (!main?.isConnected) return;
  const target = parseHash();
  const r = routeOf(target);
  // A new address on the same page, such as another settings section: the page moves there itself.
  if (page?.key === r.key && page.onRoute?.(target.parts, target.query)) {
    currentHash = location.hash;
    return;
  }
  if (!(await leaveAllowed())) {
    restoring = true;
    location.hash = currentHash;
    return;
  }
  page?.controller.abort();
  const controller = new AbortController();
  page = { key: r.key, controller, guard: null, onRoute: null };
  currentHash = location.hash;
  markNav(r.nav);
  document.title = `${r.title} · ReportShift`;
  const ctx = {
    signal: controller.signal,
    setGuard: fn => { page.guard = fn; },
    flash: text => { flashText = text; },
    takeFlash: () => { const t = flashText; flashText = null; return t; },
  };
  const slow = setTimeout(() => { if (page?.controller === controller) put(main, h('p', { class: 'muted page-loading' }, 'Loading…')); }, 400);
  try {
    const result = await r.render(main, ctx);
    if (controller.signal.aborted) return;
    page.onRoute = result?.onRoute || null;
    const h1 = main.querySelector('h1');
    document.title = `${h1?.textContent || r.title} · ReportShift`;
    // Move focus to the new page unless the page placed it itself (a settings section, for example).
    if (!main.contains(document.activeElement)) h1?.focus({ preventScroll: true });
    if (!main.contains(document.activeElement) || document.activeElement === h1) window.scrollTo(0, 0);
  } catch (e) {
    if (isAbort(e) || e.status === 401 || controller.signal.aborted) return;
    const retry = button('Try again', { onClick: () => { page = null; route(); } });
    put(main, pageHeader('This page could not be loaded'), notice('error', h('p', {}, e.message)), h('p', {}, retry));
  } finally {
    clearTimeout(slow);
  }
}

function showSignIn() {
  page?.controller.abort();
  page = null;
  main = null;
  renderSignIn(app, { version, done: enter });
}

function enter() {
  shell();
  route();
}

async function boot() {
  whenSignedOut(showSignIn);
  onOverview(ov => { if (planLink) planLink.textContent = ov.license.pro ? 'Pro' : 'Free plan'; });
  document.getElementById('skip-link').addEventListener('click', e => { e.preventDefault(); document.getElementById('main')?.focus(); });
  window.addEventListener('hashchange', route);
  window.addEventListener('beforeunload', e => { if (page?.guard?.()) e.preventDefault(); });
  let session;
  try {
    session = await api('GET', 'session');
  } catch (e) {
    put(app, h('main', { class: 'auth', id: 'main' }, h('div', { class: 'auth-column' }, notice('error', h('p', {}, e.message)))));
    app.removeAttribute('aria-busy');
    return;
  }
  version = session.version;
  if (session.setup) renderSetup(app, { version, done: enter });
  else if (!session.authenticated) renderSignIn(app, { version, done: enter });
  else enter();
}

boot();
