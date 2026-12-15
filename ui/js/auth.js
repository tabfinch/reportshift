// The two screens before the window: choosing the administrator password on a new installation, and signing in.
// There are no user accounts; one password protects the window.
import { h, put } from './dom.js';
import { api } from './api.js';
import { field, passwordInput, button, once, announce } from './ui.js';

function frame(root, version, ...content) {
  put(root, h('main', { class: 'auth', id: 'main', tabindex: '-1' },
    h('div', { class: 'auth-column' },
      h('div', { class: 'wordmark auth-wordmark' }, h('img', { src: 'favicon.svg', alt: '', width: '20', height: '20' }), 'ReportShift'),
      h('div', { class: 'auth-panel' }, ...content),
      h('p', { class: 'auth-foot' }, version ? `ReportShift ${version}` : null))));
  root.removeAttribute('aria-busy');
  root.querySelector('input')?.focus();
}

function formError() {
  return h('p', { class: 'form-error', role: 'alert', hidden: true });
}

function showError(el, message) {
  el.textContent = message;
  el.hidden = !message;
}

export function renderSetup(root, { version, done }) {
  const pw = passwordInput({ autocomplete: 'new-password', required: true });
  const again = passwordInput({ autocomplete: 'new-password', required: true });
  const f1 = field({ label: 'Password', control: pw.wrap, help: 'At least 10 characters.' });
  const f2 = field({ label: 'Repeat the password', control: again.wrap });
  const error = formError();
  const submit = button('Save password and continue', { kind: 'primary', type: 'submit' });
  const form = h('form', { class: 'stack', novalidate: true }, f1.el, f2.el, error, h('div', {}, submit));
  form.addEventListener('submit', e => {
    e.preventDefault();
    once(submit, async () => {
      showError(error, '');
      f1.setError(''); f2.setError('');
      if (pw.input.value.length < 10) { f1.setError('Use at least 10 characters.'); return f1.focus(); }
      if (pw.input.value !== again.input.value) { f2.setError('The two passwords are different.'); return f2.focus(); }
      try {
        await api('POST', 'setup', { password: pw.input.value });
        announce('Password saved. You are signed in.');
        done();
      } catch (err) {
        showError(error, err.message);
      }
    }, 'Saving…');
  });
  frame(root, version,
    h('h1', {}, 'Choose the administrator password'),
    h('p', { class: 'muted' }, 'This is a new ReportShift installation. The password protects this window; anyone who opens it needs the password.'),
    form);
}

export function renderSignIn(root, { version, done }) {
  const pw = passwordInput({ autocomplete: 'current-password', required: true });
  const f = field({ label: 'Password', control: pw.wrap });
  const error = formError();
  const submit = button('Sign in', { kind: 'primary', type: 'submit' });
  const form = h('form', { class: 'stack', novalidate: true }, f.el, error, h('div', {}, submit));
  form.addEventListener('submit', e => {
    e.preventDefault();
    once(submit, async () => {
      showError(error, '');
      if (!pw.input.value) { showError(error, 'Enter the password.'); return pw.input.focus(); }
      try {
        await api('POST', 'login', { password: pw.input.value });
        done();
      } catch (err) {
        showError(error, err.message);
        pw.input.select();
      }
    }, 'Signing in…');
  });
  frame(root, version,
    h('h1', {}, 'Sign in'),
    form,
    h('p', { class: 'help auth-help' }, 'Forgot the password? Restart the container with ADMIN_PASSWORD set to a new one; that password then signs you in.'));
}
