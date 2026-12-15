// Controls shared by the pages: labelled fields, buttons, dialogs, the row menu, the on/off switch, statuses and
// progress lines for operations that take seconds.
import { h, icon, nextId } from './dom.js';

// Tells screen readers about a result without moving focus. Cleared first so the same text is read again.
export function announce(text) {
  const el = document.getElementById('announcer');
  el.textContent = '';
  setTimeout(() => { el.textContent = text; }, 60);
}

export function button(text, { kind = 'secondary', type = 'button', onClick, ...rest } = {}) {
  return h('button', { type, class: `btn btn-${kind}`, onclick: onClick, ...rest }, text);
}

// Runs fn once at a time for a button: a second click while it runs does nothing. The button stays focusable
// (aria-disabled, not disabled) so keyboard focus is not lost.
export async function once(btn, fn, busyText) {
  if (btn.getAttribute('aria-disabled') === 'true') return undefined;
  const label = btn.textContent;
  btn.setAttribute('aria-disabled', 'true');
  if (busyText) btn.textContent = busyText;
  try {
    return await fn();
  } finally {
    btn.removeAttribute('aria-disabled');
    if (busyText) btn.textContent = label;
  }
}

export const input = props => h('input', { class: 'input', type: 'text', ...props });

export function select(options, value, props = {}) {
  const el = h('select', { class: 'select', ...props }, options.map(o => (o.group
    ? h('optgroup', { label: o.group }, o.options.map(([v, t]) => h('option', { value: v }, t)))
    : h('option', { value: o[0] }, o[1]))));
  if (value != null) el.value = value;
  return el;
}

// A label, an error slot, the control and its help text, tied together for assistive technology.
export function field({ label, control, help, optional = false, hideLabel = false, className = '' }) {
  // control is the input itself or a wrapper around it (an input with a Show button, for example).
  const target = control.matches('input, select, textarea') ? control : control.querySelector('input, select, textarea');
  const id = target.id || nextId('field');
  target.id = id;
  const helpEl = help ? h('p', { class: 'help', id: `${id}-help` }, help) : null;
  const errorEl = h('p', { class: 'field-error', id: `${id}-error`, hidden: true });
  const describe = () => {
    const d = [helpEl?.id, errorEl.hidden ? null : errorEl.id].filter(Boolean).join(' ');
    if (d) target.setAttribute('aria-describedby', d); else target.removeAttribute('aria-describedby');
  };
  describe();
  const el = h('div', { class: ['field', className] },
    h('label', { class: ['label', hideLabel && 'sr-only'], for: id }, label, optional ? h('span', { class: 'optional' }, 'optional') : null),
    errorEl, control, helpEl);
  return {
    el, control: target, help: helpEl,
    setError(message) {
      errorEl.hidden = !message;
      errorEl.textContent = message || '';
      el.classList.toggle('has-error', !!message);
      target.setAttribute('aria-invalid', message ? 'true' : 'false');
      describe();
    },
    focus() { target.focus(); },
  };
}

// A group of radios or checkboxes under one legend.
export function choiceGroup({ legend, name, type = 'radio', options, value, onChange, help, inline = true }) {
  const helpId = help ? nextId('help') : null;
  const errorEl = h('p', { class: 'field-error', hidden: true, id: nextId('err') });
  const inputs = [];
  const items = options.map(([v, text, extra]) => {
    const inp = h('input', { type, name, value: v, checked: type === 'radio' ? v === value : !!value?.includes?.(v) });
    inp.addEventListener('change', () => onChange?.(type === 'radio' ? inp.value : inputs.filter(i => i.checked).map(i => i.value), inp));
    inputs.push(inp);
    return h('label', { class: 'choice' }, inp, h('span', {}, text, extra ? h('span', { class: 'choice-extra' }, extra) : null));
  });
  const fs = h('fieldset', { class: ['fieldset', inline && 'fieldset-inline'], 'aria-describedby': helpId },
    h('legend', { class: 'label' }, legend), errorEl, h('div', { class: 'choices' }, items),
    help ? h('p', { class: 'help', id: helpId }, help) : null);
  return {
    el: fs, inputs,
    setError(message) { errorEl.hidden = !message; errorEl.textContent = message || ''; fs.classList.toggle('has-error', !!message); },
    focus() { (inputs.find(i => i.checked) || inputs[0]).focus(); },
  };
}

export function passwordInput(props = {}) {
  const id = props.id || nextId('secret');
  const inp = h('input', { class: 'input', type: 'password', spellcheck: 'false', autocapitalize: 'off', ...props, id });
  const toggle = h('button', { type: 'button', class: 'input-addon', 'aria-controls': id }, 'Show');
  toggle.addEventListener('click', () => {
    const show = inp.type === 'password';
    inp.type = show ? 'text' : 'password';
    toggle.textContent = show ? 'Hide' : 'Show';
  });
  const wrap = h('div', { class: 'input-group' }, inp, toggle);
  return { wrap, input: inp };
}

export const statusText = (label, kind) => h('span', { class: `status status-${kind}` }, label);

export const notice = (kind, ...content) => h('div', { class: `notice notice-${kind}` }, ...content);

// A spinner, what is happening and the seconds so far. Not a live region itself: the counter would be read out
// every second, so the start and the result are announced instead.
// `slow` is [seconds, note]: the note appears once the wait has lasted that long.
export function progress(text, { slow = null } = {}) {
  const label = h('span', { class: 'progress-text' }, text);
  const secs = h('span', { class: 'progress-time' }, '0 s');
  const note = slow ? h('p', { class: 'progress-note', hidden: true }, slow[1]) : null;
  const el = h('div', { class: 'progress-box' }, h('div', { class: 'progress' }, h('span', { class: 'spinner', 'aria-hidden': 'true' }), label, secs), note);
  const started = Date.now();
  const timer = setInterval(() => {
    const s = Math.round((Date.now() - started) / 1000);
    secs.textContent = `${s} s`;
    if (note && s >= slow[0]) note.hidden = false;
  }, 1000);
  return {
    el,
    set(t) { label.textContent = t; },
    stop() { clearInterval(timer); },
    seconds: () => Math.round((Date.now() - started) / 1000),
  };
}

// A modal on the native <dialog>: the page behind is inert, Tab stays inside, Esc closes it, and focus returns to
// where it was. Resolves `closed` with the value given to close().
export function openDialog({ title, body, actions = [], size = '', onClose, headExtra = null }) {
  const returnTo = document.activeElement;
  const titleId = nextId('dialog');
  const closeBtn = h('button', { type: 'button', class: 'btn-icon dialog-close', 'aria-label': 'Close' }, icon('x'));
  const dlg = h('dialog', { class: ['dialog', size && `dialog-${size}`], 'aria-labelledby': titleId },
    h('div', { class: 'dialog-head' }, h('h2', { id: titleId }, title), headExtra, closeBtn),
    h('div', { class: 'dialog-body' }, body),
    actions.length ? h('div', { class: 'dialog-actions' }, actions) : null);
  let result;
  const closed = new Promise(resolve => {
    dlg.addEventListener('close', () => {
      dlg.remove();
      onClose?.();
      if (returnTo?.isConnected) returnTo.focus();
      resolve(result);
    });
  });
  closeBtn.addEventListener('click', () => dlg.close());
  document.body.append(dlg);
  dlg.showModal();
  return { el: dlg, closed, close(value) { result = value; dlg.close(); } };
}

export function confirmDialog({ title, text, confirm, danger = false }) {
  const yes = button(confirm, { kind: danger ? 'danger' : 'primary' });
  const no = button('Cancel', { autofocus: true });
  const d = openDialog({ title, body: [text].flat().map(t => (typeof t === 'string' ? h('p', {}, t) : t)), actions: [no, yes], size: 'small' });
  yes.addEventListener('click', () => d.close(true));
  no.addEventListener('click', () => d.close(false));
  return d.closed.then(v => v === true);
}

// The "more actions" button of a table row and its menu, with the keyboard behaviour of a menu button.
export function rowMenu({ label, items }) {
  const id = nextId('menu');
  const btn = h('button', { type: 'button', class: 'btn-icon', 'aria-haspopup': 'menu', 'aria-expanded': 'false', 'aria-controls': id, 'aria-label': label }, icon('more'));
  const entries = items.filter(Boolean).map(it => {
    const b = h('button', { type: 'button', role: 'menuitem', tabindex: '-1', class: it.danger ? 'danger' : null }, it.label);
    b.addEventListener('click', () => { close(true); it.onSelect(); });
    return b;
  });
  const menu = h('div', { class: 'menu', role: 'menu', id, hidden: true, 'aria-label': label }, entries);
  const outside = e => { if (!menu.contains(e.target) && !btn.contains(e.target)) close(false); };
  const onScroll = () => close(false);
  function open(last = false) {
    // Fixed position so a scrolling table cannot clip the menu.
    const r = btn.getBoundingClientRect();
    menu.hidden = false;
    const below = r.bottom + 4 + menu.offsetHeight < window.innerHeight;
    menu.style.top = `${below ? r.bottom + 4 : r.top - 4 - menu.offsetHeight}px`;
    menu.style.left = `${Math.max(8, r.right - menu.offsetWidth)}px`;
    btn.setAttribute('aria-expanded', 'true');
    (last ? entries.at(-1) : entries[0]).focus();
    document.addEventListener('pointerdown', outside, true);
    window.addEventListener('scroll', onScroll, { capture: true, once: true });
    window.addEventListener('resize', onScroll, { once: true });
  }
  function close(focusButton) {
    if (menu.hidden) return;
    menu.hidden = true;
    btn.setAttribute('aria-expanded', 'false');
    document.removeEventListener('pointerdown', outside, true);
    window.removeEventListener('scroll', onScroll, { capture: true });
    if (focusButton) btn.focus();
  }
  btn.addEventListener('click', () => (menu.hidden ? open() : close(true)));
  btn.addEventListener('keydown', e => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); open(e.key === 'ArrowUp'); }
  });
  menu.addEventListener('keydown', e => {
    const i = entries.indexOf(document.activeElement);
    const go = n => { e.preventDefault(); entries[(n + entries.length) % entries.length].focus(); };
    if (e.key === 'ArrowDown') go(i + 1);
    else if (e.key === 'ArrowUp') go(i - 1);
    else if (e.key === 'Home') go(0);
    else if (e.key === 'End') go(entries.length - 1);
    else if (e.key === 'Escape') { e.preventDefault(); close(true); } else if (e.key === 'Tab') close(false);
  });
  return h('div', { class: 'menu-wrap' }, btn, menu);
}

// An on/off switch. onChange runs the change on the server; on failure the switch goes back.
export function switchButton({ checked, label, onChange }) {
  const b = h('button', { type: 'button', role: 'switch', class: 'switch', 'aria-checked': String(!!checked), 'aria-label': label },
    h('span', { class: 'switch-knob', 'aria-hidden': 'true' }));
  b.addEventListener('click', async () => {
    if (b.getAttribute('aria-disabled') === 'true') return;
    const next = b.getAttribute('aria-checked') !== 'true';
    b.setAttribute('aria-checked', String(next));
    b.setAttribute('aria-disabled', 'true');
    try {
      await onChange(next);
    } catch {
      b.setAttribute('aria-checked', String(!next));
    } finally {
      b.removeAttribute('aria-disabled');
    }
  });
  return b;
}

export function pageHeader(title, { sub, actions } = {}) {
  return h('div', { class: 'page-head' },
    h('div', { class: 'page-title' }, h('h1', { tabindex: '-1' }, title), sub ? h('p', { class: 'page-sub' }, sub) : null),
    actions ? h('div', { class: 'page-actions' }, actions) : null);
}
