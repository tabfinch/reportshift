// Creating and editing a report: dashboard and filters, period, recipients (one PDF per value when split), e-mail
// text, files and layout, schedule. The server checks everything when saving; its messages appear next to the
// fields they concern and in a list beside the Save button.
import { h, nextId, debounce, isAbort, put } from './dom.js';
import { api } from './api.js';
import { loadOverview, isPro, proOffer, freeSends, freeTestValues, mailReady } from './state.js';
import { PERIOD_GROUPS, PERIOD_LABELS, dateTime, zoneCity, plural, addresses } from './format.js';
import { field, input, select, choiceGroup, button, once, notice, progress, announce } from './ui.js';
import { askTestAddress, sendAndFollow, runOutcome, SLOW_SEND } from './sending.js';
import { openPreview } from './preview.js';

const DAYS = [[1, 'Mon', 'Monday'], [2, 'Tue', 'Tuesday'], [3, 'Wed', 'Wednesday'], [4, 'Thu', 'Thursday'], [5, 'Fri', 'Friday'], [6, 'Sat', 'Saturday'], [7, 'Sun', 'Sunday']];
const FREQUENCIES = [['hourly', 'Every hour'], ['daily', 'Every day'], ['weekdays', 'Monday to Friday'], ['weekly', 'On chosen days of the week'], ['monthly', 'Once a month']];
// While a new report's period is untouched, it follows the frequency: a monthly report covers the previous month.
const PERIOD_FOR = { hourly: 'last24h', daily: 'yesterday', weekdays: 'yesterday', weekly: 'prevweek', monthly: 'prevmonth' };
const NOT_SHOWN = new Set(['constant', 'adhoc', 'groupby']);
const ALL = '$__all';

// Which part of the form each of the server's validation messages is about.
const ERROR_TARGETS = [
  [/^Give the report a name/, 'name'],
  [/^Choose a dashboard/, 'dashboard'],
  [/^Choose the period|^Period:/, 'period'],
  [/^Check these addresses|^Add at least one recipient|^Add recipients for at least one value/, 'recipients'],
  [/^Attach the PDF/, 'files'],
  [/^Choose how often|^Choose the minute|^Enter the time|^Pick at least one day|^Pick the day|^Choose a time zone/, 'schedule'],
];

function blank(ov) {
  return {
    name: '', enabled: true, dashboard: null,
    range: { preset: 'prevweek', from: 'now-7d', to: 'now' },
    vars: {}, split: null, to: '', cc: '', subject: '', message: '',
    attach: { pdf: true, data: 'none' },
    layout: { paper: 'A4', orientation: 'landscape', cover: true, expandRows: true, appendix: true },
    lang: null,
    when: { freq: 'weekly', days: [1], at: '08:00', minute: 0, monthDay: 1, tz: ov.settings.defaults.tz },
  };
}

function fromSchedule(sc, ov) {
  const b = blank(ov);
  const when = Object.fromEntries(Object.entries(sc.when || {}).filter(([, v]) => v != null));
  return {
    name: sc.name, enabled: sc.enabled, dashboard: sc.dashboard ? { ...sc.dashboard } : null,
    range: { ...b.range, ...sc.range, from: sc.range?.from || b.range.from, to: sc.range?.to || b.range.to },
    vars: structuredClone(sc.vars || {}), split: sc.split ? structuredClone(sc.split) : null,
    to: sc.to || '', cc: sc.cc || '', subject: sc.subject || '', message: sc.message || '',
    attach: { ...b.attach, ...sc.attach }, layout: { ...b.layout, ...sc.layout }, lang: sc.lang || null,
    when: { ...b.when, ...when },
  };
}

function normalizeTime(s) {
  const m = /^\s*(\d{1,2})(?:[:.h ]?(\d{2}))?\s*$/.exec(s);
  if (!m || Number(m[1]) > 23 || Number(m[2] || 0) > 59) return s.trim();
  return `${m[1].padStart(2, '0')}:${(m[2] || '00')}`;
}

const options = v => (v?.options || []).filter(o => o.value !== ALL);

export async function renderEditor(main, ctx, { id, from }) {
  const ov = await loadOverview({ signal: ctx.signal });
  const existing = id ? ov.schedules.find(s => s.id === id) : null;
  if (id && !existing) {
    put(main, 
      h('div', { class: 'page-head' }, h('div', { class: 'page-title' }, h('a', { class: 'crumb', href: '#/reports' }, 'Reports'), h('h1', { tabindex: '-1' }, 'Report not found'))),
      notice('error', h('p', {}, 'This report no longer exists. It may have been deleted in another window.')));
    return;
  }
  const copyOf = !id && from ? ov.schedules.find(s => s.id === from) : null;
  const draft = existing ? fromSchedule(existing, ov) : copyOf ? { ...fromSchedule(copyOf, ov), name: `${copyOf.name} (copy)` } : blank(ov);
  let reportId = existing?.id || null;
  let periodChosen = !!(existing || copyOf);
  let touched = false;
  let dash = null; // the dashboard as Grafana shows it now: variables with their options, saved time range
  let dashState = draft.dashboard ? 'loading' : 'none';
  let dashError = '';
  let whenText = existing?.describe || '';
  let periodText = '';
  let splitStash = null; // the split settings while "everyone gets the same report" is chosen

  const pro = isPro();
  const defaults = ov.settings.defaults;
  const langName = code => ov.languages[code] || code;

  // ---- payload ------------------------------------------------------------------------------------------------
  function whenPayload(w) {
    const out = { freq: w.freq, tz: w.tz };
    if (w.freq === 'hourly') out.minute = Number(w.minute);
    else out.at = w.at;
    if (w.freq === 'weekly') out.days = [...w.days].sort();
    if (w.freq === 'monthly') out.monthDay = w.monthDay;
    return out;
  }

  function payload() {
    return {
      name: draft.name.trim(), enabled: draft.enabled,
      dashboard: draft.dashboard,
      range: draft.range.preset === 'custom' ? { ...draft.range } : { preset: draft.range.preset },
      vars: draft.vars,
      split: draft.split ? { variable: draft.split.variable, fallback: draft.split.fallback, entries: draft.split.entries } : null,
      to: draft.to, cc: draft.cc, subject: draft.subject, message: draft.message,
      attach: draft.attach, layout: draft.layout, lang: draft.lang, when: whenPayload(draft.when),
    };
  }
  const snapshot = () => JSON.stringify(payload());
  let saved = snapshot();
  const dirty = () => touched && snapshot() !== saved;
  ctx.setGuard(dirty);

  // ---- the dashboard's variables ------------------------------------------------------------------------------
  const shownVars = () => (dash?.variables || []).filter(v => v.hide !== 2 && !NOT_SHOWN.has(v.type));
  const splittable = () => shownVars().filter(v => v.type !== 'textbox' && options(v).length);
  const varLabel = name => { const v = (dash?.variables || []).find(x => x.name === name); return v ? v.label || v.name : name; };

  async function loadDashboard(fresh) {
    const uid = draft.dashboard.uid;
    dashState = 'loading';
    dash = null;
    renderFilters();
    renderRecipients();
    try {
      const d = await api('GET', `dashboards/${encodeURIComponent(uid)}`, undefined, { signal: ctx.signal });
      if (draft.dashboard?.uid !== uid) return;
      dash = d;
      dashState = 'ready';
      if (fresh) {
        draft.dashboard = { ...draft.dashboard, title: d.title, time: d.time };
        // A new choice starts from the values the dashboard opens with.
        draft.vars = Object.fromEntries(shownVars().filter(v => draft.split?.variable !== v.name).map(v => [v.name, v.value.length ? v.value : [options(v)[0]?.value ?? '']]));
        if (draft.split && !splittable().some(v => v.name === draft.split.variable)) draft.split = null;
      }
    } catch (e) {
      if (isAbort(e)) return;
      dashState = 'error';
      dashError = e.message;
    }
    if (!touched) saved = snapshot();
    renderFilters();
    renderRecipients();
    changed();
  }

  // ---- sections -----------------------------------------------------------------------------------------------
  function section(key, title, intro, ...content) {
    const headId = nextId('sec');
    return h('section', { class: 'form-section', 'aria-labelledby': headId, 'data-section': key },
      h('div', { class: 'form-section-head' }, h('h2', { id: headId }, title), intro ? h('p', { class: 'muted' }, intro) : null),
      h('div', { class: 'form-section-body' }, ...content));
  }

  // Report name
  const nameInput = input({ value: draft.name, maxlength: '120', autocomplete: 'off' });
  nameInput.addEventListener('input', () => { draft.name = nameInput.value; changed(); });
  const nameField = field({ label: 'Name', control: nameInput, help: 'Used in the e-mail subject and on the PDF’s cover.' });

  // Dashboard picker: a combobox over Grafana's dashboard search
  const picker = dashboardPicker();
  const filtersBox = h('div', { class: 'filters-box' });
  let filtersProgress = null;

  function renderFilters() {
    filtersProgress?.stop();
    filtersProgress = null;
    if (!draft.dashboard) return put(filtersBox);
    const head = h('div', { class: 'subhead' }, h('h3', {}, 'Filters'), h('p', { class: 'muted' }, 'The values of the dashboard’s variables in this report, as you would pick them at the top of the dashboard.'));
    if (dashState === 'loading') {
      filtersProgress = progress('Reading the dashboard’s variables from Grafana');
      return put(filtersBox, head, filtersProgress.el);
    }
    if (dashState === 'error') {
      return put(filtersBox, head, notice('error', h('p', {}, dashError), h('p', {}, button('Try again', { onClick: () => loadDashboard(false) }))));
    }
    const vars = shownVars();
    put(filtersBox, head, vars.length
      ? h('div', { class: 'filters' }, vars.map(variableControl))
      : h('p', { class: 'muted' }, 'This dashboard has no variables to set.'));
  }

  function variableControl(v) {
    const label = v.label || v.name;
    if (draft.split?.variable === v.name) {
      return h('div', { class: 'field' }, h('p', { class: 'label' }, label), h('p', { class: 'muted value-note' }, 'One report per value, set under Recipients.'));
    }
    const current = draft.vars[v.name] ?? v.value;
    const set = values => { draft.vars[v.name] = values; changed(); };
    if (v.type === 'textbox') {
      const inp = input({ value: current[0] ?? '' });
      inp.addEventListener('input', () => set([inp.value]));
      return field({ label, control: inp }).el;
    }
    const opts = options(v);
    if (!v.multi) {
      const list = [...(v.includeAll ? [[ALL, 'All']] : []), ...opts.map(o => [o.value, o.text])];
      if (current[0] != null && !list.some(([x]) => x === current[0])) list.push([current[0], `${current[0]} (not offered now)`]);
      const sel = select(list, current[0] ?? list[0]?.[0]);
      sel.addEventListener('change', () => set([sel.value]));
      return field({ label, control: sel }).el;
    }
    return multiControl(v, label, opts, current, set);
  }

  function multiControl(v, label, opts, current, set) {
    const chosen = new Set(current);
    const allBox = v.includeAll ? h('input', { type: 'checkbox', checked: chosen.has(ALL) }) : null;
    const boxes = opts.map(o => h('input', { type: 'checkbox', value: o.value, checked: chosen.has(o.value) && !chosen.has(ALL) }));
    const sync = () => set(allBox?.checked ? [ALL] : boxes.filter(b => b.checked).map(b => b.value));
    // Like Grafana's own picker: All and single values exclude each other, and something always stays chosen.
    allBox?.addEventListener('change', () => {
      if (allBox.checked) boxes.forEach(b => { b.checked = false; });
      else if (!boxes.some(b => b.checked)) allBox.checked = true;
      sync();
    });
    for (const b of boxes) {
      b.addEventListener('change', () => {
        if (b.checked && allBox) allBox.checked = false;
        if (!boxes.some(x => x.checked)) { if (allBox) allBox.checked = true; else b.checked = true; }
        sync();
      });
    }
    const items = boxes.map((b, i) => h('label', { class: 'choice' }, b, h('span', {}, opts[i].text)));
    let filter = null;
    if (opts.length > 12) {
      filter = input({ type: 'search', 'aria-label': `Filter the ${label} values`, placeholder: 'Filter values' });
      filter.addEventListener('input', () => {
        const q = filter.value.trim().toLowerCase();
        items.forEach(it => { it.hidden = !!q && !it.textContent.toLowerCase().includes(q); });
      });
    }
    return h('fieldset', { class: 'fieldset' }, h('legend', { class: 'label' }, label), filter,
      h('div', { class: ['checklist', opts.length > 8 && 'checklist-scroll'] }, allBox ? h('label', { class: 'choice' }, allBox, h('span', {}, 'All')) : null, items));
  }

  function dashboardPicker() {
    const listId = nextId('dashboards');
    const search = input({ role: 'combobox', 'aria-expanded': 'false', 'aria-controls': listId, 'aria-autocomplete': 'list', autocomplete: 'off', spellcheck: 'false', placeholder: 'Search by title or folder' });
    const listbox = h('ul', { class: 'listbox', role: 'listbox', id: listId, hidden: true, 'aria-label': 'Dashboards' });
    const status = h('p', { class: 'help', 'aria-live': 'polite' });
    const f = field({ label: 'Dashboard', control: h('div', { class: 'combo' }, search, listbox) });
    f.el.append(status);
    const chosen = h('div', { class: 'chosen' });
    const wrap = h('div', {}, chosen, f.el);
    let results = [];
    let active = -1;
    let seq = 0;
    let changing = !draft.dashboard;

    function render() {
      chosen.hidden = changing || !draft.dashboard;
      f.el.hidden = !changing;
      if (draft.dashboard) {
        put(chosen, 
          h('p', { class: 'label' }, 'Dashboard'),
          h('div', { class: 'chosen-row' },
            h('p', { class: 'chosen-name' }, draft.dashboard.folder ? h('span', { class: 'muted' }, `${draft.dashboard.folder} / `) : null, draft.dashboard.title),
            button('Change', { kind: 'quiet', 'aria-label': 'Change dashboard', onClick: () => { changing = true; render(); search.focus(); } })));
      }
    }
    function open(show) {
      listbox.hidden = !show;
      search.setAttribute('aria-expanded', String(show));
      if (!show) search.removeAttribute('aria-activedescendant');
    }
    function paint() {
      put(listbox, ...results.map((d, i) => h('li', {
        role: 'option', id: `${listId}-${i}`, class: ['option', i === active && 'active'], 'aria-selected': String(i === active),
        onmousedown: e => e.preventDefault(), onclick: () => choose(d),
      }, h('span', { class: 'option-title' }, d.title), d.folder ? h('span', { class: 'option-meta' }, d.folder) : null)));
      if (active >= 0) {
        search.setAttribute('aria-activedescendant', `${listId}-${active}`);
        listbox.children[active]?.scrollIntoView({ block: 'nearest' });
      } else search.removeAttribute('aria-activedescendant');
      open(results.length > 0);
    }
    async function find(q) {
      const mine = ++seq;
      status.textContent = 'Searching Grafana…';
      try {
        const found = await api('GET', `dashboards?q=${encodeURIComponent(q)}`, undefined, { signal: ctx.signal });
        if (mine !== seq) return;
        results = found;
        active = found.length ? 0 : -1;
        paint();
        status.textContent = found.length ? `${plural(found.length, 'dashboard')} found.` : q ? 'No dashboard matches. Grafana searches titles.' : 'Grafana has no dashboards this token can see.';
      } catch (e) {
        if (isAbort(e) || mine !== seq) return;
        results = [];
        paint();
        put(status, e.message, ' ', h('a', { href: '#/settings/grafana' }, 'Grafana settings'));
      }
    }
    const findLater = debounce(q => find(q), 200);
    function choose(d) {
      const same = draft.dashboard?.uid === d.uid;
      draft.dashboard = { uid: d.uid, title: d.title, folder: d.folder, time: same ? draft.dashboard.time : null };
      touched = true;
      changing = false;
      open(false);
      search.value = '';
      f.setError('');
      render();
      chosen.querySelector('button')?.focus();
      announce(`Chose ${d.title}.`);
      if (!same || dashState !== 'ready') loadDashboard(!same);
      changed();
    }
    search.addEventListener('focus', () => { if (!results.length) find(search.value.trim()); else paint(); });
    search.addEventListener('input', () => findLater(search.value.trim()));
    search.addEventListener('blur', () => open(false));
    search.addEventListener('keydown', e => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        if (!results.length) return;
        active = listbox.hidden ? Math.max(active, 0) : (active + (e.key === 'ArrowDown' ? 1 : -1) + results.length) % results.length;
        paint();
      } else if (e.key === 'Enter') {
        e.preventDefault();
        if (!listbox.hidden && results[active]) choose(results[active]);
      } else if (e.key === 'Escape') {
        if (!listbox.hidden) { e.preventDefault(); open(false); } else if (draft.dashboard) { e.preventDefault(); changing = false; render(); chosen.querySelector('button')?.focus(); }
      }
    });
    render();
    return {
      el: wrap,
      setError(m) { if (m && !changing) { changing = true; render(); } f.setError(m); },
      focus() { if (!changing) { changing = true; render(); } search.focus(); },
    };
  }

  // Period
  const periodOptions = [
    ...PERIOD_GROUPS.map(([group, items]) => ({ group, options: Object.entries(items).filter(([k]) => ov.presets.includes(k)) })),
    { group: 'Other', options: [['dashboard', PERIOD_LABELS.dashboard], ['custom', PERIOD_LABELS.custom]] },
  ];
  const presetSelect = select(periodOptions, draft.range.preset);
  const periodField = field({ label: 'Period', control: presetSelect, hideLabel: true });
  const fromInput = input({ value: draft.range.from, spellcheck: 'false', autocomplete: 'off' });
  const toInput = input({ value: draft.range.to, spellcheck: 'false', autocomplete: 'off' });
  const customBox = h('div', { class: 'row-fields' }, field({ label: 'From', control: fromInput }).el, field({ label: 'To', control: toInput }).el);
  const customHelp = h('p', { class: 'help' }, 'Grafana time expressions, for example now-1M/M to now-1M/M for the previous month, or a date such as 2026-11-01.');
  const customWrap = h('div', { class: 'custom-range' }, customBox, customHelp);
  const periodLine = h('p', { class: 'live-line', 'aria-live': 'polite' });
  presetSelect.addEventListener('change', () => { draft.range.preset = presetSelect.value; periodChosen = true; customWrap.hidden = draft.range.preset !== 'custom'; changed(); });
  fromInput.addEventListener('input', () => { draft.range.from = fromInput.value.trim(); changed(); });
  toInput.addEventListener('input', () => { draft.range.to = toInput.value.trim(); changed(); });
  customWrap.hidden = draft.range.preset !== 'custom';

  const refreshPeriod = debounce(async () => {
    if (draft.range.preset === 'custom' && (!draft.range.from || !draft.range.to)) { periodText = ''; put(periodLine); return; }
    try {
      const r = await api('POST', 'period', { range: payload().range, tz: draft.when.tz, lang: draft.lang || defaults.lang, dashboardTime: dash?.time || draft.dashboard?.time }, { signal: ctx.signal });
      periodText = r.error ? '' : r.text;
      periodLine.className = r.error ? 'live-line live-line-error' : 'live-line';
      put(periodLine, r.error ? `This range does not work: ${r.error}.` : h('span', {}, 'If it ran now: ', h('strong', {}, r.text)));
      updateExample();
      updateSummary();
    } catch (e) {
      if (!isAbort(e)) periodLine.textContent = e.message;
    }
  }, 250);

  // Recipients
  const recipientsBox = h('div', { class: 'stack' });
  const toInput2 = input({ value: draft.to, autocomplete: 'off', spellcheck: 'false' });
  toInput2.addEventListener('input', () => { draft.to = toInput2.value; changed(); });
  const ccInput = input({ value: draft.cc, autocomplete: 'off', spellcheck: 'false' });
  ccInput.addEventListener('input', () => { draft.cc = ccInput.value; changed(); });
  const ccField = field({ label: 'Cc', control: ccInput, optional: true, help: ' ' });
  let recipientsTarget = null; // what a recipients error points at

  function renderRecipients() {
    const mode = choiceGroup({
      legend: 'Who gets what', name: 'split-mode', inline: false,
      options: [
        ['same', 'Everyone gets the same report'],
        ['split', 'One report per value of a variable', ' Each value, for example each client, gets its own PDF with only its data.'],
      ],
      value: draft.split ? 'split' : 'same',
      onChange: v => {
        if (v === 'split') draft.split = splitStash || startSplit();
        else { splitStash = draft.split; draft.split = null; }
        renderRecipients();
        renderFilters();
        changed();
        recipientsBox.querySelector('input[name="split-mode"]:checked')?.focus();
      },
    });
    const parts = [mode.el];
    if (!pro && draft.split) parts.push(notice('info', h('p', {}, `Sending one PDF per value to these people needs ReportShift Pro. On the free plan you can save this report, open every PDF with Preview PDF and send a test of up to ${freeTestValues()} values to yourself. `, proOffer())));
    if (draft.split) parts.push(splitBlock());
    else {
      const toField = field({ label: 'To', control: toInput2, help: 'Separate addresses with commas.' });
      recipientsTarget = toField;
      parts.push(toField.el);
    }
    ccField.help.textContent = draft.split ? 'Gets a copy of every value’s e-mail.' : 'Gets the same e-mail.';
    parts.push(ccField.el);
    put(recipientsBox, ...parts);
  }

  function startSplit() {
    const v = splittable().find(x => !x.multi) || splittable()[0];
    return { variable: v?.name || '', fallback: 'skip', entries: v ? options(v).map(o => ({ value: o.value, text: o.text, to: '', enabled: true })) : [] };
  }

  function splitBlock() {
    if (!draft.dashboard) return h('p', { class: 'muted' }, 'Choose a dashboard first: the values come from one of its variables.');
    const vars = splittable();
    if (dashState === 'ready' && !vars.length) return notice('info', h('p', {}, 'This dashboard has no variable with a list of values to split by.'));
    const block = h('div', { class: 'stack' });
    if (dashState === 'ready') {
      const sel = select(vars.map(v => [v.name, v.label || v.name]), draft.split.variable);
      if (!draft.split.variable) { draft.split = startSplit(); sel.value = draft.split.variable; }
      sel.addEventListener('change', () => {
        const v = vars.find(x => x.name === sel.value);
        draft.split = { variable: v.name, fallback: draft.split.fallback, entries: options(v).map(o => ({ value: o.value, text: o.text, to: '', enabled: true })) };
        delete draft.vars[v.name];
        renderRecipients();
        renderFilters();
        changed();
        recipientsBox.querySelector('select')?.focus();
      });
      block.append(field({ label: 'Variable', control: sel, help: 'The report is rendered once for each of its values.' }).el);
    } else if (dashState === 'loading') {
      block.append(h('p', { class: 'muted' }, `Split by ${draft.split.variable}. Reading the dashboard’s current values…`));
    }
    block.append(splitTable());
    const mainInput = input({ value: draft.to, autocomplete: 'off', spellcheck: 'false' });
    mainInput.addEventListener('input', () => { draft.to = mainInput.value; toInput2.value = mainInput.value; changed(); });
    const mainField = field({ label: 'Main recipients', control: mainInput, help: 'They get the report of every value that has no recipients of its own.' });
    mainField.el.hidden = draft.split.fallback !== 'main';
    const fallback = choiceGroup({
      legend: 'Values without recipients', name: 'split-fallback',
      options: [['skip', 'Skip them'], ['main', 'Send them to main recipients']],
      value: draft.split.fallback,
      onChange: v => { draft.split.fallback = v; mainField.el.hidden = v !== 'main'; changed(); updateSplitSummary(); },
    });
    block.append(fallback.el, mainField.el);
    return block;
  }

  let splitSummary = null;
  function splitTable() {
    const offered = dashState === 'ready' ? options(splittable().find(v => v.name === draft.split.variable)) : [];
    const offeredSet = new Set(offered.map(o => o.value));
    const known = new Set(draft.split.entries.map(e => e.value));
    // Saved values first, then values the dashboard offers that the report does not list yet (a new client).
    const rows = [
      ...draft.split.entries.map(e => ({ entry: e, note: dashState === 'ready' && !offeredSet.has(e.value) ? 'Not offered by the dashboard now' : '' })),
      ...offered.filter(o => !known.has(o.value)).map(o => ({ entry: null, value: o.value, text: o.text, note: 'New in the dashboard' })),
    ];
    const label = varLabel(draft.split.variable);
    const body = h('tbody', {}, rows.map(r => {
      const value = r.entry ? r.entry.value : r.value;
      const text = r.entry ? r.entry.text || r.entry.value : r.text;
      // A value the report does not list yet joins it as soon as it is ticked or given an address.
      const entry = () => {
        if (!r.entry) { r.entry = { value, text, to: '', enabled: false }; draft.split.entries.push(r.entry); }
        return r.entry;
      };
      const tick = h('input', { type: 'checkbox', checked: r.entry ? r.entry.enabled !== false : false, 'aria-label': `Send ${text}` });
      const to = input({ value: r.entry?.to || '', autocomplete: 'off', spellcheck: 'false', 'aria-label': `Recipients for ${text}` });
      tick.addEventListener('change', () => { entry().enabled = tick.checked; changed(); updateSplitSummary(); });
      to.addEventListener('input', () => {
        const e = entry();
        if (!e.to && to.value.trim() && !tick.checked) { tick.checked = true; e.enabled = true; }
        e.to = to.value;
        changed();
        updateSplitSummary();
      });
      return h('tr', {},
        h('td', { class: 'col-tick' }, tick),
        h('td', { class: 'col-value' }, text, r.note ? h('span', { class: 'value-note' }, r.note) : null),
        h('td', {}, to));
    }));
    splitSummary = h('p', { class: 'help', 'aria-live': 'polite' });
    const table = h('div', { class: 'split-table-wrap' }, h('table', { class: 'table split-table' },
      h('caption', { class: 'sr-only' }, `Recipients for each ${label}`),
      h('thead', {}, h('tr', {}, h('th', { scope: 'col', class: 'col-tick' }, 'Send'), h('th', { scope: 'col' }, label), h('th', { scope: 'col' }, 'Recipients'))),
      body));
    recipientsTarget = { setError: m => { tableError.textContent = m || ''; tableError.hidden = !m; }, focus: () => body.querySelector('input:not([type=checkbox])')?.focus() };
    const tableError = h('p', { class: 'field-error', hidden: true });
    queueMicrotask(updateSplitSummary);
    return h('div', { class: 'field' }, h('p', { class: 'label' }, `Recipients for each ${label.toLowerCase()}`), tableError, rows.length ? table : h('p', { class: 'muted' }, 'No values yet.'), splitSummary);
  }

  function updateSplitSummary() {
    if (!splitSummary || !draft.split) return;
    const on = draft.split.entries.filter(e => e.enabled !== false);
    const withTo = on.filter(e => addresses(e.to).length);
    const without = on.length - withTo.length;
    const fallbackMain = draft.split.fallback === 'main' && addresses(draft.to).length;
    splitSummary.textContent = `${withTo.length} of ${plural(on.length, 'ticked value')} ${withTo.length === 1 ? 'has' : 'have'} recipients.`
      + (without ? ` ${without === 1 ? 'The other one is' : `The other ${without} are`} ${fallbackMain ? 'sent to the main recipients' : 'skipped'}.` : '');
  }

  // E-mail
  const subjectInput = input({ value: draft.subject, maxlength: '300', autocomplete: 'off' });
  subjectInput.addEventListener('input', () => { draft.subject = subjectInput.value; changed(); });
  const subjectField = field({ label: 'Subject', control: subjectInput, optional: true });
  const exampleLine = h('p', { class: 'help example' });
  subjectField.el.append(exampleLine);
  const messageInput = h('textarea', { class: 'input textarea', rows: '5', maxlength: '5000' }, draft.message);
  messageInput.addEventListener('input', () => { draft.message = messageInput.value; changed(); });
  const messageField = field({
    label: 'Message', control: messageInput, optional: true,
    help: h('span', {}, 'Leave empty for a short greeting in the report’s language. In the subject and the message, ',
      h('code', {}, '{report}'), ', ', h('code', {}, '{period}'), ', ', h('code', {}, '{value}'), ' and ', h('code', {}, '{dashboard}'), ' are filled in when the report is sent.'),
  });

  function updateExample() {
    const first = draft.split?.entries.find(e => e.enabled !== false && addresses(e.to).length) || draft.split?.entries.find(e => e.enabled !== false);
    const value = draft.split ? first?.text || first?.value || '' : '';
    const template = draft.subject.trim() || (value ? '{report} · {value} · {period}' : '{report} · {period}');
    subjectInput.placeholder = value ? '{report} · {value} · {period}' : '{report} · {period}';
    if (!periodText) { exampleLine.textContent = ''; return; }
    const values = { report: draft.name.trim() || dash?.title || draft.dashboard?.title || 'Report', period: periodText, value, dashboard: dash?.title || draft.dashboard?.title || '' };
    const subject = template.replace(/\{(\w+)\}/g, (m, k) => (k in values ? values[k] : m)).replace(/\s+·\s+·/g, ' ·').trim();
    put(exampleLine, 'Example: ', h('span', { class: 'example-text' }, subject));
  }

  // Files and layout
  const pdfBox = h('input', { type: 'checkbox', checked: draft.attach.pdf });
  pdfBox.addEventListener('change', () => { draft.attach.pdf = pdfBox.checked; changed(); });
  const dataGroup = choiceGroup({
    legend: 'Table data', name: 'attach-data', inline: false,
    options: [['none', 'None'], ['csv', 'CSV files', ' One file per table panel.'], ['xlsx', 'Excel workbook', ' One sheet per table panel.']],
    value: draft.attach.data,
    onChange: v => { draft.attach.data = v; dataNote.hidden = pro || v === 'none'; changed(); },
  });
  const dataNote = notice('info', h('p', {}, 'Sending CSV or Excel files to the recipients needs ReportShift Pro. On the free plan you can save this report and send a test with the files to yourself. ', proOffer()));
  dataNote.hidden = pro || draft.attach.data === 'none';
  const filesTarget = { setError: m => { filesError.textContent = m || ''; filesError.hidden = !m; }, focus: () => pdfBox.focus() };
  const filesError = h('p', { class: 'field-error', hidden: true });
  const paper = choiceGroup({ legend: 'Paper', name: 'paper', options: [['A4', 'A4'], ['Letter', 'Letter']], value: draft.layout.paper, onChange: v => { draft.layout.paper = v; changed(); } });
  const orientation = choiceGroup({ legend: 'Orientation', name: 'orientation', options: [['landscape', 'Landscape'], ['portrait', 'Portrait']], value: draft.layout.orientation, onChange: v => { draft.layout.orientation = v; changed(); } });
  const layoutBoxes = choiceGroup({
    legend: 'Pages', name: 'layout', type: 'checkbox', inline: false,
    options: [
      ['cover', 'Cover page', ' With the period, the filters and a table of contents.'],
      ['expandRows', 'Open collapsed rows', ' Panels inside collapsed dashboard rows are included.'],
      ['appendix', 'Full tables at the end', ' When a table panel shows only some of its rows, all of them follow as text, up to 5,000.'],
    ],
    value: ['cover', 'expandRows', 'appendix'].filter(k => draft.layout[k]),
    onChange: values => { for (const k of ['cover', 'expandRows', 'appendix']) draft.layout[k] = values.includes(k); changed(); },
  });
  const langSelect = select([['', `Default: ${langName(defaults.lang)}`], ...Object.entries(ov.languages)], draft.lang || '');
  langSelect.addEventListener('change', () => { draft.lang = langSelect.value || null; changed(); });
  const langField = field({ label: 'Report language', control: langSelect, help: 'The language of the PDF and the e-mail around it.' });

  // Schedule
  const freqSelect = select(FREQUENCIES, draft.when.freq);
  const freqField = field({ label: 'How often', control: freqSelect });
  const atInput = input({ value: draft.when.at, inputmode: 'numeric', maxlength: '5', autocomplete: 'off', class: 'input input-time' });
  const atField = field({ label: 'At', control: atInput, help: '24-hour time, for example 07:30.' });
  const minuteInput = input({ type: 'number', min: '0', max: '59', step: '1', value: String(draft.when.minute ?? 0), class: 'input input-time' });
  const minuteField = field({ label: 'Minutes past the hour', control: minuteInput });
  const weekStart = defaults.weekStart || 1;
  const orderedDays = [...DAYS.slice(weekStart - 1), ...DAYS.slice(0, weekStart - 1)];
  const dayInputs = orderedDays.map(([n, short, long]) => {
    const inp = h('input', { type: 'checkbox', value: String(n), checked: draft.when.days?.includes(n) });
    inp.addEventListener('change', () => { draft.when.days = dayInputs.filter(i => i.checked).map(i => Number(i.value)); changed(); });
    return h('label', { class: 'day' }, inp, h('span', { 'aria-hidden': 'true' }, short), h('span', { class: 'sr-only' }, long));
  }).map(l => l.firstChild);
  const daysField = h('fieldset', { class: 'fieldset' }, h('legend', { class: 'label' }, 'Days'), h('div', { class: 'days' }, dayInputs.map(i => i.parentNode)));
  const monthDaySelect = select([...Array.from({ length: 31 }, (_, i) => [String(i + 1), `${i + 1}`]), ['last', 'Last day of the month']], String(draft.when.monthDay ?? 1));
  const monthDayField = field({ label: 'Day of the month', control: monthDaySelect, help: 'In shorter months the 29th, 30th and 31st fall on the month’s last day.' });
  const tzSelect = select(['UTC', ...ov.timeZones.filter(z => z !== 'UTC')].map(z => [z, z]), draft.when.tz);
  const tzField = field({ label: 'Time zone', control: tzSelect });
  const whenLine = h('div', { class: 'live-line', 'aria-live': 'polite' });
  const enabledBox = h('input', { type: 'checkbox', checked: draft.enabled });
  const enabledHelp = h('p', { class: 'help' });
  const enabledField = h('div', { class: 'field' }, h('label', { class: 'choice' }, enabledBox, h('span', {}, 'Send on this schedule')), enabledHelp);
  const planNote = notice('info', h('p', {}));
  const scheduleTarget = { setError: m => { scheduleError.textContent = m || ''; scheduleError.hidden = !m; }, focus: () => freqSelect.focus() };
  const scheduleError = h('p', { class: 'field-error', hidden: true });

  freqSelect.addEventListener('change', () => {
    draft.when.freq = freqSelect.value;
    if (!periodChosen && !existing) { draft.range.preset = PERIOD_FOR[draft.when.freq]; presetSelect.value = draft.range.preset; }
    showScheduleFields();
    changed();
  });
  atInput.addEventListener('input', () => { draft.when.at = atInput.value.trim(); changed(); });
  atInput.addEventListener('blur', () => { atInput.value = normalizeTime(atInput.value); draft.when.at = atInput.value; changed(); });
  minuteInput.addEventListener('input', () => { draft.when.minute = minuteInput.value === '' ? '' : Number(minuteInput.value); changed(); });
  monthDaySelect.addEventListener('change', () => { draft.when.monthDay = monthDaySelect.value === 'last' ? 'last' : Number(monthDaySelect.value); changed(); });
  tzSelect.addEventListener('change', () => { draft.when.tz = tzSelect.value; changed(); });
  enabledBox.addEventListener('change', () => { draft.enabled = enabledBox.checked; changed(); });

  function showScheduleFields() {
    const f = draft.when.freq;
    atField.el.hidden = f === 'hourly';
    minuteField.el.hidden = f !== 'hourly';
    daysField.hidden = f !== 'weekly';
    monthDayField.el.hidden = f !== 'monthly';
  }

  const refreshWhen = debounce(async () => {
    try {
      const r = await api('POST', 'when', { when: whenPayload(draft.when) }, { signal: ctx.signal });
      if (r.errors.length) {
        whenText = 'Not valid yet, see Schedule';
        whenLine.className = 'live-line live-line-error';
        put(whenLine, ...r.errors.map(e => h('p', {}, e)));
      } else {
        whenText = `${r.describe}, ${zoneCity(draft.when.tz)} time`;
        whenLine.className = 'live-line';
        put(whenLine, 
          h('p', {}, h('strong', {}, r.describe), `, ${zoneCity(draft.when.tz)} time.`),
          h('p', { class: 'muted' }, 'Next: ', r.upcoming.map(t => dateTime(t, draft.when.tz)).join(' · ')));
      }
      updateSummary();
    } catch (e) {
      if (!isAbort(e)) whenLine.textContent = e.message;
    }
  }, 250);

  // Only one report runs on the free plan: the oldest one that is on and that the free plan can send. A split
  // report or one with table files has its own note and takes no place.
  function countProblem() {
    if (pro || !draft.enabled || !freeSends(draft)) return null;
    const free = ov.product.freeSchedules;
    const others = ov.schedules.filter(s => s.enabled && s.id !== reportId && freeSends(s)).sort((a, b) => a.createdAt - b.createdAt);
    if (others.length < free) return null;
    const mine = existing?.createdAt ?? Infinity;
    const older = others.filter(s => s.createdAt < mine);
    if (older.length >= free) return `The free plan sends ${plural(free, 'scheduled report')}, and “${older[0].name}” is older. This one is saved but not sent while that one stays on.`;
    // This one takes the last place, so the report that held it stops.
    return `The free plan sends ${plural(free, 'scheduled report')}. With this one on, “${others[free - 1].name}” is no longer sent.`;
  }

  // ---- aside: actions, results, the server's messages, a summary -----------------------------------------------
  const saveBtn = button(existing ? 'Save changes' : 'Save report', { kind: 'primary', type: 'submit', form: 'report-form' });
  const previewBtn = button('Preview PDF');
  const testBtn = button('Send test to me');
  const statusBox = h('div', { class: 'aside-status', 'aria-live': 'polite' });
  const errorBox = h('div', { class: 'error-summary', tabindex: '-1', hidden: true });
  const summary = h('dl', { class: 'summary' });

  const targets = {
    name: nameField, dashboard: picker, period: periodField, files: filesTarget, schedule: scheduleTarget,
    recipients: { setError: m => recipientsTarget?.setError(m), focus: () => recipientsTarget?.focus() },
  };

  function clearErrors() {
    errorBox.hidden = true;
    for (const t of Object.values(targets)) t.setError('');
  }

  // `action` finishes the summary's title: what the fixes are needed for.
  function showErrors(messages, action = 'save') {
    clearErrors();
    const byTarget = new Map();
    const items = messages.map(m => {
      const key = ERROR_TARGETS.find(([re]) => re.test(m))?.[1];
      if (key) byTarget.set(key, [...(byTarget.get(key) || []), m]);
      return h('li', {}, key ? h('button', { type: 'button', class: 'link', onclick: () => targets[key].focus() }, m) : m);
    });
    for (const [key, list] of byTarget) targets[key].setError(list.join(' '));
    put(errorBox, h('h2', {}, messages.length === 1 ? `Fix this to ${action}` : `Fix these ${messages.length} things to ${action}`), h('ul', {}, items));
    errorBox.hidden = false;
    errorBox.focus();
  }

  function filesText() {
    const data = { none: '', csv: 'CSV files', xlsx: 'Excel workbook' }[draft.attach.data];
    return [draft.attach.pdf && 'PDF', data].filter(Boolean).join(' and ') || 'Nothing attached';
  }

  function recipientsText() {
    if (draft.split) {
      const on = draft.split.entries.filter(e => e.enabled !== false);
      const withTo = on.filter(e => addresses(e.to).length);
      return `One PDF per ${varLabel(draft.split.variable).toLowerCase() || 'value'}: ${withTo.length} of ${on.length} with recipients`;
    }
    const to = addresses(draft.to);
    const cc = addresses(draft.cc);
    if (!to.length) return 'No recipients yet';
    if (to.length === 1 && !cc.length) return to[0];
    return `${plural(to.length, 'address', 'addresses')}${cc.length ? ` + ${cc.length} in Cc` : ''}`;
  }

  function updateSummary() {
    const rows = [
      ['Dashboard', draft.dashboard?.title || 'Not chosen'],
      ['Period', `${PERIOD_LABELS[draft.range.preset] || draft.range.preset}${periodText ? `: ${periodText}` : ''}`],
      ['Recipients', recipientsText()],
      ['Files', filesText()],
      ['Schedule', draft.enabled ? whenText || 'Checking…' : 'Off: sent only by hand'],
    ];
    put(summary, ...rows.flatMap(([k, v]) => [h('dt', {}, k), h('dd', {}, v)]));
  }

  function changed() {
    const problem = countProblem();
    planNote.hidden = !problem;
    put(planNote.firstChild, problem || '', problem ? ' ' : '', problem ? proOffer() : '');
    enabledHelp.textContent = draft.enabled ? 'Sent automatically at the times above.' : 'Saved but not sent on schedule. You can still send it by hand.';
    refreshPeriod();
    refreshWhen();
    updateExample();
    updateSummary();
  }

  async function save() {
    clearErrors();
    try {
      const sc = reportId ? await api('PUT', `schedules/${encodeURIComponent(reportId)}`, payload()) : await api('POST', 'schedules', payload());
      reportId = sc.id;
      saved = snapshot();
      if (!existing) history.replaceState(null, '', `#/reports/${encodeURIComponent(sc.id)}`);
      title.textContent = sc.name;
      return sc;
    } catch (e) {
      if (e.status === 400) showErrors(e.message.split('\n').filter(Boolean));
      else showErrors([e.message]);
      return null;
    }
  }

  const form = h('form', { id: 'report-form', class: 'panel form', novalidate: true },
    section('report', 'Report', null, nameField.el, picker.el, filtersBox),
    section('period', 'Period', 'The stretch of time the report covers, worked out when it runs.', periodField.el, customWrap, periodLine),
    section('recipients', 'Recipients', null, recipientsBox),
    section('email', 'E-mail', null, subjectField.el, messageField.el),
    section('files', 'Files and layout', null, filesError,
      h('fieldset', { class: 'fieldset' }, h('legend', { class: 'label' }, 'Attach'), h('label', { class: 'choice' }, pdfBox, h('span', {}, 'PDF report'))),
      dataGroup.el, dataNote, h('div', { class: 'row-fields' }, paper.el, orientation.el), layoutBoxes.el, langField.el),
    section('schedule', 'Schedule', null, scheduleError, freqField.el, h('div', { class: 'row-fields' }, atField.el, minuteField.el, monthDayField.el), daysField, tzField.el, whenLine, enabledField, planNote));
  form.addEventListener('input', () => { touched = true; });
  form.addEventListener('change', () => { touched = true; });
  form.addEventListener('submit', e => {
    e.preventDefault();
    once(saveBtn, async () => {
      put(statusBox);
      const sc = await save();
      if (!sc) return;
      const next = `${dateTime(sc.nextRunAt, sc.when.tz)}, ${zoneCity(sc.when.tz)} time`;
      // What the next run needs is said here, before that hour comes.
      if (!sc.enabled) ctx.flash(`Saved “${sc.name}”. It is off, so it is sent only when you send it by hand.`);
      else if (sc.planProblem) ctx.flash({ kind: 'warn', text: `Saved “${sc.name}”, but its recipients will not get it on the free plan. ${sc.planProblem}` });
      else if (!mailReady(ov)) ctx.flash({ kind: 'warn', text: `Saved “${sc.name}”. Set up mail before its first run: ${next}.` });
      else ctx.flash(`Saved “${sc.name}”. Next run ${next}.`);
      location.hash = '#/reports';
    }, 'Saving…');
  });

  previewBtn.addEventListener('click', () => {
    if (!draft.dashboard) { showErrors(['Choose a dashboard.'], 'preview the PDF'); return; }
    const choices = draft.split ? draft.split.entries.filter(e => e.enabled !== false).map(e => ({ value: e.value, text: e.text || e.value })) : [];
    const first = draft.split?.entries.find(e => e.enabled !== false && addresses(e.to).length);
    openPreview({
      schedule: { ...payload(), name: draft.name.trim() || dash?.title || draft.dashboard.title },
      choices, value: first?.value ?? choices[0]?.value ?? null,
    });
  });

  testBtn.addEventListener('click', () => once(testBtn, async () => {
    if (!mailReady(ov)) {
      put(statusBox, notice('warn', h('p', {}, 'A test goes through your mail server, which is not set up yet. Save the report, then enter the server in ', h('a', { href: '#/settings/mail' }, 'Settings → Mail'), '. Preview PDF works without it.')));
      return;
    }
    const to = await askTestAddress({ ...draft, name: draft.name.trim() });
    if (!to) return;
    if (!reportId || dirty()) {
      put(statusBox, h('p', {}, 'Saving the report first…'));
      if (!(await save())) { put(statusBox); return; }
    }
    const p = progress('Sending the test', { slow: SLOW_SEND });
    put(statusBox, p.el);
    announce(`Sending a test to ${to}.`);
    try {
      const run = await sendAndFollow(reportId, {
        testTo: to, signal: ctx.signal,
        onProgress: phase => p.set(phase === 'queued' ? 'Waiting for another report to finish' : 'Sending the test'),
      });
      const text = runOutcome(run);
      const needsPro = !pro && (!freeSends(draft) || countProblem());
      put(statusBox, notice(run.status === 'ok' ? 'ok' : 'error', h('p', {}, text, ' ', h('a', { href: `#/history?report=${encodeURIComponent(reportId)}` }, 'See the run')),
        run.status === 'ok' && needsPro ? h('p', {}, 'Sending it to its recipients needs ReportShift Pro. ', proOffer()) : null));
      announce(text);
    } catch (e) {
      if (isAbort(e)) return;
      put(statusBox, notice('error', h('p', {}, e.message)));
      announce(e.message);
    } finally {
      p.stop();
    }
  }));

  const title = h('h1', { tabindex: '-1' }, existing ? existing.name : 'New report');
  put(main, 
    h('div', { class: 'page-head' }, h('div', { class: 'page-title' }, h('a', { class: 'crumb', href: '#/reports' }, 'Reports'), title)),
    h('div', { class: 'editor' },
      form,
      h('aside', { class: 'editor-aside', 'aria-label': 'Save and test' },
        h('div', { class: 'panel aside-panel' },
          h('div', { class: 'aside-actions' }, saveBtn, previewBtn, testBtn),
          statusBox, errorBox,
          h('h2', { class: 'aside-title' }, 'Summary'), summary,
          h('p', { class: 'aside-cancel' }, h('a', { href: '#/reports' }, existing ? 'Back to reports' : 'Cancel'))))));

  showScheduleFields();
  renderRecipients();
  renderFilters();
  changed();
  if (draft.dashboard) loadDashboard(false);
  else saved = snapshot();
}
